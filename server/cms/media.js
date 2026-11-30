// Media library storage and photo processing.
//
// Where photos are kept:
//   - Neon Object Storage (S3-compatible, bucket "product-media", public read) when AWS_* settings are present:
//     always the case on Render.
//   - On a developer's computer without those settings: a local folder (data/media, or CMS_MEDIA_DIR), served by
//     the API at /media/... . Never on a hosted server (its disk is wiped on every deploy): uploads are refused there.
//
// What happens to an upload:
//   1. The file's own first bytes must say JPEG, PNG, WebP, AVIF or GIF (the name and the browser's type are not
//      trusted; SVG, HTML and anything else are refused), and the image decoder must agree.
//   2. It is fully re-encoded: rotated upright, camera data (GPS location, device) dropped, at most 1600px wide.
//   3. Stored as WebP and AVIF at up to three widths (480, 960, full): cms/<file id>/w<width>.<webp|avif>.
// The original upload is never stored.
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isHosted } from '../db/index.js';
import { widthsFor } from './media-url.js';

export const MAX_MEDIA_MB = 10;
export const BUCKET = 'product-media';
const DEFAULT_DIR = resolve(fileURLToPath(new URL('../../data/media', import.meta.url)));
const MIN_SIDE = 200;
const fail = (message, status = 400) => Object.assign(new Error(message), { status });

/** What the file really is, from its first bytes. */
export function sniffImage(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 16) return null;
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'jpeg';
  if (buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'png';
  if (buf.subarray(0, 4).toString('latin1') === 'GIF8') return 'gif';
  if (buf.subarray(0, 4).toString('latin1') === 'RIFF' && buf.subarray(8, 12).toString('latin1') === 'WEBP') return 'webp';
  if (buf.subarray(4, 8).toString('latin1') === 'ftyp' && /^(avif|avis)$/.test(buf.subarray(8, 12).toString('latin1'))) return 'avif';
  return null;
}

/** "My Photo (1).JPG" -> "My Photo (1).JPG" without any path or odd characters. */
export const cleanFilename = (name) => String(name || 'photo').split(/[\\/]/).pop().replace(/[^\w .()-]+/g, '').replace(/\s+/g, ' ').trim().slice(0, 120) || 'photo';

export function createCmsMedia(env = process.env, { log = console } = {}) {
  const endpoint = env.AWS_ENDPOINT_URL_S3?.replace(/\/$/, '');
  const s3Ready = !!(endpoint && env.AWS_ACCESS_KEY_ID && env.AWS_SECRET_ACCESS_KEY);
  const mode = s3Ready ? 's3' : isHosted(env) ? 'off' : 'local';
  const dir = env.CMS_MEDIA_DIR ? resolve(env.CMS_MEDIA_DIR) : DEFAULT_DIR;
  let client = null;
  const s3 = async () => {
    if (client) return client;
    const { S3Client } = await import('@aws-sdk/client-s3');
    client = new S3Client({ forcePathStyle: true, endpoint, region: env.AWS_REGION || 'ap-southeast-1',
      credentials: { accessKeyId: env.AWS_ACCESS_KEY_ID, secretAccessKey: env.AWS_SECRET_ACCESS_KEY } });
    return client;
  };

  const urlOf = (key) => (mode === 's3' ? `${endpoint}/${BUCKET}/${key}` : `/media/${key}`);

  async function put(key, body, type) {
    if (mode === 's3') {
      const { PutObjectCommand } = await import('@aws-sdk/client-s3');
      await (await s3()).send(new PutObjectCommand({ Bucket: BUCKET, Key: key, Body: body, ContentType: type, CacheControl: 'public, max-age=31536000, immutable' }));
    } else {
      const file = join(dir, ...key.split('/'));
      await mkdir(join(file, '..'), { recursive: true });
      await writeFile(file, body);
    }
  }

  async function removeKeys(keys) {
    for (const key of keys) {
      try {
        if (mode === 's3') {
          const { DeleteObjectCommand } = await import('@aws-sdk/client-s3');
          await (await s3()).send(new DeleteObjectCommand({ Bucket: BUCKET, Key: key }));
        } else {
          await rm(join(dir, ...key.split('/')), { force: true });
        }
      } catch (e) { log.warn?.(`[media] could not delete ${key}: ${e.message}`); }
    }
    if (mode === 'local') {
      const folders = [...new Set(keys.map((k) => k.split('/').slice(0, 2).join('/')))];
      for (const f of folders) await rm(join(dir, ...f.split('/')), { recursive: true, force: true }).catch(() => {});
    }
  }

  /** Reads a locally stored file (local mode only). Returns null if it is not there. */
  async function readLocal(key) {
    if (mode !== 'local') return null;
    try { return await readFile(join(dir, ...key.split('/'))); } catch { return null; }
  }

  /**
   * Checks, re-encodes and stores one uploaded photo.
   * Returns { fileId, url, width, height, bytes, originalBytes, originalFormat, variants: [{ key, url, width, height, format, bytes }] }.
   */
  async function store(buffer) {
    if (mode === 'off') throw fail('Photo storage is not set up on this server (the AWS_* settings for Neon Object Storage are missing).', 503);
    if (!Buffer.isBuffer(buffer) || !buffer.length) throw fail('Choose a photo to upload.');
    if (buffer.length > MAX_MEDIA_MB * 1024 * 1024) throw fail(`That file is over ${MAX_MEDIA_MB} MB. Use a smaller photo.`, 413);
    const kind = sniffImage(buffer);
    if (!kind) throw fail('That file is not a JPEG, PNG, WebP, AVIF or GIF photo. (SVG and other files are not accepted. iPhone HEIC photos: export them as JPEG first.)', 415);

    const { default: sharp } = await import('sharp');
    let meta;
    const base = () => sharp(buffer, { failOn: 'error', limitInputPixels: 60_000_000, animated: false }).rotate();
    try { meta = await sharp(buffer, { failOn: 'error', limitInputPixels: 60_000_000 }).metadata(); } catch { throw fail('That photo could not be read. It may be damaged; try exporting it again.'); }
    const decoded = meta.format === 'heif' ? 'avif' : meta.format;
    if (decoded !== kind) throw fail('That file does not match its contents. Export the photo again as JPEG or PNG.', 415);
    const upright = (meta.orientation || 1) >= 5;
    const [w0, h0] = upright ? [meta.height, meta.width] : [meta.width, meta.height];
    if (!w0 || !h0 || w0 < MIN_SIDE || h0 < MIN_SIDE) throw fail(`Use a photo at least ${MIN_SIDE} × ${MIN_SIDE} pixels.`);

    let full;
    try {
      full = await base().resize({ width: 1600, height: 2400, fit: 'inside', withoutEnlargement: true }).webp({ quality: 80 }).toBuffer({ resolveWithObject: true });
    } catch { throw fail('That photo could not be processed.'); }
    const W = full.info.width, H = full.info.height;
    const fileId = randomUUID();
    const variants = [];
    for (const w of widthsFor(W)) {
      const webp = w === W ? full : await base().resize({ width: w, withoutEnlargement: true }).webp({ quality: 78 }).toBuffer({ resolveWithObject: true });
      const avif = await base().resize({ width: w, withoutEnlargement: true }).avif({ quality: 52, effort: 2 }).toBuffer({ resolveWithObject: true });
      for (const [format, out] of [['webp', webp], ['avif', avif]]) {
        const key = `cms/${fileId}/w${w}.${format}`;
        await put(key, out.data, `image/${format}`);
        variants.push({ key, url: urlOf(key), width: out.info.width, height: out.info.height, format, bytes: out.data.length });
      }
    }
    const main = variants.find((v) => v.format === 'webp' && v.width === W);
    return { fileId, url: main.url, width: W, height: H, bytes: main.bytes, originalBytes: buffer.length, originalFormat: kind, variants };
  }

  return { mode, store, removeKeys, readLocal, urlOf };
}

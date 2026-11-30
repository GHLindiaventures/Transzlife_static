// Blog CMS media library (Phase E), on an in-memory Postgres and a temporary folder.   npm run test:api
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import { createDb } from '../db/index.js';
import { buildShopApp } from '../shop/app.js';
import { hashPassword, newTotpSecret, totpCode } from '../admin/crypto.js';
import { createCmsMedia, sniffImage } from './media.js';
import { mediaSources, widthsFor } from './media-url.js';
import { renderDoc } from './render.js';

const ORIGIN = 'http://localhost:3000';
const DIR = mkdtempSync(join(tmpdir(), 'tl-media-'));
const ENV = { NODE_ENV: 'test', SESSION_SECRET: 'x'.repeat(40), CMS_MEDIA_DIR: DIR };
let app, db;
const jars = {};

async function call(jar, method, url, payload, type) {
  const headers = { origin: ORIGIN, host: 'localhost:3000', cookie: jars[jar] || '', ...(type ? { 'content-type': type } : {}) };
  const res = await app.inject({ method, url, payload, headers });
  const set = res.headers['set-cookie'];
  if (set) {
    const map = new Map((jars[jar] || '').split('; ').filter(Boolean).map((c) => c.split('=')));
    for (const c of [].concat(set)) { const [kv] = c.split(';'); const [k, v] = kv.split('='); if (v) map.set(k, v); else map.delete(k); }
    jars[jar] = [...map].map(([k, v]) => `${k}=${v}`).join('; ');
  }
  let body; try { body = res.json(); } catch { body = res.body; }
  return { status: res.statusCode, body, headers: res.headers, raw: res.rawPayload };
}
async function signIn(jar, role) {
  const email = `${jar}@tranzlife.test`, password = `${jar}-Pass-2026`, secret = newTotpSecret();
  await db.query(`INSERT INTO staff_users (email, name, role, password_hash, must_change_password, totp_secret, totp_enabled)
    VALUES ($1, $2, $3, $4, false, $5, true)`, [email, jar, role, await hashPassword(password), secret]);
  assert.equal((await call(jar, 'POST', '/api/admin/auth/login', { email, password, code: totpCode(secret) })).status, 200);
}
// a real photo, with camera data (orientation + description) that must not survive
const photo = (w, h, fmt = 'jpeg', color = { r: 40, g: 120, b: 60 }) => sharp({ create: { width: w, height: h, channels: 3, background: color } })
  .withMetadata({ orientation: 1, exif: { IFD0: { ImageDescription: 'GPS 13.0827N 80.2707E secret', Make: 'PhoneCo' } } })[fmt]().toBuffer();

before(async () => {
  db = await createDb(ENV, { memory: true, log: { info() {}, log() {}, warn() {}, error() {} } });
  app = await buildShopApp({ env: ENV, db, logger: false });
  await signIn('cm', 'content_manager');
  await signIn('sup', 'support');
});
after(async () => { await app.close(); rmSync(DIR, { recursive: true, force: true }); });

test('only real photos are accepted, whatever the name or declared type', async () => {
  assert.equal(sniffImage(await photo(300, 300, 'png')), 'png');
  const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"><rect width="300" height="300"/></svg>');
  const html = Buffer.from('<!doctype html><script>alert(1)</script>'.padEnd(400, ' '));
  for (const [buf, type] of [[svg, 'image/jpeg'], [html, 'image/png'], [svg, 'application/octet-stream']]) {
    const r = await call('cm', 'POST', '/api/admin/cms/media?filename=evil.jpg', buf, type);
    assert.equal(r.status, 415, `${type} disguise refused`);
  }
  const broken = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(500, 7)]);
  assert.equal((await call('cm', 'POST', '/api/admin/cms/media', broken, 'image/jpeg')).status, 400, 'a damaged file is refused');
  const pngAsJpeg = await photo(300, 300, 'png');
  assert.equal((await call('cm', 'POST', '/api/admin/cms/media', pngAsJpeg, 'image/jpeg')).status, 200, 'the declared type does not matter, the content does');
  assert.equal((await call('cm', 'POST', '/api/admin/cms/media', await photo(120, 120), 'image/jpeg')).status, 400, 'too small');
  assert.equal((await call('sup', 'POST', '/api/admin/cms/media', await photo(300, 300), 'image/jpeg')).status, 403);
  assert.equal((await call('anon', 'POST', '/api/admin/cms/media', await photo(300, 300), 'image/jpeg')).status, 401);
  const off = createCmsMedia({ NODE_ENV: 'production' });
  assert.equal(off.mode, 'off', 'a hosted server without photo storage never writes to its own disk');
  await assert.rejects(off.store(await photo(300, 300)), (e) => e.status === 503);
});

test('an upload becomes WebP + AVIF at three sizes, without the camera data, served from /media', async () => {
  const r = await call('cm', 'POST', `/api/admin/cms/media?filename=${encodeURIComponent('C:\\Users\\me\\Monsoon <tea>.JPG')}&folder=${encodeURIComponent(' Monsoon / Drinks ')}`, await photo(2400, 1600), 'image/jpeg');
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const m = r.body.item;
  assert.equal(m.filename, 'Monsoon tea.JPG', 'no path, no odd characters');
  assert.equal(m.folder, 'Monsoon/Drinks');
  assert.deepEqual([m.width, m.height], [1600, 1067]);
  assert.match(m.url, /^\/media\/cms\/[0-9a-f-]{36}\/w1600\.webp$/);
  assert.deepEqual(m.variants.map((v) => `${v.width}.${v.format}`).sort(), ['1600.avif', '1600.webp', '480.avif', '480.webp', '960.avif', '960.webp']);
  assert.ok(m.bytes < m.originalBytes, 'smaller than the upload');
  for (const v of m.variants) assert.ok(existsSync(join(DIR, ...v.key.split('/'))));

  const file = await call('anon', 'GET', m.url);
  assert.equal(file.status, 200);
  assert.equal(file.headers['content-type'], 'image/webp');
  assert.equal(file.headers['x-content-type-options'], 'nosniff');
  assert.match(file.headers['cache-control'], /immutable/);
  const meta = await sharp(file.raw).metadata();
  assert.equal(meta.exif, undefined, 'camera data (location, device) is dropped');
  assert.equal((await call('anon', 'GET', m.url.replace('w1600', 'w9999'))).status, 404);
  assert.equal((await call('anon', 'GET', '/media/cms/..%2F..%2Fetc/passwd')).status, 404);

  // the article gets responsive AVIF/WebP sources
  const src = mediaSources(m.url);
  assert.match(src.webp, /w480\.webp 480w, .*w960\.webp 960w, .*w1600\.webp 1600w/);
  const { html } = renderDoc({ type: 'doc', content: [{ type: 'image', attrs: { src: m.url, alt: 'Tea', width: 1600, height: 1067 } }] });
  assert.match(html, /<picture><source type="image\/avif" srcset="[^"]*w480\.avif 480w/);
  assert.match(html, /<img src="\/media\/cms\/[^"]+w1600\.webp" alt="Tea" width="1600" height="1067" loading="lazy" decoding="async"><\/picture>/);
  assert.deepEqual(widthsFor(900), [480, 900]);
  assert.deepEqual(widthsFor(400), [400]);
  assert.equal(mediaSources('https://images.unsplash.com/photo-1'), null, 'other photos are left as they are');
});

test('library: details, folders, where each photo is used, replace and delete', async () => {
  const up = (await call('cm', 'POST', '/api/admin/cms/media?filename=cover.jpg', await photo(1200, 800), 'image/jpeg')).body.item;
  const patched = await call('cm', 'PATCH', `/api/admin/cms/media/${up.id}`, { alt: 'Ginger and lemon tea', caption: 'Warm drinks help.', folder: 'Monsoon/Drinks' });
  assert.equal(patched.status, 200);
  assert.equal(patched.body.item.alt, 'Ginger and lemon tea');
  assert.equal((await call('sup', 'PATCH', `/api/admin/cms/media/${up.id}`, { alt: 'x' })).status, 403);

  // use it in an article (text + cover)
  const made = (await call('cm', 'POST', '/api/admin/cms/posts', {})).body.post;
  const content = { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Hello' }] }, { type: 'image', attrs: { src: up.url, alt: 'Tea' } }] };
  const saved = (await call('cm', 'PATCH', `/api/admin/cms/posts/${made.id}`, { baseUpdatedAt: made.updatedAt, title: 'Monsoon drinks', content, featuredImage: up.url })).body.post;
  assert.ok(saved, 'saved');

  const list = await call('cm', 'GET', '/api/admin/cms/media');
  const row = list.body.items.find((i) => i.id === up.id);
  assert.deepEqual(row.usedIn.map((u) => u.where).sort(), ['cover', 'text']);
  assert.ok(list.body.folders.some((f) => f.folder === 'Monsoon/Drinks' && f.count === 2));
  assert.ok(!(await call('cm', 'GET', '/api/admin/cms/media?filter=unused')).body.items.some((i) => i.id === up.id));
  assert.ok((await call('cm', 'GET', '/api/admin/cms/media?q=ginger')).body.items.some((i) => i.id === up.id), 'search finds alt text');
  assert.ok((await call('cm', 'GET', '/api/admin/cms/media?filter=noalt')).body.items.every((i) => !i.alt));

  const del = await call('cm', 'DELETE', `/api/admin/cms/media/${up.id}`);
  assert.equal(del.status, 409, 'a photo in use cannot be deleted');
  assert.match(del.body.error, /Monsoon drinks/);

  // replace: the article now shows the new file, the old files are gone
  const rep = await call('cm', 'POST', `/api/admin/cms/media/${up.id}/replace`, await photo(1000, 1000, 'png', { r: 200, g: 50, b: 50 }), 'image/png');
  assert.equal(rep.status, 200, JSON.stringify(rep.body));
  assert.equal(rep.body.articlesUpdated, 1);
  assert.notEqual(rep.body.item.url, up.url);
  assert.equal(rep.body.item.alt, 'Ginger and lemon tea', 'details are kept');
  const post = (await db.query('SELECT content, content_html, featured_image FROM cms_posts WHERE id = $1', [made.id])).rows[0];
  assert.equal(post.featured_image, rep.body.item.url);
  assert.equal(post.content.content[1].attrs.src, rep.body.item.url);
  assert.ok(post.content_html.includes(rep.body.item.url) && !post.content_html.includes(up.url), 'the published HTML is rebuilt');
  for (const v of up.variants) assert.ok(!existsSync(join(DIR, ...v.key.split('/'))), 'old files deleted');

  // folders can be renamed as a whole
  assert.equal((await call('cm', 'POST', '/api/admin/cms/folders/rename', { from: 'Monsoon', to: 'Rainy season' })).body.moved, 2);
  assert.ok((await call('cm', 'GET', '/api/admin/cms/media')).body.folders.some((f) => f.folder === 'Rainy season/Drinks'));

  // once no article uses it, it can be deleted
  await call('cm', 'PATCH', `/api/admin/cms/posts/${made.id}`, { baseUpdatedAt: saved.updatedAt, content: { type: 'doc', content: [] }, featuredImage: null });
  assert.equal((await call('cm', 'DELETE', `/api/admin/cms/media/${up.id}`)).status, 200);
  for (const v of rep.body.item.variants) assert.ok(!existsSync(join(DIR, ...v.key.split('/'))));
  assert.equal((await call('anon', 'GET', rep.body.item.url)).status, 404);
});

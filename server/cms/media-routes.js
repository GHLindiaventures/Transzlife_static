// Media library API (staff) and, on a developer's computer, serving the locally stored photos.
//   GET    /api/admin/cms/media?q=&folder=&filter=unused|noalt&page=   photos, folders, where each is used
//   POST   /api/admin/cms/media?filename=&folder=                      upload (raw image body)
//   PATCH  /api/admin/cms/media/:id                                    { alt, caption, description, folder, filename }
//   POST   /api/admin/cms/media/:id/replace                            new file for the same photo; articles using it
//                                                                      are updated to the new file
//   DELETE /api/admin/cms/media/:id                                    only when no article uses it
//   POST   /api/admin/cms/media/folders/rename                         { from, to }
//   GET    /media/cms/<id>/w<width>.<webp|avif>                        local storage only
import { z } from 'zod';
import { cleanFilename, MAX_MEDIA_MB } from './media.js';
import { mediaIdOf } from './media-url.js';
import { readingMinutes, renderDoc } from './render.js';

const PAGE = 48;
const fail = (message, status = 400, code) => Object.assign(new Error(message), { status, ...(code ? { code } : {}) });
const folderPath = z.string().trim().max(120).transform((v) => v.split('/').map((p) => p.trim().replace(/[^\w .&()-]+/g, '')).filter(Boolean).join('/'));

const out = (m, usedIn = []) => ({
  id: m.id, folder: m.folder, filename: m.filename, alt: m.alt, caption: m.caption, description: m.description,
  url: m.url, width: m.width, height: m.height, bytes: m.bytes, originalBytes: m.original_bytes, originalFormat: m.original_format,
  storage: m.storage, variants: m.variants, createdBy: m.created_by, createdAt: m.created_at, updatedAt: m.updated_at, replacedAt: m.replaced_at,
  thumb: (m.variants || []).find((v) => v.format === 'webp')?.url || m.url, usedIn,
});

/** Where each photo is used: { fileId: [{ id, title, slug, status, where }] } for posts and bylines. */
async function usageMap(q) {
  const posts = (await q(`SELECT id, title, slug, status, content::text AS c, COALESCE(featured_image, '') AS f, seo::text AS s FROM cms_posts`)).rows;
  const authors = (await q(`SELECT id, name, COALESCE(avatar_url, '') AS a FROM cms_authors`)).rows;
  const map = new Map();
  const add = (fid, ref) => { if (!map.has(fid)) map.set(fid, []); if (!map.get(fid).some((r) => r.id === ref.id && r.where === ref.where)) map.get(fid).push(ref); };
  const ids = (text) => [...new Set([...String(text).matchAll(/\/cms\/([0-9a-f-]{36})\/w\d+\.(?:webp|avif)/gi)].map((m) => m[1].toLowerCase()))];
  for (const p of posts) {
    const base = { id: p.id, title: p.title || 'Untitled draft', slug: p.slug, status: p.status };
    for (const fid of ids(p.c)) add(fid, { ...base, where: 'text' });
    for (const fid of ids(p.f)) add(fid, { ...base, where: 'cover' });
    for (const fid of ids(p.s)) add(fid, { ...base, where: 'share image' });
  }
  for (const a of authors) for (const fid of ids(a.a)) add(fid, { id: a.id, title: a.name, where: 'byline photo' });
  return map;
}

export default async function mediaRoutes(app, { db, G, parse, audit, media }) {
  const q = db.query;
  // raw uploads: JPEG, PNG and WebP are already accepted for product photos in this part of the API
  app.addContentTypeParser(['image/avif', 'image/gif', 'application/octet-stream'], { parseAs: 'buffer', bodyLimit: (MAX_MEDIA_MB + 1) * 1024 * 1024 }, (req, body, done) => done(null, body));
  const upload = { ...G('content.media'), bodyLimit: (MAX_MEDIA_MB + 1) * 1024 * 1024, config: { rateLimit: { max: 120, timeWindow: '15 minutes' } } };

  app.get('/api/admin/cms/media', G('content.view'), async (req, reply) => {
    const f = parse(z.object({
      q: z.string().trim().max(100).optional(), folder: z.string().max(120).optional(),
      filter: z.enum(['unused', 'noalt']).optional(), page: z.coerce.number().int().min(1).max(1000).optional().default(1),
    }), req.query, reply); if (!f) return;
    const all = (await q('SELECT * FROM cms_media ORDER BY created_at DESC')).rows;
    const usage = await usageMap(q);
    const needle = f.q?.toLowerCase();
    const rows = all.map((m) => out(m, usage.get(mediaIdOf(m.url)) || [])).filter((m) => (f.folder === undefined || m.folder === f.folder)
      && (!needle || [m.filename, m.alt, m.caption, m.description, m.folder].some((v) => String(v).toLowerCase().includes(needle)))
      && (f.filter !== 'unused' || !m.usedIn.length) && (f.filter !== 'noalt' || !m.alt.trim()));
    const folders = new Map();
    for (const m of all) folders.set(m.folder, (folders.get(m.folder) || 0) + 1);
    return {
      items: rows.slice((f.page - 1) * PAGE, f.page * PAGE), total: rows.length, page: f.page, pages: Math.max(1, Math.ceil(rows.length / PAGE)),
      folders: [...folders].map(([folder, count]) => ({ folder, count })).sort((a, b) => a.folder.localeCompare(b.folder)),
      counts: { all: all.length, unused: all.filter((m) => !(usage.get(mediaIdOf(m.url)) || []).length).length, noalt: all.filter((m) => !m.alt.trim()).length },
      storage: media.mode, maxMb: MAX_MEDIA_MB,
    };
  });

  app.post('/api/admin/cms/media', upload, async (req, reply) => {
    const f = parse(z.object({ filename: z.string().max(300).optional(), folder: folderPath.optional().default(''), alt: z.string().trim().max(300).optional().default('') }), req.query, reply); if (!f) return;
    const stored = await media.store(req.body);
    const m = (await q(`INSERT INTO cms_media (id, folder, filename, alt, url, width, height, bytes, original_bytes, original_format, storage, variants, created_by)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12::jsonb,$13) RETURNING *`,
    [stored.fileId, f.folder, cleanFilename(f.filename), f.alt, stored.url, stored.width, stored.height, stored.bytes, stored.originalBytes,
      stored.originalFormat, media.mode, JSON.stringify(stored.variants), req.staff.email])).rows[0];
    await audit(q, req, 'cms.media_upload', 'cms', m.id, null, { filename: m.filename, bytes: m.bytes, from: stored.originalBytes });
    return { item: out(m) };
  });

  app.patch('/api/admin/cms/media/:id', G('content.media'), async (req, reply) => {
    const id = parse(z.string().uuid(), req.params.id, reply); if (!id) return;
    const b = parse(z.object({
      alt: z.string().trim().max(300).optional(), caption: z.string().trim().max(300).optional(), description: z.string().trim().max(1000).optional(),
      folder: folderPath.optional(), filename: z.string().trim().min(1).max(200).optional(),
    }).strict(), req.body, reply); if (!b) return;
    const m = (await q(`UPDATE cms_media SET alt = COALESCE($2, alt), caption = COALESCE($3, caption), description = COALESCE($4, description),
        folder = COALESCE($5, folder), filename = COALESCE($6, filename), updated_at = now() WHERE id = $1 RETURNING *`,
    [id, b.alt ?? null, b.caption ?? null, b.description ?? null, b.folder ?? null, b.filename ? cleanFilename(b.filename) : null])).rows[0];
    if (!m) return reply.code(404).send({ error: 'Photo not found.' });
    const usage = await usageMap(q);
    return { item: out(m, usage.get(mediaIdOf(m.url)) || []) };
  });

  app.post('/api/admin/cms/folders/rename', G('content.media'), async (req, reply) => {
    const b = parse(z.object({ from: z.string().max(120), to: folderPath }), req.body, reply); if (!b) return;
    if (!b.from) throw fail('Choose a folder to rename.');
    const r = await q(`UPDATE cms_media SET folder = CASE WHEN folder = $1 THEN $2 ELSE $2 || substr(folder, length($1) + 1) END, updated_at = now()
      WHERE folder = $1 OR folder LIKE $3 RETURNING id`, [b.from, b.to, `${b.from.replace(/[%_\\]/g, (c) => `\\${c}`)}/%`]);
    await audit(q, req, 'cms.media_folder_rename', 'cms', null, { folder: b.from }, { folder: b.to, photos: r.rows.length });
    return { moved: r.rows.length };
  });

  /** Swaps one photo's files for new ones in every article and byline that uses it. */
  async function repoint(t, oldItem, next) {
    const pairs = [];
    for (const v of oldItem.variants || []) {
      const same = next.variants.find((n) => n.format === v.format && n.width === v.width)
        || next.variants.filter((n) => n.format === v.format).sort((a, b) => Math.abs(a.width - v.width) - Math.abs(b.width - v.width))[0];
      if (same) pairs.push([v.url, same.url]);
    }
    pairs.push([oldItem.url, next.url]);
    const swap = (s) => pairs.reduce((acc, [a, b]) => acc.split(a).join(b), String(s ?? ''));
    const like = `%/cms/${mediaIdOf(oldItem.url)}/%`;
    const posts = (await t.query(`SELECT id, content, featured_image, seo FROM cms_posts WHERE content::text LIKE $1 OR featured_image LIKE $1 OR seo::text LIKE $1`, [like])).rows;
    for (const p of posts) {
      const content = JSON.parse(swap(JSON.stringify(p.content)));
      const r = renderDoc(content);
      await t.query(`UPDATE cms_posts SET content = $2::jsonb, content_html = $3, featured_image = $4, seo = $5::jsonb, reading_minutes = $6 WHERE id = $1`,
        [p.id, JSON.stringify(content), r.html, p.featured_image ? swap(p.featured_image) : null, swap(JSON.stringify(p.seo)), readingMinutes(r.words)]);
    }
    await t.query(`UPDATE cms_authors SET avatar_url = $2 WHERE avatar_url LIKE $1`, [like, next.url]).catch(() => {});
    return posts.length;
  }

  app.post('/api/admin/cms/media/:id/replace', upload, async (req, reply) => {
    const id = parse(z.string().uuid(), req.params.id, reply); if (!id) return;
    const before = (await q('SELECT * FROM cms_media WHERE id = $1', [id])).rows[0];
    if (!before) return reply.code(404).send({ error: 'Photo not found.' });
    const stored = await media.store(req.body);
    let updated = 0;
    const m = await db.tx(async (t) => {
      updated = await repoint(t, before, stored);
      const row = (await t.query(`UPDATE cms_media SET url = $2, width = $3, height = $4, bytes = $5, original_bytes = $6, original_format = $7,
          variants = $8::jsonb, storage = $9, replaced_at = now(), updated_at = now() WHERE id = $1 RETURNING *`,
      [id, stored.url, stored.width, stored.height, stored.bytes, stored.originalBytes, stored.originalFormat, JSON.stringify(stored.variants), media.mode])).rows[0];
      await audit(t.query, req, 'cms.media_replace', 'cms', id, { url: before.url }, { url: stored.url, articlesUpdated: updated });
      return row;
    }).catch(async (e) => { await media.removeKeys(stored.variants.map((v) => v.key)); throw e; });
    if (before.storage === media.mode) await media.removeKeys((before.variants || []).map((v) => v.key));
    const usage = await usageMap(q);
    return { item: out(m, usage.get(mediaIdOf(m.url)) || []), articlesUpdated: updated };
  });

  app.delete('/api/admin/cms/media/:id', G('content.media'), async (req, reply) => {
    const id = parse(z.string().uuid(), req.params.id, reply); if (!id) return;
    const m = (await q('SELECT * FROM cms_media WHERE id = $1', [id])).rows[0];
    if (!m) return reply.code(404).send({ error: 'Photo not found.' });
    const used = (await usageMap(q)).get(mediaIdOf(m.url)) || [];
    if (used.length) {
      throw fail(`This photo is still used in ${used.map((u) => `“${u.title}” (${u.where})`).slice(0, 3).join(', ')}${used.length > 3 ? ` and ${used.length - 3} more` : ''}. Remove it there first, or use Replace.`, 409, 'in_use');
    }
    await q('DELETE FROM cms_media WHERE id = $1', [id]);
    if (m.storage === media.mode) await media.removeKeys((m.variants || []).map((v) => v.key));
    await audit(q, req, 'cms.media_delete', 'cms', id, { filename: m.filename, url: m.url }, null);
    return { ok: true };
  });
}

/** Locally stored photos (developer's computer only; on Render the photos come straight from Neon storage). */
export async function mediaFileRoutes(app, { media }) {
  if (media.mode !== 'local') return;
  app.get('/media/cms/:fid/:file', async (req, reply) => {
    const { fid, file } = req.params;
    if (!/^[0-9a-f-]{36}$/.test(fid) || !/^w\d{2,4}\.(webp|avif)$/.test(file)) return reply.code(404).send();
    const buf = await media.readLocal(`cms/${fid}/${file}`);
    if (!buf) return reply.code(404).send();
    return reply.header('Content-Type', file.endsWith('.avif') ? 'image/avif' : 'image/webp')
      .header('Cache-Control', 'public, max-age=31536000, immutable').header('X-Content-Type-Options', 'nosniff').send(buf);
  });
}

// Media library browser: upload (button or drag and drop), search, folders, filters, and either managing a photo
// (alt text, caption, description, folder, replace, delete) or picking one for an article.
// The server checks every file (real JPEG / PNG / WebP / AVIF / GIF only), drops camera data and stores WebP + AVIF
// at three sizes, so photos straight from a phone are fine.
import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { Upload, Search, Folder, FolderOpen, Copy, RefreshCw, Trash2, X, Check, ImageOff, AlertTriangle, Loader2 } from 'lucide-react';
import { api } from '../../store/lib/api';
import { can, useAdmin } from '../ui';

const kb = (n) => (n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);
const ACCEPT = 'image/jpeg,image/png,image/webp,image/avif,image/gif';

/** Sends one file as the raw request body (the server reads its bytes, not its name or type). */
async function sendFile(url, file) {
  const res = await fetch(url, { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': ACCEPT.split(',').includes(file.type) ? file.type : 'application/octet-stream' }, body: file });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || (res.status === 413 ? 'That file is too large.' : 'Upload failed. Please try again.'));
  return data;
}

export default function MediaBrowser({ mode = 'manage', onPick, pickLabel = 'Use this photo' }) {
  const { staff } = useAdmin();
  const mayUpload = can(staff, 'content.media');
  const [q, setQ] = useState('');
  const [query, setQuery] = useState('');
  const [folder, setFolder] = useState(null);           // null = all folders
  const [filter, setFilter] = useState('');
  const [page, setPage] = useState(1);
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [selected, setSelected] = useState(null);       // item
  const [uploads, setUploads] = useState([]);           // [{ name, state: 'sending'|'done'|'error', error }]
  const [drag, setDrag] = useState(false);
  const [uploadFolder, setUploadFolder] = useState('');
  const fileRef = useRef(null);

  const load = useCallback(() => {
    const qs = new URLSearchParams({ page: String(page), ...(query ? { q: query } : {}), ...(folder !== null ? { folder } : {}), ...(filter ? { filter } : {}) });
    return api(`/api/admin/cms/media?${qs}`).then((d) => { setData(d); setError(''); return d; }).catch((e) => setError(e.message));
  }, [page, query, folder, filter]);
  useEffect(() => { load(); }, [load]);
  useEffect(() => { if (folder) setUploadFolder(folder); }, [folder]);

  const upload = async (files) => {
    const list = [...files].filter(Boolean);
    if (!list.length) return;
    setUploads(list.map((f) => ({ name: f.name, state: 'sending' })));
    let last = null;
    for (const [i, f] of list.entries()) {
      try {
        const r = await sendFile(`/api/admin/cms/media?${new URLSearchParams({ filename: f.name, folder: uploadFolder })}`, f);
        last = r.item;
        setUploads((u) => u.map((x, j) => (j === i ? { ...x, state: 'done' } : x)));
      } catch (e) {
        setUploads((u) => u.map((x, j) => (j === i ? { ...x, state: 'error', error: e.message } : x)));
      }
    }
    setFilter(''); setQuery(''); setQ(''); setPage(1);
    await load();
    if (last) setSelected(last);
  };

  const onDrop = (e) => { e.preventDefault(); setDrag(false); if (mayUpload) upload(e.dataTransfer.files); };
  const items = data?.items || [];
  const storageOff = data?.storage === 'off';

  return (
    <div className={`cms-media is-${mode}`} onDragOver={(e) => { if (mayUpload) { e.preventDefault(); setDrag(true); } }} onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget)) setDrag(false); }} onDrop={onDrop}>
      <div className="cms-media__bar">
        <form className="cms-media__search" role="search" onSubmit={(e) => { e.preventDefault(); setQuery(q.trim()); setPage(1); }}>
          <Search size={16} />
          <input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search names, alt text, captions" aria-label="Search photos" />
        </form>
        <div className="adm-chips" role="group" aria-label="Show">
          {[['', 'All', data?.counts?.all], ['unused', 'Not used', data?.counts?.unused], ['noalt', 'No alt text', data?.counts?.noalt]].map(([k, label, n]) => (
            <button key={k || 'all'} type="button" className={`adm-chip ${filter === k ? 'is-on' : ''}`} aria-pressed={filter === k} onClick={() => { setFilter(k); setPage(1); }}>{label} <b>{n ?? '…'}</b></button>
          ))}
        </div>
        {mayUpload && (
          <div className="cms-media__upload">
            <input value={uploadFolder} onChange={(e) => setUploadFolder(e.target.value)} placeholder="Folder (optional)" list="cms-media-folders" aria-label="Folder for new uploads" maxLength={120} />
            <button type="button" className="adm-btn is-gold" onClick={() => fileRef.current?.click()} disabled={storageOff}><Upload size={16} /> Upload photos</button>
            <input ref={fileRef} type="file" accept={ACCEPT} multiple hidden onChange={(e) => { upload(e.target.files); e.target.value = ''; }} />
          </div>
        )}
        <datalist id="cms-media-folders">{(data?.folders || []).filter((f) => f.folder).map((f) => <option key={f.folder} value={f.folder} />)}</datalist>
      </div>

      {storageOff && <p className="adm-error" role="alert">Photo storage is not set up on this server, so photos cannot be uploaded. Ask the developer to add the AWS_* settings (Neon Object Storage).</p>}
      {error && <p className="adm-error" role="alert">{error}</p>}
      {uploads.length > 0 && (
        <ul className="cms-media__uploads" aria-live="polite">
          {uploads.map((u, i) => (
            <li key={i} className={`is-${u.state}`}>
              {u.state === 'sending' ? <Loader2 size={15} className="cms-spin" /> : u.state === 'done' ? <Check size={15} /> : <AlertTriangle size={15} />}
              <span>{u.name}</span>{u.error && <em>{u.error}</em>}
            </li>
          ))}
          {uploads.every((u) => u.state !== 'sending') && <li><button type="button" className="adm-link" onClick={() => setUploads([])}>Clear</button></li>}
        </ul>
      )}

      <div className="cms-media__body">
        <nav className="cms-media__folders" aria-label="Folders">
          <button type="button" className={folder === null ? 'is-on' : ''} onClick={() => { setFolder(null); setPage(1); }}><FolderOpen size={15} /> All photos</button>
          <button type="button" className={folder === '' ? 'is-on' : ''} onClick={() => { setFolder(''); setPage(1); }}><Folder size={15} /> No folder</button>
          {(data?.folders || []).filter((f) => f.folder).map((f) => (
            <button key={f.folder} type="button" className={folder === f.folder ? 'is-on' : ''} onClick={() => { setFolder(f.folder); setPage(1); }}
              style={{ paddingLeft: 12 + (f.folder.split('/').length - 1) * 12 }}><Folder size={15} /> {f.folder.split('/').pop()} <small>{f.count}</small></button>
          ))}
        </nav>

        <div className={`cms-media__grid ${drag ? 'is-drag' : ''}`}>
          {drag && <div className="cms-media__drop"><Upload size={28} /> Drop photos to upload{uploadFolder ? ` to “${uploadFolder}”` : ''}</div>}
          {!data ? <p className="adm-muted adm-pad">Loading…</p> : items.length === 0 ? (
            <div className="adm-empty adm-pad">
              <ImageOff size={28} />
              <p><strong>{query || filter || folder !== null ? 'No photos match' : 'No photos yet'}</strong></p>
              {mayUpload && !query && !filter && <p className="adm-muted">Drag photos here, or use Upload photos.</p>}
            </div>
          ) : items.map((m) => (
            <button key={m.id} type="button" className={`cms-media__card ${selected?.id === m.id ? 'is-on' : ''}`} onClick={() => setSelected(m)}
              onDoubleClick={() => mode === 'pick' && onPick?.(m)} aria-pressed={selected?.id === m.id} title={m.filename}>
              <img src={m.thumb} alt={m.alt || ''} loading="lazy" decoding="async" />
              <span className="cms-media__name">{m.filename}</span>
              <span className="cms-media__flags">
                {!m.alt && <span className="adm-badge is-warn">No alt</span>}
                {mode === 'manage' && !m.usedIn.length && <span className="adm-badge is-off">Not used</span>}
              </span>
            </button>
          ))}
          {data && data.pages > 1 && (
            <div className="adm-pager cms-media__pager">
              <span className="adm-muted">{data.total} photos · page {data.page} of {data.pages}</span>
              <button type="button" className="adm-btn is-ghost is-sm" disabled={page <= 1} onClick={() => setPage(page - 1)}>Previous</button>
              <button type="button" className="adm-btn is-ghost is-sm" disabled={page >= data.pages} onClick={() => setPage(page + 1)}>Next</button>
            </div>
          )}
        </div>

        {selected && (
          <Details key={selected.id} item={selected} mode={mode} pickLabel={pickLabel} onPick={onPick} canEdit={mayUpload}
            onClose={() => setSelected(null)}
            onChanged={(m) => { setSelected(m); load(); }}
            onDeleted={() => { setSelected(null); load(); }} />
        )}
      </div>
    </div>
  );
}

/** Full-size dialog for choosing a photo from the library; `children` adds an extra tab (e.g. "Web address"). */
export function LibraryDialog({ title = 'Choose a photo', pickLabel, onPick, onClose, extraTab }) {
  const [tab, setTab] = useState('library');
  useEffect(() => {
    const esc = (e) => e.key === 'Escape' && onClose();
    document.addEventListener('keydown', esc);
    return () => document.removeEventListener('keydown', esc);
  }, [onClose]);
  return (
    <>
      <div className="adm-overlay" onClick={onClose} />
      <div className="cms-preview cms-library" role="dialog" aria-label={title}>
        <div className="cms-preview__bar">
          <strong>{title}</strong>
          {extraTab && (
            <div className="adm-seg" role="tablist" aria-label="Where the photo comes from">
              <button type="button" role="tab" aria-selected={tab === 'library'} className={tab === 'library' ? 'is-on' : ''} onClick={() => setTab('library')}>Media library</button>
              <button type="button" role="tab" aria-selected={tab === 'extra'} className={tab === 'extra' ? 'is-on' : ''} onClick={() => setTab('extra')}>{extraTab.label}</button>
            </div>
          )}
          <span className="adm-muted">{tab === 'library' ? 'Click a photo to see its details, then choose it. You can upload new photos here too.' : ''}</span>
          <button type="button" className="adm-icon" onClick={onClose} aria-label="Close"><X size={20} /></button>
        </div>
        <div className="cms-library__body">
          {tab === 'library' ? <MediaBrowser mode="pick" onPick={onPick} pickLabel={pickLabel} /> : extraTab.render()}
        </div>
      </div>
    </>
  );
}

function Details({ item, mode, pickLabel, onPick, canEdit, onClose, onChanged, onDeleted }) {
  const [f, setF] = useState({ alt: item.alt, caption: item.caption, description: item.description, folder: item.folder, filename: item.filename });
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');
  const [error, setError] = useState('');
  const replaceRef = useRef(null);
  const dirty = ['alt', 'caption', 'description', 'folder', 'filename'].some((k) => f[k] !== item[k]);
  const run = async (fn, ok) => {
    setBusy(true); setError(''); setMsg('');
    try { const r = await fn(); if (ok) setMsg(typeof ok === 'function' ? ok(r) : ok); return r; } catch (e) { setError(e.message); return null; } finally { setBusy(false); }
  };
  const save = () => run(() => api(`/api/admin/cms/media/${item.id}`, { method: 'PATCH', body: f }), 'Saved.').then((r) => r && onChanged(r.item));
  const replace = (file) => file && run(() => sendFile(`/api/admin/cms/media/${item.id}/replace`, file),
    (r) => `Replaced.${r.articlesUpdated ? ` ${r.articlesUpdated} article${r.articlesUpdated === 1 ? ' now shows' : 's now show'} the new photo.` : ''}`).then((r) => r && onChanged(r.item));
  const remove = () => window.confirm(`Delete “${item.filename}” for good? This cannot be undone.`)
    && run(() => api(`/api/admin/cms/media/${item.id}`, { method: 'DELETE' })).then((r) => r && onDeleted());
  const pick = () => {
    if (!f.alt.trim() && !window.confirm('This photo has no alt text. Screen readers and search engines use it. Use it anyway?')) return;
    (dirty && canEdit ? save() : Promise.resolve()).then(() => onPick({ ...item, ...f }));
  };

  return (
    <aside className="cms-media__details" aria-label="Photo details">
      <div className="cms-media__dhead"><strong>Photo details</strong><button type="button" className="adm-icon" onClick={onClose} aria-label="Close details"><X size={18} /></button></div>
      <img src={item.url} alt="" className="cms-media__preview" />
      <dl className="adm-kv cms-media__facts">
        <div><dt>Size</dt><dd>{item.width} × {item.height}px</dd></div>
        <div><dt>File</dt><dd>{kb(item.bytes)} WebP <small className="adm-muted">(uploaded {kb(item.originalBytes)} {item.originalFormat.toUpperCase()})</small></dd></div>
        <div><dt>Also as</dt><dd>AVIF and smaller sizes for phones</dd></div>
      </dl>
      <div className="adm-form">
        <label className={!f.alt.trim() ? 'is-missing' : ''}>Alt text <small className="adm-muted">(describe the photo)</small>
          <input value={f.alt} maxLength={300} readOnly={!canEdit} onChange={(e) => setF({ ...f, alt: e.target.value })} placeholder="e.g. A cup of tulsi tea on a wooden table" />
        </label>
        <label>Caption<input value={f.caption} maxLength={300} readOnly={!canEdit} onChange={(e) => setF({ ...f, caption: e.target.value })} /></label>
        <label>Description <small className="adm-muted">(notes for the team: source, credit)</small><textarea rows={2} value={f.description} maxLength={1000} readOnly={!canEdit} onChange={(e) => setF({ ...f, description: e.target.value })} /></label>
        <label>Folder<input value={f.folder} maxLength={120} readOnly={!canEdit} list="cms-media-folders" placeholder="e.g. Monsoon/Drinks" onChange={(e) => setF({ ...f, folder: e.target.value })} /></label>
        <label>File name<input value={f.filename} maxLength={200} readOnly={!canEdit} onChange={(e) => setF({ ...f, filename: e.target.value })} /></label>
      </div>
      {msg && <p className="adm-notice" role="status">{msg}</p>}
      {error && <p className="adm-error" role="alert">{error}</p>}
      <div className="adm-actions cms-media__actions">
        {mode === 'pick' && <button type="button" className="adm-btn is-gold" onClick={pick} disabled={busy}><Check size={16} /> {pickLabel}</button>}
        {canEdit && <button type="button" className="adm-btn is-ghost" onClick={save} disabled={busy || !dirty}><Check size={16} /> Save details</button>}
      </div>
      <div className="cms-media__used">
        <p className="adm-eyebrow">Used in</p>
        {item.usedIn?.length ? (
          <ul>{item.usedIn.map((u, i) => <li key={i}>{u.where === 'byline photo' ? u.title : <Link to={`/admin/blog/${u.id}`}>{u.title}</Link>} <small className="adm-muted">({u.where})</small></li>)}</ul>
        ) : <p className="adm-muted">Not used in any article.</p>}
      </div>
      {mode === 'manage' && (
        <div className="adm-actions cms-media__actions">
          <button type="button" className="adm-btn is-ghost is-sm" onClick={() => navigator.clipboard?.writeText(new URL(item.url, window.location.origin).href).then(() => setMsg('Address copied.'))}><Copy size={14} /> Copy address</button>
          {canEdit && <button type="button" className="adm-btn is-ghost is-sm" onClick={() => replaceRef.current?.click()} disabled={busy}><RefreshCw size={14} /> Replace…</button>}
          {canEdit && <button type="button" className="adm-btn is-ghost is-sm is-danger" onClick={remove} disabled={busy || item.usedIn?.length > 0} title={item.usedIn?.length ? 'In use: remove it from those articles first' : ''}><Trash2 size={14} /> Delete</button>}
          <input ref={replaceRef} type="file" accept={ACCEPT} hidden onChange={(e) => { replace(e.target.files[0]); e.target.value = ''; }} />
        </div>
      )}
      {mode === 'manage' && canEdit && <p className="adm-field-note">Replace keeps the alt text and caption, and every article using this photo switches to the new one.</p>}
    </aside>
  );
}

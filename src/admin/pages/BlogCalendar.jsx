// Content calendar (India time): published and scheduled articles on their publish day, drafts on their planned
// date. Drag a scheduled article to another day to move it (it keeps its time; clashes are checked), or a draft to
// change its planned date. "+" on a day plans a new topic there (a draft with that date).
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { ArrowLeft, ChevronLeft, ChevronRight, Plus, CalendarDays, AlertTriangle } from 'lucide-react';
import { api } from '../../store/lib/api';
import { PageHead, can, useAdmin, useApi } from '../ui';
import { istParts, istToIso } from '../cms/time';
import '../cms/editor.css';

const DOW = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const KIND = { published: ['Published', 'is-ok'], scheduled: ['Scheduled', 'is-info'], planned: ['Planned draft', 'is-warn'] };
// calendar dates as 'YYYY-MM-DD' strings, counted in UTC so no time zone can shift them
const toDate = (s) => new Date(`${s}T00:00:00Z`);
const fmt = (d) => d.toISOString().slice(0, 10);
const addDays = (s, n) => fmt(new Date(toDate(s).getTime() + n * 86_400_000));
const monday = (s) => addDays(s, -((toDate(s).getUTCDay() + 6) % 7));
const monthStart = (s) => `${s.slice(0, 8)}01`;
const monthEnd = (s) => { const d = toDate(monthStart(s)); return fmt(new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0))); };
const label = (s, opts) => toDate(s).toLocaleDateString('en-IN', { timeZone: 'UTC', ...opts });
const time12 = (t) => { const [h, m] = t.split(':').map(Number); return `${((h + 11) % 12) + 1}:${String(m).padStart(2, '0')} ${h < 12 ? 'am' : 'pm'}`; };

function range(view, anchor) {
  if (view === 'day') return [anchor, anchor];
  if (view === 'week') { const s = monday(anchor); return [s, addDays(s, 6)]; }
  const s = monday(monthStart(anchor));
  const e = addDays(monday(monthEnd(anchor)), 6);
  return [s, e];
}

export default function BlogCalendar() {
  const { staff } = useAdmin();
  const today = istParts(new Date()).date;
  const [params, setParams] = useSearchParams();
  const view = ['month', 'week', 'day'].includes(params.get('view')) ? params.get('view') : 'month';
  const anchor = /^\d{4}-\d{2}-\d{2}$/.test(params.get('d') || '') ? params.get('d') : today;
  const category = params.get('category') || '';
  const set = (patch) => { const n = new URLSearchParams(params); for (const [k, v] of Object.entries(patch)) { if (v) n.set(k, v); else n.delete(k); } setParams(n, { replace: true }); };
  const [from, to] = range(view, anchor);
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [dragOver, setDragOver] = useState(null);
  const cats = useApi('/api/admin/cms/categories');
  const mayEdit = can(staff, 'content.edit');
  const mayPublish = can(staff, 'content.publish');

  const load = useCallback(() => api(`/api/admin/cms/calendar?${new URLSearchParams({ from, to, ...(category ? { category } : {}) })}`)
    .then((d) => { setData(d); setError(''); }).catch((e) => setError(e.message)), [from, to, category]);
  useEffect(() => { load(); }, [load]);

  const byDay = useMemo(() => {
    const m = new Map();
    for (const it of data?.items || []) { if (!m.has(it.date)) m.set(it.date, []); m.get(it.date).push(it); }
    return m;
  }, [data]);

  const step = (dir) => set({ d: view === 'day' ? addDays(anchor, dir) : view === 'week' ? addDays(anchor, 7 * dir) : (() => { const d = toDate(monthStart(anchor)); return fmt(new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + dir, 1))); })() });
  const title = view === 'month' ? label(anchor, { month: 'long', year: 'numeric' })
    : view === 'week' ? `${label(from, { day: 'numeric', month: 'short' })} – ${label(to, { day: 'numeric', month: 'short', year: 'numeric' })}`
      : label(anchor, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });

  const canDrag = (it) => (it.kind === 'planned' && mayEdit) || (it.kind === 'scheduled' && mayPublish);
  const move = async (it, date) => {
    if (date === it.date) return;
    setError(''); setNotice('');
    try {
      if (it.kind === 'planned') {
        await api(`/api/admin/cms/posts/${it.id}/plan`, { method: 'POST', body: { plannedFor: date } });
        setNotice(`“${it.title}” is now planned for ${label(date, { day: 'numeric', month: 'short' })}.`);
      } else {
        const when = istToIso(date, it.time);
        const send = (allowClash) => api(`/api/admin/cms/posts/${it.id}/schedule`, { method: 'POST', body: { publishAt: when, allowClash } });
        try { await send(false); } catch (e) {
          if (e.code !== 'clash' || !window.confirm(e.message)) throw e;
          await send(true);
        }
        setNotice(`“${it.title}” now goes live on ${label(date, { day: 'numeric', month: 'short' })} at ${time12(it.time)} IST.`);
      }
    } catch (e) { setError(e.message); }
    load();
  };
  const plan = async (date) => {
    const t = window.prompt(`Plan a new article for ${label(date, { weekday: 'short', day: 'numeric', month: 'short' })}.\n\nWorking title:`);
    if (!t?.trim()) return;
    try {
      const r = await api('/api/admin/cms/posts', { method: 'POST', body: { title: t.trim(), plannedFor: date } });
      setNotice(`Planned “${r.post.title}”. Open it to start writing.`);
      load();
    } catch (e) { setError(e.message); }
  };

  const Chip = ({ it, compact }) => (
    <Link to={`/admin/blog/${it.id}`} className={`cms-cal__item ${KIND[it.kind][1]}`} draggable={canDrag(it)}
      onDragStart={(e) => { e.dataTransfer.setData('text/plain', it.id); e.dataTransfer.effectAllowed = 'move'; }}
      title={`${KIND[it.kind][0]}${it.time ? ` · ${time12(it.time)} IST` : ''}${it.category ? ` · ${it.category.name}` : ''}${canDrag(it) ? ' · drag to move' : ''}`}>
      {it.time && <b>{time12(it.time)}</b>}<span>{it.title}</span>
      {!compact && it.category && <small>{it.category.name}</small>}
    </Link>
  );

  const Day = ({ date, inMonth = true, tall = false }) => {
    const items = byDay.get(date) || [];
    const scheduled = items.filter((i) => i.kind === 'scheduled').length;
    const past = date < today;
    return (
      <div className={`cms-cal__day ${inMonth ? '' : 'is-out'} ${date === today ? 'is-today' : ''} ${past ? 'is-past' : ''} ${dragOver === date ? 'is-over' : ''} ${tall ? 'is-tall' : ''}`}
        onDragOver={(e) => { if (!past) { e.preventDefault(); setDragOver(date); } }}
        onDragLeave={() => setDragOver((d) => (d === date ? null : d))}
        onDrop={(e) => { e.preventDefault(); setDragOver(null); const it = (data?.items || []).find((x) => x.id === e.dataTransfer.getData('text/plain')); if (it && !past) move(it, date); }}>
        <div className="cms-cal__dayhead">
          <button type="button" className="cms-cal__num" onClick={() => set({ view: 'day', d: date })} aria-label={label(date, { weekday: 'long', day: 'numeric', month: 'long' })}>{Number(date.slice(8))}</button>
          {scheduled > 1 && <span className="cms-cal__clash" title={`${scheduled} articles go live this day`}><AlertTriangle size={13} /> {scheduled}</span>}
          {mayEdit && !past && <button type="button" className="cms-cal__add" onClick={() => plan(date)} aria-label={`Plan an article for ${label(date, { day: 'numeric', month: 'long' })}`}><Plus size={14} /></button>}
        </div>
        <div className="cms-cal__items">{items.map((it) => <Chip key={`${it.id}-${it.kind}`} it={it} compact={!tall} />)}</div>
      </div>
    );
  };

  const days = [];
  for (let d = from; d <= to; d = addDays(d, 1)) days.push(d);

  return (
    <>
      <Link to="/admin/blog" className="adm-back"><ArrowLeft size={16} /> All articles</Link>
      <PageHead title="Content calendar" sub="Publishing dates and planned drafts, in India time (IST). Drag to move; + plans a new topic." />
      <div className="cms-cal__bar">
        <div className="adm-seg" role="radiogroup" aria-label="View">
          {['month', 'week', 'day'].map((v) => <button key={v} type="button" className={view === v ? 'is-on' : ''} aria-pressed={view === v} onClick={() => set({ view: v })}>{v[0].toUpperCase() + v.slice(1)}</button>)}
        </div>
        <div className="cms-cal__nav">
          <button type="button" className="adm-icon" onClick={() => step(-1)} aria-label="Earlier"><ChevronLeft size={18} /></button>
          <button type="button" className="adm-btn is-ghost is-sm" onClick={() => set({ d: '' })}>Today</button>
          <button type="button" className="adm-icon" onClick={() => step(1)} aria-label="Later"><ChevronRight size={18} /></button>
          <h2 className="adm-h3 cms-cal__title">{title}</h2>
        </div>
        <select value={category} onChange={(e) => set({ category: e.target.value })} aria-label="Category">
          <option value="">All categories</option>
          {(cats.data?.categories || []).map((c) => <option key={c.slug} value={c.slug}>{c.name}</option>)}
        </select>
        <div className="cms-cal__legend">{Object.entries(KIND).map(([k, [l, tone]]) => <span key={k} className={`cms-cal__item ${tone}`}>{l}</span>)}</div>
      </div>
      {error && <p className="adm-error" role="alert">{error}</p>}
      {notice && <p className="adm-notice" role="status">{notice}</p>}

      {!data ? <p className="adm-muted">Loading…</p> : view === 'day' ? (
        <section className="adm-card">
          {(byDay.get(anchor) || []).length === 0 ? (
            <div className="adm-empty adm-pad"><CalendarDays size={28} /><p><strong>Nothing on this day</strong></p>
              {mayEdit && anchor >= today && <button type="button" className="adm-btn is-ghost" onClick={() => plan(anchor)}><Plus size={16} /> Plan an article</button>}</div>
          ) : (
            <ul className="cms-cal__list">
              {(byDay.get(anchor) || []).map((it) => (
                <li key={it.id}>
                  <span className={`adm-badge ${KIND[it.kind][1]}`}>{KIND[it.kind][0]}</span>
                  <strong>{it.time ? `${time12(it.time)} IST` : 'Any time'}</strong>
                  <Link to={`/admin/blog/${it.id}`}>{it.title}</Link>
                  {it.category && <small className="adm-muted">{it.category.name}</small>}
                </li>
              ))}
            </ul>
          )}
        </section>
      ) : (
        <div className={`cms-cal cms-cal--${view}`} role="grid" aria-label={title}>
          {DOW.map((d) => <div key={d} className="cms-cal__dow" role="columnheader">{d}</div>)}
          {days.map((d) => <Day key={d} date={d} inMonth={view !== 'month' || d.slice(0, 7) === anchor.slice(0, 7)} tall={view === 'week'} />)}
        </div>
      )}
      <p className="adm-field-note">Published articles stay where they are. To move one, unpublish it first. Times are India time (IST).</p>
      {!mayEdit && <p className="adm-muted">You can look at the calendar; changing it needs the content role.</p>}
    </>
  );
}

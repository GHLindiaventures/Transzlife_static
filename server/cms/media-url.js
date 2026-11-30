// Addresses of media-library photos and their responsive sizes. Plain JavaScript (no Node-only code): used by the
// article renderer on the server and by the public pages in the browser.
//
// Every library photo is stored as  …/cms/<id>/w<width>.<webp|avif>  at up to three widths: 480, 960 and the
// full width (at most 1600). The largest width is in the file name, so the sizes can be worked out from the
// address alone: no database lookup is needed to build a srcset.

export const MEDIA_WIDTHS = [480, 960, 1600];
const PATTERN = /^(.*\/cms\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/)w(\d{2,4})\.(webp|avif)$/i;

/** The widths stored for a photo whose largest width is `full`. */
export const widthsFor = (full) => [...MEDIA_WIDTHS.filter((w) => w < full && w !== 1600), full];

/**
 * For a library photo address: { webp, avif, sizes, width } with srcset strings; null for any other address.
 * sizes defaults to the article column (full width on phones, about 720px on large screens).
 */
export function mediaSources(url, { sizes = '(max-width: 760px) 100vw, 720px' } = {}) {
  const m = PATTERN.exec(String(url || ''));
  if (!m) return null;
  const [, base, w] = m;
  const widths = widthsFor(Number(w));
  const set = (ext) => widths.map((x) => `${base}w${x}.${ext} ${x}w`).join(', ');
  return { webp: set('webp'), avif: set('avif'), sizes, width: Number(w), small: `${base}w${widths[0]}.webp` };
}

/** The media id inside a library photo address (to find where a photo is used), or null. */
export function mediaIdOf(url) {
  const m = /\/cms\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\/w\d+\.(webp|avif)$/i.exec(String(url || ''));
  return m ? m[1].toLowerCase() : null;
}

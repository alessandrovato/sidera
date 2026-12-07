// Sidera's content rules, shared by the website and the tests.
// The database enforces the same rules (supabase/schema.sql); keep both in step.

export const POST_MAX = 500;
export const MAX_FIGURES = 4;

const TLDS = 'com|org|net|io|edu|gov|co|me|ly|info|xyz|app|dev|ai|us|uk|it|de|fr|es|eu|ca|au|tv|gg|link|site|online|news|page|to|gl|biz|science';
const LINK_PATTERNS = [
  /(https?|ftp):\/\//i,
  /\bwww\./i,
  new RegExp(`[a-z0-9-]+\\.(${TLDS})(\\/|\\b)`, 'i'),
];

const DOI_IN_TEXT = /\b10\.\d{4,9}\/[^\s"<>]+/g;
const DOI_LINK = /https?:\/\/(?:dx\.)?doi\.org\/(10\.\d{4,9}\/[^\s"<>]+)/gi;

/** True when the text contains no web links. */
export function hasNoLinks(text) {
  return !LINK_PATTERNS.some((re) => re.test(String(text ?? '')));
}

/** Rewrites https://doi.org/10.x/y links to bare DOIs, which Sidera allows. */
export function bareDois(text) {
  return String(text ?? '').replace(DOI_LINK, '$1');
}

/** Returns a message explaining what's wrong with a post body, or '' if it's fine. */
export function postProblem(text) {
  const t = String(text ?? '').trim();
  if (!t) return 'Write something first.';
  if ([...t].length > POST_MAX) return `Posts can be up to ${POST_MAX} characters.`;
  if (!hasNoLinks(t)) return 'Links aren’t allowed on Sidera. To cite a paper, write its DOI (10.xxxx/…) or use “Add a paper”.';
  return '';
}

/** "10.x/y", "doi:10.x/y" or "https://doi.org/10.x/y" -> lowercase DOI, or '' if not a DOI. */
export function normalizeDoi(input) {
  let s = String(input ?? '').trim();
  try { s = decodeURIComponent(s); } catch { /* keep as typed */ }
  s = s.replace(/^https?:\/\/(dx\.)?doi\.org\//i, '').replace(/^doi:\s*/i, '').replace(/[.,;)\]]+$/, '');
  return /^10\.\d{4,9}\/\S+$/.test(s) && s.length <= 200 ? s.toLowerCase() : '';
}

/**
 * Splits text into plain parts and DOI parts, so the page can turn only
 * DOIs into links. Returns [{text}, {doi, text}, ...].
 */
export function splitDois(text) {
  const s = String(text ?? '');
  const out = [];
  let last = 0;
  for (const m of s.matchAll(DOI_IN_TEXT)) {
    let doi = m[0];
    const trimmed = doi.replace(/[.,;:)\]]+$/, '');
    doi = trimmed;
    if (m.index > last) out.push({ text: s.slice(last, m.index) });
    out.push({ doi, text: doi });
    last = m.index + doi.length;
  }
  if (last < s.length) out.push({ text: s.slice(last) });
  return out;
}

/** The figure fields Sidera stores, taken from a figure-service answer. */
export function figureForStorage(f) {
  return {
    id: String(f.id ?? '').slice(0, 40),
    label: String(f.label ?? '').slice(0, 40),
    title: String(f.title ?? '').slice(0, 400),
    caption: String(f.caption ?? '').slice(0, 1200),
    source_image: String(f.source_image ?? ''),
    credit: String(f.credit ?? '').slice(0, 200),
  };
}

/** True when a figure's image is one the database accepts (Europe PMC). */
export function figureImageOk(src) {
  return /^https:\/\/europepmc\.org\/articles\/PMC[0-9]+\/bin\/[A-Za-z0-9._-]+\.(jpe?g|png|gif)$/.test(String(src ?? ''));
}

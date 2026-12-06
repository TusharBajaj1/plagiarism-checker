// Checks whether the entries of a reference list correspond to real publications.
// Sources: Crossref (bibliographic search + DOI lookup), the DOI handle service, OpenAlex (fallback for preprints).
// A reference that is not found is NOT proof it is invented: books, reports, web pages, theses and
// non-English work are often missing from these databases. The report says so.

const UA = { 'User-Agent': 'VerifYour/1.0' };
const norm = (s) => String(s ?? '').toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/<[^>]+>/g, ' ').match(/[a-z0-9]+/g) ?? [];

// share of the title's words that also appear in the reference string (order-insensitive, tolerant of subtitles)
export function titleScore(ref, title) {
  const t = norm(title), r = new Set(norm(ref));
  if (!t.length) return 0;
  if (t.length < 3) return norm(ref).join(' ').includes(t.join(' ')) ? 1 : 0;   // very short titles must appear as a phrase
  return t.filter((w) => r.has(w)).length / t.length;
}
const yearsIn = (ref) => [...String(ref).matchAll(/\b(19[5-9]\d|20[0-4]\d)\b/g)].map((m) => Number(m[1]));
const familyOk = (ref, family) => { const w = norm(family), r = new Set(norm(ref)); return !w.length || w.every((x) => r.has(x)); };

// cand: { title, year, family, doi }  ->  { verdict: 'verified' | 'check' | 'none', why }
export function judge(ref, cand) {
  if (!cand?.title) return { verdict: 'none' };
  const ts = titleScore(ref, cand.title);
  if (ts < 0.85) return { verdict: 'none', ts };
  const ys = yearsIn(ref);
  const yearBad = ys.length && cand.year && !ys.some((y) => Math.abs(y - cand.year) <= 1);
  const authorBad = cand.family && !familyOk(ref, cand.family);
  if (yearBad || authorBad) return { verdict: 'check', ts, why: yearBad ? `the year differs (the database says ${cand.year})` : `the first author differs (the database says ${cand.family})` };
  return { verdict: 'verified', ts };
}

export const doiOf = (ref) => { const m = String(ref).match(/\b(10\.\d{4,9}\/[^\s"<>]+)/i); return m ? m[1].replace(/[.,;)\]]+$/, '') : null; };

async function getJson(url, ms = 9000) {
  for (let a = 0; a < 2; a++) {
    try {
      const r = await fetch(url, { headers: UA, signal: AbortSignal.timeout(ms) });
      if (r.status === 429) { await new Promise((z) => setTimeout(z, 1200)); continue; }
      if (r.status === 404) return { notFound: true };
      if (!r.ok) return null;
      return await r.json();
    } catch { /* retry once */ }
  }
  return null;
}

const crossrefCand = (w) => ({ title: [].concat(w.title ?? [])[0], year: w.issued?.['date-parts']?.[0]?.[0], family: w.author?.[0]?.family, doi: w.DOI, url: w.DOI ? 'https://doi.org/' + w.DOI : undefined, via: 'Crossref' });
const openalexCand = (w) => ({ title: w.title, year: w.publication_year, family: (w.authorships?.[0]?.author?.display_name ?? '').split(' ').slice(-1)[0], doi: w.doi, url: w.doi ?? w.id, via: 'OpenAlex' });

// -> { verdict: 'verified' | 'check' | 'notfound' | 'skipped', why?, match? }
export async function checkRef(ref) {
  if (ref.length < 25) return { verdict: 'skipped', why: 'too short to check' };
  const doi = doiOf(ref);
  if (doi) {
    const j = await getJson(`https://api.crossref.org/works/${encodeURIComponent(doi)}`);
    if (j?.message) {
      const c = crossrefCand(j.message), t = titleScore(ref, c.title ?? '');
      if (c.title && t < 0.5 && norm(ref).length > 12) return { verdict: 'check', why: `the DOI exists but points to a different paper ("${c.title}")`, match: c };
      return { verdict: 'verified', match: c };
    }
    if (j?.notFound) {
      // Crossref does not hold every DOI (DataCite, etc.): ask the DOI registry itself
      const h = await getJson(`https://doi.org/api/handle/${encodeURIComponent(doi)}`);
      if (h?.responseCode === 1) return { verdict: 'verified', match: { doi, url: 'https://doi.org/' + doi, via: 'DOI registry' }, why: 'the DOI exists (title not compared)' };
      if (h?.notFound || h?.responseCode === 100) return { verdict: 'notfound', why: 'the DOI given does not exist' };
    }
  }
  const q = ref.replace(/\s+/g, ' ').slice(0, 300);
  const cr = await getJson(`https://api.crossref.org/works?query.bibliographic=${encodeURIComponent(q)}&rows=5&select=DOI,title,issued,author`);
  let best = null;
  for (const w of cr?.message?.items ?? []) {
    const c = crossrefCand(w), j = judge(ref, c);
    if (j.verdict === 'verified') return { verdict: 'verified', match: c };
    if (j.verdict === 'check' && !best) best = { verdict: 'check', why: j.why, match: c };
  }
  const oa = await getJson(`https://api.openalex.org/works?search=${encodeURIComponent(q.slice(0, 250))}&per-page=5&select=id,title,publication_year,doi,authorships`);
  for (const w of oa?.results ?? []) {
    const c = openalexCand(w), j = judge(ref, c);
    if (j.verdict === 'verified') return { verdict: 'verified', match: c };
    if (j.verdict === 'check' && !best) best = { verdict: 'check', why: j.why, match: c };
  }
  if (best) return best;
  if (!cr && !oa) return { verdict: 'skipped', why: 'the databases could not be reached' };
  return { verdict: 'notfound', why: 'no matching title found in Crossref or OpenAlex' };
}

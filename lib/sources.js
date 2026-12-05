// One adapter per scholarly index. Each returns [{title, url, year, text}] where `text` is the
// abstract/description (or full text where the API provides it).
const UA = 'PlagCheck/1.0 (research plagiarism checker)';
const STOP = new Set('about above after again against also among because been before being between both could does doing during each from further have having here into itself just more most other over same should since some such than that their them then there these they this those through under until very were what when where which while will with would your'.split(' '));

const decode = (s) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#0?39;/g, "'").replace(/&amp;/g, '&');
const strip = (s = '') => decode(String(s).replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();
const cap = (s) => (s ?? '').slice(0, 30000);

async function get(url, { headers = {}, text = false } = {}) {
  const r = await fetch(url, { headers: { 'User-Agent': UA, Accept: 'application/json', ...headers }, signal: AbortSignal.timeout(9000) });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return text ? r.text() : r.json();
}

// Query helpers -------------------------------------------------------------
export function buildQueries(chunk) {
  const sents = chunk.split(/(?<=[.!?])\s+/).map((s) => s.trim()).filter((s) => s.split(/\s+/).length >= 6);
  const pool = sents.length ? sents : [chunk];
  let s = pool.reduce((a, b) => (Math.min(b.split(/\s+/).length, 40) > Math.min(a.split(/\s+/).length, 40) ? b : a));
  const sentence = s.split(/\s+/).slice(0, 30).join(' ').replace(/["“”]/g, '');
  const words = [...new Set(sentence.toLowerCase().match(/[\p{L}][\p{L}-]{3,}/gu) ?? [])].filter((w) => !STOP.has(w));
  const keywords = words.sort((a, b) => b.length - a.length).slice(0, 6);
  return { sentence, keywords };
}
const enc = encodeURIComponent;

// Adapters -------------------------------------------------------------------
export const SOURCES = [
  { id: 'openalex', name: 'OpenAlex', async search({ sentence }) {
      const j = await get(`https://api.openalex.org/works?search=${enc(sentence)}&per-page=6&select=id,doi,display_name,publication_year,abstract_inverted_index`);
      return j.results.map((w) => {
        const inv = w.abstract_inverted_index ?? {};
        const pos = {}; for (const [word, idx] of Object.entries(inv)) for (const i of idx) pos[i] = word;
        return { title: w.display_name, url: w.doi ?? w.id, year: w.publication_year, text: Object.keys(pos).sort((a, b) => a - b).map((i) => pos[i]).join(' ') };
      });
  } },
  { id: 'crossref', name: 'Crossref', async search({ sentence }) {
      const j = await get(`https://api.crossref.org/works?query=${enc(sentence)}&rows=6&select=DOI,title,abstract,issued,URL`);
      return j.message.items.filter((w) => w.abstract).map((w) => ({ title: (w.title ?? [''])[0], url: w.URL, year: w.issued?.['date-parts']?.[0]?.[0], text: strip(w.abstract) }));
  } },
  { id: 'arxiv', name: 'arXiv', async search({ keywords }) {
      if (!keywords.length) return [];
      const q = keywords.slice(0, 5).map((k) => `all:${k}`).join('+AND+');
      const x = await get(`https://export.arxiv.org/api/query?search_query=${q}&max_results=6`, { text: true });
      return [...x.matchAll(/<entry>([\s\S]*?)<\/entry>/g)].map(([, e]) => {
        const f = (t) => strip((e.match(new RegExp(`<${t}[^>]*>([\\s\\S]*?)</${t}>`)) ?? [])[1] ?? '');
        return { title: f('title'), url: f('id'), year: Number(f('published').slice(0, 4)) || undefined, text: f('summary') };
      });
  } },
  { id: 'europepmc', name: 'Europe PMC', async search({ keywords }) {
      if (!keywords.length) return [];
      const j = await get(`https://www.ebi.ac.uk/europepmc/webservices/rest/search?query=${enc(keywords.slice(0, 5).join(' '))}&format=json&pageSize=6&resultType=core`);
      return (j.resultList?.result ?? []).filter((r) => r.abstractText).map((r) => ({ title: strip(r.title), url: `https://europepmc.org/article/${r.source}/${r.id}`, year: Number(r.pubYear) || undefined, text: strip(r.abstractText) }));
  } },
  { id: 'doaj', name: 'DOAJ', async search({ keywords }) {
      if (!keywords.length) return [];
      const j = await get(`https://doaj.org/api/search/articles/${enc(keywords.slice(0, 5).join(' '))}?pageSize=6`);
      return (j.results ?? []).filter((r) => r.bibjson?.abstract).map((r) => ({ title: r.bibjson.title, url: r.bibjson.link?.[0]?.url ?? `https://doaj.org/article/${r.id}`, year: Number(r.bibjson.year) || undefined, text: strip(r.bibjson.abstract) }));
  } },
  { id: 'hal', name: 'HAL', async search({ keywords }) {
      if (!keywords.length) return [];
      const j = await get(`https://api.archives-ouvertes.fr/search/?q=${enc(keywords.slice(0, 5).join(' '))}&wt=json&rows=6&fl=title_s,abstract_s,uri_s,producedDateY_i`);
      return (j.response?.docs ?? []).filter((d) => d.abstract_s).map((d) => ({ title: d.title_s?.[0], url: d.uri_s, year: d.producedDateY_i, text: strip(d.abstract_s.join(' ')) }));
  } },
  { id: 'inspire', name: 'INSPIRE-HEP', async search({ keywords }) {
      if (!keywords.length) return [];
      const j = await get(`https://inspirehep.net/api/literature?q=${enc(keywords.slice(0, 5).join(' '))}&size=6&fields=titles,abstracts,control_number,earliest_date`);
      return (j.hits?.hits ?? []).filter((h) => h.metadata.abstracts).map((h) => ({ title: h.metadata.titles?.[0]?.title, url: `https://inspirehep.net/literature/${h.metadata.control_number}`, year: Number((h.metadata.earliest_date ?? '').slice(0, 4)) || undefined, text: strip(h.metadata.abstracts.map((a) => a.value).join(' ')) }));
  } },
  { id: 'zenodo', name: 'Zenodo', async search({ keywords }) {
      if (!keywords.length) return [];
      const j = await get(`https://zenodo.org/api/records?q=${enc(keywords.slice(0, 5).join(' '))}&size=6&type=publication`);
      return (j.hits?.hits ?? []).filter((h) => h.metadata?.description).map((h) => ({ title: h.metadata.title, url: h.links?.self_html, year: Number((h.metadata.publication_date ?? '').slice(0, 4)) || undefined, text: strip(h.metadata.description) }));
  } },
  // Optional: need free API keys (set as environment variables)
  { id: 'core', name: 'CORE (full text)', enabled: () => !!process.env.CORE_API_KEY, async search({ sentence }) {
      const j = await get(`https://api.core.ac.uk/v3/search/works/?q=${enc(sentence)}&limit=6`, { headers: { Authorization: `Bearer ${process.env.CORE_API_KEY}` } });
      return (j.results ?? []).map((r) => ({ title: r.title, url: r.downloadUrl ?? (r.doi ? `https://doi.org/${r.doi}` : undefined), year: r.yearPublished, text: r.fullText || r.abstract || '' }));
  } },
  { id: 's2', name: 'Semantic Scholar', enabled: () => !!process.env.S2_API_KEY, async search({ sentence }) {
      const j = await get(`https://api.semanticscholar.org/graph/v1/paper/search?query=${enc(sentence)}&limit=6&fields=title,abstract,year,url`, { headers: { 'x-api-key': process.env.S2_API_KEY } });
      return (j.data ?? []).filter((p) => p.abstract).map((p) => ({ title: p.title, url: p.url, year: p.year, text: p.abstract }));
  } },
];

export const activeSources = () => SOURCES.filter((s) => !s.enabled || s.enabled());

// Run every source in parallel; never throws. Returns { candidates, status }.
export async function searchAll(chunk) {
  const q = buildQueries(chunk);
  const status = [], candidates = [];
  await Promise.all(activeSources().map(async (s) => {
    const t0 = Date.now();
    try {
      const rows = (await s.search(q)).filter((r) => r.text && r.text.split(/\s+/).length >= 15);
      rows.forEach((r) => candidates.push({ ...r, text: cap(r.text), source: s.name }));
      status.push({ id: s.id, name: s.name, ok: true, found: rows.length, ms: Date.now() - t0 });
    } catch (e) {
      status.push({ id: s.id, name: s.name, ok: false, found: 0, ms: Date.now() - t0, error: String(e.message ?? e) });
    }
  }));
  return { candidates, status, query: q.sentence };
}

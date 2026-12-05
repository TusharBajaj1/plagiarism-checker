// One adapter per scholarly index. search(q, per) returns
//   [{ title, url, year, text, full?, ft? }]
// text = abstract (or full text when `full` is true); ft = { url } of an open-access PDF/XML that
// can be downloaded later for a full-text comparison.
const UA = 'PlagCheck/1.0 (research plagiarism checker)';
const STOP = new Set('about above after again against also among because been before being between both could does doing during each from further have having here into itself just more most other over same should since some such than that their them then there these they this those through under until very were what when where which while will with would your'.split(' '));

const decode = (s) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#0?39;/g, "'").replace(/&amp;/g, '&');
const strip = (s = '') => decode(String(s).replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();
const enc = encodeURIComponent;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const first = (x) => (Array.isArray(x) ? x[0] : x);

async function get(url, { headers = {}, text = false } = {}, retry = true) {
  const r = await fetch(url, { headers: { 'User-Agent': UA, Accept: 'application/json', ...headers }, signal: AbortSignal.timeout(9000) });
  if (r.status === 429 && retry) { await sleep(1500); return get(url, { headers, text }, false); }
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return text ? r.text() : r.json();
}

// ---------- query building ----------
// n queries per chunk, built from its n longest sentences.
export function buildQueries(chunk, n = 1) {
  const sents = chunk.split(/(?<=[.!?])\s+/).map((s) => s.trim()).filter((s) => s.split(/\s+/).length >= 6);
  const pool = (sents.length ? sents : [chunk]).map((s) => ({ s, w: Math.min(s.split(/\s+/).length, 40) }));
  pool.sort((a, b) => b.w - a.w);
  return pool.slice(0, n).map(({ s }) => {
    const sentence = s.split(/\s+/).slice(0, 30).join(' ').replace(/["“”]/g, '');
    const words = [...new Set(sentence.toLowerCase().match(/[\p{L}][\p{L}-]{3,}/gu) ?? [])].filter((w) => !STOP.has(w));
    // short quoted windows for full-text phrase search (a copied passage contains these verbatim)
    const w = sentence.split(/\s+/), clean = (a) => a.join(' ').replace(/[^\p{L}\p{N}' -]+/gu, ' ').replace(/\s+/g, ' ').trim();
    const wins = w.length >= 18 ? [w.slice(0, 10), w.slice(-10)] : [w.slice(0, 10)];
    const phrases = wins.map(clean).filter((p) => p.split(' ').length >= 7 && (p.match(/\p{L}/gu) ?? []).length / p.length > 0.75);
    return { sentence, phrases, keywords: words.sort((a, b) => b.length - a.length).slice(0, 6) };
  });
}
const kw = (q, n = 5) => q.keywords.slice(0, n).join(' ');

// ---------- adapters ----------
// Verified against the live API: fields are camelCase (the published OpenAPI schema says snake_case, which is outdated;
// both are accepted). Without a valid key, `fullText` is the placeholder "Not available for public API users."
export function parseCore(j) {
  return (j.results ?? []).map((r) => {
    const fullText = r.fullText ?? r.full_text ?? '';
    const real = fullText.length > 3000;
    const dl = r.downloadUrl ?? r.download_url;
    return {
      title: r.title, url: r.id ? `https://core.ac.uk/works/${r.id}` : dl, year: r.yearPublished ?? r.year_published,
      text: real ? fullText : (r.abstract ?? ''), full: real, ft: !real && dl ? { url: dl } : undefined,
    };
  });
}

export const SOURCES = [
  { id: 'openalex', name: 'OpenAlex', kind: 'abstract', async search(q, per) {
      const j = await get(`https://api.openalex.org/works?search=${enc(q.sentence)}&per-page=${per}&select=id,doi,display_name,publication_year,abstract_inverted_index,best_oa_location,ids`);
      return j.results.map((w) => {
        const pos = {};
        for (const [word, idx] of Object.entries(w.abstract_inverted_index ?? {})) for (const i of idx) pos[i] = word;
        const pdf = w.best_oa_location?.pdf_url;
        const pmc = (w.ids?.pmcid ?? '').match(/PMC\d+/)?.[0];
        const ft = pdf ? { url: pdf } : pmc ? { url: `https://www.ebi.ac.uk/europepmc/webservices/rest/${pmc}/fullTextXML` } : undefined;
        return { title: w.display_name, url: w.doi ?? w.id, year: w.publication_year, text: Object.keys(pos).sort((a, b) => a - b).map((i) => pos[i]).join(' '), ft };
      });
  } },
  { id: 'crossref', name: 'Crossref', kind: 'abstract', async search(q, per) {
      const j = await get(`https://api.crossref.org/works?query=${enc(q.sentence)}&rows=${per}&select=DOI,title,abstract,issued,URL`);
      return j.message.items.filter((w) => w.abstract).map((w) => ({ title: (w.title ?? [''])[0], url: w.URL, year: w.issued?.['date-parts']?.[0]?.[0], text: strip(w.abstract) }));
  } },
  { id: 'arxiv', name: 'arXiv', kind: 'abstract + PDF', async search(q, per) {
      if (!q.keywords.length) return [];
      const query = q.keywords.slice(0, 5).map((k) => `all:${k}`).join('+AND+');
      const x = await get(`https://export.arxiv.org/api/query?search_query=${query}&max_results=${per}`, { text: true });
      return [...x.matchAll(/<entry>([\s\S]*?)<\/entry>/g)].map(([, e]) => {
        const f = (t) => strip((e.match(new RegExp(`<${t}[^>]*>([\\s\\S]*?)</${t}>`)) ?? [])[1] ?? '');
        const id = f('id');
        const aid = id.match(/abs\/(.+?)(?:v\d+)?$/)?.[1];
        return { title: f('title'), url: id, year: Number(f('published').slice(0, 4)) || undefined, text: f('summary'), ft: aid ? { url: `https://arxiv.org/pdf/${aid}` } : undefined };
      });
  } },
  { id: 'europepmc', name: 'Europe PMC', kind: 'abstract + open-access full text', async search(q, per) {
      if (!q.keywords.length) return [];
      const j = await get(`https://www.ebi.ac.uk/europepmc/webservices/rest/search?query=${enc(kw(q))}&format=json&pageSize=${per}&resultType=core`);
      return (j.resultList?.result ?? []).filter((r) => r.abstractText).map((r) => ({
        title: strip(r.title), url: `https://europepmc.org/article/${r.source}/${r.id}`, year: Number(r.pubYear) || undefined, text: strip(r.abstractText),
        ft: r.pmcid && r.isOpenAccess === 'Y' ? { url: `https://www.ebi.ac.uk/europepmc/webservices/rest/${r.pmcid}/fullTextXML` } : undefined,
      }));
  } },
  { id: 'plos', name: 'PLOS', kind: 'full text', async search(q, per) {
      if (!q.keywords.length) return [];
      const query = `everything:(${q.keywords.slice(0, 5).join(' AND ')})`;
      const j = await get(`https://api.plos.org/search?q=${enc(query)}&fl=id,title,abstract,body,publication_date&rows=${Math.min(per, 8)}&wt=json`);
      return (j.response?.docs ?? []).map((d) => {
        const body = strip([].concat(d.body ?? []).join(' '));
        return { title: strip(d.title), url: `https://doi.org/${d.id}`, year: Number((d.publication_date ?? '').slice(0, 4)) || undefined, text: body || strip([].concat(d.abstract ?? []).join(' ')), full: body.length > 3000 };
      });
  } },
  { id: 'openaire', name: 'OpenAIRE', kind: 'abstract', async search(q, per) {
      if (!q.keywords.length) return [];
      const j = await get(`https://api.openaire.eu/search/publications?keywords=${enc(kw(q))}&format=json&size=${per}`);
      return (j.response?.results?.result ?? []).map((r) => {
        const o = r.metadata?.['oaf:entity']?.['oaf:result'];
        if (!o) return null;
        const titles = [].concat(o.title ?? []);
        const title = (titles.find((t) => t?.['@classid'] === 'main title') ?? titles[0])?.$;
        const doi = [].concat(o.pid ?? []).find((p) => p?.['@classid'] === 'doi')?.$;
        const text = strip(first(o.description)?.$ ?? '');
        return title && text ? { title: strip(title), url: doi ? `https://doi.org/${doi}` : undefined, year: Number((o.dateofacceptance?.$ ?? '').slice(0, 4)) || undefined, text } : null;
      }).filter(Boolean);
  } },
  { id: 'doaj', name: 'DOAJ', kind: 'abstract', async search(q, per) {
      if (!q.keywords.length) return [];
      const j = await get(`https://doaj.org/api/search/articles/${enc(kw(q))}?pageSize=${per}`);
      return (j.results ?? []).filter((r) => r.bibjson?.abstract).map((r) => ({ title: r.bibjson.title, url: r.bibjson.link?.[0]?.url ?? `https://doaj.org/article/${r.id}`, year: Number(r.bibjson.year) || undefined, text: strip(r.bibjson.abstract) }));
  } },
  { id: 'hal', name: 'HAL', kind: 'abstract + PDF', async search(q, per) {
      if (!q.keywords.length) return [];
      const j = await get(`https://api.archives-ouvertes.fr/search/?q=${enc(kw(q))}&wt=json&rows=${per}&fl=title_s,abstract_s,uri_s,producedDateY_i,fileMain_s`);
      return (j.response?.docs ?? []).filter((d) => d.abstract_s).map((d) => ({ title: d.title_s?.[0], url: d.uri_s, year: d.producedDateY_i, text: strip(d.abstract_s.join(' ')), ft: d.fileMain_s ? { url: d.fileMain_s } : undefined }));
  } },
  { id: 'inspire', name: 'INSPIRE-HEP', kind: 'abstract', async search(q, per) {
      if (!q.keywords.length) return [];
      const j = await get(`https://inspirehep.net/api/literature?q=${enc(kw(q))}&size=${per}&fields=titles,abstracts,control_number,earliest_date`);
      return (j.hits?.hits ?? []).filter((h) => h.metadata.abstracts).map((h) => ({ title: h.metadata.titles?.[0]?.title, url: `https://inspirehep.net/literature/${h.metadata.control_number}`, year: Number((h.metadata.earliest_date ?? '').slice(0, 4)) || undefined, text: strip(h.metadata.abstracts.map((a) => a.value).join(' ')) }));
  } },
  { id: 'zenodo', name: 'Zenodo', kind: 'abstract + PDF', async search(q, per) {
      if (!q.keywords.length) return [];
      const j = await get(`https://zenodo.org/api/records?q=${enc(kw(q))}&size=${Math.min(per, 25)}&type=publication`);
      return (j.hits?.hits ?? []).filter((h) => h.metadata?.description).map((h) => {
        const pdf = (h.files ?? []).find((f) => /\.pdf$/i.test(f.key))?.links?.self;
        return { title: h.metadata.title, url: h.links?.self_html, year: Number((h.metadata.publication_date ?? '').slice(0, 4)) || undefined, text: strip(h.metadata.description), ft: pdf ? { url: pdf } : undefined };
      });
  } },
  // ---- full-text PHRASE probes: a quoted phrase finds papers whose BODY contains it (verified live). ----
  // Rare phrases (few hits) are strong evidence, so they get a rank boost and are downloaded first.
  { id: 'openalex-ft', name: 'OpenAlex full-text phrase', kind: 'full-text phrase search', async search(q, per) {
      const rows = (await Promise.all((q.phrases ?? []).map(async (p) => {
        const j = await get(`https://api.openalex.org/works?search=${enc('"' + p + '"')}&per-page=${Math.min(per, 10)}&select=id,doi,display_name,publication_year,abstract_inverted_index,best_oa_location,ids`);
        const n = j.meta?.count ?? 99;
        return j.results.map((w) => {
          const pos = {};
          for (const [word, idx] of Object.entries(w.abstract_inverted_index ?? {})) for (const i of idx) pos[i] = word;
          const pdf = w.best_oa_location?.pdf_url, pmc = (w.ids?.pmcid ?? '').match(/PMC\d+/)?.[0];
          return { title: w.display_name, url: w.doi ?? w.id, year: w.publication_year, text: Object.keys(pos).sort((a, b) => a - b).map((i) => pos[i]).join(' '),
            ft: pdf ? { url: pdf } : pmc ? { url: `https://www.ebi.ac.uk/europepmc/webservices/rest/${pmc}/fullTextXML` } : undefined, boost: n <= 3 ? 6 : n <= 10 ? 3 : n <= 50 ? 1 : 0.3 };
        });
      }))).flat();
      return rows;
  } },
  { id: 'plos-ft', name: 'PLOS full-text phrase', kind: 'full-text phrase search', async search(q) {
      const rows = (await Promise.all((q.phrases ?? []).map(async (p) => {
        const j = await get(`https://api.plos.org/search?q=${enc('body:"' + p + '"')}&fl=id,title,body,publication_date&rows=3&wt=json`);
        return (j.response?.docs ?? []).map((d) => ({ title: strip(d.title), url: `https://doi.org/${d.id}`, year: Number((d.publication_date ?? '').slice(0, 4)) || undefined, text: strip([].concat(d.body ?? []).join(' ')), full: true }));
      }))).flat();
      return rows;
  } },
  { id: 'europepmc-ft', name: 'Europe PMC full-text phrase', kind: 'full-text phrase search', async search(q, per) {
      const rows = (await Promise.all((q.phrases ?? []).slice(0, 1).map(async (p) => {
        const j = await get(`https://www.ebi.ac.uk/europepmc/webservices/rest/search?query=${enc('"' + p + '"')}&format=json&pageSize=${Math.min(per, 10)}&resultType=core`);
        const n = j.hitCount ?? 99;
        return (j.resultList?.result ?? []).map((r) => ({ title: strip(r.title), url: `https://europepmc.org/article/${r.source}/${r.id}`, year: Number(r.pubYear) || undefined, text: strip(r.abstractText ?? ''),
          ft: r.pmcid && r.isOpenAccess === 'Y' ? { url: `https://www.ebi.ac.uk/europepmc/webservices/rest/${r.pmcid}/fullTextXML` } : undefined, boost: n <= 3 ? 6 : n <= 10 ? 3 : n <= 50 ? 1 : 0.3 }));
      }))).flat();
      return rows;
  } },
  // Optional: need free API keys (environment variables)
  { id: 'core', name: 'CORE', kind: 'full text', needsKey: 'CORE_API_KEY', enabled: () => !!process.env.CORE_API_KEY,
    maxQueries: 1, // CORE's free tiers allow 1,000-5,000 tokens/day and 10-25/min, so spend them carefully
    // Verified live: CORE searches metadata (a quoted phrase from a paper's BODY returns 0 hits), then returns the full
    // text of what it found. "k1 AND k2 ..." (6 keywords) finds the right paper far more reliably than the whole
    // sentence (too strict) or space-separated keywords (OR semantics, millions of hits). Fall back to 4 keywords.
    async search(q, per) {
      if (q.keywords.length < 3) return [];
      const run = async (n) => parseCore(await get(`https://api.core.ac.uk/v3/search/works/?q=${enc(q.keywords.slice(0, n).join(' AND '))}&limit=${Math.min(per, 25)}`, { headers: { Authorization: `Bearer ${process.env.CORE_API_KEY}` } }));
      let rows = await run(Math.min(6, q.keywords.length));
      if (rows.length < 3 && q.keywords.length > 4) rows = rows.concat(await run(4));
      return rows;
  } },
  { id: 's2', name: 'Semantic Scholar', kind: 'abstract', needsKey: 'S2_API_KEY', enabled: () => !!process.env.S2_API_KEY, async search(q, per) {
      const j = await get(`https://api.semanticscholar.org/graph/v1/paper/search?query=${enc(q.sentence)}&limit=${per}&fields=title,abstract,year,url,openAccessPdf`, { headers: { 'x-api-key': process.env.S2_API_KEY } });
      return (j.data ?? []).filter((p) => p.abstract).map((p) => ({ title: p.title, url: p.url, year: p.year, text: p.abstract, ft: p.openAccessPdf?.url ? { url: p.openAccessPdf.url } : undefined }));
  } },
];

export const activeSources = () => SOURCES.filter((s) => !s.enabled || s.enabled());

// ---------- running everything ----------
export const normTitle = (t = '') => String(t).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
const short = (str) => { let h = 5381; for (const c of str) h = ((h * 33) ^ c.charCodeAt(0)) >>> 0; return h.toString(36); };

// Runs every source x query in parallel under a deadline. Never throws.
// Returns { candidates, papers, seen, status }.
export async function searchAll(chunk, { queries = 1, per = 8, deadlineMs = 24000 } = {}) {
  const qs = buildQueries(chunk, queries);
  const byKey = new Map();
  const status = new Map(activeSources().map((s) => [s.id, { id: s.id, name: s.name, ok: false, found: 0, ms: 0, errors: new Set() }]));
  const add = (src, rows) => {
    rows.forEach((r, idx) => {
      const hasText = r.text && r.text.split(/\s+/).length >= 15;
      if (!hasText && !r.ft) return;
      if (!hasText) r = { ...r, text: '' };
      const key = normTitle(r.title).slice(0, 120) || r.url;
      if (!key) return;
      const prev = byKey.get(key);
      const cur = prev ?? { ...r, source: src.name, rank: 0, key: short(key) };
      if (prev) {
        if (r.full && !prev.full) { cur.text = r.text; cur.full = true; cur.source = `${prev.source} + ${src.name}`; }
        else if (!prev.full && r.text.length > prev.text.length) cur.text = r.text;
        cur.ft ??= r.ft; cur.url ??= r.url;
      }
      cur.rank += 1 / (idx + 1) + (r.boost ?? 0);
      byKey.set(key, cur);
    });
  };
  const tasks = [];
  for (const s of activeSources()) for (const q of qs.slice(0, s.maxQueries ?? qs.length)) {
    tasks.push((async () => {
      const t0 = Date.now(), st = status.get(s.id);
      try { const rows = await s.search(q, per); add(s, rows); st.ok = true; st.found += rows.length; }
      catch (e) { st.errors.add(String(e.message ?? e)); }
      st.ms = Math.max(st.ms, Date.now() - t0);
    })());
  }
  await Promise.race([Promise.allSettled(tasks), sleep(deadlineMs)]);
  for (const st of status.values()) if (!st.ok && !st.errors.size) st.errors.add('timeout');

  const all = [...byKey.values()];
  return {
    query: qs.map((q) => q.sentence),
    candidates: all.map((c) => ({ ...c, text: c.text.slice(0, 400000) })),
    papers: all.filter((c) => c.ft && !c.full).sort((a, b) => b.rank - a.rank).slice(0, 25)
      .map((c) => ({ key: c.key, title: c.title, url: c.url, year: c.year, source: c.source, ft: c.ft.url, rank: Math.round(c.rank * 100) / 100 })),
    seen: all.map((c) => c.key),
    status: [...status.values()].map((s) => ({ ...s, errors: [...s.errors] })),
  };
}

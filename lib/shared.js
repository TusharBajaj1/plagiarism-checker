// Shared by the browser (chunking, display) and the API (matching).
// Built to public/shared.js by scripts/build.js.

export const N = 5;        // shingle size (words)
export const MIN_RUN = 8;  // a match only counts if >= this many consecutive words match

// Severity ranges, applied to the overall (average) score and to each chunk.
// Conventions vary by journal/institution; edit here to change them everywhere.
export const BANDS = [
  { id: 'low',      label: 'Low',      min: 0,  max: 10,  advice: 'No action needed.' },
  { id: 'medium',   label: 'Medium',   min: 10, max: 25,  advice: 'Some phrases match published text. Reword them, or quote and cite the source.' },
  { id: 'high',     label: 'High',     min: 25, max: 50,  advice: 'Large parts match published text. Paraphrase substantially and add a citation.' },
  { id: 'critical', label: 'Critical', min: 50, max: 101, advice: 'Most of this passage matches published text. Rewrite it in your own words and cite the source, or put it in quotation marks with a citation if it is a deliberate quote.' },
];
// How hard to search. queries = search queries per chunk; per = results requested per source;
// fulltext = how many open-access papers to download and compare in full.
export const DEPTH = {
  quick:    { label: 'Quick',    queries: 1, per: 8,  fulltext: 0,  note: 'Abstracts only, 1 search per chunk. Fastest.' },
  standard: { label: 'Standard', queries: 2, per: 15, fulltext: 12, note: '2 searches per chunk, plus full text of the 12 most relevant open-access papers.' },
  thorough: { label: 'Thorough', queries: 3, per: 25, fulltext: 30, note: '3 searches per chunk, plus full text of up to 30 papers. Slowest.' },
};

export const bandFor = (pct) => BANDS.find((b) => pct >= b.min && pct < b.max) ?? BANDS[BANDS.length - 1];

export const tokenize = (t) => t.toLowerCase().match(/[\p{L}\p{N}']+/gu) ?? [];

// ---------- cleaning (browser) ----------
export function cleanText(text, { excludeQuotes = false } = {}) {
  text = text.replace(/\r/g, '');
  // cut reference list (last "References" heading in the final half)
  const re = /^\s*(?:\d+\.?\s*)?(references|bibliography|works cited|literature cited)\s*$/gim;
  let last = null, m;
  while ((m = re.exec(text))) last = m;
  if (last && last.index > text.length * 0.5) text = text.slice(0, last.index);
  text = text.replace(/^\s*\d{1,4}\s*$/gm, '');                       // lone page numbers
  text = text.replace(/(\p{L})-\n(\p{L})/gu, '$1$2');                  // de-hyphenate line breaks
  text = text.replace(/\[\d+(?:[,–\-\s]+\d+)*\]/g, ' ');          // [1], [2, 5], [3-7]
  text = text.replace(/\((?:[^()]*?\b(?:19|20)\d\d[a-z]?)(?:;[^()]*?\d{4}[a-z]?)*\)/g, ' '); // (Smith et al., 2020)
  if (excludeQuotes) text = text.replace(/["“][^"”]{20,}["”]/g, ' ');
  return text.replace(/\n{2,}/g, '\u0000').replace(/\n/g, ' ').replace(/\u0000/g, '\n\n').replace(/[ \t]+/g, ' ').trim();
}

const splitSentences = (p) => p.split(/(?<=[.!?])\s+(?=[A-Z0-9"“(\[])/).map((s) => s.trim()).filter(Boolean);
const wc = (s) => (s.match(/\S+/g) ?? []).length;

// Split into ~target-word chunks on sentence boundaries. Short tails merge into the previous chunk.
export function chunkText(text, { target = 150, max = 220, min = 30, maxChunks = 60 } = {}) {
  const sentences = text.split(/\n{2,}/).flatMap(splitSentences);
  const chunks = [];
  let cur = [], n = 0;
  const flush = () => { if (cur.length) chunks.push(cur.join(' ')); cur = []; n = 0; };
  for (const s of sentences) {
    const w = wc(s);
    if (n >= target || (n && n + w > max)) flush();
    cur.push(s); n += w;
  }
  flush();
  if (chunks.length > 1 && wc(chunks[chunks.length - 1]) < min) {
    chunks[chunks.length - 2] += ' ' + chunks.pop();
  }
  let out = chunks.filter((c) => wc(c) >= min);
  let sampled = false;
  if (out.length > maxChunks) {
    sampled = true;
    out = Array.from({ length: maxChunks }, (_, i) => out[Math.floor((i * out.length) / maxChunks)]);
  }
  return { chunks: out.map((text, i) => ({ index: i, text, words: wc(text) })), sampled };
}

// ---------- matching (API) ----------
const shingleList = (tokens) => {
  const out = [];
  for (let i = 0; i + N <= tokens.length; i++) out.push(tokens.slice(i, i + N).join(' '));
  return out;
};

// boolean[] over `tokens`: true where covered by a run of >= MIN_RUN matched words
export function coverage(tokens, sourceShingles) {
  const mark = new Array(tokens.length).fill(false);
  shingleList(tokens).forEach((sh, i) => {
    if (sourceShingles.has(sh)) for (let j = i; j < i + N; j++) mark[j] = true;
  });
  for (let i = 0; i < mark.length;) {
    if (!mark[i]) { i++; continue; }
    let j = i; while (j < mark.length && mark[j]) j++;
    if (j - i < MIN_RUN) for (let k = i; k < j; k++) mark[k] = false;
    i = j;
  }
  return mark;
}

export const shingleSet = (text) => new Set(shingleList(tokenize(text)));

export const marksToRuns = (m) => {
  const r = [];
  for (let i = 0; i < m.length;) { if (!m[i]) { i++; continue; } let j = i; while (j < m.length && m[j]) j++; r.push([i, j]); i = j; }
  return r;
};
export const runsToMarks = (runs, n) => {
  const m = new Array(n).fill(false);
  for (const [a, b] of runs) for (let i = a; i < b; i++) m[i] = true;
  return m;
};

// Score + highlighted segments from a word-level match mask.
function finish(text, marks) {
  const n = marks.length;
  const score = n ? Math.round((marks.filter(Boolean).length / n) * 1000) / 10 : 0;
  // a gap is highlighted only if both neighbouring words are
  const items = [];
  let pos = 0, wi = 0;
  for (const m of text.matchAll(/[\p{L}\p{N}']+/gu)) {
    if (m.index > pos) items.push({ t: text.slice(pos, m.index), m: wi > 0 && marks[wi - 1] && marks[wi] });
    items.push({ t: m[0], m: marks[wi] });
    pos = m.index + m[0].length; wi++;
  }
  if (pos < text.length) items.push({ t: text.slice(pos), m: false });
  const segments = [];
  for (const it of items) {
    const last = segments[segments.length - 1];
    if (last && last.m === it.m) last.t += it.t; else segments.push({ ...it });
  }
  return { score, segments, runs: marksToRuns(marks) };
}

// Compare a chunk with documents; `docs` need either .text or a prebuilt .shingles Set.
// Starts from `runs` already matched (e.g. by an earlier pass) so passes can be combined.
export function localCompare(text, runs, docs) {
  const tokens = tokenize(text);
  const marks = runsToMarks(runs ?? [], tokens.length);
  const matches = [];
  for (const d of docs) {
    const mk = coverage(tokens, d.shingles ?? shingleSet(d.text));
    const hit = mk.filter(Boolean).length;
    if (!hit) continue;
    mk.forEach((v, i) => { if (v) marks[i] = true; });
    matches.push({ title: d.title, url: d.url, source: d.source, year: d.year, overlap: Math.round((hit / tokens.length) * 1000) / 10, fullText: !!d.fullText });
  }
  matches.sort((a, b) => b.overlap - a.overlap);
  return { ...finish(text, marks), matches: matches.slice(0, 5) };
}

// candidates: [{title,url,source,year,text}] -> { score, segments, runs, matches }
export const scoreChunk = (text, candidates) => localCompare(text, [], candidates);

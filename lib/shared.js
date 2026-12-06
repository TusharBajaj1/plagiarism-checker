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

// ---------- combining sources ----------
// A passage matched by many INDEPENDENT papers is standard phrasing (ethics statements, "p < 0.05 was considered
// significant", ...), not copying. Records that cover the same words (preprint + journal + index duplicates, or an
// abstract that is a subset of its own full text) count as ONE source.
export const COMMON_SOURCES = 3;
const count = (m) => { let c = 0; for (const v of m) if (v) c++; return c; };

// Coverage of one document on one chunk -> { ...meta, runs } or null if nothing matched.
export function docCoverage(text, d) {
  const tokens = tokenize(text);
  const mk = coverage(tokens, d.shingles ?? shingleSet(d.text));
  if (!count(mk)) return null;
  return { title: d.title, url: d.url, source: d.source, year: d.year, fullText: !!d.fullText, runs: marksToRuns(mk) };
}

// docs: [{ title,url,source,year,fullText, runs }]  ->  { score, segments, runs, matches, commonShare }
export function combineDocs(text, docs, { drop = [] } = {}) {
  const n = tokenize(text).length;
  const ds = docs.map((d) => ({ ...d, marks: runsToMarks(d.runs, n) }));
  ds.forEach((d) => { d.size = count(d.marks); });
  ds.sort((a, b) => b.size - a.size);
  const clusters = [];
  for (const d of ds) {
    const c = clusters.find((c) => { let inter = 0; for (let i = 0; i < n; i++) if (c.marks[i] && d.marks[i]) inter++; return inter / Math.min(c.size, d.size) >= 0.8; });
    if (c) c.members++; else clusters.push({ marks: d.marks, size: d.size, members: 1 });
  }
  const common = new Array(n).fill(false);
  for (let i = 0; i < n; i++) common[i] = clusters.reduce((k, c) => k + (c.marks[i] ? 1 : 0), 0) >= COMMON_SOURCES;
  const all = new Array(n).fill(false);
  for (const d of ds) for (let i = 0; i < n; i++) if (d.marks[i] && !common[i]) all[i] = true;
  const dropped = runsToMarks(drop, n);
  const candidateRuns = marksToRuns(all);                       // what the commonness check should look at
  let marks = all.map((v, i) => v && !dropped[i]);
  // drop fragments left too short to mean anything once common wording is removed
  for (let i = 0; i < n;) {
    if (!marks[i]) { i++; continue; }
    let j = i; while (j < n && marks[j]) j++;
    if (j - i < MIN_RUN) for (let k = i; k < j; k++) marks[k] = false;
    i = j;
  }
  const matches = ds.map((d) => ({ title: d.title, url: d.url, source: d.source, year: d.year, fullText: d.fullText, overlap: Math.round((count(d.marks.map((v, i) => v && marks[i])) / n) * 1000) / 10 }))
    .filter((m) => m.overlap > 0).sort((a, b) => b.overlap - a.overlap).slice(0, 5);
  const excluded = count(all.map((v, i) => v && dropped[i])) + count(common);
  const commonShare = Math.round((excluded / n) * 1000) / 10;
  return { ...finish(text, marks), matches, commonShare, candidateRuns };
}

// candidates: [{title,url,source,year,text}] -> combined result plus per-document coverage (`docs`) for later passes
export function scoreChunk(text, candidates) {
  const docs = candidates.map((c) => docCoverage(text, c)).filter(Boolean).sort((a, b) => b.runs.length - a.runs.length).slice(0, 40);
  return { ...combineDocs(text, docs), docs };
}

// ---------- commonness of matched wording ----------
// Wording that appears in hundreds of papers (ethics statements, "p < 0.05 was considered significant") is not copying.
// Measured: stock phrases have 800 to 570,000 full-text hits in OpenAlex, real copied passages 1 to ~155, original prose 0.
export const COMMON_HITS = 300;
export const WINDOW_WORDS = 9;

// For the longest matched runs, pick short windows to look up: [{ run:[a,b], windows:[string,...] }]
export function commonWindows(text, runs, maxRuns = 5) {
  const t = tokenize(text);
  return [...runs].sort((x, y) => (y[1] - y[0]) - (x[1] - x[0])).slice(0, maxRuns).map(([a, b]) => {
    const at = (i) => t.slice(i, i + WINDOW_WORDS).join(' ');
    const starts = new Set([a, Math.max(a, b - WINDOW_WORDS)]);
    if (b - a >= 30) starts.add(a + Math.floor((b - a - WINDOW_WORDS) / 2));
    return { run: [a, b], windows: [...starts].map(at) };
  });
}
// A run is common only if EVERY probed window of it is common; unknown counts (null) never make a run common.
export const commonRuns = (items, counts) => items.filter((it, i) => counts[i].length && counts[i].every((n) => n != null && n >= COMMON_HITS)).map((it) => it.run);

// ---------- reference list (browser) ----------
// Finds the reference list in the raw (uncleaned) manuscript text and splits it into entries.
export function extractReferences(raw, max = 80) {
  const text = raw.replace(/\r/g, '');
  const re = /^\s*(?:\d+\.?\s*)?(references|bibliography|works cited|literature cited)\s*$/gim;
  let last = null, m;
  while ((m = re.exec(text))) last = m;
  if (!last || last.index < text.length * 0.4) return { refs: [], total: 0 };
  let body = text.slice(last.index + last[0].length).split(/^\s*(?:appendix|appendices|supplementary (?:material|information)|supporting information)\b.*$/im)[0];
  body = body.replace(/^\s*\d{1,4}\s*$/gm, '');                       // lone page numbers
  let parts;
  if (/^\s*\[\d{1,3}\]/.test(body.trimStart())) parts = body.split(/\s*\[\d{1,3}\]\s*/);
  else if ((body.match(/^\s*\d{1,3}[.)]\s+\S/gm) ?? []).length >= 3) parts = body.split(/\n\s*(?=\d{1,3}[.)]\s+\S)/);
  else {
    const paras = body.split(/\n\s*\n/);
    parts = paras.length >= 4 ? paras : body.split(/\n(?=[\p{Lu}][\p{L}'’-]+,\s+(?:\p{Lu}\.|\p{Lu}\p{Ll}+)\b)/u);
  }
  const seen = new Set();
  const all = parts.map((p) => p.replace(/\s+/g, ' ').replace(/^\d{1,3}[.)]\s+/, '').trim()).filter((p) => p.length >= 30 && p.length <= 900 && !seen.has(p) && seen.add(p));
  return { refs: all.slice(0, max), total: all.length };
}

// ---------- writing-style signal (browser, experimental) ----------
// NOT a detector: it counts surface patterns that are more common in machine-written prose.
// Formal human academic writing also shows them. Reported as "patterns seen", never as a probability.
export const STOCK = [
  /\bdelv(?:e|es|ed|ing)\b/gi, /\btapestry\b/gi, /\ba testament to\b/gi, /\bin the realm of\b/gi, /\bever-evolving\b/gi, /\brapidly evolving\b/gi,
  /\bmultifaceted\b/gi, /\bintricate (?:interplay|web|dynamics|nature)\b/gi, /\bunderscor(?:e|es|ed|ing)\b/gi, /\bpivotal\b/gi,
  /\bplays? an? (?:crucial|pivotal|vital|significant|key|important) role\b/gi, /\b(?:it is|it's) (?:important|worth|crucial) (?:to note|noting|to highlight|to emphasize)\b/gi,
  /\bshed(?:s|ding)? light on\b/gi, /\bpav(?:e|es|ing) the way\b/gi, /\bnavigat(?:e|es|ing) the complexit(?:y|ies)\b/gi, /\bholistic\b/gi,
  /\bseamless(?:ly)?\b/gi, /\bmeticulous(?:ly)?\b/gi, /\bleverag(?:e|es|ed|ing)\b/gi, /\bharness(?:es|ed|ing)?\b/gi, /\bin today's\b/gi, /\bgame[- ]chang/gi,
];
const OPENER = /^(?:moreover|furthermore|additionally|in addition|overall|notably|importantly|ultimately|consequently|in conclusion|in summary|collectively|crucially)\b/i;
const sentencesOf = (t) => t.replace(/\s+/g, ' ').split(/(?<=[.!?])\s+(?=[A-Z0-9"“(\[])/).map((s) => s.trim()).filter((s) => wc(s) >= 3);

export function stockPhrases(text) {
  const found = {};
  for (const re of STOCK) for (const m of text.matchAll(re)) { const k = m[0].toLowerCase(); found[k] = (found[k] ?? 0) + 1; }
  return found;
}
export function styleSignal(text) {
  const sents = sentencesOf(text), lens = sents.map(wc), words = wc(text);
  const mean = lens.reduce((a, b) => a + b, 0) / (lens.length || 1);
  const cv = lens.length >= 12 && mean ? Math.sqrt(lens.reduce((a, b) => a + (b - mean) ** 2, 0) / lens.length) / mean : null;
  const phrases = stockPhrases(text), hits = Object.values(phrases).reduce((a, b) => a + b, 0);
  const rate = words ? (hits / words) * 1000 : 0;
  const opener = sents.length ? sents.filter((s) => OPENER.test(s)).length / sents.length : 0;
  const pts = (cv !== null && cv < STYLE.cv ? 1 : 0) + (rate >= STYLE.rate[1] ? 2 : rate >= STYLE.rate[0] ? 1 : 0) + (opener >= STYLE.opener[1] ? 2 : opener >= STYLE.opener[0] ? 1 : 0);
  const level = words < 250 || sents.length < 12 ? 'short' : pts >= STYLE.many ? 'many' : pts >= STYLE.some ? 'some' : 'few';
  return { words, sentences: sents.length, cv, rate, opener, phrases, points: pts, level };
}
// thresholds (see README: calibrated on a small sample, treat as rough)
export const STYLE = { cv: 0.3, rate: [3, 6], opener: [0.08, 0.15], some: 2, many: 4 };

import { BANDS, DEPTH, bandFor, cleanText, chunkText, shingleSet, docCoverage, combineDocs, commonWindows, commonRuns, extractReferences, styleSignal, stockPhrases } from './shared.js';
import * as pdfjs from './vendor/pdf.min.mjs';
pdfjs.GlobalWorkerOptions.workerSrc = './vendor/pdf.worker.min.mjs';

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
let raw = '', fileName = '';

// ---------- reading files (in the browser) ----------
async function extract(file) {
  const ext = file.name.split('.').pop().toLowerCase();
  const buf = await file.arrayBuffer();
  if (ext === 'pdf') {
    const pdf = await pdfjs.getDocument({ data: buf }).promise;
    let out = '';
    for (let p = 1; p <= pdf.numPages; p++) {
      const tc = await (await pdf.getPage(p)).getTextContent();
      out += tc.items.map((i) => i.str + (i.hasEOL ? '\n' : ' ')).join('') + '\n';
    }
    return out;
  }
  if (ext === 'docx') return (await mammoth.extractRawText({ arrayBuffer: buf })).value;
  return new TextDecoder().decode(buf);
}
async function setFile(f) {
  if (!f) return;
  $('drop').firstElementChild.textContent = 'Reading ' + f.name + '…';
  try { raw = await extract(f); fileName = f.name; $('paste').value = ''; $('drop').firstElementChild.textContent = `${f.name} (${raw.split(/\s+/).length.toLocaleString()} words)`; }
  catch (e) { $('drop').firstElementChild.textContent = 'Could not read file: ' + e.message; raw = ''; }
  $('go').disabled = !raw; $('drop').classList.toggle('has', !!raw);
}
$('file').onchange = (e) => setFile(e.target.files[0]);
['dragover', 'dragenter'].forEach((t) => $('drop').addEventListener(t, (e) => { e.preventDefault(); $('drop').classList.add('over'); }));
['dragleave', 'drop'].forEach((t) => $('drop').addEventListener(t, () => $('drop').classList.remove('over')));
$('drop').addEventListener('drop', (e) => { e.preventDefault(); setFile(e.dataTransfer.files[0]); });
$('paste').oninput = () => { raw = $('paste').value; fileName = 'pasted text'; $('go').disabled = raw.trim().length < 200; $('drop').classList.remove('has'); };
$('theme').onclick = () => { const d = document.documentElement, dark = d.dataset.theme ? d.dataset.theme === 'dark' : matchMedia('(prefers-color-scheme: dark)').matches; d.dataset.theme = dark ? 'light' : 'dark'; try { localStorage.setItem('theme', d.dataset.theme); } catch {} };
const showDepth = () => { $('depthNote').textContent = DEPTH[$('depth').value].note; };
$('depth').onchange = showDepth; showDepth();

fetch('/api/sources').then((r) => r.json()).then((list) => {
  const kinds = { 'abstract': 'Abstracts', 'abstract + PDF': 'Abstracts, plus open PDFs', 'abstract + open-access full text': 'Abstracts, plus open-access full text', 'full text': 'Full text', 'full-text phrase search': 'Exact-phrase search of full text' };
  $('srcTable').insertAdjacentHTML('beforeend', list.map((s) => `<tr><td>${esc(s.name)}${s.enabled ? '' : ' <small>(not enabled on this site)</small>'}<td>${esc(kinds[s.kind] ?? s.kind)}</tr>`).join(''));
}).catch(() => {});

// ---------- papers the user has access to (read locally, never uploaded) ----------
const refDocs = [];
function renderRefs() {
  $('reflist').innerHTML = refDocs.map((d, i) => `<li><span>${esc(d.name)} <span class="st ${d.status === 'error' ? 'bad' : ''}">${d.status === 'reading' ? 'reading…' : d.status === 'error' ? esc(d.error) : d.words.toLocaleString() + ' words, ready'}</span></span><button data-i="${i}" type="button">Remove</button></li>`).join('');
  $('refbox').open ||= refDocs.length > 0;
  $('reflist').querySelectorAll('button').forEach((b) => { b.onclick = () => { refDocs.splice(Number(b.dataset.i), 1); renderRefs(); }; });
}
async function addRefs(files) {
  for (const f of files) {
    if (refDocs.some((d) => d.name === f.name && d.size === f.size)) continue;
    const item = { name: f.name, size: f.size, status: 'reading' };
    refDocs.push(item); renderRefs();
    try {
      const t = cleanText(await extract(f));
      const words = t.split(/\s+/).filter(Boolean).length;
      if (words < 300) throw new Error('almost no readable text (a scanned PDF? it needs OCR first)');
      Object.assign(item, { words, shingles: shingleSet(t), status: 'ready' });
    } catch (e) { Object.assign(item, { status: 'error', error: String(e.message ?? e) }); }
    renderRefs();
  }
}
$('refs').onchange = (e) => { addRefs([...e.target.files]); e.target.value = ''; };
['dragover', 'dragenter'].forEach((t) => $('refdrop').addEventListener(t, (e) => { e.preventDefault(); $('refdrop').classList.add('over'); }));
['dragleave', 'drop'].forEach((t) => $('refdrop').addEventListener(t, () => $('refdrop').classList.remove('over')));
$('refdrop').addEventListener('drop', (e) => { e.preventDefault(); addRefs([...e.dataTransfer.files]); });

// ---------- the check ----------
let results = [], sourceStats = {}, stats = {}, refResults = null, refMeta = null, styleRes = null;
const pool = async (n, items, fn) => { let i = 0; await Promise.all(Array.from({ length: n }, async () => { while (i < items.length) { const k = i++; await fn(items[k], k); } })); };
const post = async (url, body, tries = 2) => {
  for (let a = 0; a < tries; a++) { try { const r = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }); if (r.ok) return await r.json(); } catch {} }
  return null;
};

$('go').onclick = async () => {
  const depth = $('depth').value, d = DEPTH[depth];
  const refList = $('doRefs').checked ? extractReferences(raw) : null;
  const text = cleanText(raw, { excludeQuotes: $('quotes').checked });
  const { chunks, sampled } = chunkText(text);
  if (!chunks.length) { alert('Not enough text found to check.'); return; }
  $('go').disabled = true; $('report').hidden = true; $('progress').hidden = false; $('progress').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  let phase = 0;
  const t0 = Date.now();
  const tick = () => { const s = Math.round((Date.now() - t0) / 1000); $('elapsed').textContent = `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };
  tick(); const timer = setInterval(tick, 1000);
  const say = (m, v, max) => { $('ptext').textContent = m; $('pbar').max = max; $('pbar').value = v; [...$('steps').children].forEach((li, i) => li.className = i < phase ? 'done' : i === phase ? 'active' : ''); };

  // 1. papers the user has access to (already read in the browser)
  if (refDocs.some((d) => d.status === 'reading')) { say('Waiting for your files to finish reading…', 0, 1); while (refDocs.some((d) => d.status === 'reading')) await new Promise((r) => setTimeout(r, 200)); }
  const localDocs = refDocs.filter((d) => d.status === 'ready').map((d) => ({ title: d.name, source: 'Your file', shingles: d.shingles, fullText: true }));
  const refCount = localDocs.length;

  // 2. abstracts / open full text from the databases, chunk by chunk
  results = new Array(chunks.length); sourceStats = {};
  const seen = new Set(), papers = new Map();
  let done = 0;
  say(`Searching databases: passage 0 of ${chunks.length}…`, 0, chunks.length);
  await pool(3, chunks, async (c) => {
    const r = await post('/api/check', { text: c.text, depth, excludeTitle: $('title').value.trim() || undefined });
    results[c.index] = { ...c, ...(r ?? { checked: false, score: 0, band: 'low', segments: [{ t: c.text, m: false }], runs: [], matches: [], status: [] }) };
    for (const s of results[c.index].status) {
      const st = (sourceStats[s.name] ??= { ok: 0, fail: 0, found: 0, errors: new Set() });
      s.ok ? (st.ok++, st.found += s.found) : (st.fail++, s.errors.forEach((e) => st.errors.add(e)));
    }
    (r?.seen ?? []).forEach((k) => seen.add(k));
    for (const p of r?.papers ?? []) { const q = papers.get(p.key) ?? { ...p, rank: 0 }; q.rank += p.rank; papers.set(p.key, q); }
    say(`Searching databases: passage ${++done} of ${chunks.length}…`, done, chunks.length);
  });

  // 3. open-access full text of the most promising papers, compared locally
  phase = 1;
  const picks = [...papers.values()].sort((a, b) => b.rank - a.rank).slice(0, d.fulltext);
  let ftOk = 0, ftDone = 0;
  const ftErrors = {};
  if (picks.length) {
    say(`Downloading open-access full text: 0 of ${picks.length}…`, 0, picks.length);
    await pool(3, picks, async (p) => {
      const r = await post('/api/fulltext', { url: p.ft }, 1);
      if (r?.ok) { ftOk++; localDocs.push({ title: p.title, url: p.url, year: p.year, source: 'Full text · ' + p.source, shingles: shingleSet(r.text), fullText: true }); }
      else { const e = r?.error ?? 'request failed'; ftErrors[e] = (ftErrors[e] ?? 0) + 1; }
      say(`Downloading open-access full text: ${++ftDone} of ${picks.length}…`, ftDone, picks.length);
    });
  }

  // 4. combine everything, then leave out wording that is standard across hundreds of papers
  phase = 2;
  say('Combining results…', 0, results.length);
  let k = 0;
  await pool(3, results, async (r) => {
    const extra = localDocs.map((d) => docCoverage(r.text, d)).filter(Boolean);
    const docs = [...(r.docs ?? []), ...extra];
    let m = combineDocs(r.text, docs);
    if (m.candidateRuns.length) {
      const items = commonWindows(r.text, m.candidateRuns);
      const flat = items.flatMap((it) => it.windows);
      const res = await post('/api/commonness', { windows: flat }, 2);
      if (res?.counts) {
        let p = 0; const counts = items.map((it) => it.windows.map(() => res.counts[p++]));
        const drop = commonRuns(items, counts);
        if (drop.length) m = combineDocs(r.text, docs, { drop });
      }
    }
    Object.assign(r, { docs, score: m.score, segments: m.segments, runs: m.runs, commonShare: m.commonShare, band: bandFor(m.score).id, matches: m.matches, checked: r.checked || docs.length > 0 });
    say(`Combining results… ${++k} of ${results.length}`, k, results.length);
  });
  // 5. do the references exist? (Crossref / OpenAlex)
  refResults = null;
  if (refList?.refs.length) {
    phase = 3; const refs = refList.refs; refResults = new Array(refs.length);
    const batches = []; for (let i = 0; i < refs.length; i += 5) batches.push(i);
    let rd = 0; say(`Checking references: 0 of ${refs.length}…`, 0, refs.length);
    await pool(2, batches, async (i) => {
      const r = await post('/api/refcheck', { refs: refs.slice(i, i + 5) }, 2);
      refs.slice(i, i + 5).forEach((t, k) => { refResults[i + k] = { text: t, ...(r?.results?.[k] ?? { verdict: 'skipped', why: 'the check could not be completed' }) }; });
      rd += Math.min(5, refs.length - i); say(`Checking references: ${rd} of ${refs.length}…`, rd, refs.length);
    });
  }
  refMeta = refList ? { found: refList.refs.length, total: refList.total } : null;
  styleRes = $('doStyle').checked ? styleSignal(text) : null;
  results.forEach((r) => { r.stock = styleRes ? stockPhrases(r.text) : {}; });
  stats = { depth, depthLabel: d.label, papersSeen: seen.size, ftTried: picks.length, ftOk, ftErrors, refs: refCount, sampled };
  clearInterval(timer);
  $('progress').hidden = true; $('go').disabled = false;
  render(sampled);
};

// ---------- the report ----------
const GLYPH = { low: '<path d="M4.8 8.2l2.2 2.2 4.2-4.6" fill="none" stroke="#fff" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>', medium: '<path d="M8 6v3.6M8 11.6v.4" stroke="#0b0b0b" stroke-width="1.8" stroke-linecap="round"/>', high: '<path d="M8 4.6v4M8 10.6v.4" stroke="#0b0b0b" stroke-width="1.8" stroke-linecap="round"/>', critical: '<path d="M5.8 5.8l4.4 4.4M10.2 5.8l-4.4 4.4" stroke="#fff" stroke-width="1.8" stroke-linecap="round"/>' };
const SHAPE = { low: '<circle cx="8" cy="8" r="7"/>', medium: '<path d="M8 1.2l7.2 12.9H.8z" stroke-linejoin="round"/>', high: '<path d="M8 .8l7.2 7.2L8 15.2.8 8z"/>', critical: '<path d="M5 1h6l4 4v6l-4 4H5l-4-4V5z"/>' };
const icon = (id) => `<svg class="sev" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">${SHAPE[id]}${GLYPH[id]}</svg>`;
const badge = (b, extra = '') => `<span class="badge ${b.id}">${icon(b.id)}<span>${b.label}${extra}</span></span>`;

function chunkHtml(r) {
  const b = bandFor(r.score);
  const marked = r.segments.map((s) => (s.m ? `<mark>${esc(s.t)}</mark>` : esc(s.t))).join('');
  const srcs = r.matches.slice(0, 3).map((m) => `<li>${m.url ? `<a href="${esc(m.url)}" target="_blank" rel="noopener">${esc(m.title || m.url)}</a>` : esc(m.title)} <span>(${esc(m.source)}${m.year ? ', ' + m.year : ''}, ${m.overlap}% of this passage)</span></li>`).join('');
  const gut = r.checked ? `<span class="pct">${r.score}%</span>${icon(b.id)}${b.label}` : '<span class="pct">–</span><span class="no">not checked</span>';
  const stock = Object.entries(r.stock ?? {}).map(([k, n]) => k + (n > 1 ? ` (${n})` : '')).join(', ');
  const notes = [srcs ? `<ul class="src">${srcs}</ul>` : '', r.commonShare >= 5 ? `<p class="meta">${r.commonShare}% of this passage is standard phrasing found in many unrelated papers (ethics or statistics boilerplate). It is not counted.</p>` : '', stock ? `<p class="meta">Stock phrases in this passage: ${esc(stock)}</p>` : '', r.checked && r.score >= BANDS[1].min ? `<p class="rec"><b>Suggested action:</b> ${esc(b.advice)}</p>` : ''].join('');
  return `<article class="para ${r.checked ? b.id : 'none'}" id="a-${r.index + 1}"><div class="gutter">${gut}<span class="no">§${r.index + 1}</span></div><p class="txt">${marked}</p><div class="notes">${notes}</div></article>`;
}
const jump = (n) => { const t = document.getElementById('a-' + n); if (!t) return; t.scrollIntoView({ behavior: 'smooth', block: 'center' }); t.classList.remove('pulse'); void t.offsetWidth; t.classList.add('pulse'); };

// bar per chunk: height = score (0-100), colour = range, tooltip + click to jump
function renderStrip() {
  const strip = $('strip'), tip = $('tip');
  strip.innerHTML = [10, 25, 50].map((v) => `<div class="gl" style="bottom:${v}%"><span>${v}%</span></div>`).join('');
  for (const r of results) {
    const b = bandFor(r.score), el = document.createElement('button');
    el.type = 'button'; el.className = 'cbar ' + (r.checked ? b.id : 'none');
    el.style.setProperty('--h', (r.checked ? Math.min(r.score, 100) : 0) + '%');
    const label = r.checked ? `§${r.index + 1}: ${r.score}% (${b.label})` : `§${r.index + 1}: not checked`;
    el.setAttribute('aria-label', label + (r.checked && r.score >= BANDS[1].min ? '. Jump to passage' : ''));
    el.innerHTML = '<i></i>';
    const show = () => { tip.textContent = label; tip.hidden = false; const a = el.getBoundingClientRect(), t = tip.getBoundingClientRect(); tip.style.left = Math.max(4, Math.min(innerWidth - t.width - 4, a.left + a.width / 2 - t.width / 2)) + 'px'; tip.style.top = Math.max(4, a.top - t.height - 6) + 'px'; };
    el.onmouseenter = show; el.onfocus = show; el.onmouseleave = el.onblur = () => { tip.hidden = true; };
    el.onclick = () => jump(r.index + 1);
    strip.appendChild(el);
  }
}

const VERDICT = { verified: ['Matched', 'low'], check: ['Needs a closer look', 'medium'], notfound: ['Not found', 'high'], skipped: ['Not checked', 'none'] };
function renderRefs2() {
  const el = $('refsSec');
  if (!refMeta) { el.innerHTML = '<p class="empty">Reference checking was switched off.</p>'; return; }
  if (!refMeta.found) { el.innerHTML = '<p class="empty">No reference list was found in the text, so no references were checked. The list needs a heading such as "References".</p>'; return; }
  const n = (v) => refResults.filter((r) => r.verdict === v).length;
  const row = (r, i) => { const [lab, id] = VERDICT[r.verdict]; const m = r.match; return `<tr><td class="num">${i + 1}<td>${esc(r.text)}${m?.title ? `<div class="meta">Closest match: ${m.url ? `<a href="${esc(m.url)}" target="_blank" rel="noopener">${esc(m.title)}</a>` : esc(m.title)}${m.year ? ' (' + m.year + ')' : ''} · ${esc(m.via)}</div>` : ''}<td>${id === 'none' ? lab : badge({ id, label: lab })}${r.why ? `<div class="meta">${esc(r.why[0].toUpperCase() + r.why.slice(1))}.</div>` : ''}</tr>`; };
  const idx = refResults.map((r, i) => [r, i]);
  const attn = idx.filter(([r]) => r.verdict === 'check' || r.verdict === 'notfound' || r.verdict === 'skipped');
  const ok = idx.filter(([r]) => r.verdict === 'verified');
  el.innerHTML = `<p><b>${n('verified')} of ${refMeta.found}</b> references matched a published paper${n('check') ? `, <b>${n('check')}</b> ${n('check') === 1 ? 'needs' : 'need'} a closer look` : ''}${n('notfound') ? `, <b>${n('notfound')}</b> could not be found` : ''}${n('skipped') ? `, ${n('skipped')} could not be checked` : ''}.${refMeta.total > refMeta.found ? ` Only the first ${refMeta.found} of ${refMeta.total} entries were checked.` : ''}</p>` +
    (attn.length ? `<div class="tablewrap"><table><tr><th>#<th>Reference<th>Result</tr>${attn.map(([r, i]) => row(r, i)).join('')}</table></div>` : '') +
    (ok.length ? `<details class="plain"><summary>${ok.length} matched references</summary><div class="tablewrap"><table><tr><th>#<th>Reference<th>Result</tr>${ok.map(([r, i]) => row(r, i)).join('')}</table></div></details>` : '') +
    '<p class="hint">"Not found" means no match in Crossref or OpenAlex. Books, reports, theses, web pages and non-English work are often missing from them, so check each one by hand before concluding it is wrong.</p>';
}
const STYLE_TEXT = { few: 'Few of the patterns often seen in machine-written text.', some: 'Some patterns often seen in machine-written text.', many: 'Many patterns often seen in machine-written text.', short: 'Too short for a meaningful reading. This needs about 250 words and 12 sentences.' };
function renderStyle() {
  const el = $('styleSec');
  if (!styleRes) { el.innerHTML = '<p class="empty">Switched off.</p>'; return; }
  const s = styleRes, ph = Object.entries(s.phrases).sort((a, b) => b[1] - a[1]);
  el.innerHTML = `<p><b>${STYLE_TEXT[s.level]}</b></p>` + (s.level === 'short' ? '' : `<table><tr><th>What was counted<th>This text<th>Pattern seen in machine-written text</tr>
    <tr><td>Variation in sentence length<td class="num">${s.cv === null ? 'n/a' : s.cv.toFixed(2)}<td>Low values (under 0.30) mean very even sentences</tr>
    <tr><td>Stock phrases per 1,000 words<td class="num">${s.rate.toFixed(1)}<td>3 or more is high for research writing</tr>
    <tr><td>Sentences opening with a connector<td class="num">${Math.round(s.opener * 100)}%<td>Over 8% is high (Moreover, Furthermore, Overall)</tr></table>`) +
    (ph.length ? `<p class="meta">Stock phrases found: ${ph.map(([k, n]) => esc(k) + (n > 1 ? ` (${n})` : '')).join(', ')}. They are listed under the passages that contain them.</p>` : '') +
    '<p class="hint">This is not an AI detector and gives no probability. It counts surface patterns only. Careful human writing, and writing by non-native English speakers, can show the same patterns, while edited or newer AI text may show none. Do not use it on its own to judge who wrote something.</p>';
}
function render(sampled) {
  const checked = results.filter((r) => r.checked);
  const unchecked = results.length - checked.length;
  const avg = checked.length ? Math.round((checked.reduce((a, r) => a + r.score, 0) / checked.length) * 10) / 10 : 0;
  const band = bandFor(avg);
  $('score').textContent = avg + '%';
  $('verdict').innerHTML = `${badge(band)} <span>overall plagiarism</span>`;
  $('verdictSub').textContent = `Average of ${checked.length} passage scores from ${fileName}.` + (sampled ? ' Document was long, so passages were sampled evenly.' : '');
  $('meter').className = band.id; $('meter').setAttribute('aria-label', `Average match ${avg}%, ${band.label}`);
  $('meter').innerHTML = `<i style="width:${Math.max(Math.min(avg, 100), avg > 0 ? 1.5 : 0)}%"></i>` + [10, 25, 50].map((v) => `<b style="left:${v}%"></b>`).join('');
  const by = Object.fromEntries(BANDS.map((b) => [b.id, 0])); checked.forEach((r) => by[r.band]++);
  $('counts').innerHTML = BANDS.map((b) => `<li class="${b.id}">${badge(b)} <span>${by[b.id]} passage${by[b.id] === 1 ? '' : 's'}</span></li>`).join('');
  const bad = by.high + by.critical;
  $('next').innerHTML = `<b>What to do next:</b> ${esc(band.advice)}${bad || by.medium ? ' The list below puts the most matched passages first.' : ''}`;
  $('alert').hidden = !(bad || unchecked);
  $('alert').innerHTML = [bad && `<b>${bad} passage${bad > 1 ? 's are' : ' is'} High or Critical.</b> An average can hide a few heavily copied passages, so revise those first.`, unchecked && `${unchecked} passage${unchecked > 1 ? 's' : ''} could not be checked (all databases failed) and ${unchecked > 1 ? 'are' : 'is'} excluded from the average.`].filter(Boolean).join('<br>');
  const errs = Object.entries(stats.ftErrors).map(([e, n]) => `${n}× ${esc(e)}`).join(', ');
  $('coverage').innerHTML = `<p><b>What was checked (${esc(stats.depthLabel)} search):</b> about ${stats.papersSeen.toLocaleString()} distinct papers by abstract` +
    `${stats.ftTried ? `, plus the full text of ${stats.ftOk} of ${stats.ftTried} open-access papers${errs ? ` (the rest failed: ${errs})` : ''}` : ''}` +
    `${stats.refs ? `, plus ${stats.refs} of your own file${stats.refs > 1 ? 's' : ''}` : ''}.</p>` +
    `${avg < 25 ? '<p><b>A low score is not proof of originality.</b>' : '<p><b>Limits of this check.</b>'} Most sources are compared by abstract only, so text copied from the body of a paper that was not downloaded is not detected, and neither is paraphrase or content from paywalled papers. Use Thorough search, add your own reference files, or turn on CORE for broader coverage.</p>`;
  const own = {};
  for (const d of refDocs.filter((d) => d.status === 'ready')) own[d.name] = 0;
  for (const r of results) for (const m of r.matches) if (m.source === 'Your file' && m.title in own) own[m.title]++;
  const ownHtml = Object.keys(own).length ? '<p><b>Your files:</b> ' + Object.entries(own).map(([n, c]) => `${esc(n)} ${c ? `matched in ${c} passage${c > 1 ? 's' : ''}` : 'no matches'}`).join('; ') + '.</p>' : '';
  $('coverage').insertAdjacentHTML('beforeend', ownHtml);
  $('legend').innerHTML = BANDS.map((b) => `<div class="${b.id}">${badge(b)}<span>${b.min}–${b.max > 100 ? 100 : b.max}%</span></div>`).join('');
  renderStrip(); renderRefs2(); renderStyle();
  const flagged = checked.filter((r) => r.score >= BANDS[1].min).sort((a, b) => b.score - a.score);
  $('flagged').innerHTML = flagged.length ? '<div class="tablewrap"><table><tr><th>Passage<th>Match<th>Starts with<th></tr>' + flagged.map((r) => { const b = bandFor(r.score); return `<tr><td class="num">§${r.index + 1}<td>${badge(b, ' · ' + r.score + '%')}<td class="start">${esc(r.text.split(/\s+/).slice(0, 9).join(' '))}…<td><a href="#a-${r.index + 1}" data-j="${r.index + 1}">Go to it</a></tr>`; }).join('') + '</table></div>' : '<p class="empty">No passage reached the Medium range, so there is nothing to revise.</p>';
  $('flagged').querySelectorAll('[data-j]').forEach((a) => { a.onclick = (e) => { e.preventDefault(); jump(a.dataset.j); }; });
  $('all').innerHTML = results.map((r) => chunkHtml(r)).join('');
  $('srcs').innerHTML = '<tr><th>Database<th>Calls OK<th>Failed<th>Papers compared<th>Errors</tr>' + Object.entries(sourceStats).map(([n, s]) => `<tr><td>${esc(n)}<td>${s.ok}<td>${s.fail}<td>${s.found}<td class="err">${esc([...s.errors].join(', '))}</tr>`).join('');
  $('report').hidden = false; $('report').scrollIntoView({ behavior: 'smooth' });
  window.__report = { references: refResults?.map(({ text, verdict, why, match }) => ({ text, verdict, why, match })), style: styleRes, file: fileName, average: avg, band: band.id, coverage: { ...stats, ftErrors: stats.ftErrors }, chunks: results.map(({ index, words, score, band, matches }) => ({ index: index + 1, words, score, band, matches })) };
}
$('json').onclick = () => { const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([JSON.stringify(window.__report, null, 2)], { type: 'application/json' })); a.download = 'plagiarism-report.json'; a.click(); };
$('print').onclick = () => print();

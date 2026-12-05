import { BANDS, bandFor, cleanText, chunkText } from './shared.js';
import * as pdfjs from './vendor/pdf.min.mjs';
pdfjs.GlobalWorkerOptions.workerSrc = './vendor/pdf.worker.min.mjs';

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
let raw = '', fileName = '';

// ---- input ----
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
  $('go').disabled = !raw;
}
$('file').onchange = (e) => setFile(e.target.files[0]);
['dragover', 'dragenter'].forEach((t) => $('drop').addEventListener(t, (e) => { e.preventDefault(); $('drop').classList.add('over'); }));
['dragleave', 'drop'].forEach((t) => $('drop').addEventListener(t, () => $('drop').classList.remove('over')));
$('drop').addEventListener('drop', (e) => { e.preventDefault(); setFile(e.dataTransfer.files[0]); });
$('paste').oninput = () => { raw = $('paste').value; fileName = 'pasted text'; $('go').disabled = raw.trim().length < 200; };

// ---- run ----
let results = [], sourceStats = {};
$('go').onclick = async () => {
  const text = cleanText(raw, { excludeQuotes: $('quotes').checked });
  const { chunks, sampled } = chunkText(text);
  if (!chunks.length) { alert('Not enough text found to check.'); return; }
  $('go').disabled = true; $('report').hidden = true; $('progress').hidden = false;
  results = new Array(chunks.length); sourceStats = {};
  let done = 0, next = 0;
  $('pbar').max = chunks.length;
  const tick = () => { $('pbar').value = done; $('ptext').textContent = `Checking chunk ${done} of ${chunks.length}…`; };
  tick();
  const worker = async () => {
    while (next < chunks.length) {
      const c = chunks[next++];
      let r = null;
      for (let attempt = 0; attempt < 2 && !r; attempt++) {
        try {
          const res = await fetch('/api/check', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text: c.text, excludeTitle: $('title').value.trim() || undefined }) });
          if (res.ok) r = await res.json();
        } catch {}
      }
      results[c.index] = { ...c, ...(r ?? { checked: false, score: 0, band: 'low', segments: [{ t: c.text, m: false }], matches: [], status: [] }) };
      for (const s of results[c.index].status) {
        const st = (sourceStats[s.name] ??= { ok: 0, fail: 0, found: 0, errors: new Set() });
        s.ok ? (st.ok++, st.found += s.found) : (st.fail++, st.errors.add(s.error));
      }
      done++; tick();
    }
  };
  await Promise.all([worker(), worker(), worker()]);
  $('progress').hidden = true; $('go').disabled = false;
  render(sampled);
};

// ---- report ----
function chunkHtml(r, showRec) {
  const b = bandFor(r.score);
  const locator = r.text.split(/\s+/).slice(0, 8).join(' ') + '…';
  const marked = r.segments.map((s) => (s.m ? `<mark>${esc(s.t)}</mark>` : esc(s.t))).join('');
  const srcs = r.matches.slice(0, 3).map((m) => `<li>${m.url ? `<a href="${esc(m.url)}" target="_blank" rel="noopener">${esc(m.title || m.url)}</a>` : esc(m.title)} <span>(${esc(m.source)}${m.year ? ', ' + m.year : ''}, ${m.overlap}% of this chunk)</span></li>`).join('');
  return `<article class="chunk ${b.id}"><header><span class="badge ${b.id}">${b.label} · ${r.score}%</span><strong>Chunk ${r.index + 1}</strong><span class="src">${r.words} words · starts “${esc(locator)}”</span></header>
  <p>${marked}</p>${srcs ? `<ul class="src">${srcs}</ul>` : ''}${showRec ? `<p class="rec"><b>Suggested action:</b> ${esc(b.advice)}</p>` : ''}</article>`;
}
function render(sampled) {
  const checked = results.filter((r) => r.checked);
  const unchecked = results.length - checked.length;
  const avg = checked.length ? Math.round((checked.reduce((a, r) => a + r.score, 0) / checked.length) * 10) / 10 : 0;
  const band = bandFor(avg);
  $('ring').className = band.id; $('ringnum').textContent = avg + '%';
  $('verdict').innerHTML = `<span class="badge ${band.id}">${band.label}</span> overall plagiarism`;
  $('verdictSub').textContent = `Average of ${checked.length} chunk scores from ${fileName}.` + (sampled ? ' Document was long, so chunks were sampled evenly.' : '');
  const by = Object.fromEntries(BANDS.map((b) => [b.id, 0])); checked.forEach((r) => by[r.band]++);
  $('counts').innerHTML = BANDS.map((b) => `<li class="${b.id}"><span class="badge ${b.id}">${b.label}</span> ${by[b.id]} chunk${by[b.id] === 1 ? '' : 's'}</li>`).join('');
  const bad = by.high + by.critical;
  $('alert').hidden = !(bad || unchecked);
  $('alert').innerHTML = [bad && `<b>${bad} chunk${bad > 1 ? 's are' : ' is'} High or Critical.</b> An average can hide a few heavily copied passages, so revise those first.`, unchecked && `${unchecked} chunk${unchecked > 1 ? 's' : ''} could not be checked (all databases failed) and ${unchecked > 1 ? 'are' : 'is'} excluded from the average.`].filter(Boolean).join('<br>');
  $('legend').innerHTML = BANDS.map((b) => `<div class="${b.id}"><b>${b.label}</b>${b.min}–${b.max > 100 ? 100 : b.max}%</div>`).join('');
  const flagged = checked.filter((r) => r.score >= BANDS[1].min).sort((a, b) => b.score - a.score);
  $('flagged').innerHTML = flagged.length ? flagged.map((r) => chunkHtml(r, true)).join('') : '<p class="card">No chunks reached the Medium range.</p>';
  $('all').innerHTML = results.map((r) => chunkHtml(r, false)).join('');
  $('srcs').innerHTML = '<tr><th>Database<th>Calls OK<th>Failed<th>Papers compared<th>Errors</tr>' + Object.entries(sourceStats).map(([n, s]) => `<tr><td>${esc(n)}<td>${s.ok}<td>${s.fail}<td>${s.found}<td class="err">${esc([...s.errors].join(', '))}</tr>`).join('');
  $('report').hidden = false; $('report').scrollIntoView({ behavior: 'smooth' });
  window.__report = { file: fileName, average: avg, band: band.id, chunks: results.map(({ index, words, score, band, matches }) => ({ index: index + 1, words, score, band, matches })) };
}
$('json').onclick = () => { const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([JSON.stringify(window.__report, null, 2)], { type: 'application/json' })); a.download = 'plagiarism-report.json'; a.click(); };
$('print').onclick = () => print();

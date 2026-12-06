import test from 'node:test';
import assert from 'node:assert/strict';
import { bandFor, cleanText, chunkText, scoreChunk } from '../lib/shared.js';

test('bands: boundaries', () => {
  assert.equal(bandFor(0).id, 'low'); assert.equal(bandFor(9.9).id, 'low');
  assert.equal(bandFor(10).id, 'medium'); assert.equal(bandFor(25).id, 'high');
  assert.equal(bandFor(50).id, 'critical'); assert.equal(bandFor(100).id, 'critical');
});
test('clean: strips references, citations, page numbers', () => {
  const body = 'Deep nets work well [1] and (Smith et al., 2020) agree.\n\n' + 'filler words here. '.repeat(40);
  const t = cleanText(body + '\nReferences\n[1] Smith. A paper. 2020.\n');
  assert.ok(!t.includes('Smith')); assert.ok(!t.includes('[1]'));
});
test('chunking: ~150 word chunks, short tail merged', () => {
  const para = Array.from({ length: 40 }, (_, i) => `This is sentence number ${i} with exactly nine words.`).join(' ');
  const { chunks } = chunkText(para);
  assert.ok(chunks.length >= 2); chunks.forEach((c) => assert.ok(c.words >= 30 && c.words <= 260));
});
test('scoring: copied run counts, short coincidences do not', () => {
  const src = [{ title: 't', text: 'the quick brown fox jumps over the lazy dog near the old river bank today' }];
  assert.ok(scoreChunk('Intro words. the quick brown fox jumps over the lazy dog near the old river bank today and more', src).score > 50);
  assert.equal(scoreChunk('we saw the quick brown fox yesterday and then left for lunch at noon today', src).score, 0);
});

import { combineDocs, docCoverage, shingleSet, DEPTH } from '../lib/shared.js';
import { isPrivateIp } from '../lib/fulltext.js';
import { buildQueries } from '../lib/sources.js';

const TXT = 'alpha beta gamma delta epsilon zeta eta theta iota kappa lambda mu nu xi omicron pi rho sigma tau upsilon phi chi psi omega';
test('passes combine: a second document adds to the first', () => {
  const a = docCoverage(TXT, { title: 'A', text: 'alpha beta gamma delta epsilon zeta eta theta iota kappa lambda mu' });
  const b = docCoverage(TXT, { title: 'B', shingles: shingleSet('nu xi omicron pi rho sigma tau upsilon phi chi psi omega') });
  const one = combineDocs(TXT, [a]), two = combineDocs(TXT, [a, b]);
  assert.ok(one.score > 40 && one.score < 60);
  assert.ok(two.score > 90);
});
test('duplicate records of one source count once; a passage shared by 3+ independent papers is common wording', () => {
  const copy = 'alpha beta gamma delta epsilon zeta eta theta iota kappa lambda mu nu xi omicron pi';
  const dup = ['P1', 'P2', 'P3', 'P4'].map((t) => docCoverage(TXT, { title: t, text: copy }));
  assert.ok(combineDocs(TXT, dup).score > 60, 'identical coverage = one source = real copy');
  const part = (from, to, tt) => docCoverage(TXT, { title: tt, text: TXT.split(' ').slice(from, to).join(' ') });
  const shared = [part(0, 12, 'X'), part(4, 16, 'Y'), part(8, 20, 'Z')];   // three different papers; all contain words 8-11
  const r = combineDocs(TXT, shared);
  assert.ok(r.commonShare >= 15, 'the stretch shared by all three is reported as common wording');
  assert.ok(r.score < 70, 'and is not counted (uncounted union would be 83%)');
});
test('depth presets grow monotonically', () => {
  const { quick: q, standard: s, thorough: t } = DEPTH;
  assert.ok(q.queries < s.queries && s.queries < t.queries && q.fulltext === 0 && s.fulltext < t.fulltext);
});
test('SSRF: private and loopback addresses are blocked', () => {
  for (const ip of ['127.0.0.1', '10.1.2.3', '192.168.0.1', '172.20.0.1', '169.254.169.254', '::1', 'fd00::1']) assert.ok(isPrivateIp(ip), ip);
  for (const ip of ['8.8.8.8', '151.101.1.1']) assert.ok(!isPrivateIp(ip), ip);
});
test('queries: n distinct sentences, capped words', () => {
  const chunk = 'Short one here. ' + 'This is a considerably longer sentence about neural machine translation architectures and attention. ' + 'Another reasonably long sentence discussing convolutional recurrent encoders and decoders in depth.';
  const qs = buildQueries(chunk, 2);
  assert.equal(qs.length, 2); assert.notEqual(qs[0].sentence, qs[1].sentence);
  assert.ok(qs.every((q) => q.sentence.split(' ').length <= 30 && q.keywords.length <= 6));
});

import { parseCore } from '../lib/sources.js';
import { readFileSync } from 'node:fs';
test('CORE: parses the real API shape and ignores the unauthenticated full-text placeholder', () => {
  const j = JSON.parse(readFileSync(new URL('./fixtures/core-search.json', import.meta.url)));
  const rows = parseCore(j);
  assert.ok(rows.length >= 1);
  assert.match(j.results[0].fullText, /Not available/);           // what CORE really returns without a key
  assert.ok(rows[0].text.split(' ').length > 100);                  // so we must fall back to the abstract
  assert.equal(rows[0].full, false);
  assert.match(rows[0].ft.url, /core\.ac\.uk\/download/);           // and keep the PDF link for the full-text step
  assert.equal(rows[0].year, j.results[0].yearPublished);
  const long = 'word '.repeat(1000);                               // with a key: real full text wins
  assert.equal(parseCore({ results: [{ id: 1, title: 't', abstract: 'a', fullText: long }] })[0].full, true);
  assert.equal(parseCore({ results: [{ id: 1, title: 't', abstract: 'a', full_text: long, year_published: 2020 }] })[0].year, 2020);
});

import { extractReferences, styleSignal } from '../lib/shared.js';
import { judge, titleScore, doiOf } from '../lib/refcheck.js';

test('extractReferences splits numbered, bracketed and author-year lists', () => {
  const body = 'Intro text. '.repeat(80);
  const a = extractReferences(`${body}\n\nReferences\n\n[1] Vaswani A, Shazeer N. Attention is all you need. NeurIPS. 2017.\n[2] He K, Zhang X. Deep residual learning for image recognition. CVPR. 2016.\n[3] LeCun Y, Bengio Y. Deep learning. Nature. 2015;521:436.`);
  assert.equal(a.refs.length, 3);
  const b = extractReferences(`${body}\n\nReferences\n1. Smith J. A study of things and stuff in nature. J Stuff. 2010.\n2. Jones K. Another considerably long reference title here. J Other. 2011.\n3. Lee M. Yet another reference with enough characters. J Third. 2012.`);
  assert.equal(b.refs.length, 3);
  assert.ok(!/^1\./.test(b.refs[0]));
  const c = extractReferences(`${body}\n\nReferences\n\nSmith, J. (2010). A study of things and stuff in nature. Journal of Stuff.\n\nJones, K. (2011). Another considerably long reference title. Journal of Other.\n\nLee, M. (2012). Yet another reference with enough characters. Journal Third.\n\nKim, S. (2013). A fourth reference with enough characters too. Journal Four.`);
  assert.equal(c.refs.length, 4);
  assert.equal(extractReferences('No list here. '.repeat(50)).refs.length, 0);
});

test('reference judging: matches, wrong year, wrong author, invented', () => {
  const ref = 'LeCun, Y., Bengio, Y., & Hinton, G. (2015). Deep learning. Nature, 521, 436-444.';
  assert.equal(judge(ref, { title: 'Deep learning', year: 2015, family: 'LeCun' }).verdict, 'verified');
  assert.equal(judge(ref, { title: 'Deep learning', year: 2009, family: 'LeCun' }).verdict, 'check');
  assert.equal(judge(ref, { title: 'Deep learning', year: 2015, family: 'Smith' }).verdict, 'check');
  assert.equal(judge(ref, { title: 'Soil carbon under cover crops', year: 2015, family: 'LeCun' }).verdict, 'none');
  assert.ok(titleScore('x. Attention is all you need. y', 'Attention Is All You Need') === 1);
  assert.equal(doiOf('see https://doi.org/10.1038/nature14539.'), '10.1038/nature14539');
});

test('style signal: stock-phrase, uniform text is flagged; plain varied text is not', () => {
  const ai = 'Moreover, this study delves into the multifaceted landscape of grid design. Furthermore, it plays a crucial role in the ever-evolving energy sector. Additionally, it is important to note that robust frameworks underscore the pivotal need. '.repeat(8);
  assert.equal(styleSignal(ai).level, 'many');
  const human = ['We measured soil moisture weekly.', 'Plots in the north block, which had been fallow for three years before the trial began and where the clay content was visibly higher than elsewhere, dried out first.', 'Two sensors failed.', 'The rest of the record was complete, and we used linear interpolation only for gaps shorter than a day.', 'Yield followed the same ordering.', 'Few plots deviated, and those that did were next to the access road, where compaction is likely.'].join(' ').repeat(6);
  assert.equal(styleSignal(human).level, 'few');
  assert.equal(styleSignal('Too short to judge.').level, 'short');
});

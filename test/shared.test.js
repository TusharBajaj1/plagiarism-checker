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

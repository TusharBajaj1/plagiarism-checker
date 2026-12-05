import { searchAll } from '../lib/sources.js';
import { scoreChunk, bandFor, DEPTH } from '../lib/shared.js';

const norm = (s = '') => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

// POST { text, excludeTitle?, depth? } -> score + highlighted segments for ONE chunk,
// plus candidate papers whose open-access full text can be fetched in a second step.
export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'POST only' });
  const { text, excludeTitle, depth } = req.body ?? {};
  if (typeof text !== 'string' || text.length < 80 || text.length > 4000) {
    return res.status(400).json({ error: 'text must be 80-4000 characters (one chunk)' });
  }
  const d = DEPTH[depth] ?? DEPTH.standard;
  const found = await searchAll(text, { queries: d.queries, per: d.per });
  const ex = norm(excludeTitle);
  const drop = (c) => { const t = norm(c.title); return ex && t && (t === ex || t.includes(ex) || ex.includes(t)); };
  const kept = found.candidates.filter((c) => !drop(c)).map((c) => ({ ...c, fullText: !!c.full }));
  const { score, segments, runs, matches, docs, commonShare } = scoreChunk(text, kept);
  res.status(200).json({
    checked: found.status.some((s) => s.ok), score, commonShare, docs, band: bandFor(score).id, segments, runs, matches,
    status: found.status, query: found.query, candidates: kept.length, seen: found.seen,
    papers: found.papers.filter((p) => !drop(p)),
  });
}

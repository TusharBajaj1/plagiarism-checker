import { searchAll } from '../lib/sources.js';
import { scoreChunk, bandFor } from '../lib/shared.js';

const norm = (s = '') => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

// POST { text, excludeTitle? } -> score + highlighted segments for ONE chunk
export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'POST only' });
  const { text, excludeTitle } = req.body ?? {};
  if (typeof text !== 'string' || text.length < 80 || text.length > 4000) {
    return res.status(400).json({ error: 'text must be 80-4000 characters (one chunk)' });
  }
  const { candidates, status, query } = await searchAll(text);
  const ex = norm(excludeTitle);
  const kept = ex ? candidates.filter((c) => { const t = norm(c.title); return !(t && (t === ex || t.includes(ex) || ex.includes(t))); }) : candidates;
  const { score, segments, matches } = scoreChunk(text, kept);
  const checked = status.some((s) => s.ok);
  res.status(200).json({ checked, score, band: bandFor(score).id, segments, matches, status, query, candidates: kept.length });
}

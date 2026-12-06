// POST { refs: string[] (<= 10) } -> { results: [{ verdict, why?, match? }] }
import { checkRef } from '../lib/refcheck.js';
export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'POST only' });
  const refs = req.body?.refs;
  if (!Array.isArray(refs) || refs.length > 10 || refs.some((x) => typeof x !== 'string' || x.length > 1200)) return res.status(400).json({ error: 'refs: up to 10 strings' });
  const results = await Promise.all(refs.map((r) => checkRef(r).catch(() => ({ verdict: 'skipped', why: 'check failed' }))));
  res.status(200).json({ results });
}

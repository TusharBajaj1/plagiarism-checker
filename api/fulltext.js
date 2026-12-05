import { fetchPublic, toText } from '../lib/fulltext.js';

// POST { url } -> { ok, text } | { ok:false, error }. Used for open-access PDFs/XML found by the search step.
export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'POST only' });
  const { url } = req.body ?? {};
  if (typeof url !== 'string' || url.length > 600 || !/^https:\/\//i.test(url)) return res.status(400).json({ ok: false, error: 'https url required' });
  const t0 = Date.now();
  try {
    const text = await toText(await fetchPublic(url));
    if (text.split(/\s+/).length < 300) throw new Error('too little text extracted');
    res.status(200).json({ ok: true, text, ms: Date.now() - t0 });
  } catch (e) {
    res.status(200).json({ ok: false, error: String(e.message ?? e), ms: Date.now() - t0 });
  }
}

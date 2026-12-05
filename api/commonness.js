// POST { windows: string[] } -> { counts: (number|null)[] }: how many papers' full text contain each exact phrase (OpenAlex).
export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'POST only' });
  const w = req.body?.windows;
  if (!Array.isArray(w) || w.length > 60 || w.some((x) => typeof x !== 'string' || x.length > 300)) return res.status(400).json({ error: 'windows: up to 60 strings' });
  const one = async (p) => {
    for (let a = 0; a < 2; a++) {
      try {
        const r = await fetch(`https://api.openalex.org/works?search=${encodeURIComponent('"' + p.replace(/["\u201c\u201d]/g, '') + '"')}&per-page=1&select=id`, { headers: { 'User-Agent': 'PlagCheck/1.0' }, signal: AbortSignal.timeout(8000) });
        if (r.status === 429) { await new Promise((z) => setTimeout(z, 1200)); continue; }
        if (!r.ok) return null;
        return (await r.json()).meta?.count ?? null;
      } catch { return null; }
    }
    return null;
  };
  const counts = [];
  for (let i = 0; i < w.length; i += 8) counts.push(...(await Promise.all(w.slice(i, i + 8).map(one))));
  res.status(200).json({ counts });
}

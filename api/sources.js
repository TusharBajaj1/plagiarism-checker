import { activeSources, SOURCES } from '../lib/sources.js';
export default function handler(req, res) {
  const on = new Set(activeSources().map((s) => s.id));
  res.status(200).json(SOURCES.map((s) => ({ id: s.id, name: s.name, kind: s.kind, enabled: on.has(s.id), needsKey: s.needsKey })));
}

// Local dev server (run with `npm run dev`). Deliberately NOT named server.js/index.js/app.js: Vercel treats
// those at the repo root as the app's backend entrypoint and would route every request to it.
// Local dev server: serves public/ and routes /api/* to the same handlers Vercel runs.
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { pathToFileURL } from 'node:url';
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml' };
createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  if (url.pathname.startsWith('/api/')) {
    try {
      const mod = await import(pathToFileURL(join(process.cwd(), url.pathname + '.js')).href);
      let body = ''; for await (const c of req) body += c;
      req.body = body ? JSON.parse(body) : undefined;
      res.status = (c) => { res.statusCode = c; return res; };
      res.json = (o) => { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(o)); };
      return await mod.default(req, res);
    } catch (e) { res.statusCode = 500; return res.end(JSON.stringify({ error: String(e) })); }
  }
  const p = normalize(url.pathname === '/' ? '/index.html' : url.pathname);
  try { const d = await readFile(join('public', p)); res.setHeader('content-type', MIME[extname(p)] ?? 'application/octet-stream'); res.end(d); }
  catch { res.statusCode = 404; res.end('not found'); }
}).listen(process.env.PORT ?? 3000, () => console.log('http://localhost:' + (process.env.PORT ?? 3000)));

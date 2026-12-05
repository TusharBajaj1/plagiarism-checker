// Safe download + text extraction for open-access PDFs / JATS XML.
// SSRF guard: https only, public IPs only (checked before every hop), size + time caps.
import dns from 'node:dns/promises';
import net from 'node:net';
import { extractText, getDocumentProxy } from 'unpdf';
import { cleanText } from './shared.js';

const UA = 'PlagCheck/1.0 (research plagiarism checker)';
const MAX_PAGES = 120;

export function isPrivateIp(ip) {
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split('.').map(Number);
    return a === 0 || a === 10 || a === 127 || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || a >= 224;
  }
  if (net.isIPv6(ip)) {
    const x = ip.toLowerCase();
    return x === '::' || x === '::1' || x.startsWith('fc') || x.startsWith('fd') || x.startsWith('fe8') || x.startsWith('fe9') ||
      x.startsWith('fea') || x.startsWith('feb') || x.startsWith('::ffff:');
  }
  return true;
}

async function assertPublic(u) {
  const url = new URL(u);
  if (url.protocol !== 'https:') throw new Error('https only');
  if (url.port && url.port !== '443') throw new Error('port not allowed');
  if (net.isIP(url.hostname)) throw new Error('IP literals not allowed');
  const addrs = await dns.lookup(url.hostname, { all: true });
  if (!addrs.length || addrs.some((a) => isPrivateIp(a.address))) throw new Error('blocked host');
  return url;
}

export async function fetchPublic(u, { maxBytes = 12_000_000, timeout = 12000 } = {}) {
  let url = u;
  for (let hop = 0; hop < 4; hop++) {
    await assertPublic(url);
    const r = await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(timeout), headers: { 'User-Agent': UA, Accept: 'application/pdf,application/xml,text/xml;q=0.9,*/*;q=0.5' } });
    if (r.status >= 300 && r.status < 400 && r.headers.get('location')) { url = new URL(r.headers.get('location'), url).href; continue; }
    if (!r.ok) throw new Error('HTTP ' + r.status);
    if (Number(r.headers.get('content-length') || 0) > maxBytes) throw new Error('file too large');
    const reader = r.body.getReader(), chunks = [];
    let total = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.length;
      if (total > maxBytes) { reader.cancel(); throw new Error('file too large'); }
      chunks.push(value);
    }
    return Buffer.concat(chunks);
  }
  throw new Error('too many redirects');
}

export async function toText(buf) {
  let text;
  if (buf.subarray(0, 5).toString('latin1').startsWith('%PDF')) {
    const pdf = await getDocumentProxy(new Uint8Array(buf));
    if (pdf.numPages > MAX_PAGES) throw new Error(`too long (${pdf.numPages} pages)`);
    text = (await extractText(pdf, { mergePages: true })).text;
  } else {
    const s = buf.toString('utf8');
    if (!/<article|<\?xml/.test(s.slice(0, 600))) throw new Error('not a PDF or XML article');
    const body = (s.match(/<body[\s\S]*<\/body>/) ?? [s])[0];
    text = body.replace(/<xref[\s\S]*?<\/xref>/g, ' ').replace(/<\/(p|title|sec)>/g, '\n\n').replace(/<[^>]+>/g, ' ').replace(/&[a-z#0-9]+;/gi, ' ');
  }
  return cleanText(text).slice(0, 400000);
}

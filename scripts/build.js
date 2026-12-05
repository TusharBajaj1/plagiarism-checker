// Copies shared code and browser-side libraries into public/ (served statically).
import { cpSync, mkdirSync } from 'node:fs';
mkdirSync('public/vendor', { recursive: true });
cpSync('lib/shared.js', 'public/shared.js');
cpSync('node_modules/pdfjs-dist/build/pdf.min.mjs', 'public/vendor/pdf.min.mjs');
cpSync('node_modules/pdfjs-dist/build/pdf.worker.min.mjs', 'public/vendor/pdf.worker.min.mjs');
cpSync('node_modules/mammoth/mammoth.browser.min.js', 'public/vendor/mammoth.browser.min.js');
console.log('build ok');

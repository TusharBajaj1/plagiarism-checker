# Research Plagiarism Checker

Web portal that checks a manuscript (PDF, DOCX, TXT or pasted text) against open scholarly databases.

- The document is split into ~150-word chunks. Each chunk gets a % match score.
- The overall score is the average of the chunk scores. Chunks are ranked so the worst passages are revised first.
- Ranges (edit `BANDS` in `lib/shared.js`): Low 0-10%, Medium 10-25%, High 25-50%, Critical 50%+.
- Matching: 5-word shingles; only runs of 8+ consecutive matching words count. Reference lists, citation markers and (optionally) quotes are ignored.

## Sources
No key needed: OpenAlex, Crossref, arXiv, Europe PMC, DOAJ, HAL, INSPIRE-HEP, Zenodo.
Optional (set env var): CORE (`CORE_API_KEY`, full text), Semantic Scholar (`S2_API_KEY`).

## Run
```bash
npm install
npm run dev     # http://localhost:3000
npm test
```

## Deploy
Vercel: import the repo. `vercel.json` already sets the build command, output directory and function timeout.

## Limits
- Compares against abstracts (full text only via CORE), so copying from paywalled body text is not detected.
- Detects copied wording, not paraphrase.
- One sentence per chunk is sent as a search query to the databases above.

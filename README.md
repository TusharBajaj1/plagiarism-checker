# VerifYour!

A plagiarism checker for research manuscripts.

Web portal that checks a manuscript (PDF, DOCX, TXT or pasted text) against open scholarly databases.

- The document is split into ~150-word chunks. Each chunk gets a % match score.
- The overall score is the average of the chunk scores. Chunks are ranked so the worst passages are revised first.
- Ranges (edit `BANDS` in `lib/shared.js`): Low 0-10%, Medium 10-25%, High 25-50%, Critical 50%+.
- Matching: 5-word shingles; only runs of 8+ consecutive matching words count. Reference lists, citation markers and (optionally) quotes are ignored.

## How it checks
1. **Search** each chunk in the databases below (1-3 queries per chunk, set by *Search depth*).
2. **Full text:** the most relevant open-access papers (PDF or XML) are downloaded once each and every chunk is compared against them in the browser.
3. **Your own files:** optional reference papers are read in the browser and compared locally. They are never uploaded.

| Depth | Queries per chunk | Results per source | Full texts downloaded |
|---|---|---|---|
| Quick | 1 | 8 | 0 |
| Standard | 2 | 15 | 12 |
| Thorough | 3 | 25 | 30 |

## Sources
No key needed: OpenAlex, Crossref, arXiv, Europe PMC, PLOS (full text), OpenAIRE, DOAJ, HAL, INSPIRE-HEP, Zenodo.
Optional (set env var in Vercel): `CORE_API_KEY` (CORE, full text), `S2_API_KEY` (Semantic Scholar).

**CORE limits** (from its docs): free key = 1,000 tokens/day, 25/min (5,000/day, 10/min for academic registrations). A simple query costs 1 token, complex ones 3-5. Unauthenticated calls get 100 tokens/day and no full text. This tool therefore sends **one** CORE query per chunk, regardless of search depth, and the key's daily budget is shared by everyone using your deployment. A 40-chunk check uses about 40-80 tokens.

How CORE behaves (verified against the live API): it searches **metadata** (title/abstract), not paper bodies. A quoted phrase from a paper's body returns 0 hits, so CORE cannot find a source from a body sentence. What it adds is the **full text of the papers it does find**, so copying from the body of a paper that is retrieved by topic is caught. The adapter queries `kw1 AND kw2 ... kw6`, falling back to 4 keywords.
Not used: Sci-Hub (unauthorised copies of paywalled papers), DBLP (bot check), OSF (no relevance ranking), Internet Archive Scholar (rate limits).

## Run
```bash
npm install
npm run dev     # http://localhost:3000
npm test
```

## Deploy
Vercel: import the repo. Node 22 is pinned in `package.json`; `dev-server.js` is local-only and must not be renamed to `server.js` (Vercel would run it as the backend). `vercel.json` already sets the build command, output directory and function timeout.

## Limits
- Most sources are compared by abstract. Body text is only checked for open-access papers that were downloaded, PLOS, CORE, and files you upload. A low score is not proof of originality.
- Detects copied wording, not paraphrase.
- A few sentences per chunk are sent as search queries to the databases above. `/api/fulltext` only fetches public https hosts (SSRF-guarded, size and time limited).
- Free APIs rate-limit; failed sources are listed under "Database status" in the report.

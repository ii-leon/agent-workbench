---
name: web-research
description: Search, verify and synthesize internet information before making claims or design decisions.
---
# Web research

Use `web_search` whenever the answer depends on current facts, library versions, API behavior, pricing, browser support or design trends. Do not rely on memory for anything that may have changed.

## Workflow
1. Turn the need into 1-3 focused queries. Search broad first, then narrow.
2. Prefer primary sources: official docs, standards bodies, original product sites, reputable publications.
3. Open the 1-3 most relevant results with `web_fetch` and read the actual text. A snippet is not enough for a decision.
4. Cross-check important claims with a second independent source.
5. When sources conflict, say so and choose the one closest to the primary source or most recent.

## Search strategy
- Use `web_search` first. It uses configured search APIs and free fallbacks, including Google News RSS; free fallbacks run in parallel with a short timeout and an identical query is cached for five minutes.
- If a result already answered the question, stop searching. Repeated identical searches are wasted work and return a cached result.
- If `web_search` is weak, go directly to primary sources you already know: official docs, GitHub repos, package registries, standards bodies, government or company pages.
- For news and recent events, rely on `web_search`/Google News RSS (`https://news.google.com/rss/search?q=...&hl=...&gl=...&ceid=...`) and reputable publication feeds.
- For a known site, use its own search, RSS feed, sitemap or documentation index instead of a general search engine.
- Use the browser only when the page must be rendered, interacted with, or visually checked. Do not open a search engine just to copy snippets.
- If a search result URL is enough, use `web_fetch` instead of a browser.

## Human-only barriers
- Do not solve, bypass or automate around CAPTCHA, reCAPTCHA, image challenges, anti-bot checks, or login walls that require a human.
- If a human-only step appears, report it plainly with the URL and stop that research path. Continue with `web_search`, APIs, RSS, direct sources or another query.
- Never claim a page was verified if the challenge prevented access.

## Output rules
- Never present a guess as a fact.
- In the final summary, mention the sources you actually used with their URLs when external facts shaped the result.
- If a search has no useful results, say so plainly and continue with safe, well-established defaults.
- For design work, research real examples, then adapt them. Do not copy a site pixel for pixel.

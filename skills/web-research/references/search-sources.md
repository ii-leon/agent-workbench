# Search source notes

## Browser automation boundaries
- Source: https://awesomeskill.ai/blog/browser-automation-skills-2026
- Useful rule: choose real browsers only for rendered/interactive pages, and stop at rate limits, permissions or human-only barriers.

## Google News RSS
- Source: https://hushread.com/blog/google-news-rss-search-feeds
- Query format: `https://news.google.com/rss/search?q=...&hl=...&gl=...&ceid=...`
- The `hl`, `gl` and `ceid` values must describe a valid Google News edition, for example `hl=ar&gl=SA&ceid=SA:ar`.
- RSS results include title, link, publication date and source, which is enough for `web_search` snippets without rendering a search engine.

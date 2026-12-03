# Common site patterns

Use these as reusable shapes, never as brand-specific scripts. The goal is to recognize a site type quickly, choose one cheap observation, act in one batch, verify, and stop.

## Learning loop for an unfamiliar site

1. Read the user's exact outcome and stopping condition.
2. `inspect` once. Collect URL, title, `Controls`, `Data hooks`, layout boxes, console/page/failed requests.
3. Classify the page by shape: marketing page, dashboard, auth/OAuth, commerce, docs, social, media, forms, maps, canvas/game, local dev app.
4. Act with the narrowest stable selector. Use text only when ids/data hooks are absent. Use coordinates from `mouse-control` only for visual-only targets.
5. Verify the resulting URL, DOM text, control state, table row, receipt, or one screenshot. Do not treat a click itself as success.
6. If a durable, non-obvious behavior will help future tasks, save a short generic lesson in user memory. Do not create a site-specific skill unless the user asks for one.

## Marketing / landing pages

- Navigation: header links, language switcher, hero CTA, footer links.
- Goal is usually to find a URL or confirm text. Prefer `read` on the CTA anchor over clicking blindly.
- CTAs often use `target="_blank"`. After clicking, call `tabs`, switch, and verify the new URL.

## Dashboards / admin panels

- Look for sidebar nav `[role="navigation"]`, search inputs, filters, tables, status pills, and action menus.
- Prefer a search/filter over pagination scraping. Verify with a table row or detail URL.
- Destructive actions (delete, suspend, revoke, billing) require explicit user intent.

## OAuth / connect / invite flows

- Target selectors: `a[href*="oauth2/authorize"]`, `a[href*="/authorize"]`, buttons labeled Invite, Add, Connect, Install, دعوة, إضافة, ربط.
- Read the actual `href`; do not guess a provider URL from the brand.
- Stop at provider login/authorization. Do not type credentials or press Authorize unless explicitly asked.
- A completed click means "reached the provider", not "connected the app".

## Commerce / pricing

- Variants and prices often live in data hooks such as `[data-price]`, `[data-monthly]`, `[data-annual]`.
- Verify with DOM text, not OCR.
- Never purchase, subscribe, apply a coupon with real value, or enter payment details without explicit instruction.

## Docs / API references

- Use the site's docs search and version selector first.
- Verify the version in the URL or a `.version` element before quoting behavior.
- Copy code blocks from DOM text; open the canonical docs page in the final answer.

## Social / community / messaging

- Locate composer, post button, thread, reaction, and modal controls via `Controls` or `aria-label`.
- Do not post, comment, like, react, follow, or send messages unless the user explicitly asks.
- Infinite feeds: scroll with `wheel`, then re-inspect; do not keep scrolling without a target.

## Media / video / audio

- Use player controls and keyboard shortcuts (`Space`, arrows) through `keyboard` when selectors are hidden.
- For timestamps or visible state, use one screenshot. Avoid repeated screenshots during playback.

## Maps / travel / data visualizations

- Search box plus results list is more reliable than clicking the map.
- Coordinates and hover-only labels need `mouse-control`.
- Verify names/addresses from the results DOM, not from map pixels alone.

## Forms and multi-step wizards

- `inspect` once for required fields and validation messages.
- Batch fill/select/check in one `interact`, then read the receipt or confirmation URL.
- Never invent personal, payment, or credential data. Ask once if a required value is missing.

## Canvas, games, sliders, custom editors

- Apply `mouse-control`: screenshot → coordinate → `mousedown`/`mouse_move`/`mouseup` → verify changed state.
- Coordinates are legitimate here because selectors do not describe canvas pixels.

## Local dev sites

- Use `project_server action=info` and the dedicated gateway URL.
- After starting a dev server, `project_server action=register` binds only that port.
- The browser may still navigate to any `http(s)` destination; the gateway is for safe preview exposure.

## Stop conditions

- Human-only step, CAPTCHA, login wall requiring the user's account, payment, irreversible account change, or unclear destructive action: report and stop.
- Two failed attempts on the same goal: re-inspect once, change method, then stop if still blocked.
- The requested evidence exists: answer immediately in the user's language.

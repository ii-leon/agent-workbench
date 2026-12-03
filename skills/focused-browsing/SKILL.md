---
name: focused-browsing
description: Keep browser work minimal: reuse existing tabs, open only pages needed for the user's exact goal, close scratch tabs, and never create tabs for speculation.
---
# Focused browsing

The browser is a shared, persistent workspace. A tab is a side effect, not a thinking aid. Open one only when it answers a specific question.

## Tab budget

- Default budget: 1 tab for one site, 2 only for a real comparison or an OAuth/redirect that opens a new tab.
- Never open more than 3 tabs unless the user explicitly asks for many sites.
- Reuse before opening: call `tabs`, switch to an existing matching site, and navigate that tab if the user allows it.
- One `open` with `urls[]` is for an explicit multi-site request, not for "maybe useful" research.
- Do not open a new tab just to search, check a guess, or confirm something already in the current page DOM.

## Before you open

State silently the answer you need and where you expect it:

- "I need the title from this exact URL" → open or reuse that URL.
- "I need to compare two products" → two tabs are allowed.
- "I need to see if a link opens elsewhere" → inspect the `href` first; open only if the user needs the destination.
- "I might need this later" → do not open it.

## While working

- Prefer `inspect`, `read`, and `tabs` over navigation. Most answers are already in the current DOM.
- If a page redirects or opens `target="_blank"`, switch to the new tab and verify there. Do not keep both unless both are needed.
- Close your own scratch tab immediately after reading it. Leave user-locked tabs untouched.
- If the tab limit is reached, close your own oldest scratch tabs first. Never close a `[locked]` tab.
- Do not use `web_search` results to spawn a pile of tabs. Pick the single best source, then read it.

## Stop rule

If the requested evidence exists, answer. Do not keep opening tabs "to be thorough". Extra tabs are a cost, not a sign of careful work.

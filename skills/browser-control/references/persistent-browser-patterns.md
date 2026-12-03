# Persistent browser patterns used by this skill

These public sources were reviewed to shape the long-lived browser workflow. The workbench implementation is local and uses the built-in `browser` tool; it does not require installing these CLIs.

## Sources

- `anomalyco/browser-control` — https://github.com/anomalyco/browser-control/blob/main/skills/browser-control/SKILL.md
  - inspect → act → verify; snapshot/refs; register expected navigation before clicks; verify receipts, not HTTP 200.
  - named sessions and adopted tabs survive relay restarts; human-only steps (2FA/passkey/CAPTCHA/payment) are handed off, never bypassed.
- `microsoft/playwright-cli` — https://github.com/microsoft/playwright-cli/blob/main/skills/playwright-cli/SKILL.md
  - `tab-list`, `tab-new`, `tab-select`, `tab-close`; `open --persistent`; snapshots with compact refs; console/requests for diagnosis.
  - https://playwright.dev/docs/getting-started-cli — browser sessions persist cookies/storage between calls when the profile is persistent.
- `browser-use` — https://github.com/browser-use/browser-use/blob/main/skills/browser-use/SKILL.md
  - daemon keeps the browser alive across CLI invocations; first navigation uses a new tab, later calls reuse the attached tab.
  - keep one working tab per site/task; do not leave duplicates; close only task-created tabs that are no longer needed.
- `freebuff-browser-skill` — https://github.com/mikee-ai/freebuff-browser-skill
  - one long-lived daemon holds the real browser; each CLI call is one small action; profile keeps logins across restarts.
  - `tabs / tab-new / tab-close`, `snapshot` with uids, `logs` for console and failed network requests.
- `agent-browser-session` — https://github.com/BUNotesAI/agent-browser-session
  - persistent userDataDir and named tabs; daemon is shared and “close” is disabled for agents so one agent cannot interrupt others.
- `openai/skills` playwright-interactive — https://github.com/openai/skills/blob/main/skills/.curated/playwright-interactive/SKILL.md
  - reuse the same Playwright handles across iterations; reset only as recovery, not routine cleanup.

## Adopted rules

1. Browser lifetime is the workbench lifetime, not the task lifetime.
2. Tabs, cookies and history persist across chats and server restarts.
3. Reuse matching tabs; open new tabs only for real parallel work; never leave zero tabs.
4. Any `http(s)` destination is navigable. The hardened gateway protects exposed dev-server ports; it is not a browser destination filter.
5. Inspect once, act in a batch, verify the exact changed state, then stop.
6. Prefer DOM facts and `Controls` for interaction; use pixels only when layout or visual state matters.
7. Human-only prompts are reported and handed off, never bypassed.
8. Screenshots are temporary and are deleted by the agent with `cleanup_screenshots` once they are no longer needed.

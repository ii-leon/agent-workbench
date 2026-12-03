---
name: token-efficiency
description: Work frugally by reusing prior tool results, avoiding duplicate reads/screenshots/searches, and keeping tool output small.
---
# Token efficiency

Use this skill on every run. The goal is to spend tokens on decisions and implementation, not on repeating work.

## Core rule

Before calling any tool, ask: "Will this produce information I do not already have?" If not, skip it. Identical calls with identical arguments are cached by the runtime and are always a mistake.

## Files

- Start with `list_files` or `grep`, not broad reads.
- Use `grep` to locate the exact line, then `read_file` with `offset` and `limit`.
- Read a file once. After `edit_file` or `edit_lines`, trust the returned diff; do not re-read unchanged content.
- Never re-read the same file in the same run unless an edit or command changed it.

## Browser and screenshots

- One audit/inspect per page state.
- Reuse the first screenshot and its findings.
- Take a new screenshot only after a real interaction or a content change.
- Do not reopen the same URL just to look again.

## Web research

- One focused `web_search` per open question.
- Fetch only the result that actually answers it with `web_fetch`.
- Do not repeat a query or fetch the same URL twice.

## Questions

- Put all needed questions in one `ask_user` card.
- Do not ask in several rounds unless new information creates a genuine conflict.

## Output size

- Use tight `maxResults`, `maxChars` and `limit` values.
- Extract the answer from a tool result mentally; do not echo raw output in reasoning or the final summary.
- Stop investigating as soon as you have enough evidence to act.

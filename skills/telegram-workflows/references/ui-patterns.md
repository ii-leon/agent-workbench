# Telegram Web UI patterns

Selectors change between Telegram Web versions. Always call `browser action=inspect` first and trust `Controls` and `Data hooks`; the lists below are candidates to test, never assumptions.

## Search field

- Candidates: `input[placeholder="Search"]`, `#search-input`, `input[type="text"]`, an input inside the left sidebar.
- Use `fill` for a real input. Use `type` if inspect reports it as contenteditable.
- After typing, wait 300-800 ms, then inspect. Results may render asynchronously.
- Clear the field with `fill value=''` before switching back to normal chat browsing.

## Chat result

- Prefer `text=<Exact chat name>` from a real control in the result list.
- If the result is ambiguous, inspect the snippet/username and ask the user before opening.
- Avoid positional selectors such as `.chat-item:nth-child(3)`; Telegram reorders chats when new messages arrive.

## Message list

- Look for a scrollable region in `Data hooks` or the visible layout boxes from inspect.
- Use `browser action=read selector='<message-list-selector>'` for a narrow read instead of body text.
- `bodyText` is truncated; absence there is not evidence that a message is missing.
- For older history, scroll the message list region and re-inspect; do not scroll the whole page.

## Composer

- Candidates: `#message-input`, `.composer-input`, `[contenteditable="true"]`, `textarea`.
- Use `type` for contenteditable so Telegram receives sequential input events.
- Use `fill` for textarea/input.
- Prefer the labelled Send button from `Controls`. Common labels: `Send`, `button[aria-label="Send"]`, `.send-button`.
- If only keyboard sending is available, `press Enter` in the composer. Check whether the text wrapped to a new line before retrying.

## Menus and controls

- Open a message menu with the message's more button from `Controls` or a right-click on the message row.
- Use exact menu labels from inspect: `Reply`, `Forward`, `Pin`, `Unpin`, `Mute`, `Mark as unread`, `Copy`, `Delete`.
- For reactions, click the existing reaction button reported by inspect or use the message menu; choose the exact emoji only when the user specified it.
- A confirmation dialog is a stop point. Read it and confirm only when the user's request clearly covers that action.

## Recovery

- Login/2FA/CAPTCHA: switch control to the user and stop. Never request the value in chat.
- Empty or stale page: `browser action=reload visual=false`, then inspect again.
- Tab lost: call `telegram action=connect`; it reopens or focuses Telegram Web.
- Selector failure: re-inspect once and switch to a visible-text or Data-hook-based locator. Never repeat the identical failed call.
- Message not visible after send: inspect before retrying. Duplicate sends are worse than a delayed report.

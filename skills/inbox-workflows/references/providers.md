# Provider notes

Use these as capability shapes, not as brand-specific skill scripts.

## Email

- Gmail / Google Workspace: official API with read and modify scopes for mail and labels. Prefer read-only until the user asks to organize. No account password is needed.
- Outlook / Microsoft 365: official Graph API with delegated or application mail read/modify permissions. Scope to a mailbox and folder.
- IMAP / SMTP: works with host, port, account, and an app-specific credential. Verify TLS and store configuration outside the chat and outside memory notes.
- Generic webmail: operate only the signed-in browser session. Search within the mailbox instead of paging visually when search exists.
- In Agent Workbench, use Settings → Connections → Gmail for real Google OAuth in the user's own browser. The user enters Client ID and Redirect URI there; the token is stored locally, and the `gmail` tool can profile/list/read mail. Do not ask for a password or generate an OAuth demo page.
- Google OAuth redirect URIs require HTTPS for non-loopback hosts, so a public `http://IP:port/oauth2callback.html` will be rejected; only `localhost`/loopback HTTP or a real HTTPS domain is valid. With the current domain, use `https://systembot.cyou/oauth2callback.html`.
- While the Google Cloud app is in Testing mode, every Gmail account that will connect must be added under OAuth consent screen → Test users, otherwise Google returns `403 access_denied`. Sensitive Gmail scopes require verification before public use.
- Store OAuth Client ID/Secret server-side, admin-only and masked for other users. Never echo a Client Secret in chat, logs, memory notes or browser code; rotate it immediately if it was pasted into chat.
- Public OAuth verification URLs: `https://systembot.cyou/privacy.html` and `https://systembot.cyou/terms.html`. Add `systembot.cyou` to Authorized domains and publish the consent screen only after Google verification of sensitive Gmail scopes.

## Messaging

- Discord: official bot connection with permissions chosen per server. Reading history needs explicit channel access; deleting/managing messages needs extra permissions and explicit user intent. Do not automate personal accounts.
- Telegram: official bot API for chats where the bot is present. Do not join or scrape unrelated chats.
- Slack: official app scopes for channels and messages. Confirm the exact channel before posting.

## Organization map

- Gmail: label, mark read/unread, archive, star, move to trash.
- Outlook: flag, mark read/unread, move, categorize.
- Discord: pin, mark unread, mute, move to a thread, delete only when explicitly requested.
- Telegram/Slack: pin, mark unread, mute, save/bookmark where supported.

## Minimum information needed before connecting

1. Provider and account/workspace.
2. Read-only or read-write scope.
3. Which folders/channels/servers are in scope.
4. Whether the user will complete the provider approval in the browser or provide local configuration outside the chat.

# Browser approval checklist

Use this when the user chooses browser-based approval.

1. Confirm the provider and exact account/workspace/channel scope.
2. Open the official provider page from a known official site or a link the user provided. Do not guess OAuth or bot invite URLs.
3. Read the destination before clicking authorization or invite links.
4. In the preview, switch control to the user. Ask them to complete the provider flow themselves.
5. Wait for an explicit "done" from the user. Do not poll or continue during a login screen.
6. Take control back, then verify the signed-in identity and scope from the page DOM.
7. Proceed only with the requested read/organize task. If the visible account differs from the requested one, stop and ask.

## What is not possible in this mode

- A web session is not an API token and is not a bot connection.
- Discord, Telegram, and Slack bots require an application setup stored outside the chat.
- 2FA codes, recovery codes, and passwords must never be pasted into the conversation.

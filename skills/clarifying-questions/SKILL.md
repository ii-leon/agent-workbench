---
name: clarifying-questions
description: Ask focused, interactive questions before starting ambiguous work, using the ask_user tool and the user's language.
---
# Clarifying questions

Use this skill before starting a project, report, design or implementation when key requirements are missing and a wrong guess would waste significant work.

## When to ask

- Two interpretations would produce very different artifacts.
- The user's preference matters: scope, target audience, stack, materials, deliverable format, deadline.
- The task is broad ("ابحث عن مهمة..." / "build me something") and needs priorities.
- You cannot learn the answer from the workspace, web or tools.

Do not ask about things you can inspect yourself. Do not ask for permission in plain text; approvals are handled by the UI.

## How to use ask_user

1. Detect the conversation language. Arabic input means Arabic labels; otherwise English. Set `language` to `ar` or `en`.
2. Write a short `title` and a one-sentence `description` explaining why the answers matter.
3. Ask 2-5 questions, ordered broad to specific.
4. For each `choice` question, provide 2-4 options with a short `description`. Mark one sensible default with `recommended: true`. Use `multi: true` only when several options genuinely apply.
5. Always append a final `text` question for anything you did not anticipate. Keep it optional unless essential.
6. Submit and wait. The tool returns the user's answers as the tool result.

## After the answers

- Treat the returned answers as authoritative.
- Restate the key decisions briefly in your plan.
- Continue the task immediately; do not ask the same thing again.
- If an answer is missing, pick a safe default, state it once, and proceed.

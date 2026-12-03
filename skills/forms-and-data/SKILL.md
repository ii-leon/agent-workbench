---
name: forms-and-data
description: Design usable forms with clear validation, states and feedback.
---
# Forms and data

## Structure
- Group related fields with `fieldset` and `legend` when appropriate.
- One column is usually faster to complete than two.
- Put labels above inputs; placeholders are examples, not labels.
- Keep helper text close to the field it describes.

## Inputs
- Use the correct `type`: email, tel, url, number, date.
- Set `autocomplete` for common fields.
- Touch targets at least 44px tall.
- Show a clear focus ring that matches the design system.

## Validation
- Validate on blur and on submit, not on every keystroke.
- Error messages must say what is wrong and how to fix it.
- Place errors next to the field and move focus to the first invalid field on submit.
- Preserve everything the user already typed when an error occurs.

## Feedback
- Show a loading state on submit and disable double submission.
- Show a concrete success message, not just "Done".
- For fake/demo forms, say clearly that nothing is sent to a server.

## Tables and lists
- Use real `<table>` with `<th scope="col">` for tabular data.
- Provide empty states and count summaries.

---
name: site-verification
description: Verify a generated site before declaring the task complete.
---
# Site verification

Never finish with "it should work". Prove it.

## Checklist
1. Call `inspect_site` and fix every broken local reference.
2. Confirm an `index.html` exists at the workspace root, or state clearly why it does not.
3. Read back at least one file you wrote to confirm the final content is what you intended.
4. If a `package.json` exists, run the install/build/test commands that are defined.
5. If the site needs a server, start it and include the exact URL such as `http://localhost:5173` in the final summary so the preview tunnel can connect.
6. Check the responsive breakpoints mentally at 375px, 768px and 1440px.
7. Check that every link, button and form has a real behavior or an honest placeholder.

## Common failures
- CSS file referenced but never created.
- Image paths using the editor's absolute path instead of workspace-relative paths.
- Build passing but the page blank because of a JS runtime error.
- A dev server that was never started, so there is nothing to preview.

## Finishing
Call `finish_task` only after these checks. The summary must say what was built, what was verified, and the preview URL if a server was started.

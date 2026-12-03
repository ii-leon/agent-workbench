# Mouse-control research notes

## Microsoft playwright-cli skill
- Source: https://github.com/microsoft/playwright-cli/blob/main/skills/playwright-cli/SKILL.md
- Docs: https://playwright.dev/docs/getting-started-cli
- Useful commands: `mousemove <x> <y>`, `mousedown [button]`, `mouseup [button]`, `mousewheel <dx> <dy>`.
- Key rule: move the pointer over the target before scrolling, because the element under the pointer receives the wheel event.
- Skill design lesson: keep concise commands and load the skill on demand instead of dumping a large browser schema into context.

## Playwright MCP vision tools
- Source: https://playwright.dev/mcp/introduction
- Useful tools: `browser_mouse_move_xy`, `browser_mouse_click_xy`, `browser_mouse_drag_xy`, `browser_mouse_down`, `browser_mouse_up`, `browser_mouse_wheel`.
- Accessibility snapshots with element refs are preferred; coordinate mouse tools are the fallback for visual-only targets.

## Browser computer use pattern
- Source: https://github.com/anthropics/claude-quickstarts/tree/main/browser-use-demo
- Browser automation can accept either element refs or coordinates.
- Mouse actions include click variants, hover, drag, fine-grained down/up, scroll, screenshot, wait, and keyboard input.
- Prefer element refs; use coordinates only where refs cannot describe the target.

## opencode mouse mapping already available
- `browser` actions: `mouse`, `mouse_move`, `mouse_click`, `mousedown`, `mouseup`, `dblclick`, `rightclick`, `wheel`, `mouse_wheel`, `keyboard`, `keypress`, `drag`.
- Multi-step flows use `interact` with a `steps[]` array.
- The CDP preview mirrors the live tab; the agent drives the real Playwright mouse inside that tab.

---
name: mouse-control
description: Coordinate-level mouse and keyboard control for custom UI, canvas, drag/drop, sliders, hover menus and pages where selectors are not enough.
---
# Mouse control

The persistent browser already has a real mouse and keyboard. Use them through the `browser` tool; do not invent a separate browser or ask the user to move the pointer.

## Rule: selectors first, coordinates second

1. Try `id`, `Controls`, `Data hooks`, then semantic text such as `text=Invite the Bot`.
2. Use mouse coordinates only when the target has no usable selector: canvas, game area, image map, custom slider, drag surface, overlay, or a menu that appears only on hover.
3. After any mouse action, verify with `read`, `inspect`, URL change, control state, or one screenshot. A moved pointer is not an outcome.

## Available mouse actions

- `browser action=mouse x=... y=...` moves the pointer; add `click: true` in `interact` steps to click at that point.
- `browser action=mouse_move x=... y=...` hovers a coordinate; useful for tooltip and dropdown discovery.
- `browser action=mouse_click x=... y=...` left-clicks a coordinate. Add `button: "right"` or use `rightclick` for context menus.
- `browser action=dblclick x=... y=...` double-clicks a coordinate.
- `browser action=mousedown x=... y=...` then `mouse_move`, then `mouseup` performs a manual drag.
- `browser action=wheel deltaX=0 deltaY=500` scrolls; negative `deltaY` scrolls up. Move the pointer over the target area first.
- `browser action=drag from="..." to="..."` is preferred for normal selector-based drag/drop.
- `browser action=keyboard key=Enter` or `text=...` handles keys and typing after a coordinate click focuses an element.

## Batch pattern

Use one `interact` call for dependent steps:

```json
{
  "action": "interact",
  "visual": false,
  "steps": [
    { "action": "mouse_move", "x": 820, "y": 430 },
    { "action": "screenshot", "name": "hover-menu" },
    { "action": "mouse_click", "x": 820, "y": 430 },
    { "action": "read", "selector": "body" }
  ]
}
```

For a slider or canvas drag:

```json
{
  "action": "interact",
  "visual": false,
  "steps": [
    { "action": "mousedown", "x": 240, "y": 500 },
    { "action": "mouse_move", "x": 620, "y": 500 },
    { "action": "mouseup", "x": 620, "y": 500 },
    { "action": "read", "selector": "#value" }
  ]
}
```

## Finding coordinates

- Call `inspect` first for layout boxes. It reports element rectangles when available.
- If the target is purely visual, take one `screenshot`, use the attached image/pixels to locate the point, then move the mouse.
- The live preview is a locked mirror while the agent is acting. The user can take control only after the run ends; do not wait for them.

## Popups and new tabs

- A `target="_blank"` link may open a new browser tab without changing the current URL.
- After clicking such a link, call `tabs`. If a new tab exists, call `tab_switch` to it, then verify the URL.
- Do not assume the click failed just because the current tab stayed on the same page.

## Boundaries

- Do not use coordinates to click through consent, payment, permission, delete, wallet signature, or OAuth authorization unless the user explicitly asked for that exact action.
- If a human-only step appears, report it and stop.
- Keep at most 8 tabs and at least one tab open.

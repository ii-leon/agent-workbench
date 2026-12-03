---
name: accessible-frontend
description: Build interfaces usable by keyboard, screen readers and people with low vision.
---
# Accessible frontend

Accessibility is a baseline requirement, not an extra.

## Semantics
- Use real elements: `button`, `a`, `nav`, `main`, `section`, `header`, `footer`, `label`, `input`.
- Never use a `div` with a click handler as a button.
- Give every icon-only button an `aria-label`.
- Use one `h1` per page and do not skip heading levels.

## Keyboard and focus
- Every interactive element must be reachable with Tab in a logical order.
- Never remove focus outlines; restyle them with `:focus-visible` using a 2px high-contrast ring.
- Modals must trap focus and close with Escape.

## Contrast and motion
- Body text contrast at least 4.5:1, large text 3:1.
- Do not rely on color alone to communicate state; add text or icons.
- Honor `prefers-reduced-motion: reduce` by disabling transitions and parallax.

## Forms
- Associate every input with a visible `<label>`.
- Use `aria-describedby` for hints and `aria-invalid` for errors.
- Announce validation results in a live region.

## Images
- Meaningful images get descriptive `alt`; decorative images get `alt=""`.

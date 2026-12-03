---
name: visual-polish
description: Add depth, texture and refined details that make an interface feel premium.
---
# Visual polish

Polish is the difference between "works" and "beautiful". Apply it after structure is correct.

## Depth
- Use 2-3 elevation levels only: subtle card shadow, raised hover shadow, modal shadow.
- Shadows should be soft and layered, e.g. `0 1px 2px rgba(0,0,0,.06), 0 12px 32px rgba(0,0,0,.10)`.
- Add a 1px border with low-opacity color to define edges instead of heavy borders.

## Color and texture
- Use a base surface, a raised surface and a subtle accent surface. Avoid a flat single background.
- Gradients should be quiet and purposeful: one accent gradient, not rainbow backgrounds.
- Add a faint radial glow or grid pattern behind heroes for atmosphere.

## Details
- Round corners consistently: small controls 8px, cards 14-18px, modals 20px.
- Add thin accent lines, small uppercase labels with letter-spacing, and icon chips.
- Align icons optically with text, never slightly high or low.
- Use image masks, overlays and aspect-ratio containers instead of stretched images.

## Restraint
- Pick one "hero moment" per page. If everything shines, nothing does.
- Keep motion under 250ms for small interactions and 400-600ms for page-level transitions.
- Respect `prefers-reduced-motion`.

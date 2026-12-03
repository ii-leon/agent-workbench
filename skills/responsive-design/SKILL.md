---
name: responsive-design
description: Make layouts work beautifully from 320px phones to large desktops.
---
# Responsive design

Design mobile-first. Add complexity only when there is room for it.

## Breakpoints
Use content-driven breakpoints, typically 480, 640, 768, 1024, 1280. Do not target specific device brands.

## Techniques
- Prefer `clamp()` for fluid type: `font-size: clamp(2rem, 4vw, 3.6rem)`.
- Use `grid-template-columns: repeat(auto-fit, minmax(240px, 1fr))` for card grids.
- Use `minmax(0, 1fr)` on flex children to prevent text overflow.
- Let images be `max-width: 100%; height: auto;` or use `aspect-ratio`.
- Replace multi-column layouts with a single column before text becomes narrow.

## Navigation
- Below ~760px, collapse the nav into a accessible menu button with `aria-expanded`.
- Never hide content on mobile without giving an alternative way to reach it.

## Testing checklist
- Check 320px, 375px, 768px, 1024px and 1440px widths.
- No horizontal scrolling.
- Tap targets at least 44x44px.
- Text remains readable without zoom.

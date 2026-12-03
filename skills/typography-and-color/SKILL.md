---
name: typography-and-color
description: Choose type scales and color systems that look intentional and professional.
---
# Typography and color

## Type scale
Define 6-8 sizes as tokens, for example: 12, 14, 16, 20, 28, 40, 56, 72. Use `clamp()` for large display sizes.

## Font pairing
- One expressive display font + one highly readable body font is enough.
- If using a single family, vary weight and size instead of adding a second font.
- Always include fallbacks and `font-display: swap`.

## Color system
- Base: background, surface, surface-raised, text, muted-text, border.
- Accent: one primary, one supporting, one semantic success/warning/danger set.
- Build tints from one hue rather than picking unrelated colors.
- Use 60/30/10 distribution: dominant background, supporting surfaces, small accent area.

## Contrast
- Test text against its actual background, including transparent overlays.
- Muted text must still be readable; low contrast is not subtlety.
- On colored buttons, use a text color with at least 4.5:1 contrast.

## Common mistake
Random gradients plus three unrelated accent colors. Pick a palette, write it as variables, and use only those variables.

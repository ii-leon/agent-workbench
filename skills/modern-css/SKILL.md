---
name: modern-css
description: Use current CSS features to build robust layouts with less code.
---
# Modern CSS

Prefer platform features over JavaScript for layout and theming.

## Essentials
- Custom properties for all colors, radii, spacing and shadows. Define them in `:root`.
- Logical properties for international layouts: `margin-inline`, `padding-block`, `inset-inline-start`.
- `clamp()`, `min()`, `max()` for fluid sizing.
- `aspect-ratio` for media placeholders.
- `gap` instead of margins between grid/flex children.
- `:is()`, `:where()`, `:has()` to reduce selector repetition.

## Layout patterns
- `display: grid` with named areas for full page structure.
- `auto-fit` + `minmax()` for responsive card grids.
- `position: sticky` for headers and section labels.
- Container queries when a component must adapt to its parent, not the viewport.

## Theming
- Define semantic tokens such as `--bg`, `--surface`, `--text`, `--muted`, `--accent`, `--border`.
- Switch themes by overriding tokens on `[data-theme="dark"]`, not by rewriting components.

## Hygiene
- Avoid `!important`, fixed pixel heights on text containers, and absolute positioning for page layout.
- Keep specificity low and class-based.

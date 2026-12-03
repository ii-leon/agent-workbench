---
name: dark-mode-and-theming
description: Implement coherent light and dark themes using semantic design tokens.
---
# Dark mode and theming

## Token model
Define semantic variables, never raw colors throughout components:

```
--bg, --surface, --surface-2, --text, --muted, --border, --accent, --accent-soft
```

Override them under `[data-theme="dark"]` or `@media (prefers-color-scheme: dark)`.

## Dark mode rules
- Do not just invert. Dark surfaces need their own elevation scale: #0b0d14, #12151f, #1a1e2b.
- Reduce pure white text to #e7e9f2 to avoid glare.
- Accents often need slightly higher lightness and lower saturation on dark backgrounds.
- Borders become more important in dark mode; use low-opacity light borders instead of black.
- Shadows are weaker; use subtle glows or border contrast for elevation.

## Toggle
- Persist the user choice in `localStorage`.
- Support system preference as the default.
- Set `color-scheme` so native controls match.

## Verification
Check every state in both themes: hover, focus, disabled, error and success. A theme is only complete when all tokens are overridden.

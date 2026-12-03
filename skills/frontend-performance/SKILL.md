---
name: frontend-performance
description: Keep pages fast, light and smooth on ordinary devices and networks.
---
# Frontend performance

## Assets
- Use SVG for icons and simple illustrations. Inline critical SVGs when tiny.
- Use WebP or AVIF for photos with a JPEG fallback when needed.
- Always set `width` and `height` or `aspect-ratio` to avoid layout shift.
- Lazy-load below-the-fold images with `loading="lazy"`; eagerly load the hero image.

## CSS and JS
- Ship one small CSS file, not five overlapping frameworks.
- Remove unused libraries. A static page rarely needs React.
- Defer non-critical scripts with `defer` or `type="module"`.
- Avoid long chains of synchronous network requests on first paint.

## Fonts
- Prefer 2 weights per family.
- Use `font-display: swap` and preload only the primary font file.
- System fonts are acceptable when they match the design.

## Budgets for a typical landing page
- HTML under ~50KB.
- CSS under ~30KB gzipped.
- JS under ~100KB gzipped.
- Largest image under ~200KB.

## Verify
Run a build, open the preview, and check that the page renders before any script-driven content. Content must not depend entirely on JavaScript.

---
name: arabic-rtl
description: Build polished right-to-left Arabic interfaces with correct typography and layout.
---
# Arabic and RTL interfaces

## Direction
- Set `<html lang="ar" dir="rtl">` for Arabic pages, or `dir="auto"` for mixed user content.
- Use logical CSS properties: `margin-inline-start`, `padding-inline-end`, `border-inline-start`, `inset-inline-start`.
- Mirror arrows, chevrons and breadcrumb dividers. Do not mirror icons that are inherently directional like a clock.

## Typography
- Use a proper Arabic web font such as Cairo, Tajawal, IBM Plex Sans Arabic or Noto Kufi Arabic.
- Arabic text usually needs slightly larger line-height (1.8-2.0) and letter-spacing near zero.
- Do not bold every heading; use weight contrast deliberately.
- Numbers and Latin words inside Arabic text should still read naturally; avoid breaking them mid-word.

## Layout details
- Right-align body copy by default.
- Place primary navigation and branding on the right in RTL.
- Form labels align right; inputs keep text aligned right.
- Keep mixed-direction URLs and code in `dir="ltr"` with `unicode-bidi: isolate`.

## Quality check
- Screenshot mentally at desktop and mobile: nothing should look like a mirrored English page with broken spacing.
- Verify that lists, icons, tooltips and breadcrumbs all follow the reading direction.

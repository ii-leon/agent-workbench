---
name: ui-design-fundamentals
description: Core layout, hierarchy and spacing rules for professional-looking interfaces.
---
# UI design fundamentals

Every screen needs a clear visual hierarchy. Decide what the user should notice first, second and third before writing markup.

## Layout
- Use a consistent container width (1100-1200px) with generous side gutters.
- Build with CSS Grid for page regions and Flexbox for alignment inside them.
- Establish a spacing scale: 4, 8, 12, 16, 24, 32, 48, 64, 96. Never use random gaps.
- Group related content inside cards or sections with shared padding and radius.

## Hierarchy
- One primary heading per section. Use a deliberate type scale instead of default browser sizes.
- Use contrast, size and whitespace to signal importance, not color alone.
- Keep line length between 45-75 characters for body text.

## Interaction
- Every clickable element needs a visible hover and focus state.
- Primary action per screen: one obvious button style. Secondary actions must be quieter.
- Empty, loading, success and error states are part of the design. Build them.

## Anti-patterns to avoid
- Default browser bullets, default blue links, default form controls left unstyled.
- Evenly spaced everything with no focal point.
- Walls of text with no headings or whitespace.
- Pure black text on pure white with no warmth or depth.

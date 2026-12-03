---
name: component-architecture
description: Structure front-end code into reusable, maintainable pieces.
---
# Component architecture

Build systems, not one-off pages.

## Organization
- Separate layout, sections and UI primitives. Example: `components/ui`, `components/sections`, `styles/tokens.css`.
- One responsibility per component. Pass data through props instead of duplicating markup.
- Keep styling close to the component or in a single organized stylesheet; do not mix both randomly.

## Data
- Put repeated content (nav items, features, testimonials, FAQ) in arrays and render with `.map()`.
- Give each rendered item a stable key.
- Keep date, currency and number formatting in small helper functions.

## State
- Keep state at the lowest common ancestor that needs it.
- For static sites, avoid a framework just to toggle a menu; a few lines of vanilla JS is enough.
- Persist only what the user needs across reloads.

## Naming
- Use consistent BEM-like or utility conventions. Never invent a new pattern halfway through.
- Name components by purpose, not appearance: `FeatureCard`, not `BlueBox`.

## Completion criteria
- No duplicated blocks longer than a few lines.
- Removing one component does not break unrelated ones.

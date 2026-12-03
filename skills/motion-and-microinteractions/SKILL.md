---
name: motion-and-microinteractions
description: Add tasteful motion and feedback without hurting performance or accessibility.
---
# Motion and microinteractions

Motion should explain change, not decorate everything.

## Where it helps
- Button hover: slight lift, background shift, icon nudge.
- Cards: subtle translateY on hover with a softer shadow.
- Accordion and tabs: height/opacity transition.
- Modal and drawer: fade + slide, 180-260ms.
- Page entry: staggered fade-up of hero elements, max 500ms total.

## Easing
- Standard ease: `cubic-bezier(.2,.8,.2,1)`.
- Enter: decelerate. Exit: accelerate.
- Avoid linear motion except for continuous spinners.

## Stagger
- Delay items by 60-90ms, cap at 5 items. Long staggers feel slow.

## Performance
- Animate only `transform` and `opacity`.
- Avoid animating `width`, `height`, `top` or `box-shadow` on many elements.
- Use `will-change` sparingly and remove it after animation.

## Accessibility
- Wrap decorative motion in `@media (prefers-reduced-motion: no-preference)` or disable it under `reduce`.
- Never autoplay looping motion that distracts from text.

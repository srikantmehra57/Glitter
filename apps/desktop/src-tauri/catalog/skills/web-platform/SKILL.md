---
name: web-platform
description: Build web UI with current, Baseline platform features and Core Web Vitals in mind, instead of outdated patterns and heavy libraries.
---

# Modern web platform

Browsers now ship much of what used to need a library. Reach for the platform
first, check its support, and enhance progressively.

## Check support first

Look up a feature's Baseline status (Widely available, Newly available, or
Limited) on MDN or web.dev before relying on it. For Newly available or Limited
features, guard with `@supports` or feature detection and keep a working
fallback. Respect the project's browserslist if it has one.

## Use the platform

| Need | Prefer | Instead of |
|---|---|---|
| Modal | `<dialog>` with `showModal()` | a div overlay, manual focus trap |
| Menu, tooltip, toast | `popover` attribute, `popovertarget` | z-index stacks, click-outside handlers |
| Positioning next to a trigger | CSS anchor positioning (with fallback) | measuring with JS on scroll |
| Component responsiveness | container queries (`@container`) | viewport media queries in components |
| Parent or sibling state | `:has()` | JS that toggles classes |
| Disabling a region | `inert` | `tabindex="-1"` on every child |
| Fluid sizing | `clamp()`, `min()`, `max()` | breakpoint ladders |
| Colour | `oklch()`, `color-mix()`, `light-dark()` | hand-picked hex variants |
| Layout | grid, `subgrid`, `gap` | margin hacks |
| Structure | nesting, `@layer`, logical properties | specificity battles, left/right pairs |
| Page and state transitions | View Transitions API | hand-rolled FLIP |
| Scroll effects | scroll-driven animations (`animation-timeline`) | scroll listeners |
| Long pages | `content-visibility: auto` | virtualizing everything |
| Form validity styling | `:user-invalid`, `:user-valid` | styling on every keystroke |

## Performance: Core Web Vitals

- **LCP ≤ 2.5s.** Find the LCP element. Make it discoverable in the HTML,
  `fetchpriority="high"` on it, never `loading="lazy"` above the fold. Serve
  AVIF or WebP with `srcset`/`sizes`. Preconnect to its origin. Cut
  render-blocking CSS and JS.
- **INP ≤ 200ms.** Keep event handlers short; move work off the critical path,
  yield between chunks (`scheduler.yield()` where available, otherwise
  `setTimeout`), avoid forced layout (read, then write), and debounce expensive
  input handlers. Ship less JavaScript.
- **CLS ≤ 0.1.** Set `width`/`height` or `aspect-ratio` on media, reserve space
  for late content, use `font-display` with metric-matched fallbacks, and never
  insert content above what the user is reading.

Measure with real data where you can (the `web-vitals` library, CrUX), and with
Lighthouse or the Performance panel locally.

## Forms

Correct `type`, `inputmode` and `autocomplete` tokens (`email`, `new-password`,
`one-time-code`, `street-address`), a visible `<label>` for every field, native
constraints (`required`, `pattern`, `min`) before custom code, and messages
linked with `aria-describedby`.

## Accessibility

Semantic elements first; ARIA only to fill a real gap. Every action works with a
keyboard, focus is visible with `:focus-visible`, contrast meets WCAG AA, targets
are at least 24×24 CSS px, and motion respects `prefers-reduced-motion`.

## Report

The platform features used with their Baseline status, the fallbacks in place,
and any vitals measured before and after.

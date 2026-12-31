---
name: design-review
description: Compare an implemented screen or component with its design reference and report every visual, copy, state and accessibility difference. Read-only unless asked. Use on "design review", "does this match the mockup", or after implementing a screen.
---

# Design review

The design reference named in `CLAUDE.md` or the task is authoritative.

1. **Both sides.** View the reference image itself. Capture the implementation at the reference's viewport, respecting
   the project's rule on browser or simulator runs; with no screenshot available, the whole result is
   `BLOCKED: no screenshots` plus the list of screens and states needed. Never review from code alone.
2. **Compare** region by region: layout, spacing, type, colour, radii, icons, copy, states (default, pressed, focused,
   disabled, loading, empty, error), behaviour.
3. **Widths:** 390 px phone and a wide desktop; no horizontal scroll or clipping.
4. **Accessibility:** contrast 4.5:1 for body text, touch targets at least 44 px, visible focus, labels, larger font
   sizes.
5. **Hygiene:** tokens instead of hardcoded values; shared components reused.
6. **Report** a table (area, reference, implementation, severity blocker/visible/minor, fix), a verdict and the
   screenshots it rests on. A recorded, approved deviation is not a gap; environment limits are "not checkable".

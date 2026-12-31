---
name: implement-design
description: Build a screen or component from a design reference with design tokens, all states, responsive and accessible, then compare with the reference. Use on "implement this design", "build this screen", "match the mockup".
---

# Implement a design

The reference is authoritative: no visual, copy or flow change without the user's approval.

1. View the reference. A link you cannot open: ask for an export.
2. Break it into regions, components and the states a picture does not show; ask about gaps that affect behaviour.
3. Reuse existing tokens and components; extend the token file instead of hardcoding values.
4. Build mobile first, semantic and accessible, with every state and real data wiring.
5. Copy goes through the project's translation mechanism.
6. Compare with `design-review` and fix differences; list any remaining deviation as a yes/no question.
7. `verify`, add component tests, report states covered and deviations. New styling dependencies need a reason.

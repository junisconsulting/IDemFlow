# Frozen areas get no features of their own, but carry what a core change needs

2026-12-01 · Accepted

The product focus of 2026-11-28 allowed only bug fixes in frozen areas. In practice core work
kept reaching into them: a new baseline category is the content of drift detection, which is
core, yet new categories were frozen (ADR 0021), and every category also shows in Tenant
Documentation and the config export, both frozen. A frozen area now gets no new features of
its own, but a core change may extend it where the change needs it. New baseline categories are
core; baseline apply stays frozen.

Considered options:

- **Thaw only Tenant Documentation and new categories**: fixes today's case, and the next core
  change that touches another frozen area hits the same wall.
- **Drop the frozen row**: no wall, but also no signal that Access Analyzer or Permission Check
  should not grow, which was the point of the product focus.

Consequences: "what a core change needs" is a judgment call; a review that finds a frozen area
gaining behaviour no core feature uses treats it as scope creep.

Amended 2026-12-06 (ADR 0026): frozen are now only Devices, SCIM, App Proxy, PIM Overview and CA Audit.

# The core is what "See, Watch, Clean up" promises

2026-12-06 · Accepted

IDemFlow's message moves from "lists plus a few lifecycle jobs" to three pillars: **See** who
holds what and what an identity can reach, **Watch** the tenant with ready-made checks that mail
when something changes, and **Clean up** what nobody uses. The value is the bundle: a small
team gets drift detection with a mail, a watch on new Tier 0 rights and a reach analysis
without building them from Graph, scripts and Logic Apps. Features the message promises cannot
stay frozen, so the core becomes what the three pillars name: besides the earlier core, the
Access Analyzer, Permission Check and Permission Watch (custom watches included), baseline
apply, and Tenant Documentation. Apply comes in because Microsoft's configuration monitoring
checks every six hours and applies nothing at a click, while IDemFlow verifies on demand and
fixes a drifted property after a preview; it stays an interactive action in the browser with
the admin's own token, and the backend still never writes. Frozen remain Devices, SCIM,
App Proxy, PIM Overview and CA Audit, under ADR 0024's rule.

Considered options:

- **Drop the freeze altogether**: no wall at all, but also no signal against growing every
  corner, which ADR 0024 already rejected for a small team.
- **Message only, focus unchanged**: the README would promise features that get no new work,
  and the two would drift apart with every release.
- **Only Access Analyzer, Permission Check and Permission Watch into the core**: matches the
  message's "See" and "Watch", but leaves apply and Tenant Documentation frozen although the
  maintainer counts the one-click fix and the documentation among the strengths.

Consequences: supersedes "apply stays frozen" in ADR 0021, "custom Permission Watches stay
frozen" in ADR 0022 and the frozen list in ADR 0024; the product focus in `CLAUDE.md` follows.
The public text names no competitors and claims no uniqueness: it says what a team would
otherwise build itself.

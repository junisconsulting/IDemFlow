# Drift detection and its alert are core again; apply and new baseline categories stay frozen

2026-11-29 · Accepted

The product focus of 2026-11-28 froze the baselines because Microsoft's Tenant Governance now
monitors configuration itself. Microsoft's monitoring (the Tenant Configuration Management APIs,
in Entra ID P1/P2) runs every six hours, sends no mail or webhook on drift, and leaves the
baseline to the admin to model. For a small team the value is the chain IDemFlow already has:
ready-made postures, a scheduled check, and a mail when the result changes. Drift detection and
its alert therefore move back to the core: the Baseline Drift Report becomes a core job on the
start page, its last result a row there, the Drift Overview shows that stored result with a
"since when", and the check can run every few minutes. Fixing drift (apply) and new baseline
categories stay frozen: apply writes T0 tenant policies and duplicates Microsoft's configuration
deployments, and every new category is upkeep for good.

Considered options:

- **Leave it frozen**: the job keeps working, but it is invisible on the start page, so a small
  team rarely sets it up.
- **A start-page signal only**: cheap, but the stored state carries no timestamps, the API does
  not hand it out, and the Drift Overview runs a new live check that ignores the stored result,
  so the start page would report what the page behind it does not show.
- **Fully core, including background apply and more categories**: background apply breaks the
  rule that the backend never writes and needs T0 write rights on its identity; coverage beyond
  today's six categories is lasting upkeep.
- **Microsoft's monitors as the data source**: Microsoft maintains the coverage, but the admin
  models baselines and sets up the monitors, the cadence is fixed at six hours, and IDemFlow's
  rule checks (break-glass exclusions across all CA policies, CA names against the policy body,
  PIM targets per tier) have no counterpart.

Consequences: IDemFlow owns keeping its catalog current with Microsoft's settings; in seven
months no Microsoft change forced a catalog edit, but nothing watched for one either. A
cadence of minutes needs a cap on the stored run history first. Permission Watch is decided
separately.

Amended 2026-12-01 (ADR 0024): new categories are no longer frozen; apply stays frozen.

Amended 2026-12-06 (ADR 0026): apply is core too, as an interactive action; the backend still never writes.

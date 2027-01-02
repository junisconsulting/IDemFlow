# Drift detection stays Entra-only, and no outside test results are imported

2027-01-02 · Accepted

The baselines check how Microsoft Entra ID is configured, and nothing else. Exchange, Teams,
SharePoint and Azure settings get no checks, and a broad audit across Microsoft 365 is not a
goal. IDemFlow's users are identity admins: a deviation is useful to them when they own the
setting, understand why it matters and can fix it. Each further service would need its own
permissions on the backend identity, its own desired values and lasting upkeep, for settings
that belong to another team. New Entra settings are still welcome: a check joins an existing
area when Microsoft Learn documents the setting and its desired value.

The results of outside test tools are not imported either, and no check is mapped to an outside
benchmark. Desired values and texts come from Microsoft Learn alone. An imported result would
carry a judgment IDemFlow can neither explain nor fix, and somebody else's licence and release
cycle with it.

Considered options:

- **Checks across Microsoft 365**: one place for everything, but it turns a tool for a small
  identity team into an audit suite, and read permissions on every service into a requirement.
- **Import the results of an outside test tool**: wide coverage at once, but two judgments on
  the same setting can contradict each other, and the drift report could not say since when a
  finding exists.
- **Add no further checks**: no upkeep, but Hardened switched user consent off and pointed to
  admin consent without checking that users can request it.

This decision tips when Microsoft Tenant Governance reports drift by itself (a mail or a webhook)
**and** ships ready-made baselines. IDemFlow then examines whether to retire its own check. What
Microsoft does not model stays in any case, such as the break-glass exclusions across all
Conditional Access policies, the Conditional Access policy names and the PIM targets per tier.

Consequences: the condition is tracked in backlog I5. Coverage grows one setting at a time, each
with its source on Microsoft Learn, its permission and its licence checked first.

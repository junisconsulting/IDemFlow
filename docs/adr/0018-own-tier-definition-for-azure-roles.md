# Azure roles are tiered by IDemFlow's own three-level definition, relative to scope

2026-11-26 · Accepted · Replaces the Azure scale of ADR 0009

Azure roles carried AzTier's four-level scale (ADR 0009), with Contributor and Virtual Machine
Contributor at its top level next to Owner, and Reader one level above the bottom. Once tiers are
derived by rules (ADR 0017), the scale needs a definition of IDemFlow's own. It applies ADR 0012's
line to Azure: the top level needs a path of its own, a path that needs something in the tenant
first is the middle level. A level always describes what a role can do at the scope it is
assigned at, so these levels are never mapped onto the Entra tiers T0–T2.

- **Level 0: controls access.** The role grants or changes rights at its scope on its own, and so
  controls the scope completely. Rule: `Microsoft.Authorization/roleAssignments/write` or
  `Microsoft.Authorization/roleDefinitions/write`, or a wildcard that includes them, after
  `notActions` are taken off; a `roleAssignments/write` the role definition restricts with a
  `condition` makes the role level 1 instead. Owner, User Access Administrator, Role Based Access
  Control Administrator.
- **Level 1: operates the workload.** The role changes resources, runs code on them, or reads
  secrets, keys or sensitive data, but grants no rights. It reaches more only through something
  in the tenant, such as a managed identity in its scope with rights beyond it. Rule: any write,
  delete or `/action` operation, any `listKeys`, any data action left after `notDataActions` are
  taken off. Contributor, Virtual Machine Contributor, Key Vault Secrets User, Storage Blob Data
  Reader, Key Vault Data Access Administrator.
- **Level 2: reads metadata.** The role reads configuration only, without secrets or data. Rule:
  everything else, a role with no operation left included. Operations on a curated ignore list
  (support tickets, metadata-only data actions), each with a reason, count for no level. Reader,
  Monitoring Reader.

The product labels them "Azure Level 0 · controls access", "Azure Level 1 · operates the
workload" and "Azure Level 2 · reads metadata": "Level", not "Tier", so they are never read as
T0–T2.

Considered options:

- Keeping four levels, with data access as a level of its own. Rejected: ADR 0012 already counts
  sensitive data as T1, and no part of the product would treat such a level differently.
- Keeping Contributor at the top because it can act as a managed identity in its scope. Rejected:
  that path depends on what identity sits in the scope and what it may do, which is a tenant
  precondition by ADR 0012's line.

Consequences:

- Contributor and Virtual Machine Contributor move from the top level to level 1, Reader to
  level 2.
- A narrow write without risk (Cost Management Contributor, for example) is level 1 by the rule;
  moving it to level 2 takes an exception with its reason (ADR 0017).
- T0 Protection's two Azure checks (groups at management groups, ADR 0008; groups whose rights
  reach more than one subscription, ADR 0014) counted AzTier's top level, Contributor included.
  They now count level 0 plus the level-1 roles that can take over an identity: run code on a
  compute resource or a deployment under an identity it does not hold itself (a policy
  definition's deployIfNotExists template, a Logic Apps workflow, a Data Factory pipeline),
  assign a managed identity, or read Key Vault secrets, keys or certificates
  (keys of storage accounts, Cosmos DB or Event Hubs reach data, not an identity). A second rule
  computes that as a fact of its own per role; which actions run code and which reads count are
  curated lists with a reason per entry. The product names this set "Azure rights that control
  access or take over an identity". Level 0 alone would miss Contributor groups those checks report today, and all of level 1
  would report data roles that have no such path.

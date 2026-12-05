# A group's Azure rights are a takeover precondition only when they reach more than one subscription

2026-11-24 · Accepted · amends 0008 · "Azure Tier 0" redefined by ADR 0018

ADR 0012 rates thirteen Entra roles T1 because their path to Global Administrator needs a
group that is not role-assignable and holds Azure Tier 0 rights: a Groups Administrator
adds themselves to it. IDemFlow has to say where a tenant has such groups.
ADR 0008 lists them at management groups only, because 45 Azure roles are Tier 0,
Contributor among them, and a tenant holds at most 500 role-assignable groups.

Reading every scope would not help. A tenant that gives each workload its own subscription
has one group per subscription with broad rights for the team that builds there: several
hundred groups in a large tenant. Advising to make each of them role-assignable cannot be
followed, and an advice nobody can follow devalues the ones beside it. It would also be
wrong in substance: whoever takes such a group over controls one workload, which is what
T1 means. The path to the tenant opens where one group reaches across workloads.

IDemFlow therefore lists a group as a takeover precondition, and advises replacing it with
a role-assignable group, when it is not role-assignable and its Azure Tier 0 rights reach
**more than one subscription**: through an assignment at a management group, or through
assignments at two or more subscriptions. Assignments at resource groups and resources do
not count towards that. Every other group with an Azure Tier 0 right is counted in one
line that asks for nothing: a group at a single subscription or below.

Considered options:

- Every scope, each group listed. Rejected for the reasons above: not followable past the
  500-group limit, and a single workload is T1 by definition.
- Management groups only, as ADR 0008 has it. Rejected: a platform group assigned to forty
  subscriptions one by one reaches as far as one assigned at their management group, and
  the same Resource Graph read shows both.
- A threshold higher than two, or a setting for it. Rejected: "more than one" needs no
  explanation and no configuration, and the per-subscription groups already fall out.
- Judging a subscription by what it holds: a group at one subscription is a takeover path
  when a managed identity with T0 rights in Entra lives there. This is the more precise
  rule and is not built yet. Microsoft documents that a managed identity's service
  principal names its Azure resource in `alternativeNames`; that is not verified here, and
  a T0 finding must not rest on an unverified platform behaviour (backlog I16).

Consequences:

- T0 Protection's table keeps ADR 0008's rule: groups at management groups are T0 objects.
  The takeover preconditions are a section of their own on that page, where a group at a
  management group that is not role-assignable appears a second time, with the roles it
  opens.
- The identity or platform subscription whose one group guards a privileged managed
  identity is not found. The page names that among what it does not read.
- A group synced from on-premises is neither a finding nor counted with the others: its
  members are managed in Active Directory, out of reach of the Entra roles a finding names.
  The page gives their number in a line of its own.
- Only standing Azure assignments are read. A group that is eligible for an Azure role
  through PIM is not in Azure Resource Graph (backlog B56).
- `docs/eam/README.md` advises role-assignable groups by this rule, no longer "every group
  that holds Azure Tier 0 rights".

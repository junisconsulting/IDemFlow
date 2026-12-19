# Tiering best practices

How IDemFlow rates privileged access in Microsoft Entra ID, and what it recommends for the
objects an attacker would need to take over the tenant. The pages that check parts of it
are described in [docs/features/tiering.md](../features/tiering.md). The decisions behind
this document are ADRs [0008](../adr/0008-t0-protection-without-rmaus.md),
[0012](../adr/0012-own-tier-definition-for-entra-roles.md),
[0014](../adr/0014-azure-groups-count-when-they-reach-several-subscriptions.md),
[0017](../adr/0017-tiers-derived-by-rules-from-microsofts-facts.md) and
[0018](../adr/0018-own-tier-definition-for-azure-roles.md).

## Where the tiers come from

- **Rules applied to Microsoft's own facts.** IDemFlow's tier data covers every Entra
  built-in role, every Microsoft Graph application permission and every Azure built-in
  role (150, 790 and 1,011 on 2026-11-26). A script reads Microsoft's definitions: the
  actions of each Entra role, the app roles of Microsoft Graph with the paths and methods
  Microsoft documents for each, and the actions and data actions of each Azure role. It
  applies IDemFlow's rules and writes the data, which ships with every IDemFlow release.
  Nothing classifies at runtime, and there are no local overrides.
- **Reviewed, with a reason for everything hand-made.** The rules work from curated lists
  of actions and paths, each entry with its reason; where a rule cannot see what a role
  really grants, an exception sets the tier, again with its reason. junis reviews every
  change of the data as a diff before it is committed, and a weekly run opens a pull
  request when Microsoft adds, removes or changes a role or permission.
- **Every entry says why.** Tiering → Role Classification shows for each role and
  permission the rule that decided its tier with up to five of the actions or paths it
  matched (and how many there are), or the reason of junis's exception, next to
  Microsoft's description and its Microsoft Learn page.
- **Matched on the right API.** Entra roles by role template id, Azure roles by role
  definition id, application permissions by the API's appId plus the app role id, or by
  name within that API where only the name is known (a token's `roles` claim). The data
  tiers Microsoft Graph only, so the same permission name on another API, such as
  SharePoint's `Sites.FullControl.All` or Exchange's `Exchange.ManageAsApp`, is a
  different permission and shows as Unclassified.
- **Unclassified is not T2.** An entry no rule can judge, such as an Entra role for which
  Microsoft lists no actions or a Graph permission for which it documents no paths, is
  *Unclassified* until junis classifies it by hand, and counts toward no tier; Role
  Classification lists these under their own filter. Custom roles, delegated permissions
  and permissions of APIs other than Microsoft Graph are not in the data and show as
  *Unclassified* too, with one exception judged in the tenant (ADR 0025): a custom role
  that can grant tenant-wide consent under an app consent policy admitting a T0 Microsoft
  Graph application permission is T0, and one whose consent policy cannot be read is
  *Unknown*.
- **Unknown is not none.** Where IDemFlow cannot read what a tier depends on, such as the
  API an application permission belongs to, the tier shows as *Unknown*, never as none or
  T2.
- **Further reading.** TrustedSec's pragmatic tiering of Entra roles, SpecterOps' Tier
  Zero Table and [AzTier](https://aztier.com) by Emilien Socchi describe known attack
  paths of Entra roles, Graph permissions and Azure roles. IDemFlow's tiers follow its own
  definitions below, and may differ from any of them.

## What each tier means

Entra roles and Microsoft Graph application permissions:

| Tier | Meaning | Examples |
| --- | --- | --- |
| **T0 — Path to Global Admin** | Reaches Global Administrator, or equal control of the tenant, on its own in any tenant: grants roles, takes over privileged accounts, impersonates privileged workload identities, federates sign-in, or locks out or bypasses sign-in for the whole tenant | Global Administrator, Privileged Role Administrator, Intune Administrator; `RoleManagement.ReadWrite.Directory` |
| **T1 — Privileged, no path to Global Admin of its own** | Writes to Entra ID or to a Microsoft 365 or Azure service, or reads sensitive data; a path to Global Administrator that needs a tenant precondition first is a risk to remove, not a reason for T0 | Exchange Administrator, User Administrator, Reports Reader; `Group.ReadWrite.All`, `Mail.ReadBasic.All` |
| **T2 — Limited or read-only** | Administers a narrow feature or only reads, with no write path to identities, policies or admin devices | Organizational Messages Writer, People Administrator, Teams Reader |

*Sensitive data* is content or secrets of others: mail, files, chats, BitLocker and LAPS
secrets, sign-in and audit logs, HR data, security evidence. Directory metadata such as
users, groups and roles is not.

The line between T0 and T1 is IDemFlow's own
([ADR 0012](../adr/0012-own-tier-definition-for-entra-roles.md)), close to TrustedSec's: a
path to Global Administrator that needs something in the tenant first, such as a group
that is not role-assignable holding Azure rights that control access or take over an
identity, makes a role or permission T1, not T0. Exchange, SharePoint, Teams, Groups and
User Administrator are T1 for that reason, and so are `Group.ReadWrite.All` and
`GroupMember.ReadWrite.All`. The precondition is still a path, and Role Classification
names it on each entry. Remove it where you have one: T0 Protection reads two
preconditions in the live tenant, groups that are not role-assignable whose Azure rights
that control access or take over an identity reach more than one subscription (below),
and applications with T0 rights that an unprotected account owns, and names for each
finding the T1 roles and permissions it opens.

**Azure roles have three levels of IDemFlow's own**
([ADR 0018](../adr/0018-own-tier-definition-for-azure-roles.md)), called "Level", never
"Tier", and never mapped onto T0–T2:

| Azure level | Meaning | Examples |
| --- | --- | --- |
| **Azure Level 0 · controls access** | Grants or changes rights at its scope on its own (`Microsoft.Authorization/roleAssignments/write` or `roleDefinitions/write`), and so controls the scope completely | Owner, User Access Administrator, Role Based Access Control Administrator |
| **Azure Level 1 · operates the workload** | Changes resources, runs code on them, or reads secrets, keys or data, but grants no rights; a role whose definition restricts its role assignments with a `condition` is level 1 too | Contributor, Virtual Machine Contributor, Key Vault Secrets User, Storage Blob Data Reader, Key Vault Data Access Administrator |
| **Azure Level 2 · reads metadata** | Reads configuration only, without secrets or data | Reader, Monitoring Reader |

A level is relative to the scope of the assignment. Owner on one resource group controls
that resource group; the same role at the tenant root management group controls every
subscription. A level-1 role reaches more only through something in its scope, such as a
managed identity with rights beyond it.

**Azure rights that control access or take over an identity** are the set T0 Protection
counts: level 0, plus the level-1 roles that can take over an identity because they run
code on a compute resource, assign a managed identity, or read Key Vault secrets, keys or
certificates. Contributor and Key Vault Secrets User belong to it; Storage Blob Data
Reader does not, because the keys of storage accounts, Cosmos DB or Event Hubs reach
data, not an identity. Role Classification shows for each Azure role whether it can take
over an identity, and the action that decided it.

## Protecting T0 objects

T0 objects are the objects whose control leads to Global Administrator: T0 admin accounts,
the groups that hold T0 rights or decide who Conditional Access applies to, and the
applications and service principals that hold T0 permissions. Tiering → T0 Protection
lists them and shows how each one is protected.

### Role-assignable groups

A group created with `isAssignableToRole` is protected in two ways, whether or not it
holds a role:

- **Its membership** can be changed only by Privileged Role Administrators, Global
  Administrators and the group's owners. Groups Administrators and User Administrators
  cannot change it, and neither can an app with `Group.ReadWrite.All`.
- **The credentials of its members and owners** can be reset only by Privileged
  Authentication Administrators and Global Administrators. Helpdesk, Password,
  Authentication and User Administrators cannot reset a password or MFA method of such an
  account.

Make these groups role-assignable:

- every group a Conditional Access policy includes or excludes, so no one below T0 can
  take an account out of a policy or into a break-glass exclusion;
- every group whose Azure rights that control access or take over an identity (above)
  reach more than one subscription: through an
  assignment at a management group, the tenant root included, or at two or more
  subscriptions. A group with such a right at a single subscription or below stays as it
  is: it controls one workload, and the limit below would not hold them all
  ([ADR 0014](../adr/0014-azure-groups-count-when-they-reach-several-subscriptions.md));
- every group the [naming convention](../naming-convention/groups.md) rates T0;
- the protection group for admin accounts (below).

What to know before you rely on them:

- **Only at creation.** `isAssignableToRole` cannot be set on an existing group. To
  protect a group, create a new role-assignable group, move its members, its Conditional
  Access references and its role and PIM assignments over, then delete the old one. Plan
  it as a migration with a way back.
- **Assigned membership only, no nesting.** A dynamic group cannot be role-assignable,
  and a group cannot be a member of one. A dynamic group referenced by Conditional Access
  stays unprotected: its rule reads attributes User Administrators can change. Replace it
  with an assigned, role-assignable group, or accept the risk deliberately.
- **Owners hold the keys.** An owner can change the membership. Keep T0 groups without
  owners, or treat every owner as a T0 admin account.
- **500 per tenant.** Microsoft allows at most 500 role-assignable groups in a tenant.
  Spend them on T0 objects.
- **Global Administrators and Privileged Role Administrators are not stopped.** Both
  roles are T0 anyway.

### The protection group for admin accounts

Create **one role-assignable group that holds no role**, with assigned membership and no
owners, and make every T0 and T1 admin account a member. Each account then becomes a
protected user, whatever roles it is eligible for at the moment. IDemFlow's default naming
convention calls it `grp-protect-adminaccounts` (purpose family `protect`); a tenant with a
convention of its own names it by that. IDemFlow recognises the protection by the group
being role-assignable, never by its name.

IDemFlow counts an admin account as protected only through such a group (as member or
owner) or through a permanently active role, such as a break-glass account's Global
Administrator. An eligible role does not count, and neither does a time-bound activation:
an admin who happens to be activated would otherwise look protected. IDemFlow's admin
account onboarding does not add new accounts to the group, because that needs
`RoleManagement.ReadWrite.Directory`, a T0 permission: a Privileged Role Administrator
adds them.

### Hard Deletion Protection

Hard Deletion Protection (preview) blocks the permanent deletion of an object for the
first seven days after it was soft deleted, so a deleted T0 account, group or app stays
restorable with its id and relationships.

- **Set it on every T0 object:** T0 admin accounts including break-glass accounts, the
  groups above, and the applications and service principals that hold T0 permissions.
  For T1 admin accounts and the apps holding T1 rights it is recommended, not required.
- **It is not a change guard.** It does not stop changes or soft deletion; it only keeps
  the soft-deleted object restorable for those seven days.
- **It cannot be undone.** Once set, the protection stays on the object, also after a
  restore.
- **Where:** Microsoft Entra admin center → *Backup and recovery* → *Hard deletion
  protection*, up to 20 objects of one type per operation, with the Microsoft Entra Backup
  Administrator role. It supports users, cloud-only groups, applications and service
  principals; users synchronised from on-premises are not supported.
- **Or let IDemFlow's scheduled job set it:** *Hard Deletion Protection for T0/T1 Objects*
  sets it on every run on the T0 and T1 objects T0 Protection lists, with the application
  permission `HardDeletionSetting.ReadWrite.Enable` and no directory role
  ([Scheduled jobs](../features/scheduled-jobs.md#hard-deletion-protection-for-t0t1-objects)).
  It leaves role-assignable groups out: app-only, setting the protection on one needs
  Privileged Role Administrator (verified live 2026-12-19), so protect those in the admin
  center.

### Protected action on permanent deletion

Assign a Conditional Access authentication context to the permission
`microsoft.directory/deletedItems/delete` (*Entra ID → Roles & admins → Protected
actions*), with a policy that requires, for example, phishing-resistant MFA and sign-in
frequency *Every time*. Anyone who permanently deletes a user, group or application from
the recycle bin, whatever role they hold, must then satisfy that policy at that moment.
Setting it up needs Entra ID P1 and the Conditional Access Administrator or Security
Administrator role.

### Backup and Recovery

Microsoft Entra Backup and Recovery comes with Entra ID P1 and P2 and needs no setup: it
keeps up to seven days of backups and can roll changed objects back to a backup and
restore soft-deleted ones. It does **not** bring back:

- hard-deleted objects, which is why Hard Deletion Protection and the protected action
  above matter;
- objects synchronised from on-premises Active Directory;
- passwords and Temporary Access Passes;
- group owners, managers and sponsors, and properties outside Microsoft's supported list;
- mailboxes, SharePoint and OneDrive content, and Azure resources.

### Apps that grant rights through app roles

User Administrator, Directory Writers and Identity Governance Administrator can assign
any enterprise app's app roles directly (verified live 2026-10-19), and a role-assignable
group does not stop that. An app that grants T0 rights through an app role should honour
the role only together with membership in a role-assignable group, as IDemFlow does for
`IDemFlow.Admin` and `IDemFlow.Operator`. The owners of an app or service principal with
T0 permissions can add a credential and act as it: keep such apps without human owners,
or treat their owners as T0 admin accounts.

## PIM targets per tier

The values of `TIER_PIM_CONFIG` in
[`tieringConfig.ts`](../../src/gui/src/config/tieringConfig.ts). PIM Overview and the PIM
baseline check the maximum activation, MFA, justification and approval rows, and
permanent active assignments for T1; the other rows are the target.

| | T0 | T1 | T2 |
| --- | --- | --- | --- |
| Method | direct PIM role assignment per user | direct for Entra roles, PIM for Groups for workloads | PIM for Groups |
| Maximum activation | 2 hours | 8 hours | 12 hours |
| MFA on activation | phishing-resistant | phishing-resistant | MFA |
| Justification | required | required | required |
| Ticket | required | not required | not required |
| Approval | required: dual approval, 2 of 3 designated approvers | required: manager or dedicated approver (self-approval for Azure RBAC Contributor) | not required (self-approval for Reader, manager approval for Contributor/Owner) |
| Notification | Security Operations and all active T0 admins | role owner | team lead |
| Eligible assignment expires after | 6 months | 12 months | 12 months |
| Permanent active assignment | only break-glass accounts | not allowed | only DEV Reader access, on the team lead's request |

## Conditional Access per tier

The policies IDemFlow expects per tier (`TIER_CA_POLICIES` in
[`tieringConfig.ts`](../../src/gui/src/config/tieringConfig.ts)); Tiering → Overview
counts them on each tier's card. IDemFlow writes no
Conditional Access policy: CA Audit compares your own policies with the snapshot you
approved, and names them by the
[naming convention](../naming-convention/conditional-access.md).

| Tier | Policy | Expectation |
| --- | --- | --- |
| T0 | CA-T0-001 Control Plane — PAW + Phishing-resistant MFA | Require Phishing-resistant MFA AND compliant device (PAW) for all T0 directory roles |
| T0 | CA-T0-002 Control Plane — Geo-Location Protection | Block access from untrusted locations for all T0 directory roles |
| T0 | CA-T0-003 Control Plane — Risk-based Blocking | Block access at medium or high user/sign-in risk for all T0 directory roles |
| T0 | CA-T0-004 Control Plane — Authentication Context for PIM | Require Phishing-resistant MFA AND compliant device for Authentication Context c1 (PIM activation) |
| T1 | CA-T1-001 Management Plane — Standard Protection | Require Phishing-resistant MFA AND compliant device for all T1 directory roles |
| T1 | CA-T1-002 Management Plane — Risk-based Controls | Block at high user risk, step-up MFA at medium/high sign-in risk |
| T1 | CA-T1-003 Management Plane — Geo-Location | Block access from untrusted locations for all T1 directory roles |
| T1 | CA-T1-004 Management Plane — Authentication Context | Require MFA AND compliant device for Authentication Context c2 (PIM activation) |
| T2 | CA-T2-001 Workload Plane — Standard Access | Require MFA AND compliant/hybrid-joined device for T2 group members |
| T2 | CA-T2-002 Workload Plane — PROD vs. DEV Differentiation | PROD: PIM + justification for write access. DEV: Reader permanent, Contributor via PIM self-approval. |

Each privileged role needs two kinds of policy: one bound to an authentication context,
which applies when the role is activated in PIM, and one bound to the role, which applies
while it is active. Without the second, another session or device could use the activated
role. An authentication context prompts on every activation only when its policy sets
sign-in frequency *Every time*
([authentication context on activation](../features/tiering.md#authentication-context-on-activation)).

## Admin accounts

- **One dedicated admin account per person**, cloud-only and used for administration
  only: no mailbox, no Teams, no Office documents. Its tier follows the roles it is
  eligible for in PIM, not its name ([admin accounts](../features/admin-accounts.md)).
- **No privileged role on an account synchronised from on-premises.**
- **Phishing-resistant sign-in only.** Passkeys; no push notifications, one-time codes,
  SMS or voice calls, neither as primary method nor as fallback.
- **In the protection group**, with Hard Deletion Protection for every T0 account.
- **Two break-glass accounts:** cloud-only, permanently active Global Administrator,
  signing in with FIDO2 security keys, excluded from every Conditional Access policy
  through a role-assignable group, with Hard Deletion Protection, and every sign-in raised
  as a critical alert.
- **Fewer than five Global Administrators**, the break-glass accounts included. Tiering →
  Role Assignments flags five or more.

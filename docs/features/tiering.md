# Tiering

Roles and permissions → tier → how your T0 objects are protected

IDemFlow rates every Entra built-in role, Microsoft Graph application permission and
Azure built-in role from its own tier data, derived by its own rules from Microsoft's
definitions, shows why each entry has its tier, judges the custom roles of your tenant by
one rule of their own ([below](#custom-roles)), and checks how your tenant
protects the objects that lead to Global Administrator: role-assignable groups, Hard
Deletion Protection, PIM settings, role assignments and Conditional Access. Find it in
the sidebar under **Tiering**, PIM Overview and CA Audit under **More tools**. What IDemFlow recommends, and why, is in
[docs/eam/README.md](../eam/README.md).

<p align="center">
  <img src="../images/tiers.svg" alt="The tiers of Entra roles in IDemFlow's tier data. T0, path to Global Admin of its own, such as Global Administrator, Privileged Role Administrator and Conditional Access Administrator; PIM target 2 hours, phishing-resistant MFA, approval by 2 of 3 approvers. T1, privileged with no path to Global Admin of its own, such as Exchange Administrator, User Administrator and Global Reader; 8 hours, phishing-resistant MFA, approval by a manager or approver. T2, limited or read-only, such as Directory Readers, Message Center Reader and Teams Reader; 12 hours, MFA, no approval. Azure roles have three levels of their own, relative to the scope of an assignment. A role no rule can judge shows as Unclassified, never as T2." width="100%">
</p>

## How a role gets its tier

- **From IDemFlow's tier data, and only from it**, for Entra built-in roles, Microsoft
  Graph application permissions and Azure built-in roles. There are no local overrides.
- **Entra roles and Graph permissions** use T0, T1 and T2: *T0 — Path to Global Admin*,
  *T1 — Privileged, no path to Global Admin of its own*, *T2 — Limited or read-only*
  ([ADR 0012](../adr/0012-own-tier-definition-for-entra-roles.md)).
  - **T0** when it can reach Global Administrator on its own: it grants roles, takes over
    privileged accounts, impersonates privileged workload identities, federates sign-in,
    or locks out or bypasses sign-in for the whole tenant.
  - **T1** when it writes anything else, or reads sensitive data (mail, files, chats,
    BitLocker and LAPS secrets, sign-in and audit logs, HR data, security evidence). A
    path that needs something in the tenant first, such as a group that is not
    role-assignable holding Azure rights that control access or take over an identity,
    makes it T1, not T0: `Group.ReadWrite.All` and `GroupMember.ReadWrite.All` are T1 for
    that reason, like Groups Administrator.
  - **T2** when it only reads, and nothing sensitive, or writes only to a narrow feature
    such as printers, branding or search answers.
- **Azure roles have three levels of IDemFlow's own**, relative to the scope of the
  assignment, and never count as T0–T2
  ([ADR 0018](../adr/0018-own-tier-definition-for-azure-roles.md)): *Azure Level 0 ·
  controls access* (grants or changes rights at its scope: Owner, User Access
  Administrator), *Azure Level 1 · operates the workload* (changes resources, runs code,
  or reads secrets, keys or data: Contributor, Key Vault Secrets User) and *Azure Level 2
  · reads metadata* (Reader). A level-1 role that runs code on a compute resource, assigns
  a managed identity, or reads Key Vault secrets, keys or certificates *can take over an
  identity*.
- **Azure rights that control access or take over an identity** are level 0 plus those
  level-1 roles. T0 Protection's two Azure checks count this set.
- **Matched on the right API:** Entra roles by role template id, Azure roles by role
  definition id, application permissions by their API's app id plus app role id or,
  where only the name is known, by name within that API.
- **Unclassified** is a role or permission no rule can judge, or one the data does not
  hold: a custom role the rule [below](#custom-roles) does not make T0, a delegated
  permission, or a permission of another API such as `Exchange.ManageAsApp`. It never
  counts as T2.
- **Unknown** means IDemFlow could not read what the tier depends on, such as the API an
  application permission belongs to or the app consent policy a custom role names. It
  never shows as none or T2.

### Custom roles

Custom roles are not in the tier data: every tenant defines its own. IDemFlow judges one
thing about them, in your tenant: whether a role lets its holders grant tenant-wide consent
to a Microsoft Graph application permission rated T0. A holder could grant that permission
to an app they control and take over the tenant
([ADR 0025](../adr/0025-custom-roles-that-consent-to-t0-graph-permissions-are-t0.md)).

- **T0** when the role carries
  `microsoft.directory/servicePrincipals/managePermissionGrantsForAll.{policy id}`, in any
  case, and that app consent policy admits a T0 Microsoft Graph application permission: one
  of its includes has the permission type `application`, the resource `any` or Microsoft
  Graph, and the permissions `all` or one the tier data rates T0, and no exclude of the
  policy removes that permission. The T0 permissions are the tier data's own; there is no
  second list. Conditions on the client app (its id, tenant or publisher, verified or
  certified) are ignored: they only narrow which app may receive the consent, and an app
  registered in your own tenant meets "verified publisher or registered in this
  organization". Microsoft's
  built-in policies `microsoft-company-admin`, `microsoft-all-application-permissions` and
  `microsoft-all-application-permissions-verified` admit every application permission and
  make a role T0; `microsoft-application-admin` excludes the application permissions of
  Microsoft Graph and does not.
- **The reason** names the policy and the permissions: "Can grant tenant-wide consent to
  … through the app consent policy '…'", with up to five permission names and the number
  of the rest, or "any Microsoft Graph application permission".
- **Unclassified** for every other custom role, with its reason: no tenant-wide consent
  action (a role that grants consent only on its holders' own behalf,
  `managePermissionGrantsForSelf`, included), a consent policy that admits no T0 Microsoft
  Graph application permission (delegated permissions only, say), or a consent policy that
  no longer exists. A role that can consent to application permissions of another API than
  Microsoft Graph stays Unclassified too, because the tier data tiers Graph only
  (backlog I42).
- **Unknown** when a consent policy the role names could not be read and none of its
  other policies makes it T0, and for every custom role while the list of custom roles
  could not be read. Unknown is never Unclassified and never T0.
- **Whatever the scope.** The verdict holds whether the role is assigned to the
  directory, an administrative unit or an app: Microsoft documents no narrower effect
  below directory scope, and the reason says so.
- **What is read.** The tenant's custom roles, with the directory role scopes the tiering
  pages already use; then each app consent policy their tenant-wide consent actions name,
  once, with the delegated permission `Policy.Read.PermissionGrant` (`Policy.Read.All`
  answers 403 there). A role without such an action needs no policy read. The read never
  opens a sign-in or consent prompt of its own: without consent for
  `Policy.Read.PermissionGrant` the roles that name a policy read Unknown. T0 Protection,
  Role Assignments and Role Classification share one read per tenant.
- **Where it shows.** Role Classification lists every custom role on its tab *Custom
  roles in this tenant*, with the verdict and the reason, or "No custom roles in this
  tenant."; Role Assignments shows the T0 or Unknown badge on assignments of a custom
  role; T0 Protection lists the holders of a T0 custom role like those of a T0 built-in
  role ([below](#t0-protection)), and the start page follows from it; the
  [T0 Rights Watch](scheduled-jobs.md#t0-rights-watch-and-custom-roles) reports their new
  holders.

## Where the tier data comes from

The tier data is part of IDemFlow: there is nothing to download or set up. A script in
the repository reads Microsoft's own definitions (Entra role definitions and their
actions, the app roles of Microsoft Graph with the paths each permission grants, Azure
role definitions), applies IDemFlow's rules and writes 150 Entra roles, 790 Graph
application permissions and 1,011 Azure roles (counted 2026-11-26)
([ADR 0017](../adr/0017-tiers-derived-by-rules-from-microsofts-facts.md)). Which actions
and paths count for a rule are curated lists, and where a rule cannot see what a role
grants, junis sets the tier by an exception; both carry a reason per entry. Every entry
carries its explanation: the rules that matched with up to five of the actions or paths
they matched on, or the exception's reason. Microsoft's description and a link to
Microsoft Learn come with each entry.

A weekly run opens a pull request in the repository when Microsoft adds, removes or
changes a role or permission, and junis reviews every change before it is merged. The data
changes only with an IDemFlow release, so the version shows its state. For tiering
methodology beyond IDemFlow's own definitions, [AzTier](https://aztier.com) is further
reading. Provenance and licences:
[`src/gui/src/data/tiering/NOTICE.md`](../../src/gui/src/data/tiering/NOTICE.md).

## The pages

| Page | Shows | Reads from the tenant | Writes |
| --- | --- | --- | --- |
| **Overview** | T0 objects without protection by role assignment, T0 objects without Hard Deletion Protection, unprotected admin accounts; then one card per tier with its number of Entra roles and the number of Conditional Access policies it expects | what T0 Protection reads | nothing |
| **Role Classification** | three tabs, Entra roles, Graph application permissions and Azure roles, each with search and a filter by tier (Unclassified included) or Azure level; per entry the tier or level and *Why*, the rule that decided it; for Azure roles whether the role can take over an identity; a fourth tab, *Custom roles in this tenant*, with every custom role, its verdict and the reason ([Custom roles](#custom-roles)) | for the fourth tab only: custom roles and the app consent policies they name | nothing |
| **T0 Protection** | the T0-relevant objects and how each one is protected ([below](#t0-protection)) | Conditional Access policies, directory role assignments and PIM eligibility, custom roles and the app consent policies they name, groups, users, applications and service principals; Azure role assignments at management groups through Azure Resource Graph | nothing |
| **PIM Overview** | eligible assignments, and active ones with their end date; how many are permanent, counting a role assigned to a user directly without an end date, as T0 Protection does (a role held through a group or by a service principal is not counted); each tier's PIM settings against its target; the recorded activation history needs IDemFlow Operator | PIM role assignments and role policies | nothing |
| **Role Assignments** | a *What to do* list, most critical first, each task with its count, what to do, where in the Microsoft Entra admin center, and *Show* to filter the table: users holding T0 roles permanently (critical) and T1 roles (warning), declared break-glass accounts aside (CA governance, needs IDemFlow Operator); apps holding T0/T1 roles, Microsoft's own apps aside by owning tenant; groups holding T0/T1 roles permanently; five or more Global Administrators (people, eligible and active, break-glass included; a group holding the role makes the count a lower bound); no break-glass account declared; reads that failed and assignments whose tier or state is unknown. A green line counts what is in order; assignments of unclassified roles are named as not judged. Below, every directory role assignment and PIM eligibility with its tier, a custom role's from the verdict on it; who holds it (user, group, app by kind: Microsoft, third party, this tenant, managed identity) and how (permanent, active until a date, activated via PIM, eligible; without Entra ID P2 every active one is permanent), scopes by name, each badge explained on hover or focus | directory role assignments, PIM schedule instances and eligibilities; custom roles and the app consent policies they name; the role-holding apps and single-object scopes by id (`getByIds`); administrative-unit names | nothing |
| **CA Audit** | Conditional Access against your approved snapshot, break-glass exclusions and naming (needs IDemFlow Operator); the policy budget of 195; directory roles named from the tier data | Conditional Access policies | nothing in the tenant ([Baselines](baselines.md#conditional-access--t0--verifies-only)) |

**Role Classification** expands a row to show IDemFlow's own definition of its tier or
level; *Why*, every rule that matched with the actions or paths it matched on, or the
reason junis set it by hand; that the entry reaches sensitive data, where it does, and
for an Azure role whether it can take over an identity; for a T1 entry whose path needs something in
the tenant first, what that is; then Microsoft's description with a link to Microsoft
Learn.

## T0 Protection

T0 Protection lists the objects whose control leads to Global Administrator, with a
**Listed because** column (up to three reasons; with more, two and *+N more* to open the
rest):

| Listed | Because |
| --- | --- |
| Groups a Conditional Access policy includes or excludes | the policy's name |
| Groups holding Azure rights that control access or take over an identity at a management group, the tenant root included | the Azure role and the management group |
| Groups the naming convention rates T0 | the naming convention |
| Admin accounts: every user with an eligible or active T0 or T1 directory role, a T0 custom role included, whatever the account is called, also as a member or owner of a group that holds such a role, through PIM for Groups eligibility for that group, or with the role scoped to an administrative unit | each role with its tier and whether it is eligible or active, the group it comes through, and the administrative unit where the role is scoped to one; a custom role adds "custom role, T0 through consent policy <name>"; the account's tier is the highest among its roles |
| Service principals holding T0 or T1 Microsoft Graph application permissions or a T0 or T1 directory role (a T0 custom role included), the role directly or as a member or owner of a group that holds it, and their app registrations in your tenant; an app is T1 when it holds no T0 right | the T0 or T1 permission, or the role and the group it comes through |

Each row has two protection columns; app registrations and service principals show only
the second:

- **Protected by role assignment.** *No* is red: a takeover path is open. A group is protected when it is role-assignable. An
  admin account is protected only when it is a member or owner of a role-assignable group,
  or holds a permanently active role. Eligible roles and time-bound activations never
  count. A member or owner who is also eligible for that same group through PIM for Groups
  shows *unknown*: IDemFlow cannot tell a standing membership from an activation. Owners of
  role-holding groups are protected by Entra itself.
- **Hard Deletion Protection**, read from the preview property
  `isHardDeleteProtectionEnabled`. Required for every T0 object in the list; for T1 admin
  accounts and apps it shows as a hint, not a finding. *No* is amber: the object cannot be restored
  after a deletion, but nobody can take it over through this gap. Users and groups synced from on-premises
  show *Not applicable*: the protection covers cloud-only users and groups. They raise no
  finding and are not counted as missing it. Service principals of Microsoft's own apps
  show *Not applicable* too, with the reason *Microsoft's own app*. An account whose sync
  state IDemFlow could not read is judged like a cloud-only one.

The table lists open takeover paths first, then rows with a check that could not be read,
then rows that miss only Hard Deletion Protection, then protected rows.

Above the table, **What to do** says once per fix what to do and for how many objects, as
"N of M": M counts the rows the fix's check applies to. The fixes, in this order: admin
accounts without protection by role assignment, T0 groups that are not role-assignable,
dynamic T0 groups, the takeover preconditions (below), T0 objects without Hard Deletion
Protection, and, as a hint, T1 objects (admin accounts and apps) without it. The first four are marked
critical, Hard Deletion Protection amber. A last line counts the objects whose every check
is met. While a source is still being read or could not be read, every fix whose objects it could
hide stays in the list as "≥ N", so the list never reads as all clear before every source is
in. *Show* filters the table to a fix's objects (one fix at a time; a chip above the
table removes the filter), and *Go to section* jumps to the takeover preconditions. For
Hard Deletion Protection, *Copy* puts the object ids of one type on the clipboard, at most
20 per block, one per line: the Microsoft Entra admin center protects up to 20 objects of
one type per operation, under *Backup and recovery* → *Hard deletion protection* → *Add
protection*, whose object picker has a field for object ids. Whether that field takes a
whole block at once is not verified yet. Only objects known to miss the protection are
copied. In the home tenant the fix also links to the scheduled job [Hard Deletion Protection for T0/T1
Objects](scheduled-jobs.md#hard-deletion-protection-for-t0t1-objects), which sets the
protection on every run, and shows when the job last ran once it is set up. The fix keeps
counting role-assignable groups and says that the job leaves them out: those stay for you
to protect in the admin center.

The banner above is red while any object lacks protection by role assignment, and amber
while only T0 objects miss Hard Deletion Protection.

A group that is not role-assignable has to
be created again as role-assignable, with its members and assignments moved over. A
dynamic group cannot become role-assignable at all: it is listed as unprotected, with the
advice to replace it with an assigned, role-assignable group or to accept the risk
deliberately. An unprotected admin account synced from on-premises gets its own sentence:
without password writeback its password cannot be reset in Microsoft Entra ID, but an
Authentication Administrator can still issue it a Temporary Access Pass, and Microsoft
documents that a Temporary Access Pass signs in at Microsoft Entra ID instead of redirecting
to a federated identity provider. The account stays a finding. The best practice the page points to is one role-assignable group without a
role that holds every T0 and T1 admin account
([docs/eam/README.md](../eam/README.md#the-protection-group-for-admin-accounts)); admin
account onboarding does not add accounts to it.

- **A read that fails shows "unknown" with its reason, never "unprotected"**, and leaves
  the rows of the other reads intact: Azure not readable, the preview property missing,
  a group read refused. A read that decides which objects are listed at all becomes a
  note above the table instead, and the counts read "≥ N" while anything is unknown or
  unread. A fix whose objects could not all be judged shows "≥ N" and how many more are
  unknown.
- **Custom roles that cannot be judged are named.** When the custom roles could not be
  read, a note says that the holders of a T0 custom role may be missing; a custom role
  whose verdict is Unknown and that has holders gets a note of its own with the reason,
  and its holders are not listed.
- **Without Entra ID P2**, eligible assignments cannot be read: the admin accounts are
  listed from active assignments only, and a note on the page says so.
- **It reads as you.** Your roles must let you read Conditional Access policies and role
  assignments, Global Reader for example; for the Azure rows you need Reader on the
  tenant root management group.

### Takeover preconditions

Some Entra roles and Graph application permissions are T1 because their path to Global
Administrator needs something in the tenant first
([ADR 0012](../adr/0012-own-tier-definition-for-entra-roles.md)). Below the table, T0
Protection lists where your tenant has it. Each row names the object, the gap, the T1 roles
and permissions the gap turns into a takeover path (*Opens these T1 roles and
permissions*, from the tier data), and what to do:

| Finding | Because | Opens |
| --- | --- | --- |
| A group that is not role-assignable and whose Azure rights that control access or take over an identity reach **more than one subscription**: through an assignment at a management group, or at two or more subscriptions | a Groups Administrator can add themselves to it | the T1 roles and permissions that can change the members of such a group, such as Groups Administrator and `GroupMember.ReadWrite.All` |
| An application with T0 rights that an unprotected account owns, at its app registration or its enterprise application | an Authentication Administrator can reset that account's sign-in methods, then add a credential to the application | the T1 roles and permissions that can change the passwords or sign-in methods of users without an admin role, such as Authentication Administrator |

- **A group at a single subscription, or below, is not a finding.** Whoever takes it over
  controls one workload, which is what T1 means, and a tenant holds at most 500
  role-assignable groups. One line gives the number of such groups and asks for nothing
  ([ADR 0014](../adr/0014-azure-groups-count-when-they-reach-several-subscriptions.md)).
  Assignments at resource groups and resources do not make a group reach further.
- **The advice on a group** is to replace it with a role-assignable group; a dynamic group
  can never become one. A group at a management group that is not role-assignable shows
  twice: in the table as an unprotected T0 object, and here with the roles it opens.
- **An owner is unprotected** by the rule of the table's *Protected by role assignment*
  column: neither a member or owner of a role-assignable group nor the holder of a
  permanently active T0 or T1 role. Guests count; a service principal as owner does not.
  The advice is to remove the owner or to protect the account.
- **A group synced from on-premises is left out**, of the findings and of that number:
  its members are managed in Active Directory, where these Entra roles change nothing. One
  line says how many such groups hold an Azure right that controls access or takes over
  an identity. A group that was deleted is
  left out too, although Azure keeps its role assignment.
- **Unknown is never "no gap".** Azure not readable, an application's owners not readable,
  a read that decides which applications are listed at all: the row or a note says so, and
  the count reads "≥ N". The groups are read by their own Azure query, so a refusal there
  leaves the table above untouched.
- **Not read:** access packages that grant a T0 role; Azure DevOps pipelines with
  privileged Azure rights; groups that are only eligible for an Azure role through PIM;
  the levels below the subscription one by one; custom Azure roles; and the single
  subscription whose group guards a managed identity with T0 rights in Entra. The page
  lists these too. Also outside its reach: the seven days after a privileged grant was
  revoked (Entra Backup Administrator), and app roles of third-party enterprise apps,
  where IDemFlow cannot know which role is privileged.

Tiering → Overview shows the number of findings beside the unprotected T0 objects, and
Role Classification says for each of these roles and permissions what its path needs and
whether IDemFlow checks the tenant for it. The findings are not part of the baselines or the drift
report.

## PIM targets

| | T0 | T1 | T2 |
| --- | --- | --- | --- |
| Max activation | 2 hours | 8 hours | 12 hours |
| MFA on activation | phishing-resistant | phishing-resistant | MFA |
| Justification | required | required | required |
| Approval | 2 of 3 approvers | manager or approver | none |
| Ticket | required | — | — |
| Eligibility expires after | 6 months | 12 months | 12 months |
| Permanent active | break-glass accounts only | not allowed | Reader in development environments, on the team lead's request |

**PIM Overview** checks the first four rows against your tenant, and permanent
assignments for T1; the others are shown as the target. Which roles a tier holds comes
from the tier data. The MFA check tests that MFA is required, not which method. An
authentication context on activation counts as MFA when an enabled Conditional Access
policy includes it; with only a report-only or disabled policy the check fails and names
the context, also when PIM's own MFA is set as well. While the Conditional Access
policies cannot be read, PIM Overview fails the check with that reason
and the PIM baseline reports an error. PIM needs Entra ID P2.

## Authentication context on activation

PIM's own MFA on activation does not ask again when the admin already did MFA earlier in
the session. `scripts/tools/Set-EntraRoleAuthenticationContext.ps1` sets what the activation of
chosen Entra roles requires: a Conditional Access authentication context, so the policy
that enforces it decides, or PIM's own MFA, or nothing. It needs
Entra ID P2 and an active Privileged Role Administrator or Global Administrator role, and
signs in with `RoleManagementPolicy.ReadWrite.Directory`, `AuthenticationContext.Read.All`
and `Policy.Read.All`.

- **It shows every role first**, built-in and custom, with what its activation requires
  today: none, MFA, or the context by id and name. A role on a context that no enabled
  Conditional Access policy includes is marked "not enforced": PIM lets it activate
  without any requirement.
- **Several targets in one run.** Pick a target, then one, several or all roles for it,
  then the next target, for example T0 with `c1` and T1 with `c2`. Enter ends the rounds;
  a role picked again takes the later target.
- **A context can be chosen only when an enabled Conditional Access policy includes it**:
  report-only and disabled policies do not count, and PIM would then let activations
  through with no requirement. MFA and none can always be chosen. It never creates a
  context or a policy.
- **A context prompts on every activation only with sign-in frequency "Every time".**
  An authentication strength alone, phishing-resistant MFA say, is met by a session that
  already used such a method, so the activation goes through without a prompt. The
  enforcing policy needs the session control **Sign-in frequency → Every time**; Microsoft
  documents a 5-minute clock skew, and further activations within 10 minutes of a
  reauthentication do not ask again. The script marks a choosable context when no enabled
  policy that includes it sets "Every time"; it can still be chosen.
- **A context and PIM's own MFA exclude each other**: Graph refuses both on one role. The
  script removes MFA before it sets a context, and disables the context before it sets
  MFA; when the second step fails, it puts the first one back. Justification, ticket and
  every other setting stay as they are.
- It writes only the roles that differ, after one typed APPLY for the whole plan, and
  changes nothing on a second run; `-WhatIf` shows the plan. Roles set to none are marked
  red in the plan and counted before the confirmation.
- Conditional Access Administrators and Security Administrators can change the policy
  and so control the activation of every role bound to its context. Emergency access
  accounts need a permanently active assignment, not an eligible one.

## Admin accounts and tiers

One person gets one dedicated [admin account](admin-accounts.md), not one per tier.
The tier comes from the roles that account is eligible for in PIM, and from the
Conditional Access policies on activating and using them. Put every T0 and T1 admin
account into one role-assignable group without a role (`grp-protect-adminaccounts` in
the default naming convention), so that only Privileged
Authentication Administrators and Global Administrators can reset its credentials; T0
Protection shows the accounts that are not. Onboarding does not do this for you: a
Privileged Role Administrator adds the account.

## Limits

- **Read-only.** T0 Protection never creates, recreates or changes a group, and never
  sets Hard Deletion Protection: that is done in the Microsoft Entra admin center, or by
  the scheduled job [Hard Deletion Protection for T0/T1
  Objects](scheduled-jobs.md#hard-deletion-protection-for-t0t1-objects). The banner offers no
  remediation button.
- **Hard Deletion Protection is a preview**, read from a beta property.
- **Azure levels appear only** on Role Classification and the Access Analyzer's Azure
  rows; T0 Protection counts Azure rights that control access or take over an identity.
  PIM Overview does not cover PIM for Azure resources.
- **Azure is read only at management groups**, in the global Azure cloud, and Azure
  Resource Graph leaves out what your account cannot read: without Reader on the tenant
  root management group, groups can be missing from that part of the list.
- **No tiers for delegated permissions or APIs other than Microsoft Graph**, and for
  custom roles only the one rule on tenant-wide consent ([Custom roles](#custom-roles)).
  A custom role that can consent to application permissions of another API stays
  Unclassified (backlog I42); PIM Overview shows every custom role as Unclassified.
- **Tiers change only with an IDemFlow release.** A role or permission Microsoft adds
  reaches the data through the weekly pull request, and your instance with the next
  IDemFlow release; until then it shows as *Unclassified*.
- **PIM checks skip** the ticket, eligibility expiry and the number of approvers. For an
  authentication context they check only that an enabled Conditional Access policy
  includes it, not that policy's grant controls or excluded users.

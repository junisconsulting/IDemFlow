# Entra roles are tiered by IDemFlow's own definition: T0 means a takeover path of its own

2026-11-18 · Accepted · Extended to application permissions by ADR 0017

AzTier rates a role T0 when any known path leads from it to Global Administrator, including
paths that work only because of something in the tenant. 33 of the 141 Entra roles in the
seed were T0 that way. Fifteen of them had one path in common, and eleven had no other:
make yourself a member of a group that is not role-assignable and holds privileged Azure
rights, then escalate through Azure.
Exchange, SharePoint, Teams and Groups Administrator were T0 for that reason alone.

Other sources draw the line elsewhere:

- TrustedSec ("Managing Privileged Roles in Microsoft Entra ID: A Pragmatic Approach",
  2025-11-18) rates T0 only roles with a path "without dependence on misconfiguration"; a
  path through a common misconfiguration makes a role T1. Nine roles are T0 there.
- SpecterOps' Tier Zero Table separates a role's default risk from its configuration risk
  and answers "it depends" for the latter, for example Application and Knowledge
  Administrator.
- EntraOps (Thomas Naunheim) classifies by role action into control and management plane;
  its control plane includes Global Reader because it reads BitLocker keys. Microsoft's
  "privileged" label marks roles with any sensitive action and leaves Groups, Exchange and
  SharePoint Administrator unmarked. Neither is a tiering by attack path.

IDemFlow now tiers Entra roles by its own definition:

- **T0 — control plane and tenant takeover.** The role reaches Global Administrator, or
  equal control of the tenant, on its own in any tenant: it grants roles, takes over
  privileged accounts, impersonates privileged workload identities, federates sign-in, or
  locks out or bypasses sign-in for the whole tenant.
- **T1 — workload and delegated administration.** The role writes to Entra ID or to a
  Microsoft 365 or Azure service, or reads sensitive data, without a takeover path of its
  own. A path that needs a tenant precondition (a group that is not role-assignable
  holding Azure Tier 0 rights, a user who owns a privileged app, an access package
  granting a T0 role) is a risk to remove, not a reason for T0.
- **T2 — limited scope or read-only.** The role administers a narrow feature or only reads,
  with no write path to identities, policies or admin devices.

*Sensitive data* is content or secrets of others: mail, files, chats, BitLocker and LAPS
secrets, sign-in and audit logs, HR data, security evidence. Directory metadata such as
users, groups and roles is not. *Policies* in T2 means identity, security and access
policies, including endpoint security settings; a narrow feature's own settings, such as
printers, branding or search answers, are not.

On that definition, 18 roles change against the AzTier v5.1.0 seed:

- **T0 → T1, the path needs a tenant precondition:** Directory Writers, Groups, Exchange,
  SharePoint, SharePoint Advanced Management, Teams, Yammer, Windows 365, Knowledge and
  Lifecycle Workflows Administrator, Knowledge Manager (a group that is not role-assignable
  with privileged Azure rights); User Administrator (the same, or an access package granting
  Global Administrator); Identity Governance Administrator (such an access package, or the
  same group);
  Authentication Administrator (a regular user owns a privileged service principal); Azure
  DevOps Administrator (a pipeline with privileged Azure rights); Entra Backup Administrator
  (its path needs a privileged grant revoked, or an admin disabled, within the last seven
  days).
- **T2 → T1:** Attribute Provisioning Administrator and Authentication Extensibility
  Administrator write Entra configuration; TrustedSec rates both T1 and Microsoft labels
  both privileged.

Kept at T0 although a source disagrees, each on purpose:

- **Intune Administrator.** Its path, a script on a Global Administrator's device, needs
  the admin's device to be Intune-managed. That is Microsoft's own design for privileged
  access workstations, not a misconfiguration, and Intune reaches the device without
  network access or a sign-in. TrustedSec rates it T1, SpecterOps T0.
- **Partner Tier1 Support.** TrustedSec rates it T1, but the role holds
  `microsoft.directory/applications/credentials/update`, the action behind Application
  Administrator's T0 in AzTier.
- **Domain Name and External Identity Provider Administrator.** TrustedSec rates them T1.
  A federated domain is a takeover path in AzTier; whether it still reaches an account in
  another domain is not verified here, so they stay T0.
- **AI Administrator and Agent ID Administrator.** Their path, impersonating an agent
  identity with a privileged Graph permission, has the shape of Application
  Administrator's; agent identities are new and spreading.

Microsoft Entra Joined Device Local Administrator stays T1: it is local administrator on
every Entra-joined device, privileged access workstations included, but needs a sign-in
on one to use it (TrustedSec: T2). Not verified live.

Cloud Device Administrator stays T1 although TrustedSec rates it T2: it reads the Windows
LAPS password of every Entra-joined device, privileged access workstations included, and
BitLocker keys, and it updates the device registration and device management policies.

A second pass checked all 124 T1 and T2 roles against the definition, not only those the
sources disagree on; each proposed change was confirmed by three independent reviews
against Microsoft Learn. It moved 12 more:

- **T2 → T1, the workload grants more than the role's Entra actions show:** Exchange
  Recipient Administrator (Recipient Management grants Full Access and Send As on any
  mailbox); Edge Administrator (the Edge management service force-installs any extension
  into every signed-in work profile, admin workstations included; T1, not T0, because it
  needs an admin's sign-in to managed Edge); Office Apps Administrator (Cloud Policy sets
  macro, Protected View and trusted-location policy for every licensed user); Insights
  Administrator (the only Viva Insights role that sees identifiable HR data); Reports
  Reader (every sign-in and audit log, like Security Reader and Global Reader).
- **T1 → T2, a narrow feature without sensitive data:** Kaizala Administrator (the service
  retired in 2023), Organizational Messages Approver and Writer, People Administrator
  (profile photos and profile card), Teams Devices Administrator, Teams Reader, Viva Goals
  Administrator.

In all, 30 Entra roles differ from AzTier. Result: T0 17 roles, T1 76, T2 48.

Considered options:

- Keeping AzTier's line (any known path, preconditions included). Rejected: it rates a
  third of all admin roles T0, so T0's controls (2 h activation, approval by 2 of 3, PAW)
  land on Exchange and Teams admins, and the tier stops telling an admin which accounts
  can take the tenant.
- A static "conditional" tier for roles whose path depends on the tenant. Rejected for the
  reason ADR 0009 gives: nobody keeps the conditions current. A precondition IDemFlow can
  read belongs in a check against the live tenant: T0 Protection's takeover
  preconditions (ADR 0014).

Consequences:

- Amends ADR 0009: Entra roles follow this definition, no longer AzTier's. The rest
  stands: one source, the data in `src/gui/src/data/tiering/`, no local overrides.
- `roleTiering.test.ts` pins the decisions a re-seed from AzTier would revert first.
- The re-tiered entries carry no `pathType` (T0 only) and no `sensitiveDataAccess`: that
  flag is AzTier's fact for its T1 roles, and junis has not assessed it for these. Role
  Classification leaves the field out rather than guess.
- AzTier's attack path page still applies to a role moved to T1: it describes the
  precondition to remove.
- Microsoft Graph application permissions keep their AzTier tiers for now, although the
  same line would move permissions such as `Group.ReadWrite.All` and
  `GroupMember.ReadWrite.All`, which are T0 through the same group path. Reviewing them
  against this definition was left for later (ADR 0017 did it). Until then the tier labels and descriptions state
  this definition for permissions too, so a permission's label can contradict its tier:
  `GroupMember.ReadWrite.All` is T0 through a precondition, and
  `DeviceManagementManagedDevices.PrivilegedOperations.All` is T2 although it wipes managed
  devices, admin workstations included.
- T0 Protection reports two of the preconditions in the live tenant (2026-11-24, ADR
  0014): groups that are not role-assignable and whose Azure Tier 0 rights reach more than
  one subscription, and applications with T0 rights that an unprotected account owns.
  Access packages are backlog I17; a pipeline and the seven-day window cannot be read.
  Each of the sixteen roles carries its precondition in the tier data
  (`takeoverPreconditions`), which Role Classification shows.
- PIM targets follow the tier, so PIM Overview, the PIM baseline and the drift report show
  deviations for the moved roles without a change in the tenant.

Amended 2026-11-26 by ADR 0017: the tiers are derived by rules from Microsoft's role
definitions, and this definition is what the rules apply. Statements above about the AzTier
seed, `pathType`, `sensitiveDataAccess` as AzTier's fact and the pending permission review no longer apply.
The rules add two roles at T0: Tenant Governance Administrator and Customer Delegated Admin
Relationship Administrator, both of which accept requests that give admins of another
tenant Entra roles here.

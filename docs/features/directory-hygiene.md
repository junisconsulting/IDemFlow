# Directory hygiene

Users, groups, devices, apps → lifecycle status → bulk actions

The directory pages list what lives in your tenant, flag what has gone stale or lost its
owner, and let you clean it up: one object at a time, in bulk, and with a mail to the
people responsible. Every change runs as you, so your own Entra roles decide what you can
do. Find them at the top of the sidebar; Devices, SCIM and App Proxy are under
**More tools**.

<p align="center">
  <img src="../images/lifecycle.svg" alt="One lifecycle for users, groups, devices and apps: Enabled, with sign-in allowed; Disable blocks sign-in and Enable lifts it again; Delete, from either state, moves the object into the recycle bin, where Restore brings it back for 30 days before it is gone. Users come back with their groups, licences and roles unless the sign-in name was reused. Groups cannot be disabled and are restored in Entra only. Device soft delete is a Microsoft preview, devices without a trust type are gone at once, and restoring needs a device role. App registrations are disabled through the beta property isDisabled. With notify, IDemFlow changes the object first and only then mails the user's manager and sponsors, or the owners." width="100%">
</p>

## The pages

| Page | Shows | You can |
| --- | --- | --- |
| **Users** | cloud-only accounts and the recycle bin, plus synced accounts with a T0 or T1 Entra role (marked *Synced*, read only), with the tabs *All*, *Members*, *Guests* and *Admin accounts* and their counts (a tab sets the Type filter and keeps the other filters); type (admin account, guest, pending guest, member), where an account with a T0 or T1 role is an admin account whatever its name ([which accounts count](admin-accounts.md#which-accounts-count)); *Admin because*; last sign-in, amber after 45 days, red after 90 (*Unknown* where Microsoft Graph refuses it: it needs `AuditLog.Read.All`, a Microsoft Entra ID P1/P2 license and a role that may read sign-in logs, and has none for deleted users); manager and sponsor | disable, enable, delete, restore, re-send a guest invitation, change manager or sponsor, notify; [create admin accounts](admin-accounts.md) (*All*, *Admin accounts*), invite guests (*All*, *Guests*) |
| **Groups** | security groups (Microsoft 365 and synced groups on request), tier, members, owners, nesting, signals; *Where used* per group | [create a managed group](#create-a-group); delete, delete and notify owners; change owners and description |
| **Devices** | OS, join type, ownership, compliance, last seen, amber after 90 days, red after 180; owners | disable, enable, delete, restore, notify owners |
| **App Registrations** | audience, credentials (expired, expiring), last use, permissions, [tier](#app-tier); owners; service management reference (the app's CMDB entry, column hidden by default, filter *No reference* or `?reference=none`) | disable, enable, delete, restore, notify owners (IDemFlow's own app registrations cannot be disabled or deleted here); change owners, the service management reference (not cleared while Settings → Governance requires it) and API permissions; create, which also creates the Enterprise App (service principal) and makes the chosen owners owners of both |
| **Enterprise Apps** | service principals and managed identities; assignment required, visible to users, credentials (on the app registration and on the service principal itself, such as a third-party app's; a managed identity's are Azure's own and left out), last use, permissions, [tier](#app-tier) | [require assignment, hide, disable, enable, delete, delete and notify owners](#enterprise-app-actions); change owners and API permissions |
| **SCIM** | provisioning connections and their health: orphaned, quarantined, never run, paused, stale, healthy | read only |
| **App Proxy** | published on-premises apps: URLs, pre-authentication (passthrough in red), single sign-on, certificates | read only |

Bulk actions exist on Users (disable, enable, delete), Groups (delete) and Devices
(disable, enable, delete); every list exports to CSV.

**Group signals** flag a paused dynamic rule, licence errors, no owner, no members, a
group empty for 90 days, expiry within 30 days, a public Microsoft 365 group, a missing
description and a synced group. *Where used* lists a group's app assignments, directory
roles, PIM for Groups, Conditional Access policies and parent groups, and says that an
empty list does not prove a group unused.

## App tier

The **Tier** column on App Registrations and Enterprise Apps shows the highest tier among
the application permissions granted to the app's service principal in your tenant, with
the same badge as roles and groups. Only a grant takes effect, so a permission an app
registration merely requests does not count, and delegated permissions carry no tier.
An app with no granted application permission (no service principal here, or requested
permissions only) shows "—", which sorts last. The column ranks, sorts and filters
T0, *Unknown*, T1, *Unclassified*, T2: *Unknown* means a permission's API could not be
read and could hold T0; *Unclassified* means a granted permission is not tiered (another
API, or one IDemFlow's data leaves unjudged) and could be more than T2.

App Registrations takes the grants from the same read as Enterprise Apps, so the Tier
cell shows "…" until it is in, and *Unknown* if it failed or the app's service principal
was created after it (Refresh reads it again). The expanded row lists the
granted application permissions, and apart from them as *requested* the ones the app
registration asks for that are not granted, which take no effect. Refresh, or a change
in the API permissions panel, reads the grants again.

When you add Microsoft Graph application permissions, the picker shows a least-privilege
hint under `Group.Read.All`, `GroupMember.Read.All` and `User.Read.All`: what each reads
beyond its *ReadBasic* counterpart (`Group.Read.All` also reads the conversations of every
Microsoft 365 group) and that the counterpart is enough if the app needs only that. The
hint changes no tier and blocks nothing; try the narrower permission first.

## Enterprise app actions

*Visible to Users* shows whether an app is hidden from My Apps (the `HideApp` tag);
filter it in the column header like *Assignment Required*. Each row's menu offers only
the direction that changes something, one app at a time, and greys out with the reason
what the app type does not allow:

| Action | Third-party | My organization | Microsoft | Managed identity |
| --- | --- | --- | --- | --- |
| Require or stop requiring assignment | yes, except requiring it on IDemFlow's own app | yes, except requiring it on IDemFlow's own app | yes | no user sign-in |
| Hide from or show to users | yes | yes | Microsoft documents hiding for non-Microsoft apps only | no user sign-in |
| Disable, enable | yes, except IDemFlow's own app | yes, except IDemFlow's own app | no | no |
| Delete, delete and notify owners | yes, except IDemFlow's own app | delete it on App Registrations | cannot be deleted | managed on its Azure resource |

Every action confirms in a dialog first:

- **Require assignment** reads how many users, groups and service principals are
  assigned and warns that everyone else, users and app-only callers alike, loses access
  at once (Global Administrators excepted) and that user consent stops; with none
  assigned it warns in red. A count that cannot be read is said so, never shown as 0.
  **Stop requiring** warns that every user in the tenant can then sign in.
- **Disable** stops the app getting tokens in this tenant; **Enable** reverses it with
  the configuration kept. IDemFlow's own apps (the sign-in and Self-Service apps, the
  backend identity's app registration, IDemFlow's registration in each connected tenant)
  are greyed out, Delete and Require assignment too: each would cut IDemFlow or its app
  owners off. Enabling one and stopping a required assignment stay possible.
- **Show** cannot remove a `HideApp` tag that comes from the app registration: it is
  greyed out for your own apps and reports a failure for a third-party app.
- **Delete** warns that access ends at once. The service principal stays 30 days in the
  recycle bin, which the Entra admin center does not show, and comes back only through
  PowerShell: the dialog offers `Restore-MgDirectoryDeletedItem -DirectoryObjectId <id>`
  to copy. Conditional Access and token policies do not come back, and whether
  assignments and consents do is not documented. A third-party app returns with the next
  consent; **Disable** blocks it for good.

The changes need Application Administrator or Cloud Application Administrator, and
**Delete and notify owners** needs an IDemFlow admin; operators see it greyed out.

## Notify the people responsible

**… & send notification** (or **& notify**) changes the object first and mails only if
that worked:

| Object | Who gets the mail |
| --- | --- |
| User | their manager and user sponsors, never the account itself; group sponsors are named, not mailed |
| Group | its owners, read fresh when the dialog opens |
| Device | its registered owners |
| App registration | its owners with a sign-in name |
| Enterprise app | its owners with a mail address or sign-in name, read when the dialog opens |

An override field replaces the detected recipients. The grace period you enter only
appears in the mail; nothing is scheduled. Disabling an app registration asks for none:
its mail names no deletion date, since no job deletes an app disabled here. Enterprise
apps differ: a substitute recipient is asked for only when no owner can be reached, and
the mail always names the 30-day recycle bin. Sending needs an IDemFlow admin, and the mail
texts are edited under Settings → Notifications & Communication → Content.

## Create a group

**Create Group** builds a managed group from the
[naming convention](../naming-convention/groups.md): family, scope, role and suffix, with
the name checked as you type and errors shown before you can create it. The tier is never
chosen; it follows from family and role. A description is required. A role-assignable
group is possible, but the flag cannot be changed later and a tenant holds at most 500;
the page counts them and warns from 400.

## The dashboard

The start page sorts what these pages show into Critical, High and Clean up, and opens
each list already filtered: [dashboard.md](dashboard.md).

## Lists

- **200 rows** show at first, with *Show more*; filters, counts, bulk actions and
  exports cover every row that matches the filter.
- **Deleted objects are hidden when Users, Devices and App Registrations open.** Their
  Status filter starts at *Enabled, Disabled*; remove the chip to see the recycle bin
  and restore from it. Every visit starts with the filter again.
- **The Status badge says since when.** Hover over or tab to *Deleted* for the deletion
  time and the day the recycle bin lets the object go for good (30 days later). *Disabled*
  reads the newest audit-log change that switched the object off, with who did it; a
  creation that set it disabled counts. The audit read runs only when the tooltip opens,
  once per object and session, and needs `AuditLog.Read.All`, Entra ID P1/P2 and a role
  that may read reports (Reports Reader, Security Reader). Where IDemFlow cannot tell, the
  tooltip says *unknown* and why.
- **Unknown is never "none".** A value still loading shows "…", one that failed to load
  shows as unknown, and neither matches a "no owner" filter or counts on the
  [dashboard](dashboard.md).
- **Last Usage marks a date shared by many apps.** Microsoft documents that its sign-in
  report may book partial sign-ins as app-only sign-ins, and the report has been seen to
  stamp thousands of service principals within minutes with no sign-in behind them.
  When at least 100 values of one sign-in type fall within 30 minutes and the 2 hours
  before hold less than 5 % of that, the tooltip on App Registrations and Enterprise Apps
  marks each value in that window and says how many apps in the report share it,
  deleted apps included; an info icon follows the date when the date shown is one of
  them. Windows within 2 hours of the report's data end (the previous day, 23:59 UTC)
  are left alone, because every busy app's newest value piles up there; a burst in that
  stretch is marked a day later. The date itself stays: sorting, filters, the dashboard and scheduled jobs
  keep using the newest value, so an app never looks less used than the report says.
  The check runs once the whole report is read and marks nothing if the read failed. A
  report row without a date (`0001-01-01`) reads *Never*.
- **Last Usage shows an app-only value as *Delegated* when the app holds no credential.**
  Microsoft's sign-in report also books user sign-ins as app-only sign-ins of the app
  itself (seen live: the app-only value carried the request of a user's sign-in). An app
  with no secret, certificate or federated credential cannot sign in as itself, so for
  such an app the tooltip shows that value as *Delegated*, with the note that Microsoft
  books it as app-only; if a *Delegated* value exists, the newer of the two stays. This
  applies to apps registered in your tenant that are ordinary applications, not managed
  identities or agent identities. When you open the tooltip, IDemFlow reads the
  credentials of the app registration and the enterprise app, federated credentials
  included, once per app and session (`Application.Read.All`, which the lists already
  use); an expired credential counts. While that read runs, and when it fails, the
  tooltip keeps Microsoft's label and says so. The date itself does not change: sorting,
  filters, the dashboard, exports and scheduled jobs use it as before.
- **Lists load once per session.** Changes made outside IDemFlow appear after
  **Refresh**.

## Permissions

| Change | Delegated permission | Entra role you may also need |
| --- | --- | --- |
| Users: disable, enable, delete, restore, manager, sponsor | `User.ReadWrite.All` | one that may change those users |
| Guest invitations | `User.Invite.All` | — |
| Groups: create, delete, owners, description | `Group.ReadWrite.All` | role-assignable groups also `RoleManagement.ReadWrite.Directory` and Privileged Role Administrator |
| Devices: disable, enable, delete | `Device.ReadWrite.All`, which Graph does not list as delegated: each admin is asked for it at their first device action. An admin who may not grant consent (a Cloud Device Administrator) gets Entra's "Need admin approval" page instead, and IDemFlow then says the permission was not granted | — |
| Devices: restore | `Device.ReadWrite.All` | Cloud Device, Intune or Global Administrator |
| Apps: disable, enable, create, declare permissions | `Application.ReadWrite.All` | — |
| Enterprise Apps: assignment, visibility, disable, enable, delete | `Application.ReadWrite.All` | Application or Cloud Application Administrator |
| Application permissions, admin consent | `AppRoleAssignment.ReadWrite.All` (T0), `DelegatedPermissionGrant.ReadWrite.All` | a role that may grant consent |
| SCIM (read) | `Synchronization.Read.All` | Application, Cloud Application or Hybrid Identity Administrator |

## Limits

- **Not every change asks first.** A delete confirms in a dialog on users, groups and
  enterprise apps, and in a plain browser prompt on devices and app registrations.
  Disable asks first on users (one or many), app registrations and enterprise apps, not
  on devices. Enable asks on enterprise apps and for several users at once. Restoring a
  user asks; restoring a device or an app registration acts at once.
- **Deleted enterprise apps are restored in PowerShell**, not here.
- **A group is restored in Entra**, not here.
- **Groups do not see service principals as owners, maybe not as members.** IDemFlow
  reads them on Graph v1.0, which leaves service principals out of a group's owners: a
  group owned only by one shows "No Owner" and the no-owner signal. Whether the member
  count includes them is unverified, so a group whose only members are service
  principals may show "Empty".
- **App Proxy shows no connector groups**: reading them would need a write permission.
- **A managed identity's Owners cell shows "—"** on Enterprise Apps: it cannot hold
  owners, so the "no owner" filter leaves it out. A service principal counts as an owner
  in both app lists, but is never mailed: the notify dialogs write to users only.
- **An app last used between mid-January and May 2026 may look older than it is.** In a
  large tenant the sign-in report held almost no app-only sign-ins for that period, so
  such an app shows an earlier date. That matters for inactivity thresholds of 180 days
  and more.
- **The *Delegated* date can lag behind the sign-in log.** Microsoft's report carries a
  collected value for it, which was seen ten days behind the user sign-ins in the log.
  Last Usage still shows the newest date of any type.
- **An app with a credential can show user sign-ins as *App-only auth* too.** IDemFlow
  can tell them apart only for an app without any credential. To check one app, look at
  its service principal sign-ins in the Entra admin center (Sign-in logs → *Service
  principal sign-ins*, filtered by the application ID): none on that day means the
  app-only value was a user's sign-in. The logs reach back 30 days.
- **A credential deleted after the sign-in is not noticed.** The tooltip reads the
  credentials an app holds now, so an app that signed in as itself with a secret that is
  gone since shows that sign-in as *Delegated*.
- **A SAML app is never shown as *Delegated* this way:** its token-signing certificates
  on the enterprise app count as credentials.
- **"Disabled since" reaches back only as far as the audit log**: 30 days with Entra ID
  P1/P2. A change appears there a few minutes after it was made, and an object whose
  disabling change is not among its newest 150 audit events reads *unknown*. Deleted
  enterprise apps are not listed, and a device without a trust type is deleted for good at
  once, so neither badge has a tooltip.
- **Enterprise Apps' Credentials counts every certificate on the service principal**, an
  inactive SAML signing certificate left there after a rotation included: such an app
  reads *Expired* while its active certificate is valid, until the old one is removed.
- **A device without a trust type** (created through Graph, a non-persistent VDI, a
  printer) is deleted for good at once: the prompt says so, the row offers no Restore,
  and *Delete & Notify* is greyed out, as the owner mail promises 30 days in the recycle bin.

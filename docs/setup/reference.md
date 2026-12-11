# Setup reference

Look-ups for the setup pages: what the setup script does, how to set up without it, every
environment variable, and how to back up an instance.

- [The setup script](#the-setup-script)
- [Without the script: the portal](#without-the-script-the-portal)
- [Environment variables](#environment-variables)
- [Backup and moving an instance](#backup-and-moving-an-instance)
- [Where things are defined](#where-things-are-defined)

## The setup script

`scripts/Initialize-IdemFlowApp.ps1` registers IDemFlow in a tenant. Each path's step 1
shows the call; `-WhatIf` first shows every write without touching the tenant.

Run it as a Global Administrator, or as Privileged Role Administrator together with
Application Administrator: creating a role-assignable group takes
`RoleManagement.ReadWrite.Directory`. In a connected tenant, Application Administrator alone
is enough. All three were tested. When `Connect-MgGraph`
asks for that permission, **consent for yourself only** and leave *Consent on behalf of
your organization* unticked, so the grant does not reach everyone who uses Microsoft
Graph PowerShell in your tenant.

Requires the `Microsoft.Graph.Authentication` module:
`Install-Module Microsoft.Graph.Authentication -Scope CurrentUser`.

### What it creates

It creates or updates, in this order:

- **IDemFlow**, the admins' app registration: SPA platform, redirect URIs, the
  delegated permissions on all four resources, the app roles `IDemFlow.Admin` and
  `IDemFlow.Operator`, and `groupMembershipClaims` ([access](access.md#a-role-counts-only-with-its-group))
- its enterprise application, created with *Assignment required?* = **Yes**: Entra
  issues a token only to assigned users and active Global Administrators, so on a
  fresh install only an active Global Administrator can sign in until the admin group
  has members. An existing enterprise application keeps its setting until you pass
  `-RequireAssignment`, and every run warns while it is No.
- **IDemFlow Self-Service**, the app owners' app registration: SPA redirect URIs (each
  of IDemFlow's with `/me` appended) and the delegated Microsoft Graph permissions
  `User.Read` and `Application.ReadWrite.All`, nothing else; no app roles
- its enterprise application, with *Assignment required?* = No, so every user and
  guest of the tenant can sign in. A run sets it back to No if someone switched it on.
- two role-assignable security groups with assigned membership and no owners:
  `grp-app-idemflow-admin`, assigned `IDemFlow.Admin`, and
  `grp-app-idemflow-operator`, assigned `IDemFlow.Operator`. Their members become
  protected users, and only a Privileged Role Administrator or Global Administrator
  can change who is in them. A group the script creates gets a description with its
  tier and protection, per the [naming convention](../naming-convention/groups.md).

Both registrations also get IDemFlow's logo, internal notes (what the app is for, who
set it up and when, where it comes from), the instance as home page URL (*IDemFlow
Self-Service*: its `/me/apps` page; none while every redirect URI is on localhost) and
the GitHub repository as marketing URL. Each is written only where the field is still
empty, so whatever you set in the portal stays. With `-Owner`, the users named there
become owners of both registrations; you do not, unless you name yourself. Owners are
a T0 path ([access](access.md#owners-are-t0)).

It is idempotent: a second run creates nothing and only re-applies the two
registrations (printed as `[updated]`). Run it again after an IDemFlow upgrade to pick
up new permissions. IDemFlow's redirect URIs and app roles are merged, so nothing you
added by hand is lost. Its **API permission list is replaced** with the canonical set,
which is the point of re-running it; a permission dropped that way keeps its consent
grant until an admin revokes it in the portal. *IDemFlow Self-Service* is reset on
every run: its permission list, and its redirect URIs, which follow IDemFlow's. Pass
`-SelfServiceDisplayName` and `-Owner` on every run as on the first one.

At the end it prints where to grant consent for both registrations, who adds the group
members, and the values for the configuration: `ENTRA_CLIENT_ID`, `ENTRA_TENANT_ID`,
their `VITE_ENTRA_*` copies, `ENTRA_SELF_SERVICE_CLIENT_ID`, and the object ids of the
two groups, `ENTRA_ADMIN_GROUP_ID` and `ENTRA_OPERATOR_GROUP_ID`.

### When it refuses, and what it leaves to you

It **refuses** an existing object it would adopt that is not in the shape it creates,
and writes nothing for that object or after it:

- a group that is not role-assignable, has an owner, has dynamic membership or is not
  a security group. Rename it so the next run creates a new one, or pass
  `-AdminGroupId` / `-OperatorGroupId` with a group that fits.
- an *IDemFlow Self-Service* registration with an owner not named in `-Owner` (on it
  or on its enterprise application), a secret, certificate or federated credential, a sign-in audience
  other than this directory, a web or public-client redirect URI, implicit grant, an
  exposed API (Application ID URI or scopes) or app roles. Its name is public and
  members may register apps by default, so the script does not adopt a registration
  someone else set up first. Remove what the message lists, delete the registration
  so the next run creates a new one, or name an owner you mean to keep with `-Owner`.
- a name that matches more than one app registration or group. Pass the id
  parameter the message names.

It **removes nothing**. Every run not refused before reports as `[warn]` at its end what is left for you to remove:
an assignment of either role to anyone but the two groups, and every owner of the IDemFlow registration or its enterprise application not
named in `-Owner` ([owners are T0](access.md#owners-are-t0)).

### Parameters

| Parameter | Default | When to change it |
| --- | --- | --- |
| `-RedirectUri` | `http://localhost:5173` | Every deployment: the address admins open, e.g. `https://<name>.azurewebsites.net`, `http://localhost:3030` for a local `docker compose up`, or `https://idemflow.example.com` behind a proxy. Existing URIs are kept, so you can hold several, and one run takes several comma-separated (`-RedirectUri https://a.example,https://b.example`); the default applies to a new registration only, so an upgrade run without `-RedirectUri` adds nothing. *IDemFlow Self-Service* gets each of IDemFlow's URIs with `/me` appended. |
| `-DisplayName` | `IDemFlow` | Your own name. It is the lookup key on a repeat run: rename the app in the portal and the next run creates a new one, unless you pass its id. |
| `-Owner` | — | UPNs of the system owners IDemFlow is handed over to: they become owners of both registrations. Dedicated admin accounts only, because owners are T0 ([access](access.md#owners-are-t0)). Added, never removed. Pass the same list on every run: an owner not named on *IDemFlow Self-Service* is refused, which stops the run; one on the IDemFlow registration or its enterprise application is reported as `[warn]` at the end. |
| `-SelfServiceDisplayName` | `<DisplayName> Self-Service` | Your own name for *IDemFlow Self-Service*, e.g. to follow your naming convention. The same lookup rule applies, so pass it on every run. |
| `-AppId` | — | More than one app registration is called `<DisplayName>`: the script refuses to pick one. Pass the client id IDemFlow signs in with; a registration found this way keeps its name. |
| `-SelfServiceAppId` | — | The same for *IDemFlow Self-Service*. |
| `-AdminGroupName` | `grp-app-idemflow-admin` | Your own naming. |
| `-AdminGroupId` | — | Use a role-assignable group without owners that you created yourself, instead of looking one up by name. |
| `-OperatorGroupName` / `-OperatorGroupId` | `grp-app-idemflow-operator` / — | The same for the operator group. |
| `-ConnectedTenant` | off | Every tenant except the home tenant ([more tenants](more-tenants.md)). |
| `-RequireAssignment` | off | Switch an existing IDemFlow enterprise application to *Assignment required?* = Yes. Refused while the admin group has no direct member, which would leave only active Global Administrators able to sign in, and together with `-ConnectedTenant`. The script never sets it back to No. |

## Without the script: the portal

Everything the setup script does, by hand. The script is the tested path; use this when a
policy keeps you from running it.

### App registrations

*Entra portal → App registrations → New registration*

- **Supported account types:** this organizational directory only
- **Platform:** Single-page application (SPA)
- **Redirect URI:** the origin IDemFlow is served from, exactly —
  `http://localhost:5173` for local dev, `https://…` for a deployment

Then add the delegated permissions under **API permissions**. They span **four
resources**, and each has to be added separately:

| Resource | Search for | Used for |
| --- | --- | --- |
| Microsoft Graph | *Microsoft Graph* | almost everything |
| Azure Service Management (`https://management.azure.com`) | *Azure Service Management* | the Access Analyzer's Azure RBAC and billing planes, and T0 Protection's groups holding Azure rights that control access or take over an identity |
| Office 365 Exchange Online (`https://outlook.office365.com`) | *Office 365 Exchange Online* | the Exchange plane, and naming the mailbox an application's management scope targets |
| Power BI Service (`https://analysis.windows.net/powerbi/api`) | *Power BI Service* | the Fabric / Power BI plane |

The exact scope list lives in
[`src/gui/src/config/authConfig.ts`](../../src/gui/src/config/authConfig.ts)
(`ALL_PERMISSION_SCOPES`) and is rendered — with a description and the feature that
uses it — under **Settings → About** in the running app, which also shows how many
are actually granted. Two traps:

- The Exchange permission is **`Exchange.Manage`, not `Exchange.ManageV2`**. They are
  not interchangeable: a token holding only ManageV2 is valid but unauthorized for
  the endpoint IDemFlow calls, and Exchange answers 403.
- Granting only Microsoft Graph is the usual reason a plane silently reports
  "nothing found".

Then **IDemFlow Self-Service**, in the home tenant only —
*App registrations → New registration*:

- **Name:** `IDemFlow Self-Service` — the script finds it by this name on a later run
  (another name: pass it as `-SelfServiceDisplayName`)
- **Supported account types:** this organizational directory only
- **Platform:** Single-page application (SPA)
- **Redirect URI:** `{origin}/me` for each origin registered on IDemFlow —
  `http://localhost:5173/me` for local dev
- **API permissions:** Microsoft Graph, delegated, exactly `User.Read` and
  `Application.ReadWrite.All`. Every user of the tenant gets a token with these, so
  add nothing else.
- **No** app roles, secrets, certificates, federated credentials or *Expose an API*
  entries
- **No owners** but the admin accounts you will pass as `-Owner`, on the registration
  and on its enterprise application. Microsoft documents that the portal adds whoever
  registers an app as its owner, so remove yourself afterwards unless you are one of them.
- *Enterprise applications → IDemFlow Self-Service → Properties*: leave *Assignment
  required?* at **No**, so every app owner can sign in.

### Admin consent

A Global Administrator grants consent once per app registration, in the home tenant
for both:

- *App registrations → IDemFlow → API permissions → **Grant admin consent***
- *App registrations → IDemFlow Self-Service → API permissions → **Grant admin consent***

The `/adminconsent` URL does the same thing, but it redirects to one of the app's
reply URLs afterwards — with only SPA reply URLs registered that redirect can fail
*after* consent was recorded. The portal button has no such caveat.

```
https://login.microsoftonline.com/<tenant-id>/adminconsent?client_id=<app-id>
```

IDemFlow's consent covers all four resources in one go. Without consent every Graph
call of that app fails at sign-in, not later.

### Roles and groups in the portal

1. *App registrations → IDemFlow → App roles → Create app role*, once for each role.
   Allowed member types **Users/Groups**, enabled:
   - Display name `IDemFlow Admin`, value **`IDemFlow.Admin`**, description
     "Can change IDemFlow instance settings (backend auth mode, scheduler, mail
     templates, connected tenants). Includes everything IDemFlow Operator can do."
   - Display name `IDemFlow Operator`, value **`IDemFlow.Operator`**, description
     "Can read IDemFlow's instance data — scheduled jobs and their history, the
     desired state, the PIM activation history, the connected tenants — and switch
     the Groups page's data scope."

   The value must be exactly this: it is case-sensitive, and it is the only field
   compared. Display name and description are free text.

   Getting the value wrong is the most common setup mistake, and correcting it later
   is awkward: Entra refuses to change a value while the role is enabled, so it takes
   disable → save → edit → enable. Assignments survive that, they hang off the id.
2. *App registrations → IDemFlow → Manifest*: set
   `"groupMembershipClaims": "DirectoryRole, ApplicationGroup"`.
   `DirectoryRole` emits the `wids` claim; without it the Global Administrator
   fallback never fires. `ApplicationGroup` emits `groups`, limited to the groups
   assigned to this app that the user is a direct member of, so that IDemFlow can
   accept a role only together with its group
   ([access](access.md#a-role-counts-only-with-its-group)).
3. A **Privileged Role Administrator** (or Global Administrator) creates two security
   groups, *Groups → New group*:
   - Names `grp-app-idemflow-admin` and `grp-app-idemflow-operator`, per the
     [naming convention](../naming-convention/groups.md) (an application assignment,
     not a workload permission)
   - **Microsoft Entra roles can be assigned to the group: Yes.** It can be set only
     at creation. Members of a role-assignable group are protected users, and only a
     Privileged Role Administrator, a Global Administrator or an owner of the group can
     change its membership — not a Groups Administrator or a User Administrator. An owner
     could add anyone, which is why these groups have none.
   - Membership type **Assigned**, **no owners**: leave the field empty and remove any
     owner Entra adds
   - Description, as the script writes it (admin group, then operator group):

     ```text
     Tier: T0 | Created: <yyyy-mm-dd> | Membership: assigned | Nesting: detective only (role-assignable) | PIM: none | Protection: role-assignable, no owners | Purpose: assigned the IDemFlow.Admin app role of the IDemFlow enterprise app
     Tier: T1 | Created: <yyyy-mm-dd> | Membership: assigned | Nesting: detective only (role-assignable) | PIM: none | Mitigation: reads break-glass ids and CA snapshots — members T0/T1 admins only | Protection: role-assignable, no owners | Purpose: assigned the IDemFlow.Operator app role of the IDemFlow enterprise app
     ```

4. *Enterprise applications → IDemFlow → Users and groups → Add user/group*: the
   admin group with the role **IDemFlow Admin**, then the operator group with
   **IDemFlow Operator**. Members go into the groups directly: app roles do not flow
   through nested groups.
5. Once the admin group has a member: *Enterprise applications → IDemFlow →
   Properties*, *Assignment required?* = **Yes** ([access](access.md#assignment-required)).
6. Remove every owner but the admin accounts you will pass as `-Owner`
   ([owners are T0](access.md#owners-are-t0)): *App registrations → IDemFlow → Owners*,
   and *Enterprise applications → IDemFlow → Owners*.
7. Copy both groups' object ids into `ENTRA_ADMIN_GROUP_ID` and
   `ENTRA_OPERATOR_GROUP_ID` ([environment variables](#environment-variables)).

## Environment variables

Only the Entra ids live in configuration; everything else is set in the app
([first sign-in](first-sign-in.md)). Where they go: on App Service the deploy script sets
them; with Docker, the [`.env` next to `docker-compose.yml`](docker.md#2-write-the-env-file);
for local development, `src/gui/.env`, copied from
[`src/gui/.env.example`](../../src/gui/.env.example).

| Variable | Purpose |
| --- | --- |
| `VITE_ENTRA_CLIENT_ID` | Application (client) ID — the SPA's fallback, baked into the bundle at build time. The SPA takes the backend's value from `GET /api/auth-config` first |
| `VITE_ENTRA_TENANT_ID` | Directory (tenant) ID — same |
| `ENTRA_CLIENT_ID` | Same value, for the backend: **required** — the backend checks every sign-in against it, and it seeds the tenant registry |
| `ENTRA_TENANT_ID` | Same value, same reason |
| `ENTRA_SELF_SERVICE_CLIENT_ID` | Application (client) ID of *IDemFlow Self-Service*, for [App Owner Attestation](../features/scheduled-jobs.md#the-owner-page): the owner page signs in with it and the backend checks every `/api/me` sign-in against it. It must differ from `ENTRA_CLIENT_ID`. No `VITE_` copy: the browser reads it from the backend. |
| `ENTRA_ADMIN_GROUP_ID` | Object id of the admin group, `grp-app-idemflow-admin`. The backend accepts `IDemFlow.Admin` only from a direct member of this group ([access](access.md#a-role-counts-only-with-its-group)). Missing or not a GUID: only active Global Administrators are Admins. |
| `ENTRA_OPERATOR_GROUP_ID` | The same for the operator group, `grp-app-idemflow-operator`, and `IDemFlow.Operator`. Missing or not a GUID: only Admins are Operators. |
| `IDEMFLOW_INSECURE_NO_AUTH` | Optional, local development without sign-in only (the [App Owner Attestation](../features/scheduled-jobs.md#the-owner-page) owner page still answers 503) — see [local development](local-development.md) |

Optional, every path:

| Variable | Default | Purpose |
| --- | --- | --- |
| `PORT` | `3030` | Backend port. 3030 rather than 3000 — 3000 collides with Docker Desktop and WSL relays. |
| `DATA_DIR` | the app directory | Where the persisted admin state goes. Set it to a mounted volume in a container. |
| `BACKEND_CLIENT_SECRET` | — | The backend identity's client secret (`app-registration`, [backend identity](backend-identity.md)), if you would rather inject it than store it in the config file. It wins over the Settings field, which then locks, and is never written to the file. On App Service, the deploy script's `-BackendClientSecret` sets it. |
| `BACKEND_CLIENT_ID` | — | Not secret — enter it in Settings instead, or on App Service with the deploy script's `-BackendClientId`. Set, it wins over its Settings field, which then locks, and is never written to the file. The backend identity signs in to `ENTRA_TENANT_ID`, the home tenant. |
| `BACKEND_GITHUB_APP_ID` | — | The GitHub App's App ID (the number, not the Client ID), for [Tenant Documentation on GitHub](../features/tenant-documentation.md#github). Not secret — Settings is fine for it too. Set, it wins over its Settings field, which then locks, and is never written to the file. |
| `BACKEND_GITHUB_APP_PRIVATE_KEY` | — | The GitHub App's private key, the content of its `.pem` file, if you would rather inject it than store it in the config file. Real line breaks and `\n` escapes both work, so the key can be given on one line. It wins over the Settings field, which then locks, and is never written to the file. |
| `BACKEND_ANTHROPIC_API_KEY` | — | The Anthropic API key with which [Tenant Documentation](../features/tenant-documentation.md#pictures) draws its pictures as *Claude by Anthropic*, if you would rather inject it than store it in the config file. It wins over the Settings field, which then locks, and is never written to the file. |
| `BACKEND_FOUNDRY_API_KEY` | — | The Foundry API key with which [Tenant Documentation](../features/tenant-documentation.md#pictures) draws its pictures on *Claude on Microsoft Foundry* when the job's *Foundry authentication* is *API key*, if you would rather inject it than store it in the config file. It wins over the Settings field, which then locks, and is never written to the file. |
| `IDEMFLOW_DATA` | the named volume `idemflow-data` | Docker Compose only: a host path to bind-mount as `/app/data` ([Docker](docker.md#data)). |

`.env` is gitignored and is **not** covered by the settings export — transport it
yourself when moving an instance.

### What the boot log says about them

The unprefixed pair is the trust anchor of the backend's sign-in checks. **Without it,
or with either value not a GUID, the backend fails closed:** every `/api` route except
`GET /api/health`, `GET /api/branding`, `GET /api/branding/logo` and `GET /api/auth-config`
answers 503, and the boot log says so:

```
[auth] ENTRA_TENANT_ID / ENTRA_CLIENT_ID are not set, or not GUIDs — every /api route except /api/health, /api/branding, /api/branding/logo and /api/auth-config answers 503.
```

`ENTRA_SELF_SERVICE_CLIENT_ID` is checked on its own. Missing, not a GUID, or equal to
`ENTRA_CLIENT_ID` (a copied id would merge the admins' and the owners' sign-in into
one), it stops only App Owner Attestation, and the boot log says so. An instance that
does not run that job can ignore the line:

```
[auth] ENTRA_SELF_SERVICE_CLIENT_ID is not set, not a GUID, or equal to ENTRA_CLIENT_ID — /api/me answers 503 and App Owner Attestation cannot run Live.
```

The two group ids are checked on their own too. While one is missing or not a GUID,
its app role admits no one, and the boot log says so:

```
[auth] ENTRA_ADMIN_GROUP_ID is not set, or not a GUID — the IDemFlow.Admin app role admits no one; an active Global Administrator still does.
[auth] ENTRA_OPERATOR_GROUP_ID is not set, or not a GUID — the IDemFlow.Operator app role admits no one; IDemFlow Admins and an active Global Administrator still do.
```

Surrounding spaces and upper case do not matter: the backend trims and lower-cases
all five ids.

## Backup and moving an instance

All admin-mutable state is files in `DATA_DIR`, JSON except the logo. Stop the backend and copy:

| File | Contents |
| --- | --- |
| `notification-config.json` | All Settings — branding, contacts, governance switches. **May hold the backend client secret, the GitHub App's private key and the Anthropic and Foundry API keys in plaintext.** |
| `notification-templates.json` | Admin-edited mail templates |
| `automations.json` | Automations and their run history |
| `tenants.json` | Connected tenants |
| `posture-overrides.json` | Baseline overrides and the active posture per category |
| `ca-governance.json` | Conditional Access governance per tenant: approved policy snapshots, break-glass accounts, naming-schema overrides |
| `pim-activation-history.json` | PIM activation history, per tenant |
| `app-attestations.json` | The running App Owner Attestation campaign of each job: its apps, their owners, which mails went out, the owners' answers |
| `cleanup-records.json` | What Inactive Guest Cleanup and the two app cleanup jobs disabled, and the deletion date their mail named. Without it nothing disabled so far is deleted automatically |
| `customer-logo` | The uploaded customer logo, a PNG or JPEG (no file extension) |

A missing file falls back to defaults, so a partial copy is safe.

For a lighter path there is **Settings → Export / Import**, which covers the same
stores except `.env`, the PIM activation history, the App Owner Attestation campaigns and the cleanup records, runs over the normal APIs (so an import cannot bypass a
validation the UI is subject to), and imports automations **disabled** so a fresh
instance never starts firing tenant-changing jobs on arrival. The customer logo travels
inside the export file; importing a backup without a logo removes the instance's logo,
so the instance matches the backup.

### The data directory is T0 data

`DATA_DIR` holds what IDemFlow's role checks keep from everyone but Operators and Admins:
the break-glass account ids and the approved Conditional Access policies of every
connected tenant (`ca-governance.json`), the holders of the rights Permission Watch
watches (`automations.json`), the PIM activation history, the apps and owners of a running
attestation campaign and, unless `BACKEND_CLIENT_SECRET` is set, the backend identity's
client secret, unless `BACKEND_GITHUB_APP_PRIVATE_KEY` is set, the GitHub App's private
key, unless `BACKEND_ANTHROPIC_API_KEY` is set, the Anthropic API key, and unless
`BACKEND_FOUNDRY_API_KEY` is set, the Foundry API key (all
`notification-config.json`). Whoever can read the directory, a backup of it
or a copied instance needs none of those checks.

Treat the directory and every copy of it like the T0 accounts it describes:

- **Access for T0 admins only**: to the host, to the volume and to its backups. On Azure
  App Service the files are also reachable through the web app's SCM (Kudu) site, so this
  includes whoever holds an Azure role that manages the web app.
- **Encrypted at rest**, the volume and every backup of it.
- **No secret in the directory**: set `BACKEND_CLIENT_SECRET` or run the backend with a
  managed identity ([backend identity](backend-identity.md)), and set
  `BACKEND_GITHUB_APP_PRIVATE_KEY` if you publish to GitHub, `BACKEND_ANTHROPIC_API_KEY`
  if Anthropic draws the pictures and `BACKEND_FOUNDRY_API_KEY` if Foundry draws them with
  an API key.
- **A Settings export file is such a copy too.** It carries the same stores except the
  PIM activation history and the attestation campaigns; the client secret, the GitHub
  App's key and the Anthropic and Foundry API keys are never in it.

## Where things are defined

| Concern | File |
| --- | --- |
| Permission catalog (the source of truth) | [`src/gui/src/config/authConfig.ts`](../../src/gui/src/config/authConfig.ts) |
| Setup script | [`scripts/Initialize-IdemFlowApp.ps1`](../../scripts/Initialize-IdemFlowApp.ps1) |
| Sign-in and role checks (backend) | [`src/gui/auth-gate.cjs`](../../src/gui/auth-gate.cjs) |
| Which route needs which role (pinned by a test) | [`src/gui/tests/api-route-gate.test.ts`](../../src/gui/tests/api-route-gate.test.ts) |
| Admin menu entries (UI only; the backend decides) | [`src/gui/src/hooks/useIsIdemflowAdmin.ts`](../../src/gui/src/hooks/useIsIdemflowAdmin.ts) |
| Environment variables | [`src/gui/.env.example`](../../src/gui/.env.example) |
| Baseline drift report (automation + its permissions) | [`src/gui/automation-templates.cjs`](../../src/gui/automation-templates.cjs), engine entry [`src/gui/src/lib/baselines/backendEntry.ts`](../../src/gui/src/lib/baselines/backendEntry.ts) |
| Container deployment | [`docker-compose.yml`](../../docker-compose.yml) |

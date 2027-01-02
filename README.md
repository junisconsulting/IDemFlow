<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/brand/IDemFlow_logo_dark.svg">
    <img src="docs/brand/IDemFlow_logo.svg" alt="IDemFlow" width="260">
  </picture>
</p>

<p align="center">
  <strong>The Entra admin center shows you everything. IDemFlow shows you what matters.</strong><br>
  See who can reach what. Get a mail when your tenant drifts or someone gains Tier 0. Clean up what nobody uses.<br>
  Ready-made and self-hosted.
</p>

<p align="center">
  <a href="LICENSE"><img alt="License: AGPL-3.0-only" src="https://img.shields.io/badge/license-AGPL--3.0--only-blue.svg"></a>
  <a href="#quick-start"><img alt="Self-hosted: Docker or Node.js 22.12+" src="https://img.shields.io/badge/self--hosted-Docker%20%7C%20Node.js%2022.12%2B-2F56A7"></a>
  <a href="https://github.com/junisconsulting/IDemFlow/releases"><img alt="Latest release" src="https://img.shields.io/github/v/release/junisconsulting/IDemFlow"></a>
  <a href="https://github.com/junisconsulting/IDemFlow/actions/workflows/ci.yml"><img alt="CI" src="https://github.com/junisconsulting/IDemFlow/actions/workflows/ci.yml/badge.svg"></a>
</p>

<p align="center">
  <img src="docs/images/overview.svg" alt="IDemFlow at a glance in three columns. See: who holds what, what an identity can reach, and the tier of every role and permission. Watch: tenant drift leads to a mail and, in three baseline areas, to a fix after a preview, a new Tier 0 holder leads to a mail, and so does a new holder of a watched permission. Clean up: unused guests and apps get disabled and later deleted, app owners get asked whether their apps are still needed, and owners get warned before a credential expires." width="100%">
</p>

Entra ID is huge, and most identity teams are small. The admin center lists every app
registration, guest and group, but you open each one to learn who owns it, when it was
last used and how far its rights reach. So unused apps keep their client secrets, guests
stay long after their project ended, settings drift without anyone noticing, and nobody
can say who holds a Tier 0 right, one that can take over the whole tenant, until someone
goes looking.

IDemFlow is a self-hosted web app that does three things:

- **See** who holds what: owners and last use next to every app, the last sign-in next
  to every user and guest, a tier on every Entra role and Microsoft Graph application
  permission, every holder of a right and how they hold it (directly, through a group,
  through PIM, as an app's owner), and what one identity can reach across Entra, Azure,
  Exchange, SharePoint, Fabric and Defender.
- **Watch** the tenant: you get a mail when a tenant setting moves away from your
  baseline (best-practice settings per area, such as authentication methods or guest
  access), when someone gains a Tier 0 right, or when a right you watch gets a new
  holder. In three of the baseline areas you then fix a drifted setting in one click,
  after you have seen its current and desired value; IDemFlow writes only that setting,
  under your own sign-in.
- **Clean up** what nobody uses: jobs warn owners before a credential expires, disable
  guests and apps nobody uses and delete them after a grace period, and ask app owners
  twice a year whether their apps are still needed. Every job starts in dry run.

The Baseline Drift Report and the T0 Rights Watch are ready-made: after one setup script
for the backend identity, whose values you enter in Settings, you turn on the scheduler,
name the recipients and switch them to Live, with no rules to write, no Logic Apps, no Sentinel. A Permission
Watch also asks which rights to watch. A small team would otherwise build this itself from
Graph queries, PowerShell scripts and Logic Apps, and keep maintaining it. IDemFlow works with Entra ID P1; the full feature set
needs P2. Nothing in it needs an Entra ID Governance licence.

The name: **Id**entity · Id**em**potent · **Flow**.

| You want to … | Go to |
| --- | --- |
| see who holds what and what one identity can reach | [See](#see) |
| get a mail when your tenant drifts or someone gains Tier 0 | [Watch](#watch) |
| check your tenant settings against a best-practice posture and fix the drift | [Desired-state baselines](#desired-state-baselines) |
| disable unused guests and apps and ask app owners | [Clean up](#clean-up) |
| try it on a test tenant | [Quick start](#quick-start) |
| know which permissions it uses and where your data stays | [Security and permissions](#security-and-permissions) |
| deploy it on a server, add tenants, run unattended jobs | [docs/setup/](docs/setup/README.md) |
| report a bug or ask for a feature | [Contributing](#contributing) |

## Features

### See

#### Lists

- **One list per object type:** users, guests, groups, devices, app registrations,
  enterprise apps, SCIM provisioning and Application Proxy, with owner, last sign-in and
  tier where they apply.
- **Names checked as you type:** new group names against the
  [naming convention](docs/naming-convention/groups.md).

What each list lets you do: [docs/features/directory-hygiene.md](docs/features/directory-hygiene.md).

#### Dashboard

- **Needs attention** sorts every finding into Critical, High and Clean up, one row per
  kind with a button that opens the list already filtered.
- **Five status tiles** show Tier 0, unused, without an owner, expiring and admin
  accounts at a glance; **Automate** says which of nine recommended jobs run and which
  to set up next.
- **Unknown is never 0:** one notice names every check that could not run completely,
  and why.

What each row counts, its thresholds and what it needs:
[docs/features/dashboard.md](docs/features/dashboard.md).

#### Tiering

<p align="center">
  <img src="docs/images/strip-tiering.svg" alt="Example: the Entra role Global Administrator is T0, path to Global Admin, whose PIM target is an activation of at most 2 hours; the tenant allows 8 hours, so PIM Overview flags the deviation." width="100%">
</p>

- **Every Entra role and Microsoft Graph application permission** carries a tier, and
  every Azure role one of three levels, derived by IDemFlow's own rules from Microsoft's
  own role and permission definitions; one click shows why: the rule and the actions or
  paths it matched, or the reason junis set it by hand.
- **T0 Protection** shows whether a role-assignable group and Hard Deletion Protection
  guard each T0 group, admin account and app; a scheduled job sets Hard Deletion
  Protection on the T0 and T1 objects that miss it.
- **Deviations shown** in the PIM, Conditional Access and role-assignment views.

Where the tiers come from, every page: [docs/features/tiering.md](docs/features/tiering.md).
What to do about it: [docs/eam/README.md](docs/eam/README.md).

#### Admin accounts

<p align="center">
  <img src="docs/images/strip-admin-accounts.svg" alt="Example: Jane Doe, the owner, gets a dedicated cloud-only account jane.doe_admin with a password nobody knows, and turns a single-use Temporary Access Pass into two passkeys." width="100%">
</p>

- **Create** dedicated admin accounts one at a time or from a CSV file.

What the account looks like, the CSV format and the onboarding mail:
[docs/features/admin-accounts.md](docs/features/admin-accounts.md).

#### Access Analyzer

<p align="center">
  <img src="docs/images/strip-access-analyzer.svg" alt="Example: one admin account, read across Entra, Azure, Exchange, Fabric, SharePoint, Defender and billing, shows what it can reach, such as the T0 role Global Administrator and Azure Contributor through a group." width="100%">
</p>

- **Compare** two identities of the same kind side by side; export to Excel or PDF.

What it shows and what it cannot, and the rights each service needs:
[docs/features/access-analyzer.md](docs/features/access-analyzer.md).

#### Permission Check

<p align="center">
  <img src="docs/images/strip-permissions.svg" alt="Example: the Graph application permission Application.ReadWrite.All, a T0 right, is held by the app Deploy Pipeline directly and can be taken by Jane Doe as the app's owner; when a new holder appears, the watch mails a red alert naming the right, the path and who granted it." width="100%">
</p>

- **Permission Check** shows every holder of an API permission or Entra role, with the
  path; presets pick every T0 or T0+T1 right. It only reads.
- **[Permission Watch](#permission-watch)** runs the same check on a schedule.

Every path and the rules behind it: [docs/features/permission-check.md](docs/features/permission-check.md).

#### Tenant Documentation

- **Writes down how your home tenant is configured:** one page per baseline area with
  the desired state, the live state and every deviation, committed as wiki pages to an
  Azure DevOps or GitHub repository, only when it changed, so Git keeps its history.
- **Runs as a scheduled job.** It reads the tenant and never writes to it.

What the documentation holds, the optional pictures and PDF, and its limits:
[docs/features/tenant-documentation.md](docs/features/tenant-documentation.md).

### Watch

The three watches below (Baseline Drift Report, T0 Rights Watch, Permission Watch) run
as scheduled jobs in IDemFlow's backend and mail only when something changed. They watch
the home tenant, the one the backend identity belongs to. They need that identity, which
one setup script prepares ([docs/setup/backend-identity.md](docs/setup/backend-identity.md)),
and the scheduler switched on in Settings; each starts in dry run until you set it to
Live. Verifying and fixing baselines on demand runs in your browser under your own
sign-in and needs neither.

#### Desired-state baselines

<p align="center">
  <img src="docs/images/why.svg" alt="By hand today: look up each setting, click or script it, keep track of what you set and why, miss later changes, prove it to the auditor screen by screen. With IDemFlow: pick a posture, see every drifted setting, and fix one setting or all of them under your own sign-in, nothing else; run it again tomorrow and nothing changes." width="100%">
</p>

A **posture** is a set of desired settings for one area, based on current best practice
and linked to its Microsoft Learn source. Overrides adjust a posture's desired values
where your tenant needs them.

- **Verify:** IDemFlow reads your tenant through Microsoft Graph and lists every setting
  that differs: current value, desired value, severity. Nothing is written yet.
- **Get a mail:** the *Baseline Drift Report* checks your home tenant on a schedule and
  mails your recipients only when the result changes.
- **Fix:** on the Drift Overview, **Fix** writes one drifted setting, and **Fix all**
  every drifted setting of an area after a dialog that lists each write. Only the
  drifted parts are sent, under your own sign-in.

| Area | Shipped postures | IDemFlow |
| --- | --- | --- |
| Tenant authorization | Hardened · Balanced | verifies and applies |
| Authentication methods | Phishing-resistant · Modern | verifies and applies |
| External collaboration | Balanced · Closed | verifies and applies |
| Authentication strength — Microsoft's built-in *Phishing-resistant MFA* | Phishing-resistant | verifies only: Graph does not accept writes to built-in strengths |
| Privileged Identity Management (PIM) | Tiers (T0/T1/T2) | verifies only |
| Conditional Access | Tenant-defined — a snapshot you approve | verifies only: a wrong write could lock every admin out |
| Application policies — app credentials, audiences, identifier URIs, user consent, admin consent workflow | Balanced · Hardened | verifies only: fix it in the Entra admin center |

Conditional Access is checked against a snapshot of your own policies that you approve,
plus two rules: your break-glass (emergency access) accounts are excluded, and policy
names follow the [naming convention](docs/naming-convention/conditional-access.md).

What each posture sets, how a fix is written and the limits:
[docs/features/baselines.md](docs/features/baselines.md).

#### T0 Rights Watch

- **Mails when someone gains Tier 0:** a new holder of any Tier 0 Entra role or
  Microsoft Graph application permission in IDemFlow's tier data, or of a custom role
  IDemFlow rates Tier 0 in your tenant, whether held directly, through a group, through
  PIM or as an app's owner. Delegated grants are not watched.
- **Every 15 minutes by default**, read-only; the [Dashboard](#dashboard) lists the new
  Tier 0 holders of the last 7 days.

What it watches and how it judges custom roles:
[docs/features/scheduled-jobs.md](docs/features/scheduled-jobs.md#t0-rights-watch-and-custom-roles).

#### Permission Watch

- **Mails when a right you watch gets a new holder:** it runs
  [Permission Check](#permission-check) on a schedule, compares each run with the one
  before, and names the right, the path and, where the audit log shows it, who granted
  it. It only reads.

How a watch decides what to mail, how to set it up, and its limits:
[docs/features/permission-watch.md](docs/features/permission-watch.md).

### Clean up

#### Directory hygiene

<p align="center">
  <img src="docs/images/strip-hygiene.svg" alt="Example: a guest account whose last sign-in was 120 days ago shows red, because the list turns red after 90 days and amber after 45; Disable and send notification blocks the sign-in and then mails the guest's sponsor." width="100%">
</p>

- **Finds what nobody looks after:** apps without an owner, guests without a sponsor,
  and objects nobody uses; [scheduled jobs](#scheduled-jobs) disable the unused ones,
  mail the owner or sponsor, and delete them after a grace period.

The lifecycle, what each page lets you do and the notifications:
[docs/features/directory-hygiene.md](docs/features/directory-hygiene.md).

#### Scheduled jobs

<p align="center">
  <img src="docs/images/strip-scheduled-jobs.svg" alt="Example: Inactive Guest Cleanup, one of twelve templates, starts in Dry Run, which mails a preview and changes nothing; in Live it disables the guests, mails their sponsor and logs every row." width="100%">
</p>

- **Seven cleanup templates:** inactive and pending guests, app credential expiry,
  inactive and orphaned apps, App Owner Attestation and inactive admin sessions. The
  [watches](#watch), Tenant Documentation and Hard Deletion Protection for T0/T1 Objects
  are scheduled jobs too.
- **Every job starts in dry run**, which mails a preview and changes nothing, until you
  switch it to Live.
- **Runs** every 1, 4 or 12 hours, daily, weekly or monthly; the Baseline Drift Report,
  Permission Watch and the T0 Rights Watch also every 15 minutes.

What each template does in Live and which identity runs it:
[docs/features/scheduled-jobs.md](docs/features/scheduled-jobs.md).

### Several tenants

One instance manages several tenants in the global Azure cloud. Each one needs its own
app registration: [docs/setup/more-tenants.md](docs/setup/more-tenants.md). The tenant
switcher in the header picks the tenant the pages work in. Azure China (21Vianet) is prepared in the code, but the Add Tenant dialog does not offer
it yet.

## Quick start

**You need** a Microsoft Entra tenant with **Entra ID P2** for the full feature set,
**Docker** or **Node.js 22.12 or later**, and PowerShell 7 for the setup script.

<details>
<summary>All prerequisites</summary>

- **Entra ID P2** for the full feature set. With P1 only, the PIM, access-review and
  Identity Protection features stay unavailable.
- A **Global Administrator**, for the setup script and, once, for consent.
- **Docker**, or **Node.js 22.12 or later**.
- **PowerShell 7** with the `Microsoft.Graph.Authentication` module, for the setup script.

</details>

**1. Register the app.** The script is idempotent; `-WhatIf` shows every change first.

```powershell
git clone https://github.com/junisconsulting/IDemFlow.git
cd IDemFlow
pwsh -File scripts/Initialize-IdemFlowApp.ps1 -TenantId <tenant-id> -RedirectUri http://localhost:3030 -WhatIf
pwsh -File scripts/Initialize-IdemFlowApp.ps1 -TenantId <tenant-id> -RedirectUri http://localhost:3030
```

Then grant admin consent to both app registrations it created, *IDemFlow* and
*IDemFlow Self-Service*: *Entra admin center → App registrations → the app → API
permissions → Grant admin consent*.

**2. Run it.**

```bash
# .env next to docker-compose.yml, with the IDs the script printed
echo "VITE_ENTRA_CLIENT_ID=<app-id>"    >  .env
echo "VITE_ENTRA_TENANT_ID=<tenant-id>" >> .env
echo "ENTRA_ADMIN_GROUP_ID=<admin-group-id>"       >> .env
echo "ENTRA_OPERATOR_GROUP_ID=<operator-group-id>" >> .env
docker compose up -d --build
```

On Azure App Service, `scripts/Deploy-IdemFlowWebApp.ps1` runs the release's public
image on a Linux plan, yours or one it creates, instead:
[docs/setup/azure-app-service.md](docs/setup/azure-app-service.md).

**3. Sign in.** Open <http://localhost:3030> as a member of `grp-app-idemflow-admin`, or
as an active Global Administrator. The script creates that group empty and
role-assignable, so a Privileged Role Administrator adds you first.

<details>
<summary>Local development instead of Docker</summary>

Pass `-RedirectUri http://localhost:5173` to the script, in step 1 or in a second run:
on a registration that already has redirect URIs, it adds only a URI you pass, never its
default. Then:

```bash
cd src/gui
cp .env.example .env    # fill in the client and tenant ID (each appears twice) and the two group IDs
npm install
npm run dev:all         # backend on :3030, frontend on :5173
```

</details>

Server deployment, more tenants, unattended jobs and troubleshooting:
**[docs/setup/](docs/setup/README.md)**.

## Security and permissions

<p align="center">
  <img src="docs/images/security.svg" alt="Who acts as whom: in the browser you act with your own sign-in, so Microsoft's APIs allow only what your Entra roles allow and changes show your name in the audit log. A scheduled job acts as the backend identity, a managed identity or an app registration, limited to what you grant it. Reading IDemFlow's own data needs IDemFlow Operator, changing it IDemFlow Admin, and app owners see only their own apps. Only jobs, and the owner page's check of who owns an app, use an identity of their own. Configuration stays with you as JSON files, sign-in tokens stay in the browser session, and there is no telemetry." width="100%">
</p>

- **Nothing changes unseen.** Drift is listed before anything is written, a fix sends
  only the drifted settings, jobs start in dry run, and the scheduler stays off until
  you switch it on.
- **Reading IDemFlow's own data needs IDemFlow Operator, changing it IDemFlow Admin.**
  Each app role counts only together with its role-assignable group, and an active
  Global Administrator holds both. The backend enforces it, not just the menu. App
  owners sign in through a separate app registration and see only their own apps.
- **Scheduled jobs are optional.** Prefer a managed identity for them, so no secret is
  stored.

Every requested permission is listed live under **Settings → About**. Details in
[docs/setup/access.md](docs/setup/access.md); to report a vulnerability, see [SECURITY.md](SECURITY.md).

> [!WARNING]
> IDemFlow writes to your directory. Try it on a test tenant first and read the drift
> list before you apply.

## Self-hosted, with support if you want it

IDemFlow is free to self-host under the AGPL. [junis GmbH](https://junis.de) builds it
and offers support, rollout help and commercial licences. Interested in a hosted
version? Tell us: <support@junis.de>.

## Documentation

| Document | Contents |
| --- | --- |
| [docs/setup/](docs/setup/README.md) | Installation, permissions, admin access, more tenants, backup, troubleshooting |
| [docs/features/](docs/features/) | One page per feature: what it reads and writes, what it needs, where it stops |
| [docs/naming-convention/](docs/naming-convention/README.md) | Naming conventions for security groups and Conditional Access policies |
| [docs/eam/](docs/eam/README.md) | Tiering best practices: where the tiers come from, protecting T0 objects, PIM and Conditional Access per tier, admin accounts |
| [docs/engineering-backlog.md](docs/engineering-backlog.md) | Known limitations and platform constraints |
| [docs/release-notes/](docs/release-notes/) | What changed in each version; a major release names any action you must take in its first line |
| [CONTRIBUTING.md](CONTRIBUTING.md) | How to report a bug or ask for a feature, ground rules for the code, and the architecture at a glance |
| [SECURITY.md](SECURITY.md) | How to report a vulnerability |

## Contributing

Bug reports and feature requests are welcome as
[issues](https://github.com/junisconsulting/IDemFlow/issues). Pull requests are open to
maintainers only for now: junis also offers IDemFlow under commercial licences and
cannot take outside code yet, so please describe a problem instead of pasting a patch.
[CONTRIBUTING.md](CONTRIBUTING.md) has the details and the ground rules for the code.

Report security vulnerabilities privately as described in [SECURITY.md](SECURITY.md),
not as a public issue.

## License

Copyright (C) 2026 junis GmbH.

IDemFlow is licensed under the **GNU Affero General Public License v3.0 only**
([LICENSE](LICENSE)). If you modify IDemFlow and let others use it over a network, you
must offer them your modified source code under the same licence. For terms the AGPL
does not allow, junis GmbH offers commercial licences: <support@junis.de>.

A build writes the license notices of the third-party code bundled into the web app to
`THIRD-PARTY-NOTICES.txt`; a running instance serves it at `/THIRD-PARTY-NOTICES.txt`.

The licence covers the source code, not the name "IDemFlow" or its logo.
IDemFlow is not affiliated with Microsoft; Microsoft and Microsoft Entra are trademarks
of the Microsoft group of companies.

---

<p align="center">Built by <a href="https://junis.de">junis GmbH</a>, Düsseldorf</p>

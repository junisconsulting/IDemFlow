# Run IDemFlow on Azure App Service

Three scripts take you from an empty subscription to a running instance. Every release
publishes one public image, `ghcr.io/junisconsulting/idemflow:X.Y.Z`
([ADR 0007](../adr/0007-public-container-image-on-ghcr.md)), and App Service pulls it
anonymously: no registry of your own, no build, no pull credentials.

<p align="center">
  <img src="../images/app-service-deploy.svg" alt="The first deployment on Azure App Service. First pick the web app's name, because https://name.azurewebsites.net is the sign-in address. Step 1, as Global Administrator: Initialize-IdemFlowApp.ps1 registers both apps with that address as redirect URI, then admin consent and the group members. Step 2, as Contributor: Deploy-IdemFlowWebApp.ps1, with -WhatIf first, runs the release image and waits for /api/health. Step 3, as Global and Exchange Administrator: Initialize-IdemFlowBackendIdentity.ps1 gives the web app's managed identity the Graph permissions of the reports and lets it send from one mailbox. Step 4, as an IDemFlow admin: sign in and set Managed Identity, the sender mailbox and the scheduler switch in Settings. Every script shows its writes with -WhatIf, and a re-run is also the update." width="100%">
</p>

## What you need

Besides [what every path needs](README.md#what-every-path-needs):

- [ ] **A checkout of the release you deploy**, which holds the scripts:
  `git clone --branch vX.Y.Z https://github.com/junisconsulting/IDemFlow.git`
- [ ] **PowerShell 7.5** with three modules:
  `Install-Module Az.Accounts, Microsoft.Graph.Authentication, ExchangeOnlineManagement -Scope CurrentUser`
- [ ] **An Azure subscription**, and nothing else in Azure: the deploy script creates the
  resource group and a Linux App Service plan if they do not exist yet, after asking. A
  **Linux plan** of your own works too, Basic or higher (Free has no Always On).
- [ ] **Contributor** on the resource group, or on the subscription when the script is to
  create the group or register a resource provider (`Microsoft.Web`, with `-AcrName` also
  `Microsoft.ContainerRegistry`).
- [ ] **An Exchange Administrator**, for step 3.
- [ ] **The mailbox** IDemFlow sends its mails as, a user or shared mailbox.

Run each script from the root of your checkout. Each shows its writes with `-WhatIf`
first, and each can run again: a re-run is also the update.

## 0. Pick the web app's name

The web app's address, `https://<name>.azurewebsites.net`, is the sign-in address, so the
app registrations of step 1 need it before the web app exists.

> [!WARNING]
> Web app names are global. If the name is taken, or you later delete the web app, remove
> `https://<name>.azurewebsites.net` and its `/me` from both app registrations
> (Authentication) before you pick another name: whoever takes the name over would
> receive IDemFlow's sign-ins.

## 1. Register IDemFlow in your tenant

**Who:** Global Administrator.

```powershell
pwsh -File scripts/Initialize-IdemFlowApp.ps1 -TenantId <tenant id> -RedirectUri https://<name>.azurewebsites.net -WhatIf
pwsh -File scripts/Initialize-IdemFlowApp.ps1 -TenantId <tenant id> -RedirectUri https://<name>.azurewebsites.net
```

When `Connect-MgGraph` asks for permissions, **consent for yourself only** and leave
*Consent on behalf of your organization* unticked.

Then, in the Entra admin center:

1. **Grant admin consent to both apps:** *App registrations → IDemFlow → API permissions →
   Grant admin consent*, and the same for *IDemFlow Self-Service*.
2. **Fill the groups** (Privileged Role Administrator): IDemFlow's admins into
   `grp-app-idemflow-admin`, the T0/T1 admins who use the domain pages into
   `grp-app-idemflow-operator` ([who should be an Operator](access.md#who-should-be-an-operator)).

**Done when** the script prints the five ids for step 2: `ENTRA_CLIENT_ID`,
`ENTRA_TENANT_ID`, `ENTRA_SELF_SERVICE_CLIENT_ID`, `ENTRA_ADMIN_GROUP_ID` and
`ENTRA_OPERATOR_GROUP_ID`. What the script creates, and why it may refuse an object, is in
the [reference](reference.md#the-setup-script).

## 2. Deploy the web app

**Who:** Contributor on the resource group (on the subscription when the script is to
create the group or register a resource provider: `Microsoft.Web`, with `-AcrName` also
`Microsoft.ContainerRegistry`).

```powershell
pwsh -File scripts/Deploy-IdemFlowWebApp.ps1 -SubscriptionId <subscription id> `
     -ResourceGroupName <resource group> -Name <name> -Location <region, e.g. westeurope> `
     -ClientId <ENTRA_CLIENT_ID> -TenantId <ENTRA_TENANT_ID> `
     -AdminGroupId <ENTRA_ADMIN_GROUP_ID> -OperatorGroupId <ENTRA_OPERATOR_GROUP_ID> `
     -SelfServiceClientId <ENTRA_SELF_SERVICE_CLIENT_ID> -WhatIf
```

Read what it would create and set, then run the same call without `-WhatIf`. Without a
session for that subscription it opens Azure's interactive sign-in, which needs a desktop
on this machine (a browser, or the account picker on Windows). Over SSH, in a container, or
when the script stops with *Not signed in to subscription*, sign in first and run it again:
`Connect-AzAccount -UseDeviceAuthentication -Tenant <tenant id> -Subscription <subscription id>`.
Whatever is missing (the `Microsoft.Web` registration of a fresh subscription, the
resource group, the plan) it lists in one question after its checks and creates only on
`y`.

**Done when** the script reports that `https://<name>.azurewebsites.net/api/health`
answers with the new version, from a process started after its changes (App Service keeps
serving the old container while the new one starts), and prints the call for step 3, with
the identity filled in.

<details>
<summary>Which App Service plan the web app runs on</summary>

Without `-AppServicePlanId` the web app gets a plan of its own, `asp-<name>` in the
resource group, which the script creates if it does not exist: Linux, one instance,
`-PlanSku` B1 by default (B1–B3, S1–S3, P0v3–P3v3, P1mv3–P5mv3). From S1 up it turns on
per-app scaling, so scaling the plan out later never runs IDemFlow twice; on Basic, keep
the plan at one instance. `-Location` is the region of what the script creates; without
it a new plan takes the resource group's region, and it is required when the group does
not exist either.

To put the web app on a plan you already have, pass `-AppServicePlanId <the plan's
resource id>` instead (the plan's *JSON View*); it must be in the web app's subscription.
Microsoft's description of Website Contributor says creating a web app needs write access
to its plan too, while in a test read access on the plan's resource group was enough
(seen 2026-12-04). If Azure refuses the create, grant Contributor on the plan's group.

**The script never changes an App Service plan that exists**, the one it created on an
earlier run included.

</details>

<details>
<summary>From your own registry instead of the public image</summary>

Before a release is public, or where a policy admits only your own registry, the script
deploys from an Azure Container Registry and builds the image there from your checkout.

With `-AcrName <registry>` the web app pulls `<login server>/idemflow:<tag>` from an Azure
Container Registry in its subscription, with its managed identity: no secret anywhere
([ADR 0011](../adr/0011-optional-customer-registry-built-from-a-checkout.md)). A registry
that does not exist is created in the resource group (Basic, admin user off, RBAC-only
permissions), after registering `Microsoft.ContainerRegistry` in a subscription that never had
a registry, and the web app's identity gets AcrPull on it. When the tag is not in the
registry yet, the script builds it from the checkout it runs from and pushes it, in the
same run, so this needs git and Docker with buildx, running Linux containers, on your
machine (Docker Desktop needs a paid subscription in larger companies). The tag is `X.Y.Z`
when the checkout is on the release tag `vX.Y.Z`, else `X.Y.Z-<first 12 characters of the
commit>`; a checkout with uncommitted changes under `LICENSE`, `.dockerignore` or
`src/gui` is not built, and a tag in the registry is never built again. Docker signs in
with your Azure sign-in and signs out after the push.

On top of the rights above, you need to assign roles on the registry (Owner, User Access
Administrator or Role Based Access Control Administrator), unless the identity already
holds the pull role. A later run without `-AcrName` keeps the registry, and after a
`git pull` it builds and deploys the new commit; `-Version X.Y.Z-<commit>` deploys an
earlier build again. A registry in ABAC mode gets *Container Registry Repository Reader*
instead of AcrPull, with a warning: App Service documents only AcrPull, so the health wait
at the end is the proof (a pull with Repository Reader alone worked in a test on
2026-12-02). A pull role the identity holds on the registry with a condition stays as it
is, with a warning: Azure allows no second assignment of that role there.

**Back from your registry to GHCR:** set the image on the web app once yourself
(Deployment Center); later runs keep GHCR.

</details>

<details>
<summary>What the deploy script sets on the web app, and why</summary>

| Setting | Value | Why |
| --- | --- | --- |
| Image | `ghcr.io/junisconsulting/idemflow:<-Version>` | Default: the version in `src/gui/package.json` of your checkout, so checking out a release and a re-run update both together |
| One instance | `numberOfWorkers = 1` with per-app scaling | The scheduler runs inside IDemFlow's process and its state is JSON files: on two instances IDemFlow pauses its jobs and saving until it runs on one again |
| `WEBSITES_PORT` | `3030` | The port IDemFlow listens on |
| `WEBSITES_ENABLE_APP_SERVICE_STORAGE` / `DATA_DIR` | `true` / `/home/idemflow-data` | Without them every setting is gone after a restart. A web app that already has a `DATA_DIR` keeps it; one outside `/home` gets a warning |
| `ENTRA_*` | the ids you pass | [Environment variables](reference.md#environment-variables). A parameter you leave out keeps the value the web app has |
| `BACKEND_CLIENT_ID`, `BACKEND_CLIENT_SECRET` | only when you pass `-BackendClientId` / `-BackendClientSecret` | The backend identity's app registration ([step 3](#3-give-scheduled-jobs-an-identity)); they lock their Settings fields. Left out, they keep their values |
| Always On | on | Otherwise the web app sleeps and scheduled jobs do not run |
| Health check | `/api/health` | |
| HTTP/2 | on | |
| HTTPS only, TLS | on, 1.2 or later | For the app; the SCM site keeps its own minimum |
| FTP and SCM basic authentication | off | Nothing deploys with a shared password |
| Container logs | file system, at least 3 days | So the log stream shows why a start failed; a longer retention stays |
| Managed identity | system-assigned | The backend identity of the scheduled jobs; a user-assigned one you added stays |

Every other app setting stays as it is.

</details>

<details>
<summary>When the deploy script stops, and what to do</summary>

It stops before its first write, with nothing changed, when:

- the image of that version does not exist on GHCR, or is not public;
- with a registry: the tag is missing and this checkout cannot build it (another
  version or commit, uncommitted changes under `LICENSE`, `.dockerignore` or `src/gui`, no git, Docker
  not running, on Windows containers or without buildx), or your account may not read or push to the
  registry, or the identity lacks the pull role and your account may not assign it
  (for an existing web app the message prints the `New-AzRoleAssignment` call for
  someone who may); the registry allows no public network access, or refuses Entra
  tokens issued for Azure Resource Manager (App Service pulls with exactly those);
- a new web app's or registry's name is taken elsewhere (a hint only: when Azure refuses
  the check, throttles it or fails, the script goes on and the create says it);
- the plan is not a Linux plan, or `-AppServicePlanId` names one in another subscription;
- the plan runs more than one instance and has no **per-app scaling**. Per-app scaling
  needs Standard tier or higher and has no switch in the portal (the plan's *Scale out*
  page offers automatic scaling instead, which the script refuses); turn it on with
  `Invoke-AzRestMethod -Method PATCH -Path "<plan resource id>?api-version=2024-11-01" -Payload '{"properties":{"perSiteScaling":true}}'`,
  and the script limits IDemFlow to one instance. A plan with one instance and no
  per-app scaling works, with a warning: scaling that plan out later, by hand or by an
  autoscale rule, runs IDemFlow on every instance, and it pauses its jobs and saving until
  it runs on one again;
- the plan uses **automatic scaling**, which scales the web app itself and can keep a
  prewarmed instance running beside it;
- a web app of that name exists but runs neither `ghcr.io/junisconsulting/idemflow`
  nor `idemflow` from a registry of its subscription (another app, a sidecar app), runs
  `idemflow` from another registry than `-AcrName` names, or runs on another plan than
  `-AppServicePlanId` names;
- a new web app has no `-ClientId` and `-TenantId`;
- `-BackendClientSecret` is empty, or no client id is passed or already set for it, or a
  new `-BackendClientId` comes without its secret while the web app holds the old one's;
- neither the resource group nor the plan exists, and `-Location` is missing;
- `-PlanSku` is passed but would not be applied: together with `-AppServicePlanId`, for a
  web app that exists, or when `asp-<name>` exists in another size;
- you answer anything but `y` to the question what to create.

</details>

## 3. Give scheduled jobs an identity

**Who:** Global Administrator, or Privileged Role Administrator with Application
Administrator, plus Exchange Administrator for the mailbox part.

The web app's managed identity runs the scheduled jobs and sends their mail from one
mailbox. Run the call the deploy script printed:

```powershell
pwsh -File scripts/Initialize-IdemFlowBackendIdentity.ps1 -TenantId <tenant id> `
     -IdentityId <the principal id it printed> -SenderMailbox <mailbox IDemFlow sends as>
```

**Done when** the script prints *Next steps in IDemFlow* with the values for Settings.
Sending works once Exchange's cache refreshes, within 30 minutes to 2 hours. A new
tenant's Exchange organization may stop the script twice, each time with nothing changed:
[Troubleshooting](troubleshooting.md) has both fixes. What the script grants, and which
jobs need more, is on [Backend identity](backend-identity.md).

Skip this step if you need neither scheduled jobs nor mail: jobs then run only on *Run Now*,
as you, and the two reports, the T0 Rights Watch and Tenant Documentation not at all.

<details>
<summary>The subscription belongs to another tenant than IDemFlow</summary>

A managed identity works only in its own tenant, the subscription's; if that is not
IDemFlow's tenant, the deploy script says so before it changes anything and prints the
call with `-CreateNew` instead. That creates an app registration and prints its client id
and secret once, in clear text (run it where nothing records the output), together with
the two deploy parameters that hand them to the web app.
Run the deploy script again with them, directly in a PowerShell 7.5 session: `pwsh -File`
would hand the SecureString on as text, and the run would refuse it. Every setting the call
does not name stays, the image follows the checkout or `-Version` as on every run, and the
secret appears in no output:

```powershell
./scripts/Deploy-IdemFlowWebApp.ps1 -SubscriptionId <subscription id> `
     -ResourceGroupName <resource group> -Name <name> `
     -BackendClientId <client id> -BackendClientSecret (Read-Host -AsSecureString 'Client secret')
```

The web app then holds `BACKEND_CLIENT_ID` and `BACKEND_CLIENT_SECRET`, which lock their
fields in Settings; a later run with only `-BackendClientSecret` is the rotation after
`-NewSecret`, and another app registration's `-BackendClientId` needs its secret in the
same run. To go back to the managed identity, delete both app settings in the portal
(Environment variables) and pick Managed Identity in Settings; the script never removes
them.

</details>

## 4. Sign in

Open `https://<name>.azurewebsites.net` as a member of the admin group. For the scheduled
jobs, in *Settings*:

- **Notifications & Communication → Sending:** **Managed Identity** (or **App
  Registration**, when the web app holds its id and secret) and the sender mailbox.
- **Connection:** the scheduler's master switch (*Scheduled Automation Runs*), off until
  you turn it on.

Then walk the rest of Settings once: [First sign-in](first-sign-in.md).

**Done when** *Settings → About* shows every permission as granted.

## Update

Check out the new release (`git fetch --tags; git checkout vX.Y.Z`) and run the deploy
script again with the same subscription, resource group and name; `-AppServicePlanId`,
`-Location` and the ids can stay out, and `-PlanSku` must: the plan is never changed.
Then re-run `Initialize-IdemFlowBackendIdentity.ps1` too, as after every update
([backend identity](backend-identity.md)).

- **When:** outside the hours your scheduled jobs run (their times are UTC). While the
  new container starts, the old one keeps running beside it for a moment, and IDemFlow
  pauses jobs and saving for up to about a minute: every page shows a banner, a save is
  refused with a sentence that says why, and a job that falls due meanwhile runs once
  afterwards. A job still running in the old container is recorded as *Run interrupted*
  when App Service stops that container.
- **Rollback:** with `-Version` the script runs that release instead, an older one
  included. Stop the web app first (*Stop* on its overview; the script starts it again):
  a release from before the pause does not pause beside the running container. Export the settings first too (Settings → Export), as an older release drops the
  settings it does not know the next time Settings is saved.

## Not scripted: decide these yourself

- **Custom domain.** Bind it with a managed certificate in the portal, then run
  `Initialize-IdemFlowApp.ps1` again with `-RedirectUri https://<your domain>`
  (existing URIs stay).
- **Access restrictions.** With App Owner Attestation, every app owner must reach the
  web app, so it cannot be limited to your admins' networks
  ([what the backend answers, and to whom](access.md#what-the-backend-answers-and-to-whom)).
- **Deployment slots.** A started slot runs its own scheduler. Never keep a slot
  running with the scheduler switched on.

The data lives in `/home/idemflow-data` on the web app's storage;
[backup](reference.md#backup-and-moving-an-instance) lists its files, and Settings →
Export / Import is the lighter backup. Whoever holds an Azure role that manages the web
app can read those files:
[treat them and every backup as T0 data](reference.md#the-data-directory-is-t0-data).

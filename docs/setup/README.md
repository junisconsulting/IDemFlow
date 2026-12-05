# Set up IDemFlow

IDemFlow is one web app with a small backend, and you run it yourself. Pick how; each
path has its own page that you read from top to bottom, with nothing to skip.

<p align="center">
  <img src="../images/setup-paths.svg" alt="Three ways to run IDemFlow. Azure App Service, recommended for production: Deploy-IdemFlowWebApp.ps1 runs the public release image as a web app with an HTTPS address, and scheduled jobs run without a secret; you need an Azure subscription. Docker, on a server of your own: docker compose builds the image from a checkout, your reverse proxy adds HTTPS, and scheduled jobs need a client secret; you need Docker and a host. Node.js, to try it or to work on the code: npm run dev:all starts the backend on port 3030 and the frontend on port 5173 on your machine; you need Node.js 22.12 or later. Every path starts with Initialize-IdemFlowApp.ps1, which registers IDemFlow in your tenant." width="100%">
</p>

| You want to … | Path |
| --- | --- |
| run it for your team, and you have an Azure subscription | **[Azure App Service](azure-app-service.md)** (recommended) |
| run it on a server of your own, or try it with Docker on your machine | **[Docker](docker.md)** |
| work on IDemFlow's code | **[Node.js](local-development.md)** |

## What every path needs

- **Microsoft Entra ID P2** in the tenant — PIM, Access Reviews, Entitlement Management
  and Identity Protection are all used by the domain pages.
- **A Global Administrator**, to run the setup script in the home tenant and to grant
  admin consent, one click per app registration, once.
- **PowerShell 7** (`pwsh`) with the `Microsoft.Graph.Authentication` module, on the
  machine you run the setup script from:
  `Install-Module Microsoft.Graph.Authentication -Scope CurrentUser`. That machine needs a
  browser: `Initialize-IdemFlowApp.ps1` and `Initialize-IdemFlowBackendIdentity.ps1` sign
  in only through a browser window, never with a device code, so an SSH session or a
  container will not do.
- **A Privileged Role Administrator** (or the Global Administrator) who adds the first
  admins to IDemFlow's admin group.

Optional: for the Fabric / Power BI plane, the signed-in admin needs the **Fabric
Administrator** role and any Power BI licence, including the free tier. Consent alone does
not open that plane: Microsoft exposes no read-only alternative to the role. Everything
else in IDemFlow works without it.

## What the setup creates in your tenant

Two app registrations, two groups, and on request a third identity for scheduled jobs:

- **IDemFlow**, the app every admin signs in through. Its app roles *IDemFlow Admin* and
  *IDemFlow Operator* go to the groups `grp-app-idemflow-admin` and
  `grp-app-idemflow-operator`; who is in them decides who may use IDemFlow
  ([access](access.md)).
- **IDemFlow Self-Service**, through which app owners sign in to answer App Owner
  Attestation.
- **The backend identity**, optional, which runs scheduled jobs and sends their mail
  ([backend identity](backend-identity.md)).

<details>
<summary>The three identities in one picture</summary>

<p align="center">
  <img src="../images/identities.svg" alt="The three identities. The IDemFlow app is required: an app registration as a single-page app, one in every tenant you connect, holding delegated permissions on Microsoft Graph, Azure, Exchange Online and Power BI plus the app roles IDemFlow.Admin and IDemFlow.Operator, with no secret. Initialize-IdemFlowApp.ps1 creates it, a Global Administrator consents once, and without it no admin can sign in. IDemFlow Self-Service is needed for App Owner Attestation: an app registration as a single-page app, in the home tenant only, holding only the delegated Microsoft Graph permissions User.Read and Application.ReadWrite.All and no app roles, with no secret. Every user and guest of the tenant can sign in to it, and it serves the owner page at /me/apps. The same script creates it, a Global Administrator consents once, and without it owners cannot answer and a Live campaign refuses to start. The backend identity is optional: a managed identity or an app registration, in the home tenant only, holding application permissions per job and Mail.Send through Exchange RBAC for one mailbox, never Microsoft Graph Mail.Send. A managed identity on App Service, Functions or Container Apps needs no secret, an app registration needs a client secret. Initialize-IdemFlowBackendIdentity.ps1 covers the two reports, the T0 Rights Watch and Tenant Documentation and, on request, App Owner Attestation; other jobs' permissions are granted by hand. Without it, jobs run only on Run Now, as you, and the two reports, the T0 Rights Watch and Tenant Documentation not at all. Application permissions go on the backend identity, never on IDemFlow or IDemFlow Self-Service." width="100%">
</p>

IDemFlow signs in as a **single-page application** and calls four APIs with
**delegated** permissions only — every operation is bounded by the signed-in admin's own
privileges. There are no application permissions and no stored credentials on it.

</details>

## IDemFlow is already running

| You want to … | Go to |
| --- | --- |
| sign in for the first time and walk Settings | [First sign-in](first-sign-in.md) |
| run jobs on a schedule, get the drift report or Permission Watch mails | [Backend identity](backend-identity.md) |
| decide who may use IDemFlow, remove someone, set Conditional Access | [Access](access.md) |
| manage another tenant from the same instance | [More tenants](more-tenants.md) |
| update to a new release | [Azure](azure-app-service.md#update) · [Docker](docker.md#update) |
| back up or move an instance | [Reference: backup](reference.md#backup-and-moving-an-instance) |
| set it up without the script, or look up a parameter or a variable | [Reference](reference.md) |
| fix something that fails | [Troubleshooting](troubleshooting.md) |

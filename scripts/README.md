# Scripts

PowerShell 7 (`pwsh`). Every script takes `-WhatIf` to show what it would change. Run them from
the repository root.

## Setup, in this order

The setup guide ([docs/setup](../docs/setup/README.md)) gives the full call for each path; this
table is the order.

| # | Script | When | Setup path |
| --- | --- | --- | --- |
| 1 | `Initialize-IdemFlowApp.ps1` | First, once per tenant you connect. Again after an update whose release notes name new permissions. | every path |
| 2 | `Deploy-IdemFlowWebApp.ps1` | After step 1. Again for every update: a re-run with the new version is the update. | [Azure App Service](../docs/setup/azure-app-service.md) only |
| 3 | `Initialize-IdemFlowBackendIdentity.ps1` | Last, and only if scheduled jobs and reports should run on their own. Again after every update. | [Azure App Service](../docs/setup/azure-app-service.md), [Docker](../docs/setup/docker.md) |

Docker and Node.js skip step 2: there `docker compose` or `npm run dev:all` starts IDemFlow.

## `tools/`

Not part of the setup. Each belongs to one feature and is explained on its page.

| Script | What it does | Feature page |
| --- | --- | --- |
| `tools/Switch-AdminAccountDomain.ps1` | Moves the sign-in name of admin accounts to a verified custom domain, or back with `-Revert`. | [Admin accounts](../docs/features/admin-accounts.md) |
| `tools/Set-EntraRoleAuthenticationContext.ps1` | Sets what the PIM activation of Entra roles requires: an authentication context, PIM's own MFA, or nothing. | [Tiering](../docs/features/tiering.md) |

## `tests/`

One offline suite per script. A suite mocks every Graph and Azure call, touches no tenant,
runs every assertion and exits non-zero if any failed:

```powershell
pwsh -NoProfile -File scripts/tests/Initialize-IdemFlowApp.Tests.ps1
```

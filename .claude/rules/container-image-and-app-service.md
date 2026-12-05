---
paths:
  - "src/gui/Dockerfile"
  - ".dockerignore"
  - "docker-compose.yml"
  - "src/gui/.env.example"
  - ".github/workflows/release.yml"
  - "scripts/Deploy-IdemFlowWebApp.ps1"
  - "scripts/tests/Deploy-IdemFlowWebApp.Tests.ps1"
---
- The image builds from the repository root (`docker build -f src/gui/Dockerfile .`), and the root `.dockerignore`
  is an allowlist: a file the image needs outside `src/gui` must be added there (today only `LICENSE`).
- Docker 29 with the containerd image store pushes a plain `docker build` as an OCI index with an `unknown/unknown`
  attestation entry; `--provenance=false --sbom=false` gives one manifest (local registry, 2026-11-16). One App
  Service pull failure on such an index is reported (Microsoft Q&A 2183845). `ubuntu-24.04` runners ship Docker 28.
- GHCR, live 2026-11-16: an anonymous token for a private or missing package answers 403 `DENIED`; an authenticated
  manifest read of a missing package answers 404 `MANIFEST_UNKNOWN`; a public tag answers 200, a missing tag 404.
- App Service keeps serving the old container until the new one has started, after a settings change too
  (Learn: configure-custom-container), so a deploy waits on `/api/health` `version` and `startedAt`, not on a 200.
- `Invoke-AzRestMethod` supports `-WhatIf` (Az.Accounts 5.5.1) and, per its source, gates POST, PUT and PATCH on it,
  a POST that only reads included (`…/config/appsettings/list`): in a script with `SupportsShouldProcess` pass
  `-WhatIf:$false -Confirm:$false` on every read.
- On a custom Linux container `/home` persists only with `WEBSITES_ENABLE_APP_SERVICE_STORAGE=true` (Learn:
  configure-custom-container; lowercase, as azure-cli's `az webapp config set` rewrites anything else to `false`,
  per its source), and the image's default `DATA_DIR=/app/data` is outside it.
- Per-app scaling needs Standard tier or higher and has no portal switch (Learn manage-scale-per-app: CLI,
  PowerShell, ARM, REST); the plan's *Scale out* page offers automatic scaling instead, which the script refuses.
- A system-assigned managed identity lives in the subscription's tenant and works only there (Learn
  managed-identities-faq): the deploy script compares the `Get-AzContext` tenant with `ENTRA_TENANT_ID` first.
- A plain ARM REST PUT does not register a resource provider: Learn documents auto-registration only for the portal
  and template deployments, so a fresh subscription answers `MissingSubscriptionRegistration`. The deploy script
  reads `Microsoft.Web`'s state and registers it itself before it creates a plan (2026-11-17, not seen live).
- Learn (Website Contributor) says creating a web app needs write access to its plan, yet a service principal holding
  only Role Based Access Control Administrator (`*/read`, no write, no `serverfarms/join/action`) on the plan's group
  created a web app on it from another group (seen live 2026-12-04). `checknameavailability` at subscription scope
  answered 200 to a principal with roles on resource groups only (same run).
- Compose's `.env` only fills the `${…}` in `docker-compose.yml`; a variable reaches the container only through an
  `environment:` entry. A backend variable added to `src/gui/.env.example` needs one, or it works under `npm start`
  (`--env-file`) and is silently missing in the container. Found 2026-11-18: `BACKEND_CLIENT_ID` was never passed.
- App Service pulls from an Azure Container Registry with ARM-audience Entra tokens: a registry with
  `policies.azureADAuthenticationAsArmPolicy` disabled refuses every managed-identity pull, and App Service is no
  trusted service for a registry's network rules. App Service runs x86-64 only ("ARM64 isn't supported"), so a local
  build passes `--platform linux/amd64`, and `--load`, as a buildx builder with another driver keeps the image out of
  the local store (Learn and Docker docs, 2026-11-19, not seen live).
- An ACR in ABAC mode (`roleAssignmentMode: AbacRepositoryPermissions`) ignores AcrPull/AcrPush and gives Owner and
  Contributor no data-plane rights: pull is Container Registry Repository Reader, push Repository Writer. App Service
  documents only AcrPull for managed-identity pulls; Microsoft plans ABAC as the default (Learn, 2026-11-19). Seen live
  2026-12-02: a web app's system-assigned identity pulled from an ABAC registry with Repository Reader alone.
- `docker-compose.yml` fills the backend's `ENTRA_CLIENT_ID` / `ENTRA_TENANT_ID` from `VITE_ENTRA_*` of the root
  `.env`, so for Compose those are not build-only. An App Service web app needs only `ENTRA_*`: the image is built
  without `VITE_*` and the frontend takes the ids from `/api/auth-config` (review finding 2026-11-19).

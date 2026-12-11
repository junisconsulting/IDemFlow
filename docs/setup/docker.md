# Run IDemFlow with Docker

One container serves the web app and its backend together on port 3030. Use this path on
a server of your own, or to try IDemFlow on your machine.

<p align="center">
  <img src="../images/docker-deploy.svg" alt="The first deployment with Docker. First decide the address admins open: http://localhost:3030 on the Docker host itself, or your reverse proxy's https origin. Step 1, as Global Administrator: Initialize-IdemFlowApp.ps1 registers both apps with that address as redirect URI, then admin consent and the group members. Step 2: a .env file next to docker-compose.yml with the client and tenant id, both group ids and, optionally, the Self-Service id. Step 3, on the Docker host: docker compose up -d --build builds the image and listens on 127.0.0.1:3030, and your proxy adds HTTPS. Step 4, as an IDemFlow admin: sign in and walk Settings once; the backend identity is optional and the scheduler stays off. After a new release, run the script again, then docker compose up -d --build." width="100%">
</p>

## What you need

Besides [what every path needs](README.md#what-every-path-needs):

- [ ] **Docker with Compose** on the host.
- [ ] **A checkout of the release you run:**
  `git clone --branch vX.Y.Z https://github.com/junisconsulting/IDemFlow.git`
- [ ] **On a server:** a TLS-terminating reverse proxy in front of the container. The
  container listens on `127.0.0.1` only.

## 0. Decide the address

The address admins open is the sign-in address, so the app registrations of step 1 need
it:

- **On your own machine:** `http://localhost:3030`.
- **On a server:** your reverse proxy's public origin, for example
  `https://idemflow.example.com`. With App Owner Attestation, app owners must reach that
  proxy too, so it cannot be limited to your admins
  ([what the backend answers, and to whom](access.md#what-the-backend-answers-and-to-whom)).

## 1. Register IDemFlow in your tenant

**Who:** Global Administrator. From the root of your checkout:

```powershell
pwsh -File scripts/Initialize-IdemFlowApp.ps1 -TenantId <tenant id> -RedirectUri <your address> -WhatIf
pwsh -File scripts/Initialize-IdemFlowApp.ps1 -TenantId <tenant id> -RedirectUri <your address>
```

Do not leave out `-RedirectUri`: with only the script's default (`http://localhost:5173`,
the Node.js dev server) registered, sign-in fails with a redirect-URI mismatch. When
`Connect-MgGraph` asks for permissions, **consent for yourself only** and leave *Consent on
behalf of your organization* unticked.

Then, in the Entra admin center:

1. **Grant admin consent to both apps:** *App registrations → IDemFlow → API permissions →
   Grant admin consent*, and the same for *IDemFlow Self-Service*.
2. **Fill the groups** (Privileged Role Administrator): IDemFlow's admins into
   `grp-app-idemflow-admin`, the T0/T1 admins who use the domain pages into
   `grp-app-idemflow-operator` ([who should be an Operator](access.md#who-should-be-an-operator)).

**Done when** the script prints the ids for step 2. What the script creates, and why it
may refuse an object, is in the [reference](reference.md#the-setup-script).

## 2. Write the `.env` file

Create `.env` **next to `docker-compose.yml`**, in the root of your checkout — not
`src/gui/.env`, which only [local development](local-development.md) reads:

```
VITE_ENTRA_CLIENT_ID=<app-id>
VITE_ENTRA_TENANT_ID=<tenant-id>
# The object ids of the two groups the setup script printed
ENTRA_ADMIN_GROUP_ID=<admin-group-id>
ENTRA_OPERATOR_GROUP_ID=<operator-group-id>
# For App Owner Attestation: the client id of IDemFlow Self-Service
# ENTRA_SELF_SERVICE_CLIENT_ID=<self-service-app-id>
# Optional: bind-mount a host directory instead of the named volume
# IDEMFLOW_DATA=/srv/idemflow/data
```

<details>
<summary>How Compose hands these values on</summary>

[`docker-compose.yml`](../../docker-compose.yml) already wires everything. It passes the
client and tenant id as `ENTRA_CLIENT_ID` / `ENTRA_TENANT_ID` runtime variables for the
backend gate, which also hands them to the SPA through `GET /api/auth-config`, and as
**build arguments** for the SPA's fallback (they are public identifiers, not secrets). So
changing the tenant or client id needs the container recreated (`docker compose up -d`),
not rebuilt. More variables reach only the backend: the two group ids,
`ENTRA_SELF_SERVICE_CLIENT_ID` for App Owner Attestation, and `BACKEND_CLIENT_SECRET` and
`BACKEND_CLIENT_ID`, the backend identity's credentials, which signs in to
`ENTRA_TENANT_ID`, and `BACKEND_GITHUB_APP_ID` and `BACKEND_GITHUB_APP_PRIVATE_KEY`, the
[GitHub App](../features/tenant-documentation.md#github) of the Tenant Documentation job,
and `BACKEND_ANTHROPIC_API_KEY`, the key with which [Anthropic draws its
pictures](../features/tenant-documentation.md#pictures). Set them in the same `.env`, or in your deployment tool's environment
or secret store, and recreate the container after a change (`docker compose up -d`; a
restart keeps the old value). Settings then shows each of them as set by the
environment and locks its field. The client id and the App ID are not secret, so Settings
is fine for them too. An override file that sets one of these variables must use `environment:`, not
`env_file:`: the compose file's own entries win over `env_file`.

Every variable is described in the [reference](reference.md#environment-variables).

</details>

## 3. Start the container

From the root of your checkout, where the `.env` lives:

```bash
docker compose up -d --build
```

**Done when** `curl http://localhost:3030/api/health` on the host answers with a status.

## 4. Sign in

Open your address as a member of the admin group (or an active Global Administrator), then
walk Settings once: [First sign-in](first-sign-in.md).

## Optional: scheduled jobs and mail

A Docker host has no managed identity, so scheduled jobs and their mail run as an app
registration with a client secret. Create it with the backend identity script (Global
Administrator and Exchange Administrator):

```powershell
pwsh -File scripts/Initialize-IdemFlowBackendIdentity.ps1 `
     -TenantId <tenant id> -CreateNew -SenderMailbox idemflow@contoso.com
```

It prints the client id and the secret once, in clear text: run it where nothing records
the output (no transcript, no CI log). Put them into the `.env` as
`BACKEND_CLIENT_ID` and `BACKEND_CLIENT_SECRET`, which keeps the secret out of IDemFlow's
data files, recreate the container (`docker compose up -d`), and pick **App Registration**
under *Settings → Notifications & Communication → Sending*. What the script grants, and
which jobs need more, is on [Backend identity](backend-identity.md).

## Data

Everything an admin configures lives in `/app/data` in the container. By default that is
the named volume `idemflow-data`; set `IDEMFLOW_DATA` to a host path to bind-mount an
existing data directory instead. [Backup](reference.md#backup-and-moving-an-instance)
lists its files.

The volume holds break-glass account ids, approved Conditional Access policies and,
unless you set `BACKEND_CLIENT_SECRET`, `BACKEND_GITHUB_APP_PRIVATE_KEY`,
`BACKEND_ANTHROPIC_API_KEY` and `BACKEND_FOUNDRY_API_KEY`, the backend identity's secret,
the GitHub App's private key and the Anthropic and Foundry API keys:
[treat it and every backup of it as T0 data](reference.md#the-data-directory-is-t0-data).

## Update

1. Check out the new release: `git fetch --tags; git checkout vX.Y.Z`.
2. Run `Initialize-IdemFlowApp.ps1` again, as in step 1, to pick up new permissions. If it
   reports changed permissions, grant admin consent again.
3. Rebuild and restart: `docker compose up -d --build`.
4. If you set up the backend identity, run its script again too
   ([backend identity](backend-identity.md)).

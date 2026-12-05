# Run IDemFlow with Node.js

For working on IDemFlow's code: the backend and the Vite dev server run as two processes on
your machine, and frontend changes show at once. To run IDemFlow for your team, take
[Azure App Service](azure-app-service.md) or [Docker](docker.md).

## What you need

Besides [what every path needs](README.md#what-every-path-needs):

- [ ] **Node.js 22.12 or later.**
- [ ] **A clone of the repository:** `git clone https://github.com/junisconsulting/IDemFlow.git`
- [ ] **Git 2.32 or later** on the PATH of the backend, for the
  [Tenant Documentation](../features/tenant-documentation.md) job, which publishes with it.

## 1. Register IDemFlow in your tenant

**Who:** Global Administrator. From the repository root; the script's default redirect URI
is the dev server, `http://localhost:5173`:

```powershell
pwsh -File scripts/Initialize-IdemFlowApp.ps1 -TenantId <tenant id> -WhatIf
pwsh -File scripts/Initialize-IdemFlowApp.ps1 -TenantId <tenant id>
```

On a registration that already has redirect URIs, the default applies to a new
registration only: pass `-RedirectUri http://localhost:5173` to add it.

When `Connect-MgGraph` asks for permissions, **consent for yourself only** and leave
*Consent on behalf of your organization* unticked. Then grant admin consent to both apps
(*App registrations → IDemFlow → API permissions → Grant admin consent*, and the same for
*IDemFlow Self-Service*) and have a Privileged Role Administrator add you to
`grp-app-idemflow-admin`.

## 2. Write the `.env` file

```bash
cd src/gui
cp .env.example .env
```

Fill in the client and tenant id (each appears twice: the `VITE_ENTRA_*` pair and the
`ENTRA_*` pair) and the two group ids the script printed. Every variable is described in
the [reference](reference.md#environment-variables).

## 3. Start both processes

```bash
cd src/gui
npm install
npm run dev:all      # backend on :3030 + frontend on :5173
```

**Done when** `http://localhost:5173` shows the sign-in page. Sign in as a member of the
admin group, then walk Settings once: [First sign-in](first-sign-in.md).

The frontend cannot work without the backend. `/api/*` failing with `ECONNREFUSED` means
the backend is not running; `GET /api/health` is the liveness probe. `npm run dev` starts
the frontend alone, `npm start` the backend alone.

<details>
<summary>A backend without sign-in, on your own machine only</summary>

To run a backend without sign-in on your own machine, leave the `ENTRA_TENANT_ID` /
`ENTRA_CLIENT_ID` pair unset and set `IDEMFLOW_INSECURE_NO_AUTH=1`; the backend then
listens on `127.0.0.1` only. **Every settings endpoint and every store listed under
[What the backend answers](access.md#what-the-backend-answers-and-to-whom) is then open to
anything that can reach port 3030** — the backend says so on the first two lines of its
boot log:

```
[auth] ENTRA_TENANT_ID / ENTRA_CLIENT_ID are not set — the IDemFlow-Admin gate is DISABLED.
[auth] Every instance store (scheduled jobs and their run history, the desired state, the PIM activation history, the connected tenants) is readable by anyone who can reach this port.
```

If you see those lines in a deployment, fix it before anything else. The switch never
opens an instance that has either variable set, or that runs with `NODE_ENV=production`
like the container image. The backend ignores it there and logs one of these errors:

```
[auth] IDEMFLOW_INSECURE_NO_AUTH=1 is IGNORED because ENTRA_TENANT_ID / ENTRA_CLIENT_ID is set — the gates stay on.
[auth] IDEMFLOW_INSECURE_NO_AUTH=1 is IGNORED under NODE_ENV=production — every gated route answers 503.
```

The [App Owner Attestation](../features/scheduled-jobs.md#the-owner-page) owner page still
answers 503 without sign-in.

</details>

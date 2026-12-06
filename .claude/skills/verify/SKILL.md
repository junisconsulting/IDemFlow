---
name: verify
description: Project verify procedure for IDemFlow — run after any code change. Runs the deterministic gate script (tsc, node --check, unit tests, backend boot + API probes, PowerShell self-check), plus frontend build when frontend files changed and notification-template render smoke when templates were touched. Use when asked to verify changes, before declaring work done, or when the /verify skill bootstraps.
---

# IDemFlow Verify Procedure

Step 1 is a single script with a real exit code — no interpretation, no judgment. Steps 2–3 are conditional on what changed; step 4 needs an explicit human yes. Report every failure with its output — never summarize a red step as "mostly fine".

## 1. The gate (always)

```bash
bash .claude/hooks/verify.sh     # exit 0 = green, exit 2 = red
```

Run it from the repo root. **Exit 2 means not done** — read the stderr output, fix, run again. There is no "mostly fine" here.

It selects checks from `git status`, so nothing changed → nothing runs. Coverage:

| Changed | Check |
| --- | --- |
| any `*.cjs` | `node --check` per file |
| `src/gui/**/*.json` | `JSON.parse` per file (skips lockfiles, `node_modules`, `dist`) |
| `src/gui/src/`, `src/gui/tests/`, tsconfig, `vite.config.ts` | `npx tsc -b` (covers `src` **and** `tests/integration` — see `tsconfig.app.json`) |
| `src/gui/src/`, `package*.json`, tsconfig, `build-server.mjs` | `npm run build:server` (the drift report's backend bundle; the build itself refuses React/MSAL and apply code) + require smoke on `dist-server/baselines.cjs` |
| `src/gui/src/`, `src/gui/tests/`, `src/gui/*.cjs`, `package*.json` | `npm test` |
| backend `src/gui/*.cjs` | boot on a port the OS picks (`PORT=0`, read back from the boot line, so a local instance on a fixed port is never probed by mistake) with a throwaway `DATA_DIR`, a blanked `ENTRA_TENANT_ID` / `ENTRA_CLIENT_ID` pair, `IDEMFLOW_INSECURE_NO_AUTH=1` and `NODE_ENV=development` (without the switch every gated route answers 503), probe `/api/health`, `/api/branding`, `/api/auth-config`, `/api/automations`, `/api/automation-templates`, `/api/config` |
| any `*.ps1` under `scripts/` | every `scripts/tests/*.Tests.ps1` (offline mock suites) |

The same script is wired as a `Stop` hook, so a red tree already blocks the turn from ending. Running it by hand only gets you the output sooner. Two safeties: it stands down when `stop_hook_active` is set, and after 3 blocks in one session (then fix it manually — do not fight the gate).

It never touches the user's `:3030` server or their persisted JSON.

`VERIFY_ALL=1 bash .claude/hooks/verify.sh` runs every check over every tracked file (~9s) instead of selecting by diff. That is the mode CI needs — a fresh checkout has an empty working tree, so the default selection would check nothing and report green.

Not covered by the gate — that is what steps 2–4 are for: `npm run build`, the template render smoke, and integration tests.

## 2. Frontend build (only when frontend files changed)

If anything under `src/gui/src/` changed (steps 2–3 run from `src/gui/`):

```bash
cd src/gui && npm run build
```

Do not boot the Vite dev server — it verifies nothing the build doesn't, and costs ~10s.

## 3. Notification-template render smoke (only when templates were touched)

If `notification-templates.cjs`, `notification-templates.json`, or `notification-layout.cjs` changed, render one affected template end-to-end:

```bash
node -e "
const t = require('./notification-templates.cjs');
const tpl = t.readTemplates()['guest-deactivated']; // pick a key you touched
const html = t.renderNotificationTemplate(tpl.body, t.DEFAULT_ENVELOPE_BODY, { userDisplayName: 'Test User', sponsorDisplayName: 'Sponsor' });
if (!html || html.length < 200) throw new Error('render produced no/short output');
console.log('render OK,', html.length, 'chars');
"
```

Signature is `renderNotificationTemplate(templateBodyString, envelopeString, vars)` — pass `tpl.body` and `DEFAULT_ENVELOPE_BODY` (both exported), never the template object itself.

Adjust the template key and variables to the template actually changed (see `DEFAULT_TEMPLATES` in `notification-templates.cjs` for variable names).

## 4. Optional: DEV-tenant integration run (ask first, never assume)

Offer this step ONLY when ALL three hold:

1. **Graph-facing code changed** — anything under `src/gui/src/lib/graph/`, `src/gui/src/lib/baselines/`, `src/gui/src/hooks/`, `src/gui/src/lib/graphHelpers.ts`, `src/gui/src/lib/naming.ts`, `automation-engine.cjs`, `automation-templates.cjs`, or `src/gui/tests/integration/`.
2. **Prerequisites exist** — `IDEMFLOW_INT_*` vars configured and `src/gui/.integration-token-cache.json` present.
3. **The session is interactive** — a human can answer.

Then ask the user via AskUserQuestion: *"Also run the integration tests against the DEV tenant?"* — options: "Yes, against the DEV tenant" / "No, local only".

- **Explicit yes** → run `npm run test:integration` per the `integration-test` skill and include the results in the verify report (`[premium-skip]` warnings are expected on non-premium tenants).
- **No, no answer, question tool fails, or session is non-interactive** → do NOT run them; note `integration tests: skipped (not confirmed)` in the report. There is no path onto the tenant without an explicit yes.

## Out of scope

- Integration tests never run automatically — only via the explicit-confirmation gate in step 4, or on direct request via the `integration-test` skill.
- No linting/formatting exists in this project — do not invent it.
- The correctness review (`/code-review`) is deliberately not part of verify — it is a pre-commit judgment pass on the final diff (see CLAUDE.md, Commit Style), not a pass/fail check.
- The manual-test list handed to the user is likewise not part of verify — it is a post-commit judgment pass (see CLAUDE.md, Commit Style). Verify selects its checks from `git status`, which cannot tell what a human should click; and verify runs as a `Stop` hook on every turn, where a test table for a typo fix would be noise.

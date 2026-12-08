---
name: new-automation
description: Add or modify a backend automation template in IDemFlow — template registry entry, engine execution path, notification template, dry-run safety. Use when creating a new automation (cleanup jobs, lifecycle actions, scheduled governance tasks) or changing automation/notification behavior in the .cjs backend.
---

# New / Changed Automation

This touches the three highest-churn files in the repo — `server.cjs`, `automation-engine.cjs`, `notification-templates.cjs` — all untyped CommonJS. The worst possible failure here is a **governance mutation escaping dry-run**. Read the "Backend Conventions" and "Dry Run vs Live" sections of `src/gui/CLAUDE.md` first.

## 1. Template registry — `automation-templates.cjs`

Add the template to the `TEMPLATES` object. Shape (copy an existing one, e.g. `inactive-guest-cleanup`):

`{ id, name, tier, resourceTypeId, operationalCategory, requiredPermissions[], parameters[], steps[] }`

- `steps` is an ordered array of `{ type: "query" | "filter" | "action" }`. Only the FIRST step of each type is honoured. A **report** that is not a per-object action (the `baseline-drift-report` template) declares only an action step and gets its own `actionId` branch in the engine.
- An action step that mails anyone names its template as **`templateKey`** (only the older guest disable step uses `notificationTemplateKey`) — `tests/notify-action-handler.test.ts` scans both keys and requires the engine to contain `actionStep.actionId === "<id>"` literally.
- `requiredPermissions` must list the **app-only** Graph permissions the backend needs — least privilege; the UI surfaces these to the admin. In delegated mode Run Now requests the same names as DELEGATED scopes; if that cannot work, set `requiresBackendIdentity: true` (the UI disables Run Now there).
- `readOnly: true` for a template that changes nothing in the tenant — the UI then drops its "real tenant changes" warnings.
- `tier`: classify against the tiering model (`docs/eam/`). Anything touching credentials, sessions, or role-assignable groups is T0/T1 — when in doubt, escalate the tier, don't downgrade.
- New flags reach the frontend only through `getTemplateSummaries()` — add them there and to `AutomationTemplateSummary` in `src/types/automation.ts`. `AutomationDetailPage.tsx` hard-codes the editable parameter list per `templateId`; add one for a new template or its parameters are read-only after deploy.

## 2. Engine execution — `automation-engine.cjs`

- Query steps run through `graphGetAllPages` (handles `@odata.nextLink`). Filter steps use `evaluateCondition`; a job that needs its own read and selection (App Owner Attestation, App Credential Expiry Notifications) has a single `action` step and its own runner, dispatched early in `executeAutomation`.
- **Every state-changing Graph call goes behind `if (mode === "live")`** — no exceptions. The discriminator is "does this change directory state?", NEVER the HTTP verb (Graph has mutating POSTs like `revokeSignInSessions` and read-only POSTs like `getByIds`).
- The **unfiltered-mutation safety guard** (refuses mutating generic actions against an unfiltered/empty-conditions result set unless `template.allowUnfiltered === true`) must never be bypassed, widened, or "temporarily" disabled. If your action legitimately needs an unfiltered set, set `allowUnfiltered` on the template and justify it in the template description.
- Dry-run may send preview mail ONLY via the existing `sendDryRunPreview` opt-in path (`dispatchNotificationMail` rewrites recipient/subject/body) — never invent a second preview mechanism.

## 3. Notification template (if the automation notifies anyone)

A new template needs three entries:

- `notification-layout.cjs` → `STANDARD_CONTENT[key]` — the content object (badge, title, summary, facts, action, context). The layout renders it; `ensureContentModelInTemplates` looks templates up here.
- `notification-templates.cjs` → `DEFAULT_TEMPLATES[key]` — `{ key, name, category, description, subject, content, body: renderStandardLayout(...) }`.
- `notification-templates.cjs` → `VARIABLE_REGISTRY` — one `{ sample, description }` per new `{{token}}`. Variables are DERIVED from the tokens in subject + content; an unregistered one shows "(unknown variable …)" in Settings and renders blank in preview and test-send. Layout tokens (`notificationDate`, `senderMailbox`, `contactBlock`, brand colours) are deliberately NOT registered — do not use them in content.

`renderTemplate` does **not** escape. Every tenant-derived value goes through `escapeHtml` before it becomes a variable — and a variable used in the SUBJECT (plain text) must never need escaping, because the body renders the same value.

`notification-templates.json` (the persisted store) holds only what an admin set: subject or content where they differ from the default, plus the Document and FAQ links (`adminFields`). A change to a shipped template therefore reaches every instance whose admin did not edit that field, with no migration. A template an admin did edit keeps the admin's whole content object, so a changed variable name (e.g. a button's `href`) does not reach it: say so in the release notes.

Variables come from the engine's `build*Variables` helpers (`buildUserVariables`, `buildDeviceVariables`, `buildInactiveAppVariables`, `buildDriftReportVariables`), all ending in `commonMailVars` — extend those rather than inventing per-template variable plumbing. The run context (brand vars, contact block, logo, sender mailbox) comes from `buildMailContext` in `server.cjs`; extend it there, never re-inline the pipeline. A template writes `{{logoBlock}}`; the logo's inline attachment is added centrally by `sendNotificationEmail`, never by the template.

## 4. Verify (all of it, every time)

1. `node --check` on every touched `.cjs`; JSON-parse `notification-templates.json` if touched.
2. Boot the backend (`npm start`), then:
   - `GET /api/automation-templates` — your template appears with correct metadata.
   - Create an automation from it in the UI or via `POST /api/automations`, run it **dry-run** (`POST /api/automations/:id/run`), and inspect the run history in the response / `automations.json`: expected `processedCount`, expected `actions[]`, `status` not failed.
3. Confirm zero mutations happened during dry-run (re-read one affected object via Graph or check the engine log for `[Engine]` mutation lines — there must be none).
4. If a notification is involved: render-smoke the template (see the `verify` skill, step 3).
5. Pin non-trivial branch logic with a unit test in `tests/` — export the function, set `DATA_DIR` to a temp dir BEFORE requiring the engine (it loads the template store at require time), inject what CommonJS `require()` would load. `tests/baseline-drift-report.test.ts` is the pattern.
6. Run the full `verify` skill before declaring done.

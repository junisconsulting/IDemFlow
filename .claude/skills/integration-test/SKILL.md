---
name: integration-test
description: Run IDemFlow's integration tests against the real DEV tenant (delegated device-code session, real Graph APIs, real test objects). Use when asked to run integration tests, verify Graph behavior end-to-end, validate baseline verify against the live tenant, or clean up integration-test leftovers. NEVER part of the default verify loop.
---

# Integration Tests (DEV Tenant)

These tests create and delete **real directory objects** in the DEV tenant and read live policies. They are guarded four ways (config required, cached session required, tenant-id match enforced, and — with `IDEMFLOW_INT_EXPECTED_UPN` set — the account pinned) — never weaken `tests/integration/tenantGuard.ts` or `assertDevTenant` in `tests/integration/auth.mjs`.

All commands run from `src/gui/`.

## 1. Preconditions (check, don't assume)

1. `IDEMFLOW_INT_TENANT_ID` + `IDEMFLOW_INT_CLIENT_ID` present in `src/gui/.env` (or environment). If missing: tell the user what to set (see `.env.example`, integration section) — never create or edit `.env` yourself. `IDEMFLOW_INT_EXPECTED_UPN` (optional) pins the session to a dedicated DEV-only test admin; sign in with that account, never with a real admin's.
2. One-time tenant prerequisites (user does these in the Entra portal, once):
   - dedicated app registration "IDemFlow Integration Tests" in the DEV tenant,
   - **Allow public client flows: Yes** (device code flow),
   - delegated Graph scopes from `INTEGRATION_SCOPES` (`tests/integration/auth.mjs`) admin-consented.
3. App-only suites (`*-apponly.int.test.ts`) are opt-in: each needs its own DEV app registration's `IDEMFLOW_INT_*_APP_CLIENT_ID` / `_CLIENT_SECRET` (`.env.example` names the app and its exact permissions); unset, they skip with a stderr line, and they need no device code. A missing secret is added to that app as the DEV test account (raw device-code flow + `addPassword`; Graph PowerShell SDK 2.42's `-UseDeviceCode` fails on the first request).
4. Cached session: if `.integration-token-cache.json` is missing/expired, run the login flow (next section) — do not let a test run hang waiting for a device code.

## 2. First-time sign-in (interactive)

```bash
npm run test:integration:login
```

This prints a `https://microsoft.com/devicelogin` URL + code. **Relay both to the user verbatim and wait** — they complete the sign-in in a browser. The script then verifies the session belongs to the configured DEV tenant and persists the token cache (silent runs for weeks afterwards).

## 3. Run the suites

```bash
npm run test:integration
```

Sequential by design (Graph rate limits, shared fixtures); expect a few minutes. The main suites (the table is not exhaustive — `ls tests/integration/*.int.test.ts` is):

| Suite | Proves | Writes? |
| --- | --- | --- |
| `graph-core.int.test.ts` | `fetchAllPages` nextLink traversal, advanced queries, `GraphApiError` mapping | seeds 2 disabled `zz-inttest-` users (idempotent) |
| `naming-groups.int.test.ts` | `buildGroupName`/`parseGroupName` round-trip through a real group create/read/delete | ephemeral group, deleted in `afterAll` |
| `baseline-verify.int.test.ts` | `verifyPosture` (the USP engine) against live Graph — catches Graph schema drift | read-only |
| `baseline-verify-apponly.int.test.ts` | the scheduled drift report's verify **app-only**: all categories pass with exactly its four application permissions, incl. the break-glass lookup (`User.Read.All`) and the tenant name (`/organization` answers these four without the `Organization.Read.All` Microsoft documents for it), plus the beta shape of the default app management policy (`audiences`, `servicePrincipalRestrictions.credentials`) and that user consent comes back as `ManagePermissionGrantsForSelf.…`. **Opt-in** — skips visibly unless `IDEMFLOW_INT_APP_CLIENT_ID` / `IDEMFLOW_INT_APP_CLIENT_SECRET` are set (a separate DEV app registration holding only those four permissions: remove its `AdministrativeUnit.Read.All` grant, which earlier versions needed, or the exact pin fails; never name it `zz-inttest-*`, the sweeper deletes that prefix). Its tenant guard checks the token's `tid`, not `/organization` | read-only |
| `automation-dryrun.int.test.ts` | automation engine dry-run: zero mutations, zero mails | read-only (dry-run) |
| `exchange-rbac.int.test.ts` | what Graph's Exchange RBAC provider actually returns (beta-only); proves there is no server-side `principalId` filter, so the resolver must page and match client-side | read-only |
| `user-access.int.test.ts` | that the Access Analyzer's exact user-side Entra request shapes are accepted — single-`$expand` role assignments, the `transitiveMemberOf` cast under `ConsistencyLevel: eventual`, the P2-gated PIM filter | read-only |

## 4. Interpreting results

A green run against a tenant that lacks the objects a test needs proves nothing. Read passes as sceptically as failures:

- **Never guard an assertion with `if (field != null)`.** That form passes in exactly the state it exists to catch — if Graph stops projecting the property, every row reads as absent and the suite stays green. Assert unconditionally and let the test fail; if a property is genuinely optional, assert the shape it has when the tenant provides it and `ctx.skip()` when it does not. (2026-07: a `groupTypes` check on the `transitiveMemberOf` cast passed while proving nothing.)
- **Assert the behaviour, not the status code.** Graph's rejection codes are not consistent across collections: a duplicate `servicePrincipal` answers **409**, a duplicate `appRoleAssignment` on the collection next door answers **400** (verified live 2026-09). A tripwire pinned to one number goes red on a change nobody depends on, while the property worth guarding — the duplicate is *refused*, not created — is what an assertion must fail on. Accept the set of codes that mean the same thing, and exclude the ones that do not: a 403 is a permission problem wearing a rejection's clothes and must still fail. See the duplicate-assignment test in `tests/integration/api-permissions.int.test.ts`.
- **A skipped test is not a passed test.** Before relying on one, check it actually ran — `--reporter=verbose` marks skips with `↓`. Tests keyed to tenant contents (a Microsoft 365 group, a licensed feature, an existing app) skip silently on a tenant without them, and the summary line only says "N skipped".

Failures:

- **`Integration tests are not configured`** → env vars missing (step 1).
- **`No cached DEV-tenant session`** → run the login flow (step 2).
- **`TENANT GUARD: signed into tenant …`** → the cached session belongs to the wrong tenant. Delete `src/gui/.integration-token-cache.json`, re-login against the DEV tenant. Never "fix" this by changing the guard.
- **`ACCOUNT GUARD: signed in as …`** → the cached session belongs to another account than `IDEMFLOW_INT_EXPECTED_UPN`. Delete the cache file and re-login with the pinned account; never edit or unset the variable to get past it.
- **403 / `Authorization_RequestDenied`** → a scope from `INTEGRATION_SCOPES` is not admin-consented on the test app registration (most common on first setup), or the signed-in admin lacks the directory role (e.g. PIM role not activated). Report which call failed and which scope it needs.
- **`[premium-skip]` warnings / skipped tests** → the tenant has no enabled Entra ID P1/P2 plan (`premium.ts` reads `/organization` assignedPlans; DEV's P2 trial expired 2026-12-19: both plans read `Suspended`, while PIM reads still answered for hours afterwards, so "without Entra ID premium, PIM is reported as unlicensed" fails until Microsoft enforces the expiry); premium-dependent tests (e.g. `signInActivity` queries in automation dry-runs) skip via `tests/integration/premium.ts` instead of failing. Full coverage requires activating an Entra ID P2 trial in the DEV tenant. New premium-dependent tests must use the same `tenantHasEntraPremium()` + `ctx.skip()` pattern.
- **A bare `400 UnknownError` from a Graph read** → suspect the request locale before the request shape. Node sends `Accept-Language: *` when the header is absent and Graph's PIM endpoints reject it, replacing the real error. `nodeGraphFetch.ts` now sends `en-US` for every call; if a new fetch path bypasses it, the same call that reads as "broken request" answers `AadPremiumLicenseRequired` (or the real permission error) once a locale is sent. Verified live 2026-09-21.
- **`baseline-verify` errors** → treat as a real product signal (Graph schema drift or catalog bug), not test flakiness. Investigate before rerunning.
- Note: a globalSetup abort prints a misleading `No test files found` line above the actual guard error — read the error below it.

## 5. Cleanup after aborted runs

Interrupted runs can leave fixtures behind. The sweeper deletes everything carrying the test markers (`zz-inttest-*` users/apps, `grp-int-st-inttest*` groups) — tenant-guarded like everything else:

```bash
npm run test:integration:cleanup
```

Run it whenever a test run was killed mid-way, and at the end of a session that touched integration tests.

## Boundaries

- Never run these suites unprompted or in CI-style loops — they need a signed-in human session. From the `verify` skill they may run only after the user explicitly confirmed the interactive prompt (verify skill, step 4).
- Never widen `INTEGRATION_SCOPES` casually: every scope added there is a scope the test app registration must be consented for, and least privilege applies to test tooling too.
- Live-mode automation runs (`mode: "live"`) are out of scope for automated tests — dry-run only.

# CLAUDE.md — Admin GUI Frontend

## Target User

An identity admin who manages Entra ID day-to-day. They understand groups, roles, PIM, and AUs. They do **not** understand React, TypeScript, or REST APIs. Every implementation decision must hide technical complexity from the end user.

For universal project rules (naming convention, tiering philosophy, platform constraints, code standards), see the root `CLAUDE.md`.

## Tech Stack

React 18 + Vite 6 + TypeScript 5.8 (strict) + Tailwind CSS 4 + shadcn/ui (new-york style, zinc base color)
Auth: @azure/msal-react + @azure/msal-browser | Forms: controlled inputs (useState + small validators — no form library) | Routing: react-router-dom 7
Graph API: direct fetch via `useGraphFetch` hook — no microsoft-graph-client wrapper
Icons: Lucide React | Toasts: Sonner

Server state: @tanstack/react-query v5 (globally provided in `App.tsx`) | Tables: @tanstack/react-table via `components/data-table/` | Charts: inline HTML/SVG (no chart library)

### Why this stack

MSAL is Microsoft's best-supported React auth integration; shadcn/ui components are source-owned (auditable, modifiable); Tailwind eliminates CSS drift. Reassess only on significant ecosystem shifts — flag explicitly in a PR, never switch silently.

## Path Alias

`@/` resolves to `./src/` (configured in tsconfig.app.json + vite.config.ts). Always use `@/` for imports:

```typescript
import { useGraphFetch } from "@/hooks/useGraphFetch";
import type { CloudUser } from "@/types/cloudUser";
```

## Adding shadcn/ui Components

```bash
npx shadcn@latest add <component-name>
```

Components are copied into `src/components/ui/`. They are source-owned, not a package dependency.

## Authentication Patterns

### MSAL Configuration

`src/config/authConfig.ts` is the single source of truth: `buildMsalConfig(selfService)` and `buildTenantMsalConfig` build every instance from `getAuthConfig()` (`GET /api/auth-config`, `VITE_ENTRA_*` only as fallback); cache in `sessionStorage`, never `localStorage`.

- **Two MSAL clients, picked by path once per page load** (`main.tsx`): `/me` and `/me/…` (any case) bootstrap *IDemFlow Self-Service* (`selfServiceClientId` from `GET /api/auth-config`, `redirectUri` `origin + "/me"`) and `SelfServiceApp`; every other path IDemFlow and `<App/>`. The distinct redirect URIs bring a redirect back to the client that started it. Both share one `msal.interaction.status` entry per tab, so the bootstrap removes it when it names the other client (`clearOtherClientInteraction`). `AuthGuard` renders a shell only with *this* client's ID token cached — msal-react's `AuthenticatedTemplate` counts any cached account. Links between the shells are full page loads (`<a href>`), never router navigation.

### Token Acquisition

- `acquireTokenSilent()` first, fallback to `acquireTokenRedirect()` on `InteractionRequiredAuthError`
- Never store tokens manually — MSAL handles caching in sessionStorage
- Scopes are defined per feature (least privilege), never global catch-all

```typescript
const GROUP_SCOPES = ["Group.Read.All", "Group.ReadWrite.All"];
const USER_SCOPES = ["User.Read.All"];
const PIM_SCOPES = ["PrivilegedAccess.ReadWrite.AzureADGroup"];
```

### Permission Model

- **Delegated permissions** for all interactive admin operations — the admin's own privileges limit what they can do.
- **Application permissions** only for background automation (pipelines, scheduled jobs) — outside this GUI. One reviewed exception (ADR 0005): `POST /api/me/app-attestation/answer` reads an app's owners and `isDisabled` app-only for a self-service user's answer, and only reads (see "The backend gates by audience, then by role").
- The App Registration backing this GUI should request only the scopes actually used, reviewed quarterly.

## Multi-Tenant Model

IDemFlow can manage several tenants from one UI. Key files — read them before touching anything token- or tenant-related:

- `src/contexts/TenantContext.tsx` — tenant registry (persisted via `/api/tenants`), active-tenant selection, `resolveActiveSession()`.
- `src/lib/graph/executeGraphFetch.ts` — the shared Graph engine. Takes an `ActiveTenantSession`, acquires the token for **that** tenant, and handles relative endpoints vs absolute `@odata.nextLink` URLs. `useGraphFetch` binds it to the active tenant.
- Interactive-auth fallback differs by tenant: the **home tenant** uses `acquireTokenRedirect` (page reload is acceptable); **additional tenants** use `acquireTokenPopup` — only the home instance (the one `main.tsx` hands to `MsalProvider`) processes a redirect response; an additional tenant's instance is created on demand in `TenantContext` and never would. Preserve this split.
- The start page never prompts (spec ui-refocus 10b): its ARM read passes `silentOnly` on the session (`ArmSession`, `lib/graph/arm.ts`), and an `InteractionRequiredAuthError` becomes `Read.signInRequired`. `useT0Protection({ silentAzure: true })` keys that read apart (`"azureSilent"`) and marks the needs-sign-in outcome stale at once, so T0 Protection's own, interactive read never inherits it and the start page re-reads after the admin signed in there.

## Graph API Patterns

All Graph API calls go through `src/hooks/useGraphFetch.ts`:

- Acquires MSAL tokens automatically (silent first, redirect fallback on `InteractionRequiredAuthError`)
- A read the admin did not click for (a tooltip) passes `interactive: false`: a token that needs sign-in or consent then throws `InteractionRequiredAuthError` instead of redirecting the page (`lib/lifecycle/disabledSince.ts`)
- So does a read that starts by itself when a page or tab opens for a scope added after setup: after a refused consent the redirect returns to the same URL, the read starts again and prompts again, in a loop. Name the permission and offer a button that asks once (`retryWithSignIn` in `useAdminSignInMethods`; found in review 2026-12-06)
- Handles both relative endpoints (`/users`) and absolute `@odata.nextLink` URLs
- Throws `GraphApiError` on non-OK responses

### Pagination

Always handle `@odata.nextLink`. Never assume a single page contains all results. The canonical helper is `fetchAllPages<T>()` from `src/lib/graphHelpers.ts` — use it for every new collection read:

```typescript
import { fetchAllPages } from "@/lib/graphHelpers";

const groups = await fetchAllPages<Group>(
  graphFetch,
  `/groups?$filter=${filter}&$count=true&$top=999`,
  GROUP_READ_SCOPES,
  { ConsistencyLevel: "eventual" },
);
```

~13 older hooks still hand-roll the `while (url) { … nextLink … }` loop. That is legacy — do not copy it into new code, and do not mass-convert it either (backlog item).

### Throttling

`executeGraphFetch` retries a throttled **read** (429) up to three times: after a numeric `Retry-After` (Graph exposes it to the browser), otherwise after a jittered 1 s / 2 s / 4 s backoff. A `Retry-After` above 30 s surfaces as the 429 instead of freezing the page. "Read" means every GET, plus a POST whose caller declares it one with `retryThrottled: true` — today `graphBatch` (GET sub-requests only) and `/directoryObjects/getByIds`. **Never set it on a write.** **This layer never repeats a write** (decided 2026-09-24): it fails on the first 429, exactly as the admin started it, even though Microsoft documents a throttled request as not processed. The one deliberate write retry in the browser app lives elsewhere and predates this: the TAP issue loop in `lib/adminAccounts/onboarding.ts` re-POSTs after **any** thrown error inside the admin's onboarding action — built for propagation lag, but it also fires after a 5xx or network error that may already have created the pass. A second create while a pass exists is documented to fail (not verified here), so that ends in "issue the TAP manually", not in two passes. A 5xx is never retried. The QueryClient's own retry skips 429 so the two don't stack. The resource-unit budget is per app and tenant, i.e. shared by every IDemFlow admin of that tenant — keep background reads bounded.

### Per-object reads (relationships of a list)

Never one plain GET per row. In order of preference:

1. **`$expand` in the list read**, when the list read is a *basic* query (advanced queries reject `$expand`): Devices `registeredOwners`, Enterprise Apps `owners`. `applications` and `servicePrincipals` take one expansion per request, so a second relationship becomes a parallel `$select=id&$expand=…` stream in the same queryFn (App Registrations owners, Enterprise Apps `appRoleAssignments`). An expanded collection with **`EXPAND_CAP` (20) or more** items may be truncated: re-read those objects in full with `readFullCollections` (`src/lib/graph/graphBatch.ts`), which **fails the load** rather than rendering a partial list. Use the default projection — nested `$select` inside `$expand` is unsupported, with one verified exception: `$expand=owners($select=…)` on the v1.0 `/applications` list read (App Owner Attestation; pinned in `app-owner-attestation.int.test.ts`, and exercised over the full list by `app-owner-attestation-dryrun.int.test.ts`).
2. **`graphBatch`** (same file, v1.0 only) where the list must stay advanced: 20 sub-requests per batch, 4 batches in flight, sub-request 429s retried, result `Map<id, { status, body }>` with status **0** for "no answer". It throws on a 401 and when **every** sub-request is 403, so a missing consent or role reaches the refusal toast; the caller maps every other status (manager 404 → none, anything else → unknown).
3. Relationships that are not needed for the first render fill in afterwards through **`useBackgroundEnrichment`** (Groups: member counts + owners, Users: manager + guest sponsor; the start page passes `guestSponsorsOnly` to `useCloudUsers` and `ownersOnly` to `useGroups`, which read only what it shows and leave the rest pending for the list page). It patches the list cache chunk by chunk, keeping `dataUpdatedAt` so it only restarts on a real fetch; every other patch to such a cache must keep it too, read at write time (`queryClient.getQueryState(key)?.dataUpdatedAt`) — a value captured at render time is stale after an `await`. A separate `activity` query keyed under the list key does the same for sign-in activity (App Registrations, Enterprise Apps), and fills in **while** its report sweep runs: `fetchAppSignInActivity` (`lib/graph/appSignInActivity.ts`) hands partial snapshots to the query function, which writes them into its own cache entry with `setQueryData`. Two rules: a partial marks an app known only once its value is **final** (the provisioning logs have been read and the app's report row was read; read it through `activityOf`, never `activityMap` directly), and every invalidation of these keys passes **`cancelRefetch: false`**. With partial data in the cache, TanStack's default cancels the running query and starts a second one, while the first query function keeps reading — two report sweeps on the tenant's shared throttling budget and two writers in one cache entry. Joined, a Refresh during the sweep lets it finish.
4. **A read on tooltip open** (Status badge "since when", `components/shared/LifecycleStatusBadge.tsx`): the badge gets its own `TooltipProvider` with `skipDelayDuration={0}`, because Radix otherwise opens every neighbour at once after the first and a pointer sweep reads each row; keyboard focus opens without any delay. The query never throws (`{ reason }` instead, so no refusal toast), a `{ reason }` answer goes stale after a minute, and the list's queryFn drops the tenant's cached answers so Refresh re-reads them.

### Unknown is never "none"

A value that has not been read — still loading, failed, or past a cap — must never render, filter, count or mail as "none".

- **Types:** fields filled after the first render are optional; `undefined` = not known. `null` / `[]` only for a read that answered "none". Rows skipped on purpose (deleted rows, sponsors of non-guests, owners of managed identities) get an explicit value, so they never stay "loading". Where "loading" and "failed" must look different, the row carries a marker (`relationsSettled` on users) or the field uses `null` for failed (Groups).
- **Cells:** a pending marker ("…") while loading, a distinct "unknown" state once failed. **Edit controls render only for known values** — an owner/manager popover on an unknown row would write over a value the admin never saw.
- **Sorting:** an accessor that returns `undefined` for unknown takes `sortUndefined: 1` (after every value ascending). Not `"last"`: table-core 8.21.3 answers 1 for two undefined rows there, an inconsistent comparator that scrambles a list where every row is unknown.
- **Filters:** wrap the column's `filterFn` in `knownOnly(isKnown, fn)` (`components/data-table/filterFns.ts`). Sentinel values do not work: a non-date matches "Never", and `countRangeFilterFn` turns a non-number into 0.
- **Everything downstream:** notify dialogs hold Send while their recipients are pending and name an unreadable one instead of claiming there is none; a start-page number counts an unknown input as unknown and its number as a lower bound, never as 0 or a finding (`lib/dashboard/tiles.ts`); CSV exports write `(unknown)`, not blank.
- Enrichment fills only fields that are still `undefined`, so an edit made while a read was in flight wins.

### Large lists

`useEntityTable` (and the Groups table) render **200 rows** with a "Show N more / Show all" footer in `DataTable` — TanStack pagination with `pageIndex` pinned at 0 and a growing page size, `autoResetPageIndex: false` so a background cache patch neither jumps nor re-renders every row. A new table outside `useEntityTable` passes the same three options. Export, counts and `SelectAllButton` read the filtered model and still cover every row; the header checkbox selects only the **visible** rows, because Users, Groups and Devices have bulk Delete.

### Group Creation

Role-assignable groups: `isAssignableToRole` is set at creation and cannot be changed later. `description` is mandatory. Always validate the group name against the naming convention before sending the request.

```typescript
const newGroup = {
  displayName: "grp-az-lz-payments-prod-owner",
  description: "Tier: T0 | Created: 2026-03-30 | Ticket: CHG-000123 | Membership: assigned | Nesting: detective only (role-assignable) | PIM: eligible, 8h max | Protection: role-assignable, owner-delegated | Owner team: Identity Operations",
  mailEnabled: false,
  mailNickname: "grp-az-lz-payments-prod-owner",
  securityEnabled: true,
  isAssignableToRole: true, // IMMUTABLE — must be set here
};
```

### Navigation-property Reads Around Mutations

When a flow both mutates a resource (DELETE/PATCH) AND reads its navigation properties (`/users/{id}/sponsors`, `/users/{id}/manager`, `/applications/{id}/owners`, members, etc.), **read the navigation FIRST**. Graph returns 404 on the nav endpoint once the parent is (soft-)deleted, so post-delete reads always fail even when the relationship was correctly set.

## Data Fetching Pattern

Two idioms coexist. The rule:

**New hooks use TanStack Query v5.** The `QueryClient` is globally provided in `App.tsx` (staleTime 30s, no refetch-on-focus, retry 1). Follow the exemplars: `useCloudUsers`, `useDevices`, `useAppRegistrations`, `useEnterpriseApps` — they show query keys per tenant, `placeholderData`, cache patching after mutations, and `refetchInterval` for list-heavy views.

**~28 older hooks use manual state** (`useState` + `useCallback` + `useEffect` returning `{ data, isLoading, error, refetch }`). Recognize it as legacy: leave it working, do **not** convert opportunistically. Convert only when substantially rewriting a hook anyway.

```typescript
// Legacy shape — recognize, don't replicate:
const [data, setData] = useState<T[]>([]);
const [isLoading, setIsLoading] = useState(true);
const fetch = useCallback(async () => { /* … */ }, [graphFetch]);
useEffect(() => { fetch(); }, [fetch]);
```

## Baselines / Desired-State System

Verify, apply and new categories are core (ADR 0026). Engine + React-wrapper split — the engine core is state-free and injectable (this is what makes it integration-testable):

| File | Role |
| --- | --- |
| `src/lib/baselines/postureCatalog.ts` | `POSTURE_CATALOG`: categories → postures (`restrictive`/`balanced`/`permissive`) → `resources[]` with `desired` payloads in raw Graph schema. Resource fields: `kind` (`singleton`, `aggregate-tier-compliance`), `graphEndpoint` (always relative: it keys overrides, `resourceKey` and the fingerprint), `beta` (read it from Graph beta), `comparison` (compare by a rule in `appPolicyComparison.ts` or `groupSettings.ts` instead of the diff; a 404 is then an error), `readScopes`, `writeScopes` (omit ⇒ verify-only), `odataType`, `requiresLicense` (without the licence: Not available, neither drift nor error), `nullMeans` (a property Graph answers `null` while unset, compared as its documented default; an absent property stays drift) |
| `src/lib/baselines/postureOverrides.ts` | Sparse admin customizations (persisted server-side as `posture-overrides.json`), deep-merged onto catalog `desired` at verify/apply time |
| `src/lib/baselines/caGovernanceInjector.ts` | `applyCaGovernanceToPosture()` — writes the per-tenant CA config (`ca-governance.json`) into the CA aggregate resources' `desired`. A SEPARATE injector, not part of `applyOverridesToPosture`: that one keys by `graphEndpoint` and skips endpoints shared by several resources, which all three CA checks are. Called at three sites (`verifyAllCategories`, `VerifyBaselineDialog`, `useCaGovernanceVerify`), sliced by the tenant being verified |
| `src/lib/baselines/caAggregateVerifier.ts` | The `ca-governance` aggregate evaluator (snapshot / break-glass / naming). Emits ONE finding per policy, never per property — the Drift Overview renders every diff inline and sums `totalDriftedProperties` tenant-wide, so per-property findings would flood the DOM and swamp the KPI |
| `src/lib/baselines/baselineDiff.ts` | Desired-driven recursive deep diff → `DriftedProperty[]` (dotted paths) |
| `src/lib/baselines/appPolicyComparison.ts` | The `comparison` rules of Application Policies (ADR 0023): restrictions per type (path `<collection>[<restrictionType>]`), stricter is compliant, user consent as a case-insensitive allowlist. A drift's `currentValue` is only the compared fields of its own entry, so an unwatched change never moves the drift report's fingerprint; texts go in `note` |
| `src/lib/baselines/groupSettings.ts` | The `group-settings` rule (smart lockout, guests as group owners): reduces the `/groupSettings` answer to the watched values right after the read, because the object also holds the banned password list; an unset object counts as Microsoft's defaults; `holdsGroupSettingsRead` is the backend's token check, because Graph answers 200 with an empty list without the permission |
| `src/lib/baselines/appPolicyExceptions.ts` | Browser-only information read below the Application Policies verify result: custom app management policies with `appliesTo` (needs delegated `Application.Read.All`, which the drift report's identity lacks) and the default policy's `excludeActors` |
| `src/lib/baselines/baselineApply.ts` | `buildPatchBody()` — see invariant below; `buildApplyBody()` adds the resource's `@odata.type`, the one body both Apply and the config export use |
| `src/lib/baselines/driftSeverity.ts` | The ONLY place severity (`critical`/`high`/`medium`/`low`) and tier impact are computed. The badge shows only the worst drift's rationale, so what a write costs the admin goes into `fixConsequence` (`knownPropertyValues.ts`), shown beside Fix and in the Fix all dialog |
| `src/lib/baselines/verifyPosture.ts` | `verifyPosture(graphFetch, category, posture)` — state-free engine core; `src/hooks/useBaselineVerify.ts` is a thin React wrapper around it |
| `src/lib/baselines/verifyAllCategories.ts` | The full-catalog fan-out (active posture → overrides → CA config → verify, per-category failure isolation). Shared by the Drift Overview (`useUnifiedDriftStatus`) and the backend drift report, so the two cannot disagree |
| `src/lib/baselines/configExport.ts` | `buildConfigExport()` — the Drift Overview's JSON export of one verify run: per resource `desired`, verify's `actual` (live state, T0 data; `driftReport.test.ts` fails if it reaches the report) and Apply's `patch`; `desiredSchema` is `idemflow` for CA, PIM and every resource with a `comparison`. Frontend-only, because it imports `baselineApply` |
| `src/lib/baselines/activePostures.ts` | `resolveActivePostures()` — stored posture choices resolved against catalog defaults; an unknown posture id falls back to the default. Used by `useActivePostures` and the backend |
| `src/lib/baselines/driftReport.ts` | Change detection for the scheduled drift report: per-resource diff against the previous run, carry-forward on failed checks, persisted state of catalog keys + SHA-256 finding hashes only (never names or values) |
| `src/lib/baselines/backendEntry.ts` | `runHeadlessDriftCheck()`, `runHeadlessPermissionWatch()`, `runHeadlessT0RightsWatch()` and `runHeadlessHdpSelection()` — the ONE module the Express backend loads, bundled to `dist-server/baselines.cjs` by `build-server.mjs` (see Backend Conventions). Its `createReadOnlyGraphFetch` admits a GET, `POST /directoryObjects/getByIds` and a `$batch` of GETs, and refuses everything else before it reaches Graph |
| `src/lib/graph/nodeGraphFetch.ts` | Node-side `GraphFetch` over a token provider (backend drift report and Permission Watch, behind `createReadOnlyGraphFetch`; integration tests): `Accept-Language: en-US`, `GraphApiError` on failure, retries 429 always and 503/504 on GET only; the option `beta: true` resolves a relative endpoint against the global cloud's beta (P33), as `executeGraphFetch` does against the session cloud's |
| `src/hooks/useBaselineApply.ts` | Re-reads live state before PATCH (avoids verify/apply races), sequential apply |

**Invariants (never violate):**

- `buildPatchBody()` sends a **projection of only the selected drifted paths merged onto current live state** — never the full `desired` object. Graph PATCH replaces whole subtrees; a full-object PATCH can clobber unrelated tenant configuration.
- Diff output drives apply. Do not construct PATCH bodies from the catalog directly.
- Resources without `writeScopes` are verify-only — apply must skip them with a reason, never "helpfully" write them.
- **No apply and no posture-store save on unknown posture choices.** While the active postures or the overrides are unread or unreadable, verify falls back to the uncustomised postures, so every apply path (Fix all, Fix, Customize → Save) holds with a `disabledReason`-style tooltip from `postureChoicesHold` (`lib/baselines/postureChoices.ts`), and the hooks (`useBaselineApply`, `usePostureOverrides`' setters, and `setActivePosture`, which toasts) refuse on their own. A verify result computed before the choices were known stays held after they arrive (`verifiedOnKnownChoices`). Verify-only views show `POSTURE_CHOICES_UNREADABLE`.
- **An unread CA governance store is never "not configured".** While `/api/ca-governance` is unread or refused, `useCaGovernance().forTenant` returns `{ namingSchema, unreadable }` instead of the stored keys (`caGovernanceHold`), `verifyCaGovernance` reports that sentence as an error row without a Graph read, the auto-verifying views wait for the store (`postureChoicesSettled`), and `save` refuses — the break-glass toggle PUTs a whole list.
- **Everything under `backendEntry.ts` runs in Node, headless.** No React, no MSAL, no `window` at module top level anywhere in its import graph — `build-server.mjs` fails the build on any `node_modules` input and on any apply module (`baselineApply`), so the bundle can never write: the Hard Deletion Protection job writes in `automation-engine.cjs`, with the selection the bundle returns. ARM code the bundle needs lives in `lib/graph/armScope.ts`, because `arm.ts` imports MSAL.

Adding a resource type → use the `new-baseline-resource` skill.

## Tier data

Every tier comes from IDemFlow's own data in `src/data/tiering/`, derived by rules from Microsoft's own facts, with no local override (root `CLAUDE.md`, "Tiering Philosophy"; ADRs 0017, 0018, 0012): `entra-roles.json` (150 roles), `application-permissions.json` (790 Microsoft Graph application permissions, each with its `resourceAppId`) and `azure-roles.json` (1,011 roles), counted in DEV on 2026-11-26. The IDemFlow version identifies the data's state, so no page shows a date of its own. The JSON is imported at build time, so the browser and the backend bundle always have it; there is no download, route or "not loaded" state, and nothing classifies at runtime but one rule: a custom role that can consent to a T0 Graph application permission (ADR 0025, last bullet).

- **Generated, never edited by hand.** `cd src/gui && node generate-tier-data.mjs --local` reads Microsoft's facts from the DEV tenant through the integration test sessions (Graph delegated, ARM through the integration app's app-only token) plus the Graph paths per permission from `microsoft-graph-devx-content`, applies the rules (`lib/tiering/rules/`, unit-tested) and rewrites the three files; junis reviews the diff before committing. Lists and exceptions are validated before the first read; any failed read or invalid file fails the run and writes nothing. `--save-facts <dir>` / `--from-facts <dir>` replay a run offline. A weekly GitHub Action (`.github/workflows/tier-data.yml`) runs the script and opens a pull request when the data changes.
- **Rules.** Entra roles and application permissions follow ADR 0012: T0 for a T0 category (grants roles, takes over privileged accounts, impersonates privileged workload identities, federates sign-in, locks out or bypasses sign-in for the whole tenant); else T1 when it writes or reads sensitive data; else T2 (only reads, or writes only to a narrow feature). `azureGroup` and `ownedApp` are set by rule where an action or path opens them; `accessPackage`, `devOpsPipeline` and `recentRevocation` only by exception. Azure roles get a `level` (ADR 0018) and `canTakeOverIdentity` (runs code on a compute resource, assigns a managed identity, or reads Key Vault secrets, keys or certificates). Microsoft's `isPrivileged` flag is no input.
- **Curated lists** (a `reason` per entry) in `rules/`: `entra-actions.json`, `graph-paths.json` (matches a path only for the permissions Microsoft marks least privileged on it, or names a permission directly) and `azure-operations.json`. **Exceptions** in `exceptions/`, one file per kind: the key (role template id; resource appId plus app role id; role definition id), a mandatory `reason`, optional `name` and the fields they override (`tier` / `level`, `takeoverPreconditions`, which only add, `sensitiveDataAccess`, `canTakeOverIdentity`); `tier: null` records a permission reviewed and left Unclassified on purpose. The pull request warns about a permission whose name says it writes (`ReadWrite`, `Create`, `Delete` …) while no exception judged it and the rules leave it Unclassified or T2 only reads. A disagreement with a tier is a rule, list or exception change, never an edit of the generated JSON.
- **Entries** hold `id` (lower case), `name`, `tier` (`t0`–`t2` or `null`; Azure `level` `"0"`–`"2"`), `sensitiveDataAccess` (written only when true), `takeoverPreconditions` (T1 only), `canTakeOverIdentity` (Azure), Microsoft's `description` and `documentationUri` unchanged (licences in `NOTICE.md`), and an `explanation`: the rules that matched with up to five matched actions or paths plus their count, or an exception's reason. Role Classification shows it (`lib/tiering/explanation.ts`: a "Why" column, the full list in the expanded row, "Can take over an identity" on Azure roles). No AzTier data, link or text anywhere.
- **`takeoverPreconditions`** (T1 only): what a tenant must hold before the role or permission has a path to Global Administrator (ADR 0012); `Group.ReadWrite.All` and `GroupMember.ReadWrite.All` are T1 with `azureGroup`. T0 Protection reads two of them live (`lib/tiering/takeoverPreconditions.ts`, ADR 0014) and lists what each opens under "Opens these T1 roles and permissions" (`openedBy`, from the data, no extra read).
- **Lookups (`lib/tiering/roleTiering.ts`).** Synchronous and pure, so bundled into the backend: `entraRoleTier` (role template id), `applicationPermissionTier` / `applicationPermissionEntry` (resource appId plus app role id, or the name within a resource the data tiers; any other API answers `null`), `azureRoleLevel` (role definition id or full ARM path), `azureRoleControlsOrTakesOver` and `AZURE_ROLES_THAT_CONTROL_OR_TAKE_OVER` (level 0 plus level-1 roles that can take over an identity: the set T0 Protection's two Azure checks count, named "Azure rights that control access or take over an identity"), `openedBy`, plus `ENTRA_ROLES`, `APPLICATION_PERMISSIONS` and `AZURE_ROLES`. Nothing else imports the JSON.
- **Three states, never conflated:** a tier; `null` = *Unclassified* (in the data with `tier: null` because no rule could judge it, its reason in `explanation`, or not in the data at all: custom roles the consent rule does not make T0, delegated permissions, APIs the data does not tier); `undefined` = *Unknown*, only where an input could not be read (`applicationPermissionTier` without the permission's API; a custom role while its consent policy or the custom-role list cannot be read). Row types carry `Tier | null`, and `undefined` only where such an input exists (application permissions and what derives from them, role assignments through `roleTierLookup`); render through `TierBadge` / `AzureLevelBadge` (`components/tiering/TierBadge.tsx`) and `tierText` / `azureLevelText`, which exports and mails use too. Azure levels ("Azure Level 0 · controls access", "Azure Level 1 · operates the workload", "Azure Level 2 · reads metadata", `AZURE_LEVEL_LABEL`; "Level", never "Tier") are relative to the assignment's scope, never mapped onto T0–T2 and never count toward a "highest tier". The long labels (`TIER_LABEL`) describe Entra roles and Graph permissions; a group's or an automation's tier uses the short label.
- **Tests** use real ids from the data; there is no fake fixture.
- **Custom roles judged in the tenant (ADR 0025).** `lib/tiering/customRoleTier.ts` is the rule, pure and Node-safe: T0 when a `managePermissionGrantsForAll.{policy}` action (any case) names a consent policy whose includes admit a T0 Graph application permission of the tier data and no exclude removes it; client-app conditions and assignment scope are ignored; else Unclassified, Unknown while a named policy cannot be read; `roleTierLookup` gives an assignment's tier (built-in from the data, custom from the verdict). `customRoleReads.ts` reads the custom roles (`DIRECTORY_ROLE_READ_SCOPES`: Directory.Read.All, RoleManagement.Read.Directory) and each named policy once (`Policy.Read.PermissionGrant`, `interactive: false`): 404 = gone, any other failure = unreadable, and it never throws (a failed list read is the `Read`'s reason). `hooks/useCustomRoleVerdicts.ts` is the one TanStack read per tenant that T0 Protection (joined on every render, no copy in its own cache), Role Assignments and Role Classification's "Custom roles in this tenant" tab share; the T0 Rights Watch calls `readCustomRoleVerdicts` in the backend with the same rule.

## Error Handling

- `GraphApiError` class + `mapGraphError()` from `src/lib/errors.ts`
- Never show raw Graph API JSON — map to actionable user-facing messages
- Use `getErrorMessage()` in catch blocks
- User feedback via Sonner toasts — never `alert()` or `console.log()`

Common Graph error mappings:

- `Authorization_RequestDenied` → "You don't have permission for this action. Check that the required API permissions are granted with admin consent." That points at consent, while on a write the usual cause is the admin's own directory right, so a write path whose scope is consented maps it itself and names the right, not a role (`USER_CREATE_DENIED` in `lib/adminAccounts/createAdminAccount.ts`, `mapConsentError` below).
- `Authentication_RequestFromUnsupportedUserRole` ("User is not in the allowed roles") → the API permission **is** consented; the signed-in user lacks a **directory role** (typical on the reporting endpoints: `/reports/servicePrincipalSignInActivities`, `/auditLogs/provisioning`). Fix is a role assignment / PIM activation (Reports Reader, Security Reader, Global Reader), not consent. Both causes return 403, so always branch on the error **code** — `isPermissionError()` matches any 403 and must never be checked before `isRoleRestrictionError()`.
- `Request_ResourceNotFound` → "This resource was not found. It may have been deleted."
- `Directory_QuotaExceeded` → "The tenant has reached the 500 role-assignable group limit. Contact the IAM team."

### Refusal toasts (401/403)

A Graph call the tenant **refused** surfaces as a Sonner toast (bottom right)
via a global `QueryCache.onError` in `App.tsx` → `notifyGraphRefusal`
(`src/lib/graphErrorToast.ts`). Without it, an admin missing a directory role
or a consent clicks something and nothing visibly happens: the failure lands in
a hook's `error` slot the page may render subtly, or — on a background refetch
— nowhere at all.

- **Never move this into `executeGraphFetch`.** Dozens of reads catch their own
  failures and degrade on purpose (SharePoint `accessDenied` keeps its row,
  Exchange app RBAC reads a 400 as "no Exchange service principal", a
  multi-tenant app's application object legitimately 404s, an unreadable
  resource API falls back to raw GUIDs). Those never reject, so they stay
  silent — and that is exactly what makes a global handler safe instead of
  noisy. An error reaching the query boundary is one nobody chose to handle.
- **Only 401 and 403.** A 404 or 500 is a broken thing the page already renders.
  401/403 are about the ADMIN and are actionable, and they are the ones that
  otherwise look like "nothing happened".
- **Title branches on the CODE, not the status** — `isRoleRestrictionError`
  before the generic 403, same rule as everywhere else: "Directory role
  required" and "Permission denied" send the admin to opposite screens.
- **Deduplicated by `{status}:{code}`** through Sonner's toast `id`: one page
  load fires several queries, and one missing consent must not stack popups.
- **Advisory reads opt out** with `meta: { silentRefusal: true }` on the query
  (`useTapPolicy` — Entra enforces the real TAP range anyway — and the
  existence hint in `AdminAccountCreateForm`, which says the check failed and
  leaves the refusal to the create step's authoritative re-check; the start
  page's and the Admin accounts tab's sign-in methods read `useAdminSignInMethods`,
  whose row and notice name the refusal).
- **TanStack hooks are covered by `QueryCache`; the legacy hook
  `useAccessReviews` calls `notifyGraphRefusal` directly** in its read-path
  catch — it predates TanStack Query and had call sites that never rendered
  `error`, so a refused read looked like an empty page. Only the READ catch: its
  mutations rethrow for the page to toast, and a second call would double up. Other legacy hooks surface
  errors through their own UI and are deliberately left alone.
- **Backend (`/api/*`) failures are NOT covered.** They throw plain `Error`, not
  `GraphApiError`, so `useAutomations` stays silent on a 500. That is a separate gap, not this one.

In backend/automation pipelines, never swallow a Graph error into `console.warn` while the admin-facing UI shows a generic "no data" state. Bubble status + message into the run history with `result: "failed"` and a distinct label — otherwise diagnosis requires server logs the admin cannot see.

## Exchange Online Admin API

The Access Analyzer's Exchange plane calls `adminapi/beta/{tenant}/InvokeCommand` through the backend relay `/api/exo/invoke` (that endpoint sends no CORS headers, and the relay enforces the read-only cmdlet allowlist). Rules:

- **The delegated permission is `Exchange.Manage`, never `Exchange.ManageV2`.** They are not interchangeable: ManageV2 authorizes only the supported `adminapi/v2.0` endpoints, which expose **no** Exchange RBAC. A token holding only ManageV2 is valid (no 401) but unauthorized for this endpoint — Exchange answers **403 from the mailbox backend**. Each connected tenant has its own app registration, so the consent is per tenant.
- **Always send `X-ResponseFormat: json`.** The default serialization is CLIXML, whose bytes decode to NUL padding under UTF-8 — the body then looks empty while `content-length` says otherwise.
- **Diagnose 403s from the response headers**, not the body (Exchange frequently sends neither a body nor `x-ms-diagnostics`):

| Header | Reads as |
| --- | --- |
| `x-ms-diagnostics` | Exchange's own reason when present (`2000003` = scope/consent gap, `2000010` = RBAC gap) |
| `x-backendhttpstatus` + `x-proxy-routingcorrectness: 1` | Routing was correct and the **mailbox backend** refused — look at the token's scopes, not the anchor mailbox |
| `x-ms-appid` | Which app registration Exchange saw in the token — mismatches point at the wrong tenant session |

Cross-check against Exchange Online PowerShell (`Connect-ExchangeOnline` uses the same REST endpoint): if the cmdlet succeeds there but 403s here, the difference is the app registration, not the request shape or the admin's RBAC. This endpoint is undocumented and unsupported — see backlog P1/P2 before extending the Exchange plane.

**Directory-role inheritance is collapsed.** Global Administrator and Exchange Administrator auto-populate the built-in "Organization Management" role group, which `Get-ManagementRoleAssignment` expands into ~40 rows all labelled "via Organization Management" — noise that reads like hand-set permissions. `splitInheritedExchangeRoles` (`lib/access/exchangeInheritance.ts`) lifts those rows out into a summary banner **only when the Entra plane shows the user actually holds one of those two directory roles** (matched by role-template GUID), so `AccessResult.exchange` keeps explicit assignments only. The gate is what makes it safe: a non-admin genuinely added to Organization Management keeps their rows. Ceiling: a user who holds the directory role *and* is separately an explicit member can't be told apart without `Get-RoleGroupMember` and is collapsed too — see backlog P13.

## Exchange application RBAC (Access Analyzer, applications)

The **other** Exchange permission system, and the only section in the analyzer whose source depends on the principal kind. A user's management roles come from `Get-ManagementRoleAssignment` through the relay above; an application's come from Microsoft Graph beta:

```http
GET /beta/roleManagement/exchange/roleAssignments?$filter=principalId eq '/ServicePrincipals/{objectId}'
```

- **No relay, no allowlist change, no new token audience.** `EXCHANGE_APP_RBAC_SCOPES = ["RoleManagement.Read.Exchange"]` is a plain Graph scope — same shape as `DEFENDER_READ_SCOPES`. Do **not** confuse it with `EXCHANGE_ADMIN_SCOPES`, which is the `outlook.office365.com` audience for the user plane. The two coexist deliberately.
- **`Get-ManagementRoleAssignment` cannot answer this at all** — no `-App` parameter, and `-RoleAssigneeType` has no `ServicePrincipal` value. The community workaround is a client-side filter over every assignment in the tenant. Graph filters server-side; that is why this path does not touch the relay.
- **Principals are named by PATH, not by object id.** `principalId eq '{bareGuid}'` does not fail — it returns an empty 200, which the analyzer would render as "this application holds nothing in Exchange". Built in one place (`exchangePrincipalId`) and pinned by both a unit test and an integration tripwire for exactly that reason.
- **The provider USED TO REJECT an unfiltered LIST** (a filter on principalId / roleDefinitionId / appScopeId was mandatory). As of **2026-09-21 it answers 200** with a paged collection — verified live, 100 rows plus an `@odata.nextLink`; the integration tripwire caught the change and is now pinned in the new direction. Nothing here depends on the old behaviour: the resolver filters by principal because that is the question it asks, and a tenant sweep would be the wrong read either way. Do not build one on this — it is undocumented and just demonstrated that it can flip.
- **A 400 is usually not an error — it is the common case.** Before a role can be assigned to an application, an admin must create the Exchange-side service principal (`New-ServicePrincipal` in Exchange Online). Until that exists, Exchange cannot resolve the identity and answers **400** with *"A management role assignment policy, user, or security group couldn't be found with the identity \"{bare objectId}\""* — note it echoes the BARE id, having resolved the path prefix and then failed the lookup. `isUnknownExchangePrincipal()` matches that wording narrowly and the resolver returns `[]`: no Exchange service principal means no application RBAC can exist, so an empty section is the honest rendering, and the footnote already says an empty result can mean app RBAC was never set up. Treating it as a failure would put an amber warning box on nearly every application in the tenant. Any **other** 400 is a genuine shape problem and still surfaces; if Microsoft rewords the message we fail towards showing the error, and the integration test pins the wording so that goes red first.
- **Role → permissions is a static table**, from Microsoft's own documentation, holding only the two composite roles whose *name hides what they grant* (`Application Mail Full Access`, `Application Exchange Full Access` — the latter reaching calendars and contacts is exactly what an admin does not expect). Roles named after their single permission get no detail line, because it would repeat the role name back. An unknown role shows its name and **no** permissions — the same rule as an Unclassified tier: no guess. It is a `Map`, not an object literal: the key is a Graph-supplied string, and a bare index would resolve `"toString"` to a function.
- **A management scope's recipient filter shows EXCHANGE object ids, and they are not resolvable from Graph.** A scope narrowed to one mailbox is written as `RecipientFilter: "Guid -eq '<recipient-guid>'"`, and that GUID is Exchange's own recipient id — verified live 2026-08-24, where `GET /directoryObjects/{thatGuid}` answers `Request_ResourceNotFound`. An EXO mailbox carries three distinct GUIDs (`Guid`, `ExchangeGuid`, `ExternalDirectoryObjectId`) and only the last is the Entra object id, which is *not* the one `New-ManagementScope` filters are normally written against. Confirmed on the object itself: one `UserMailbox` returned three different values for `Guid`, `ExchangeGuid` and `ExternalDirectoryObjectId`, and it is `Guid` — the one Entra does not know — that the filter carries. **No Graph query translates between them**, so a `getByIds` lookup was built and reverted; do not re-attempt it from Graph. Resolution therefore goes through `Get-Recipient` on the relay, and this is the **one** place the application path touches it — for a label, not for a finding. Three properties of that call are deliberate: the token is acquired **silently only** (`invokeExoCmdlet(…, { interactive: false })`), so a tenant that has not consented `Exchange.Manage` degrades to showing the id instead of being interrupted by a sign-in dialog for a cosmetic lookup; `Get-Recipient` rather than `Get-Mailbox`, because a scope can target any recipient type; and `PrimarySmtpAddress` rather than `Name`, because Exchange frequently sets `Name` to a GUID of its own — the very problem being solved. An id that does not resolve is left exactly as it was.
- **Narrow `customAppScopes` to the scopes actually used before doing anything per-scope.** That collection is an unfiltered LIST — every scope in the TENANT — so a per-scope lookup over the raw result would resolve recipients for scopes that never appear in the output.
- **No new `AccessScopeLevel` values.** `/` → `exchangeOrganization`, `appScopeId` → `exchangeManagementScope` (named with its `RecipientFilter`, which is the actual scope an admin reads), `/AdministrativeUnits/{id}` → `administrativeUnit` reduced to the bare id so the shared `resolveAuNames` pass names it, `/Users/{id}` → `other`. Unrecognised strings pass through rather than being dropped.
- **Every row is direct and standing.** Exchange application RBAC has no PIM, and Microsoft states outright that *"Applications can't become member of a Role Group"* — so there is no indirect path to model, and `splitInheritedExchangeRoles` is a no-op on these rows by construction.
- **The two name-lookup reads degrade to GUIDs on their own** and are skipped entirely when there are no assignments. A row with an unreadable role name still tells the admin the principal holds something; a sunk section does not.
- **`Test-ServicePrincipalAuthorization` was evaluated and rejected.** Its only real addition is `InScope`, which needs `-Resource <mailbox>`; this page is per-principal, not per-mailbox. See backlog P18 — which also lists the three surfaces (`ApplicationAccessPolicy`, mailbox Full Access / Send As to an SP, and effective per-mailbox evaluation) that no API exposes, all named in the footnote.

Rules live in `src/lib/access/exchangeAppRbac.ts` (pure, unit-tested); the resolver is `lib/access/resolvers/exchangeAppRbac.ts`.

## SharePoint reach (Access Analyzer, applications)

Not a plane and not a query — an **interpretation** of app roles the analyzer has already read. Both of the SharePoint plane's sources are structurally closed to an application: a service principal cannot be a member of a Microsoft 365 group, and `Sites.Selected` grants have no reverse lookup at all (P15).

- **Zero new calls, zero new scopes.** `sharePointReachFromPermissions(result.appPermissions)` filters a fixed, most-consequential-first table of the seven SharePoint-relevant permissions and states in plain language what each reaches. For every tenant-wide role that is the **complete** answer — `Sites.ReadWrite.All` means every site, and a list would add nothing.
- **Matched on the permission NAME, never the resource id.** Two distinct `Sites.Selected` app roles exist (Microsoft Graph and Office 365 SharePoint Online, the one PnP/CSOM tooling grants); keying on the resource would under-report the second. A permission not on the table gets **no** invented claim.
- **Application permissions only.** A delegated `Sites.ReadWrite.All` never exceeds the signed-in user's own SharePoint rights, so "reaches every site" would be false for it.
- **Rides the Entra service filter** and renders only when there are rows, like the other sections derived from directory facts. The `Sites.Selected` paragraph lives here, not in the application-permissions footnote — it is about SharePoint, and duplicating it is how two copies drift.
- **UI only, deliberately.** The export already carries every permission the reach list is derived from; a sheet would restate it in a format nobody reads it in.

Rules live in `src/lib/access/sharePointReach.ts` (pure, unit-tested).

## Access Analyzer — principal kinds

The analyzer (`/access`, page `AccessAnalyzerPage.tsx`, hook `useAccessAnalysis.ts`) answers "what does this identity hold" for **three** principal kinds: `user`, `servicePrincipal` and `managedIdentity` (`PrincipalKind`). A managed identity IS a service principal in the directory — `principalPath()` routes both to `/servicePrincipals` — but it gets its own kind because the questions worth asking differ.

**`visibleSections(kind)` in `lib/access/principal.ts` is the single gate.** It is applied in three places that must never disagree: the hook (a hidden section is never queried), the page (sections, KPI cards and the service-filter options), and the export (XLSX sheets, PDF sections and PDF KPI lines). A section is left out **only where it is structurally impossible** for that kind — never merely because it is likely to be empty. Under-reporting access is the failure mode that matters here, so anything that *could* return rows stays in and shows its "empty ≠ no access" footnote instead. The exclusions and their reasons are documented on the function.

| Section | user | servicePrincipal | managedIdentity |
| --- | :--: | :--: | :--: |
| Entra roles · Azure RBAC · Billing · Ownership · Group memberships | ✓ | ✓ | ✓ |
| **Exchange** | ✓ (EXO relay) | ✓ (application RBAC) | ✓ (application RBAC) |
| SharePoint (plane) · Fabric · Defender | ✓ | — | — |
| Application permissions · Credentials · Sign-in activity | — | ✓ | ✓ |
| **SharePoint reach** (derived, not a plane) | — | ✓ | ✓ |
| Delegated permissions | — | ✓ | — |

**`exchange` is the one section shared across kinds but fed by two different permission systems**, so the heading, the empty message, the footnote and the error note all branch on the kind — in the page *and* in the PDF, which has no footnote to correct a wrong title with. Do not merge the two into one resolver: they answer the same question from different APIs with different failure modes and different fixes.

Two further kind-dependent rules:

- **PIM eligibility is gated on the SUBTYPE, not on "is a service principal"** (`canHoldEligibleRoles`). Ordinary SPs and managed identities cannot activate, so `roleEligibilityScheduleInstances` is skipped — but **agent identities** (`servicePrincipalType: "ServiceIdentity"`, 2026) *can* be made eligible, and a blanket skip would hide a whole class of standing-but-not-yet-active privilege.
- **`ownedDevices` is user-only.** A service principal cannot register a device, so that one read is skipped rather than left to 400; every other ownership read applies unchanged (SPs can own applications and groups, and owning an app is the same escalation path there as for a user).

**Comparison is same-kind only.** The page refuses a cross-kind pairing: a user-vs-application diff is 100% differences by construction, so every row would be flagged and none of it would be a finding (backlog P25).

## Application permissions and delegated grants (Access Analyzer)

The dimension with no user equivalent, and the most consequential thing the page shows — an application permission applies **with no signed-in user at all**.

- **Two sections, one row type** (`AppPermissionGrant`). They share a type because they are the same fact (a permission on a resource) but split on screen because the last column differs and because conflating them would bury the distinction that matters: an application permission is unbounded, a delegated one is capped by the signed-in user's own rights. Deliberately **not** an `AccessAssignment` — `via`/`state`/`scopeLevel` would all be constant, and it carries an axis that type has no slot for: the resource application.
- **`appRoleAssignment` cannot be filtered by `principalId`** (only id / principalDisplayName / resourceId) and there is **no tenant-wide collection**, so the read must go through the per-principal navigation. Pinned as a tripwire in the integration suite — if Microsoft ever adds the filter, that test goes red and this can be simplified.
- **Group membership does NOT grant application permissions.** Microsoft does not add app roles to a token when they would arrive through a group, so every row is a direct grant. Do not walk groups for this dimension, and keep the footnote saying so — otherwise the Group memberships section reads as a contributor.
- **`appRoleId` is only unique within its resource.** Names come from `buildAppRoleLookup` (reused from the Enterprise Apps page). An unresolvable id keeps its row with the raw GUID: a dropped row reads as "never granted". The all-zero GUID means "assigned without a specific role" and carries no tier.
- **`oauth2PermissionGrant.clientId` is the SP OBJECT id, not the appId**, and filtering on it is Microsoft's documented way to minimise replication delay. **`scope` is one space-separated STRING**, not a list — splitting it wrong is the classic bug here. Graph emits a separate grant object per (client, resource, user), so per-user consents are collapsed into one row per permission carrying a distinct-user **count**; one client can hold hundreds, and a list of bare object ids answers nothing (UX rule 1).
- **Tier on application rows only.** The same permission name carries different risk delegated than as an application permission; one badge for both would flatten that. `Highest Tier` (page and PDF) includes application-permission tiers — without it an SP holding `RoleManagement.ReadWrite.Directory` would read "—". Azure rows carry an Azure level badge (`azureRoleLevel` by role definition id; Key Vault access policies are not roles and show "—"), which `Highest Tier` ignores: it stays on the T0–T2 scale.
- **Defender and `Sites.Selected` are explained HERE**, not in absent sections: Defender URBAC does not accept SPs as assignees (an app reaches Defender through app roles on WindowsDefenderATP), and a `Sites.Selected` grant cannot be expanded into a site list without `Sites.FullControl.All` (backlog P15).

Rules live in `src/lib/access/appPermissions.ts` (pure, unit-tested); resolver `lib/access/resolvers/appPermissions.ts`; columns `components/access/AppPermissionColumns.tsx`.

## Managing API permissions (App Registrations + Enterprise Apps)

The write counterpart to the read-only sections above, reached from the row
actions of both list pages via one shared `ApiPermissionsSheet`. It is the only
place in IDemFlow that shows both halves of the picture — what an app
**declares** (`requiredResourceAccess`) and what has been **consented to**
(`appRoleAssignments` + `oauth2PermissionGrants`) — merged into one row type
with a three-way status (`configured` / `granted` / `granted-undeclared`).

- **Two read-modify-write hazards, both silent data loss. Every write re-reads
  live state in the same handler, never the React Query cache** (the two list
  hooks are `staleTime: Infinity` and can be hours old). `PATCH /applications/{id}`
  **replaces the whole `requiredResourceAccess` collection**, so a body built
  from anything but live state deletes permissions nobody asked to remove; and
  `oauth2PermissionGrant.scope` is **one space-separated string**, so a stale
  rewrite revokes scopes another admin consented to. Same rule, same reason as
  `applyResource` in `useBaselineApply.ts`. **That live re-read must page** —
  Graph emits one grant object per (client, resource, user), so a widely
  user-consented app pushes the single `AllPrincipals` grant off page one, and
  a one-page read then reports none: the merge becomes a second tenant-wide
  grant and the revoke a no-op that claims success. Pinned in
  `tests/api-permission-writes.test.ts`.
- **Scope removal must match WHOLE tokens.** A substring replace turns
  `"Mail.ReadWrite Mail.Read"` minus `Mail.Read` into `"Write"` — a corrupted
  grant that still looks plausible. An empty result means **DELETE the grant
  object**, never PATCH it to an empty scope.
- **Entra permits exactly one `AllPrincipals` grant per (client, resource)**, so
  granting delegated consent is a create-**or**-patch branch, not a create. Never
  merge a `Principal` (per-user) grant into it: different record, different
  revocation semantics.
- **Per-user consents are read and counted, deliberately unlike the Enterprise
  Apps list** (which filters to `consentType eq 'AllPrincipals'`). Revoking
  tenant-wide consent while N users hold their own leaves the access in place;
  an admin who cannot see that believes the revoke was complete. The count sits
  on the row and in the revoke dialog.
- **The 403 here needs its own mapper (`mapConsentError`).** `mapGraphError`
  answers `Authorization_RequestDenied` with *"check that the required API
  permissions are granted with admin consent"* — circular advice when granting
  consent is the action that just failed — and `isRoleRestrictionError` does
  **not** fire, because it keys on `Authentication_RequestFromUnsupportedUserRole`,
  which this endpoint does not return. The real cause is almost always the
  signed-in admin's directory role.
- **Tier badges on application permissions only.** The same name carries
  different risk delegated than as an application permission, so one badge for
  both would flatten exactly the distinction the sheet exists to show. Computed
  once in the merge so no render site can disagree. The tier comes from
  `applicationPermissionTier` (via `tierForPermission`; Unclassified, never none) —
  no hand-kept table. The list pages' Tier column counts GRANTED application
  permissions only (`appTier`); App Registrations joins them by appId from
  Enterprise Apps' cached full application read, never a read of its own.
- **The picker only offers ids read from the resource service principal.**
  Permissions are keyed by GUID, so a typed name cannot become a valid grant —
  free text would only produce a 400 the admin cannot act on. Arbitrary resource
  APIs are supported (search, or paste a client id), not just Microsoft Graph.
- **Never bulk across objects.** One app or one service principal per sheet, no
  path from a multi-row selection. Several permissions of one API may be
  confirmed together — each is still listed individually in the confirmation.
- **A service principal CAN hold delegated permissions — only a managed
  identity cannot.** A gallery or multi-tenant app has no app registration in
  this tenant (its application object lives in the publisher's) and still holds
  delegated Graph permissions through admin consent; that is the ordinary case
  for third-party SaaS, not an edge case. So the gate is
  `servicePrincipalType === "ManagedIdentity"`, **never** "has no app
  registration" — the latter would wrongly lock every multi-tenant app out of
  the delegated tab. A managed identity is excluded for a different reason
  entirely: it has no user sign-in flow and only ever receives app-only tokens
  via IMDS, so a delegated grant on one could never be exercised (probably
  inert rather than rejected — unverified).
- **Managed identities are first-class here.** The Enterprise Apps list reads
  `servicePrincipalType eq 'ManagedIdentity'` as its own query beside the
  application reads (selected by app type, third-party by default: ADR 0006,
  `lib/apps/appType.ts`). Application permissions are
  assigned to a managed identity through the same `appRoleAssignments`
  collection, and this is the **only** UI for it: the Entra portal offers none.
  Two consequences to preserve: owners are **not read** for managed identities
  (only the `Application` list carries `$expand=owners` — Azure owns their
  lifecycle, they cannot hold owners, so the read can only ever return empty),
  and a **Type column** names the kind, so the columns that are structurally
  empty for them — owners, credentials, publisher — read as "does not apply"
  rather than "none configured". Their `appRoleAssignments` come from the same
  id-only `$expand` sweep as the applications' (one per list, since that
  collection has no tenant-wide form and cannot be filtered by `principalId`),
  re-read in full for any service principal at the expand cap.

New scopes: `APP_ROLE_ASSIGNMENT_WRITE_SCOPES` and `DELEGATED_GRANT_WRITE_SCOPES`,
kept separate so the service-principal path never asks for a consent scope it
never uses. `AppRoleAssignment.ReadWrite.All` is **T0** by this repo's own table
(it can grant itself any app role) — it widens an existing T0 surface, since
`Application.ReadWrite.All` was already held.

Rules live in `src/lib/apps/apiPermissions.ts` (pure, unit-tested); the write
engine is `applyPermissionOperations` in `hooks/useApiPermissionActions.ts`
(state-free core + thin React wrapper); the read is `hooks/useAppApiPermissions.ts`.

## Credentials and sign-in activity (Access Analyzer)

- **Credentials are read from BOTH objects** — the service principal *and* its application — because a secret added directly to the service principal is a common blind spot and authenticates just the same. Unioned and deduped on key id (Graph mirrors some onto the SP). The projection is `buildCredentials` in `lib/apps/credentials.ts`, **shared with the App Registrations page** so the two views cannot classify expiry differently.
- **The application read is best-effort BY DESIGN.** A multi-tenant app's SP lives in this tenant while its application object lives in the publisher's, so `/applications(appId=…)` legitimately 404s. That is tracked as `applicationUnreadable` and stated in the footnote — otherwise an empty list reads as "cannot authenticate" when it only means "cannot be seen from here".
- **Managed identities show federated credentials ONLY.** Azure issues and rotates their certificates internally (90-day lifetime, renewed at 45) and nobody can read, add or remove them; listing one with an expiry column would invent a governance signal that does not exist. The section is retitled and its footnote replaced rather than silently showing less.
- **`federatedSubjectLabel`** names what a federated credential lets in: `sc://` is an Azure DevOps service connection, `repo:` a GitHub Actions workflow. Anything else returns null so the raw subject shows — a wrong guess is worse than no label, since the subject is what an admin pastes into the issuer's own console.
- **Sign-in activity uses a FILTERED single-app read** (`fetchSignInActivityForApp`), not the tenant-wide `fetchAppSignInActivity` sweep. That sweep exists to improve coverage across hundreds of apps on a list page; the reports endpoint carries **the tightest throttling limit in Graph (5 requests / 10 s per tenant)**, so sweeping it to answer one question is the wrong trade.
- **"App-only auth" is rebooked as "Delegated" only on proof** (spec app-usage-rebooking): the report books non-interactive user sign-ins as app-only client. `holdsNoCredential` (`lib/apps/credentials.ts`) admits only `servicePrincipalType === "Application"` with a readable application and no credential on either object; `rebookAppOnlyAsDelegated` merges at display time, after `markSharedSignInWindows`, never into cached data. The list tooltips read the candidate's credentials on open (`readCredentialCheck`, silent token, never throws); unknown keeps Microsoft's label.
- **A failure here is a DIAGNOSTIC, not a section error** (reuses `ApiDiagnosticsPanel` + `isRoleRestrictionError`). On this endpoint a 403 usually means the signed-in account lacks a directory role (Reports Reader / Security Reader / Global Reader), not a missing consent — and the failure mode that matters is a blank cell being read as "unused" when it only means "not shown". Never present blank as disuse.

## Key Vault access policies (Access Analyzer, Azure plane)

Key Vault has **two** permission models. Modern vaults use Azure RBAC, which the Azure plane already sees; older ones use per-vault **access policies** stored on the vault resource — invisible to `Microsoft.Authorization`, so a principal can hold full secret access while the Azure RBAC rows are empty.

- **`enableRbacAuthorization: true` means any `accessPolicies` entries are STALE and grant nothing.** The ARG query *projects* the flag rather than filtering on it, so the drop happens in the pure, unit-tested builder. Reporting an inert policy is phantom access — the worst false positive for a tool an admin acts on. `false`, `null` and absent all mean the policies are **live** (null is what vaults created with older api-versions project, so treating it as "unknown" would under-report).
- **Rows join the `azure` plane** rather than getting a section: they are Azure resource grants with a real scope, and access policies match any object id **including groups**, so `via` is genuinely populated. `AccessAssignment` fits them — hence no new type, no new `ServiceFilter` value, and no export or comparison work.
- Its own try/catch inside the Azure step, so a Key Vault failure cannot blank RBAC rows that already succeeded. **Applies to users too** — a user with a Key Vault access policy was invisible before.

Rules live in `src/lib/access/keyVaultAccess.ts` (pure, unit-tested); the resolver is `resolveKeyVaultAccess` in `lib/access/resolvers/azure.ts`.

## Resolver layout (Access Analyzer)

`useAccessAnalysis.ts` owns only the ordering, the React state and the non-fatal error contract. Every plane's I/O lives in **`src/lib/access/resolvers/*`**, one module per plane, each exporting `resolveXAccess` plus its own `mapXError`. Those modules are **impure** (they take a `GraphFetchFn` or an `ActiveTenantSession`); the pure rules stay one level up in `src/lib/access/*.ts`, which is what keeps them unit-testable. Each resolver header says which it is.

Errors are one `AccessSectionErrors` map keyed by `AccessSection`, not a state slot per plane. Notes are collected into a local object as the planes resolve and flushed once beside `setResult`, so a note and the rows it annotates land in the same render. `entra` never appears in that map — it is the only fatal plane and reports through the hook's `error`.

**Do not add a step-list data structure or a collector registry.** The dependency order between steps is deliberately expressed as straight-line `await` calls so it is readable in the code rather than encoded in metadata. Three real dependencies exist: the transitive group set feeds Entra/Azure/Defender/Billing attribution; the Exchange split needs the resolved Entra plane; SharePoint needs both the Entra plane and the owned groups.

## SharePoint (Access Analyzer)

**SharePoint has no per-user reverse index.** There is no "which sites can this user open?" endpoint, and `/sites/{id}/permissions` returns only permissions granted to *applications*. Everything the SharePoint plane does follows from that:

- It reports exactly two reverse-indexed sources: the tenant-wide **SharePoint / Global Administrator** roles (derived from the already-resolved Entra plane, zero extra calls) and the sites behind **Microsoft 365 groups** the user belongs to or owns. Microsoft maps group owners onto Site Owners (Full Control) and members onto Site Members (Edit).
- **Membership and ownership are separate sets.** An owner is not implicitly a member, so `transitiveMemberOf` alone misses every site the user owns but never joined. Both sets are read anyway (steps 1 and 6 of `analyze()`); do not add a third read.
- Only `groupTypes` containing `Unified` has a connected site. `GET /groups/{id}/sites/root` is one call per group — chunked 20 at a time, best-effort per group.
- **The membership is the evidence; the site read is only enrichment.** Delegated `Sites.Read.All` is granted *"on behalf of the signed-in user"*, so it is intersected with the **admin's own** access, and a private group site's ACL holds only that group's members. Global Administrator does not lift this — Microsoft documents that Global and SharePoint Administrators have *no* automatic access to every site; they can only *grant* themselves some, which is a write. So `GET /groups/{id}/sites/root` answers **403 accessDenied whenever the signed-in admin is not a member of the analyzed user's private group**, which is the ordinary case when analyzing somebody else. A public group's site answered 200 to an admin who was neither member nor owner (seen live 2026-12-05). Branch on the error **code**: `accessDenied` → keep the row, degrade its name/link to the group's; any other 403 → real permission problem, fail the plane. Never drop the row — under-reporting access is the failure mode that matters here.
- **Never call `GET /users/{id}/drive` from a read-only path.** It *provisions* a OneDrive for a licensed user who has none. See backlog P5.
- Completing the picture would require enumerating every site (`sites/getAllSites` is **application-permission only**) and, for unreadable sites, making the caller a site collection admin — a write. `M365Permissions` does this; it is not a model this tool can copy. See backlog P4.
- The SharePoint **admin** APIs are out of reach by design: Microsoft documents `AllSites.FullControl` as the only delegated permission for them, which would mean write access to every site and every OneDrive.

The rules live in `src/lib/access/sharePointAccess.ts` (pure, unit-tested); the resolver is `resolveSharePointAccess` in `useAccessAnalysis.ts`. An empty section means "nothing found along those two paths", never "no SharePoint access" — the UI footnote must keep saying so.

## Fabric / Power BI (Access Analyzer)

**Fabric HAS a per-user reverse index** — the opposite of SharePoint. One call answers the whole question:

```http
GET https://api.powerbi.com/v1.0/myorg/admin/users/{userId}/artifactAccess
```

- **No backend relay.** `api.powerbi.com` returns `Access-Control-Allow-Origin` on preflight *and* on real GETs, so the browser calls it directly like Graph and ARM. The `/api/exo/invoke` pattern exists **only** because the Exchange host sends no CORS headers — do not copy it here "for consistency"; a relay would add an SSRF surface and buy nothing.
- **Fourth token audience:** Power BI Service, scope `https://analysis.windows.net/powerbi/api/Tenant.Read.All`. Interaction uses `acquireTokenPopup`, never redirect — same reasoning as ARM and Exchange.
- **Three independent gates, and they fail with overlapping statuses — always branch on the error CODE.** The caller needs (1) the consented API permission, (2) a **Power BI licence**, and (3) the **Fabric Administrator** role. Missing any one of them fails the call:
  - `401` + `UserNotLicensed` → the **signed-in account holds no Power BI licence**. Nothing to do with consent. Dedicated admin accounts (e.g. `*_admin`) are typically unlicensed, so this is the usual first failure even where regular users hold Power BI licences (E5 includes Power BI Pro). The free tier — *Fabric (Free)*, assignable via Graph `assignLicense` or the M365 admin centre — is enough to read assignments; no paid licence required.
  - `401`, other code → the Power BI Service permission was never consented.
  - `403` → the account is not a Fabric Administrator. Microsoft documents no read-only equivalent for these admin APIs, so Reader-style rights never suffice; the common cause is a PIM-eligible role that was not activated.
  - `429` → the 200-requests/hour tenant cap (`Retry-After` is on the response).
- **Auth failures carry NO body — read `x-powerbi-error-info`.** Power BI answers 401/403 with `content-length: 0` and puts the reason (e.g. `InvalidToken`) in that header, which it lists in `Access-Control-Expose-Headers` alongside `RequestId` so a browser may read both. Parsing only the body leaves every auth failure indistinguishable, which is how a rejected token once read as a missing consent. Same lesson as the Exchange relay above.
- **Acquire the token per request, never once per paging run.** A dozen requests against a regional backend outlive a token that was close to expiry, and the failure then looks like a broken feature because the early pages already returned. Pass a provider and let MSAL refresh silently — the pattern `createNodeGraphFetch` uses in the integration harness.
- **The licence gate is escapable only by dropping delegated auth.** `Users GetUserArtifactAccessAsAdmin` is on Microsoft's list of read-only admin APIs supporting **service principal** authentication, and service principals hold no licences. That would mean app-only tokens, a tenant setting ("Service principals can access read-only admin APIs") scoped to a security group, and an app registration carrying **no admin-consent-required Application permissions for Power BI** — i.e. a second app registration. It also breaks the analyzer's "you see only what you may see" property, since app-only reads ignore the signed-in admin entirely. Not done; see backlog P6.
- **Paging is `continuationUri`, not `@odata.nextLink`** — `fetchAllPages` does not apply. The hand-rolled loop in `lib/fabric/adminApi.ts` mirrors what `runResourceGraphQuery` does for ARM's `$skipToken`.
- **Reported:** workspaces (incl. the v1 `Group` type and `PersonalGroup`), capacities, apps, and **semantic models** (`artifactType: "Dataset"` — the API kept the old name). Models are in because that is where the data sits: `Explore` lets a user build their own content on a model, `Reshare` lets them pass the access on. `accessRight: "None"` is dropped — a known principal holding nothing.
- **Reports are excluded on evidence, not taste.** Sharing a report grants read on its underlying semantic model, so both come back under the same display name with the same rights; listing both doubles every row without adding a fact (verified live: the same names appeared once as `Report` and once as `Dataset`). Lakehouses, Notebooks and Warehouses need `api.fabric.microsoft.com/v1/admin/users/{id}/access`, which is **Preview** — not covered.
- **Rows are grouped by kind before being sorted by name.** A data-heavy user has models in the hundreds; alphabetical order alone would bury the handful of workspace and capacity rows that describe their standing in the platform.
- **Personal workspaces are reported, not filtered.** They look like a constant (everyone owns one) but the API also returns personal workspaces belonging to *other people*, which is exactly the access this tool exists to surface. They carry their own role prefix and no link — personal workspaces are addressed as `/groups/me`, never by id.
- **The response key is `ArtifactAccessEntities` (PascalCase), not the documented `artifactAccessEntities`** — while `continuationUri` beside it is camelCase. Reading only the documented spelling returns undefined on a 200 OK, i.e. an empty section that looks like a legitimate "no access" result. `pick()` in `adminApi.ts` accepts both.
- **Paging is by artifact type and yields EMPTY pages mid-run.** An empty page is not the end; only a missing `continuationUri` is.
- **NEVER follow `continuationUri` verbatim — swap its origin back to `api.powerbi.com`.** That host is a gateway: it authenticates the delegated token and forwards to the tenant's home cluster, announcing it on the reply (`Request-Redirected: true`, `Home-Cluster-Uri: https://wabi-<region>-…analysis.windows.net/`). The continuation URL it returns names that **cluster**, which does not accept the delegated token — following it answers **401 with an empty body and no `x-powerbi-error-info`**, while the identical token still works on the gateway. Microsoft's documented call is `api.powerbi.com/…/artifactAccess?continuationToken=…`; their sample only looks equivalent because the sample tenant is not cluster-redirected. Swap the origin rather than re-appending the token: continuation tokens arrive already percent-encoded (`LCwsMiwxMDAwMDAsMA%3D%3D`), so re-encoding double-escapes the padding.
- **The cluster's 401 is diagnostically silent.** It exposes only `RequestId`, not `X-PowerBI-Error-Info` — unlike the gateway, which exposes both and answers `403 InvalidToken` for a bad token and `403` (no header) for no token at all. So on this endpoint: 403 = credential problem, 401 = the identity is known but not entitled *here*.
- **Capacity admins and workspace admins are separate permission worlds**, both returned by the same call. A user can hold either without the other; the scope badge is what distinguishes them.
- **`via` is always `direct`** — the API reports *what* a user can reach, never *through which principal*. Whether group-granted access is included at all is unverified; see backlog P6 before changing the footnote.

Rules live in `src/lib/access/fabricAccess.ts` (pure, unit-tested); the client is `src/lib/fabric/adminApi.ts`; the resolver is `resolveFabricAccess` in `useAccessAnalysis.ts`. Dataverse, Canvas apps, Flows, Power Pages and Copilot Studio are deliberately out of scope — backlog P7.

## Defender (Access Analyzer)

The Defender plane reports **Microsoft Defender XDR Unified RBAC** role assignments — the portal-managed roles (`security.microsoft.com`) that Entra does not carry. Its job is deliberately narrow: the privileged Entra Security roles (Security Administrator, Security Operator/Reader, Global Reader/Admin) that ALSO grant Defender access already appear in the Entra plane, so this plane exists only for what Entra can't see. Key points:

- **Plain Graph scope, but a BETA endpoint.** `RoleManagement.Read.Defender` (no separate token audience, unlike Exchange/Fabric/Azure), against `${GRAPH_BETA}/roleManagement/defender/roleAssignments` + `/roleDefinitions`. Beta = unsupported in production — the third such dependency after Exchange and Fabric. Uses the hardcoded global-cloud `GRAPH_BETA` constant, so the beta host is not sovereign-cloud aware (accepted, matches the existing beta calls).
- **Group attribution reuses step 1.** `roleAssignments` returns `principalIds[]` (the *directly* assigned users/groups). A role held via a group is resolved client-side by intersecting those ids with the user's transitive group set — the `groupNameById` map the Entra plane already builds at step 1, so no extra call. Direct → `Direct`; group → `via {group}`.
- **No tier.** Defender role ids are not Entra role-template ids, so the tier catalog can't classify them — `tier: null`, like Fabric. State is always `active-permanent` (Defender RBAC has no PIM). Scope decoding is coarse: `/` → tenant, else `other` with a readable label (only `Mdi` is a confirmed workload code).
- **"Empty ≠ no Defender access" — the footnote must keep saying it.** A tenant that hasn't ACTIVATED Unified RBAC returns an empty 200 (not an error); legacy per-workload RBAC (MDE device groups, MDI/MDCA scoped roles) and Purview-governed DLP/Insider Risk are not read. A `403` (mapped by `mapDefenderError`) means missing consent or, more likely, no Security-tier directory role — Microsoft documents no read-only-without-a-role path.

Rules live in `src/lib/access/defenderAccess.ts` (pure, unit-tested); the resolver is step 10 in `useAccessAnalysis.ts`. The full ceiling and Microsoft sources are backlog P11.

## Billing (Access Analyzer)

The Billing plane reports **Azure Billing RBAC** — the billing account scope that sits *beside* the management-group tree, governed by the separate `Microsoft.Billing/billingRoleAssignments` system, which the Azure plane's `Microsoft.Authorization` query can never see. Key points:

- **No new scope.** Billing rides the **already-consented ARM token** (`AZURE_ARM_SCOPES`), via the exported `executeArmFetch` + a new `nextLink` pager `armGetAllPages` in `lib/graph/arm.ts`. Authorization is the caller's own billing RBAC — same "you see only what you may read" model as the Azure plane.
- **Detect agreement type, then query beneath it.** The client (`lib/billing/billingApi.ts`) lists billing accounts (`api-version=2024-04-01`), reads each `agreementType`, and branches: **MCA** → billing profiles → invoice sections; **MPA/CSP** → billing profiles + customers; **EA** → departments + enrollment accounts; **MOSP** → skipped (no billing-RBAC API). Role assignments hang off every scope at `{scopeId}/billingRoleAssignments`. **Per-scope best-effort**: a sub-scope that can't be read (or an agreement type that doesn't support listing there) is swallowed, never sinking the plane.
- **Group attribution + scope naming for free.** `principalIds = user + transitive groups` (`groupNameById`), so group-assigned billing roles render `via {group}`. The assignment carries **inline scope display names** (`billingAccountDisplayName`, `billingProfileDisplayName`, `invoiceSectionDisplayName`, `customerDisplayName`), so no extra name lookup — only the role name needs resolving (deduped `GET` of the matched `roleDefinitionId`s, GUID fallback).
- **No PIM, no tier** (state permanent, tier null). Six billing `AccessScopeLevel` values carry the scope badge (billing account / profile / invoice section / department / enrollment account / customer).
- **"Empty ≠ no billing access"** — only scopes the admin can read appear; MOSP and cross-tenant MPA reseller/customer scopes are out of scope. A 403 (mapped by `mapBillingError`) means no billing read role.

Rules live in `src/lib/access/billingAccess.ts` (pure, unit-tested); the client is `src/lib/billing/billingApi.ts`; the resolver is step 11 in `useAccessAnalysis.ts`. The full ceiling and Microsoft sources are backlog P12.

## Group memberships (Access Analyzer)

A standalone section — not a role plane, not in the `ServiceFilter` — listing the **direct** groups a user is in (`/users/{id}/memberOf/microsoft.graph.group`). It is the superset behind the "via group" role rows: the role planes surface a group only where a plane queries its effect, so this exists to show the groups whose access nothing above enumerates. Key points:

- **Direct only.** Step 1's `transitiveMemberOf` read stays separate — it feeds role attribution and must remain transitive. Nested (group-in-group) membership would only add noise here, so the section uses its own `memberOf` read.
- **No tier badge, by decision.** Group names are not consistent enough across Security and Microsoft 365 groups to parse a tier reliably; a tier column here would mislead more than inform. Badges are category (Security / Microsoft 365 / Distribution, the same three-way `ownedObjects.ts` uses) plus orthogonal flags: role-assignable, dynamic (`DynamicMembership` — cannot be removed by hand), on-prem synced (not manageable in the cloud portal).
- **Membership ≠ enumerated effect.** The footnote must keep saying it: where a group actually grants access (SSO/app assignment, group-based licensing, Conditional Access, on-premises, access packages, third-party SaaS) is not resolved — the membership itself is the signal. An empty section is not "no group access".
- **No new scope.** `Directory.Read.All` (already in `DIRECTORY_ROLE_READ_SCOPES`) covers `memberOf`.

Rules live in `src/lib/access/groupMemberships.ts` (pure, unit-tested); the resolver is step 9 in `useAccessAnalysis.ts`. Transitive membership and per-group effect attribution are the deferred upgrade path — backlog P9.

## Principal comparison (Access Analyzer)

A second, optional user picker turns the analyzer into a **two-user diff**. It is a pure client-side merge of two single-user results — `useAccessAnalysis()` is called **twice** on the page and `compareAccess.ts` merges A's and B's rows into one diff table per section. **No new Graph call, no new scope**; the read-only property holds for free. Key points:

- **Merges on the shared `grantKey`** (`roleId|scopeId|via`, exported from `dedupe.ts`) — the same identity the single-user view already dedupes on, so the diff agrees with what that view collapses. Group memberships merge on the group id.
- **Row status:** `only-a` / `only-b` (one side holds it), `both` (identical), `changed` (same grant, different state — e.g. permanent vs PIM-eligible). Tinted via `DataTable`'s `getRowClassName` (rose / emerald / amber / none). The "Differences only" toggle filters out `both`.
- **Covers the five role planes + group memberships.** Ownership is deliberately not compared (backlog P10). The `ServiceFilter` still gates which planes show — reused as-is; the single-user KPI strip is replaced by a per-section diff count.
- **Identity is path-aware:** "Global Admin direct" vs "Global Admin via group" reads as a difference, by design; a future "effective access" mode could merge path-agnostically (backlog P10).

Cell rendering is shared with the single-user tables through the exported `render*` helpers in `AccessColumns.tsx` / `GroupMembershipColumns.tsx`, so the two views cannot drift. Merge rules live in `src/lib/access/compareAccess.ts` (pure, unit-tested); the view is `AccessComparison.tsx`.

## Export (Access Analyzer)

The single-user result can be exported from an **"Export ▾"** menu in the page header (`AccessExportMenu.tsx`, gated to `hasRun && !busy && !isCompare`). Both formats cover the **full web-UI output** and read the already-resolved in-memory result — **no Graph/ARM/EXO call, so the read-only property holds for free** — and ignore the on-screen filters (a report is the complete set, not the current view).

- **Excel (.xlsx)** — three sheets (`Role assignments` = the seven planes with a Service column · `Group memberships` · `Owned objects`), each with its own columns, via **write-excel-file** (MIT), dynamically imported (browser entry) in `accessXlsx.ts`. CSV was dropped in favour of the multi-sheet workbook (a flat CSV can't hold the three differently-shaped sections cleanly).
- **PDF** — the same full output as a report (header block + KPI summary + seven plane tables + group memberships + owned objects), built with **jsPDF + jspdf-autotable** (both MIT), also dynamically imported in `accessPdf.ts`.
- **All three doc libs are dynamically imported** so they stay in their own lazy chunks, never the initial bundle.
- **Every sheet/table carries a `Link` column** (direct resource link): role rows use the URL the analyzer already resolved (`scopeUrl` for SharePoint/Fabric) or a built Azure portal deep-link for resource-hierarchy scopes; group + owned rows use the Entra portal builders in `lib/urls.ts` (`resourceLink` / `groupMembershipLink` / `ownedObjectLink` in `accessExport.ts`). Rows with no distinct resource (tenant-wide Entra roles, Exchange org, Defender, Billing, management groups) get an empty link. In the PDF the cell is a real clickable hyperlink (`doc.link`); in Excel it is the plain URL (write-excel-file has no hyperlink API).
- **One source of truth for cell text:** `accessLabels.ts` (`SCOPE_LABEL` / `STATE_LABEL` / `PLANE_LABEL`) and the pure projections in `accessExport.ts` (formatters, link builders, `roleAssignmentTable` / `groupMembershipTable` / `ownedObjectTable`, `AccessReportMeta`, and the tier texts `assignmentTierText` / `highestTierText`) are shared by the table, the Excel sheets and the PDF — so they cannot drift. `AccessColumns.tsx` imports the same maps.
- **Azure levels in both formats**, as `azureLevelText` writes them on the page ("Azure Level 0 · controls access", Unclassified).
- **Single-user only** (compare mode shows no export menu — backlog P14).

## Permission Check (reverse lookup)

`/permission-check` answers the analyzer's question backwards: who holds a chosen Entra role or API permission, and by which path. Read-only, one API (or a set of roles) per run, active tenant only. Why it is its own page rather than a filter on Enterprise Apps or Tiering → Role Assignments is in the page's module header — do not fold it into either.

- **No sweep, reverse indexes only.** `/servicePrincipals/{resource}/appRoleAssignedTo` and `/oauth2PermissionGrants?$filter=resourceId eq …` for API permissions, `roleAssignments` / `roleEligibilityScheduleInstances` filtered by `roleDefinitionId` for roles. Neither API read filters by permission (`appRoleId` is not filterable, `scope` is one string), so the selection is applied client-side and **every delegated grant of the API is read** — hence the counter.
- **Holders are paths, not just assignees.** Group members, PIM for Groups eligible members and owners, and the owners of the holding group, service principal or application (one level, no recursion) each produce a row with their path. A service principal in a role-assignable group holds the role; a service principal in a group never receives the group's app roles — so role groups expand to users and service principals, app-role groups to users only.
- **A delegated grant is held by the CLIENT**, on behalf of all users (admin consent, never expanded) or one user (user consent) — never by the user.
- **Group members and owners come from beta** (v1.0 omits service principals); the host is per cloud (`CLOUDS[cloud].graphBetaUrl`), and beta reads cannot go through `graphBatch`, so they fan out through `runPool`. Service principal and application owners are v1.0 and batched; an application-owners 404 means "no app registration in this tenant", not a failure.
- **Unreadable is named, never "none".** A failed members/owners/PIM for Groups read lands in `unreadable` and an amber note; PIM follows the analyzer's `PimReadStatus` (no licence = muted fact, unreadable = amber gap).
- **No new scope.** `PERMISSION_CHECK_READ_SCOPES` is a union of scopes other pages already hold; PIM reads use `PIM_READ_SCOPES` / `PIM_GROUP_READ_SCOPES`.

Rules live in `src/lib/access/permissionCheck.ts` (pure, unit-tested); the resolver is `lib/access/resolvers/permissionCheck.ts`; open platform questions are backlog P31, the deferred Azure RBAC category P30.

**Permission Watch** (`/permission-watch`) runs the same resolver on a schedule in the backend: every watch is an instance of the `permission-watch` automation template, and the page is a filtered view of the automations. Detection is a snapshot diff over the Permission Check row keys; the audit log only adds who granted a right (`docs/adr/0001-permission-watch-detection.md`). Because the resolver runs headless, **nothing under `lib/access/` that the resolver imports may import React, MSAL or a hook** — the backend build refuses the bundle. Rights are picked in the home tenant only (the backend reads nowhere else). Its mail is built per event in `automation-engine.cjs`: the stored `permission-watch` template supplies only the frame (greeting, category, footer) and its subject field and document link are unused; every button and link back into IDemFlow comes from the `idemflowUrl` setting (Settings → Notifications → Content) and is left out while it is empty. Rules: `lib/access/permissionWatch.ts`; reads: `lib/access/resolvers/permissionWatch.ts`; open platform questions: backlog P32, the global-cloud limit P33.

## Backend Conventions (server.cjs, automation-engine.cjs, *-templates.cjs, notification-layout.cjs)

The Express backend lives directly in this directory as untyped CommonJS. Rules:

- **Syntax check after every `.cjs` edit:** `node --check <file>` (a PostToolUse hook automates this). There is no compiler to catch typos.
- **Persistence:** all admin-mutable state is JSON files in `DATA_DIR` (default `__dirname`; container volumes override it). Every store reads via `readJsonOr()` and writes via `writeJsonAtomic()` from `store.cjs` (atomic tmp+rename) — never plain `writeFileSync` for state files. Only a file that does not exist reads as defaults; one that exists but cannot be read or parsed throws (`unreadableStore`, answered 500 with its sentence by `answerStoreError`), because a save would write the defaults over it. The one binary store is the customer logo (`customer-logo`, PNG or JPEG, no extension, ADR 0030), written atomically (tmp + rename) by `customer-logo.cjs`.
- **Instance migration/backup = exactly these files** (copy with the backend stopped; missing file = defaults): `notification-config.json` (all Settings incl. branding, the logo's alt text, governance switches; may hold the backend client secret, the GitHub App private key and the Anthropic and Foundry API keys in plaintext), `notification-templates.json`, `automations.json`, `tenants.json`, `posture-overrides.json` (baseline overrides + active-posture selection), `ca-governance.json` (per-tenant Conditional Access desired state: approved policy snapshots, declared break-glass accounts, naming-schema overrides), `pim-activation-history.json` (per tenant, the PIM activations Graph no longer returns), `app-attestations.json` (App Owner Attestation campaign per automation: apps, owners' reachability, accepted mails, owners' answers; no mail addresses), `cleanup-records.json` (per cleanup job, what it disabled and the deletion date its mail named; `cleanup-records.cjs`, ADR 0020; unreadable = the job's runs fail, removed = nothing disabled so far is deleted), `customer-logo` (the uploaded logo, binary) — plus `.env` (gitignored, transported manually). Everything an admin configures in the UI MUST persist into one of these stores; localStorage is only for per-user UI state (theme, column visibility) and offline caches.
- **Settings export/import (Settings page header) is the admin-facing version of that copy** and covers the same stores minus `.env`, the PIM history, the attestation store and the cleanup records: `src/lib/settings-backup.ts` builds and validates the file, `components/settings/SettingsBackupButtons.tsx` drives it over the **existing** APIs — deliberately no dedicated backup endpoint, so `PUT /api/config`'s validation cannot be bypassed and neither the client secret, the GitHub App private key nor the Anthropic or Foundry API key (masked to `hasClientSecret` / `hasGithubAppPrivateKey` / `hasAnthropicApiKey` / `hasFoundryApiKey` on GET) can leak. Three invariants: only admin-edited mail templates are exported (untouched ones ship with the code, so future improvements still reach the target); automations are imported **disabled** so a fresh instance never starts firing tenant-changing jobs on arrival; imports run **sequentially** because `POST /api/automations` derives ids from `Date.now()`. The logo travels in the file as base64 and is imported through `PUT /api/branding/logo`; a backup without one removes the instance's logo (`DELETE`).
- **`backendAuthMode`** (`none | delegated | app-registration | managed-identity`): in `delegated` mode the backend holds no credentials and forwards the SPA's bearer token; in `app-registration`/`managed-identity` modes it acquires **app-only** tokens and can act headlessly (scheduler). Delegated mode is skipped by the scheduler — no headless token exists.
- **Scheduler:** not cron — a 60s `setInterval` tick in `server.cjs` (`runSchedulerTick`), schedule computed by `computeNextRunAt`. Run history is persisted into `automations.json` under `data.runs[automationId]`. Unattended execution is double-gated: the `schedulerEnabled` config flag (master switch in Settings, **default off** — having backend credentials must never arm the scheduler by itself) AND a non-delegated auth mode. Manual "Run Now" ignores the switch.
- **The unfiltered-mutation safety guard** in `automation-engine.cjs` (refuses mutating actions against an unfiltered result set unless `template.allowUnfiltered === true`) must never be bypassed or widened.
- **Mail pipeline is centralized** in `server.cjs` helpers: `resolveSendToken` (delegated-token guard), `buildMailContext` (brand vars, contact block, logo, sender mailbox), `buildSampleVars` (preview/test/onboarding variable seeding) and `lifecycleNotifyHandler` (the `*/notify-lifecycle` routes and `apps/notify-created` as descriptors). Every dispatch site — `send-notification`, lifecycle notifications, `test-send`, render preview, `send-onboarding`, the automation-run context — flows through them. Extend the helpers; never re-inline the pipeline into a handler. `sendNotificationEmail` adds the logo as an inline attachment (`contentId: customer-logo`) only when the body contains `cid:customer-logo`, and strips that `<img>` when the logo is missing or unreadable, so a template only writes `{{logoBlock}}`; the browser's "Preview in my inbox" (`/me/sendMail`) attaches it itself.
- Mail is sent via Graph `sendMail` (delegated `/me/sendMail` or app-only `/users/{mailbox}/sendMail`) — there is no SMTP anywhere.
- Keep pure logic in exported functions (`module.exports`) so it stays unit-testable — see `tests/` for the pattern.
- **The backend gates by audience, then by role (`auth-gate.cjs`, ADR 0004/0005).** IDemFlow is otherwise pure delegated — Entra roles and Graph authorize every tenant operation. What the backend holds, and what it does with the instance's own credentials, is not. `server.cjs` registers, in this order: the four public routes; `app.use("/api/me", selfServiceGate)`; `app.use("/api", adminAppGate)`; the body parsers, so an unauthenticated body is never parsed; then every other route, wherever it sits in the file. `adminAppGate` verifies the IDemFlow **ID token** once (SPA sends it on `X-IdemFlow-Id-Token` through `adminFetch`, `src/lib/adminApi.ts`), puts `{ oid, name }` on `req.signedInUser` and the verified claims on the request, and skips exactly the requests `selfServiceGate` admitted (its marker on `req`, never a path test of its own). Each route then carries one pure claim check, never a second token validation:
  - `requireIdemflowOperator` — the nine routes the domain pages read: `GET /api/config` (client secret masked), `GET /api/automations`, `GET /api/automation-templates`, `GET /api/posture-overrides`, `GET /api/ca-governance`, `GET /api/pim-activation-history/:tenantId`, `GET /api/tenants`, `POST /api/tenants/ensure-home` (every admin calls it on startup) and `POST /api/exo/invoke` (below).
  - `requireIdemflowAdmin` — the other 27: every instance write (settings, mail templates, tenants, automations **and Run Now**, the desired state — posture overrides and CA governance decide what every admin applies and what the drift report checks — and the PIM sync), every mail-sending route, and the Admin-only reads (`GET /api/backend-identity`, the attestation campaign, the mail-template list and render).
  - `gateConfigWrite` — `PUT /api/config`: a body of only `OPERATOR_CONFIG_KEYS` (the Groups page's two data-scope toggles) needs Operator, any other body Admin. It calls one of the two checks and never `next()` on its own.
  - `tests/api-route-gate.test.ts` pins the order and the classes (`public`, `self-service`, `operator`, `admin`, `gateConfigWrite`): it finds every `app.get/post/put/delete("/api/…")` in `server.cjs`, fails on a route missing from its map, and checks each route carries exactly its check (public and `/api/me` routes none). A new route is classified there first.
  - **The roles** (`hasAdminClaim` / `hasOperatorClaim`, pinned by `tests/auth-gate.test.ts`): Admin = (`roles` ∋ `IDemFlow.Admin` **and** `groups` ∋ `ENTRA_ADMIN_GROUP_ID`) or an **active** Global Administrator in `wids`; Operator = (`roles` ∋ `IDemFlow.Operator` **and** `groups` ∋ `ENTRA_OPERATOR_GROUP_ID`) or Admin. The group pin is the control: User Administrator, Directory Writers and Identity Governance Administrator can assign app roles directly, and a role-assignable group protects only its membership (`.claude/rules/entra-sign-in-facts.md`). Role values verbatim and case-sensitive; group ids normalised like the pair; the registration needs `groupMembershipClaims: "DirectoryRole, ApplicationGroup"`. A group id that is missing or not a GUID leaves only the GA path, and boot says which. No verified claims → 401; a missing role → 403 naming the role, "If you were just added, sign out and back in." Claims change only with a new token, so a removed Operator keeps reading until the ID token expires (~1 h).
  - The trust anchor is the `ENTRA_TENANT_ID` / `ENTRA_CLIENT_ID` env pair, **never `tenants.json`** — that file is written by the `ensure-home` bootstrap, which every Operator may call. **Without the pair, or with a half that is not a GUID, `adminAppGate` fails closed**: 503 "Sign-in is not configured on this instance …". Only `IDEMFLOW_INSECURE_NO_AUTH=1` while **both** halves are unset and `NODE_ENV` is not `production` turns `adminAppGate` and both role checks into a pass-through, with the two boot warnings `docs/setup/local-development.md` quotes — a constant fixed at boot, never inferred from a request. With either half set, or under `production` (the image sets it), the switch is ignored and boot logs an error naming it. `selfServiceGate` never passes through. The switch cannot open an instance owners are sent to: it needs the pair unset, and a Live App Owner Attestation run refuses to start without the pair and `ENTRA_SELF_SERVICE_CLIENT_ID` (`ownerSignInGap`). Every refusal (401/403/503) answers `{ error: "<plain sentence>", gate: true }`, so the frontend can tell it from an upstream error. The shared verifier also refuses a payload carrying any of `scp`, `azp`, `azpacr`, `appid`, `appidacr`, `idtyp` (401 "not a sign-in token"): no real ID token carries them, so an access or app-only token never passes as a sign-in.
  - **Audit log:** exactly one JSON line on stdout per gated request, `{"audit":"api","at":…,"oid":…,"route":"GET /api/ca-governance","decision":"allow"|"deny","status":…}` (`status` on denies only), written where the final decision is made — a refusal by the gate that refuses, an allow by the role check, on `/api/me` by `selfServiceGate`. `oid` comes only from a verified payload (null otherwise, so a forged token cannot log someone else's); `route` is the method plus the path without query. Never the token, a header, the body or the response. Public routes and the dev pass-through write nothing. A new gate or check keeps one line per request (`tests/auth-gate.test.ts`).
  - **What Operators read:** the instance settings; for every connected tenant, with no per-tenant access check, the break-glass ids, approved CA snapshots and PIM history (stored per tenant, and any tenant's is readable); and the job history, whose runs name a watch's new grants, unreadable objects and recipients — so Operators are T0/T1 admins, guests only by deliberate assignment (`docs/setup/access.md`). `GET /api/automations` serves only what the UI reads of `driftState` — per mode a Permission Watch's `rights`, `takenAt` and `failingSince`, nothing for other jobs (no holder keys, gaps, audiences or finding hashes) — plus the drift report's `driftResult` (check names, severity, counts, since; no values, spec drift-signal) and the T0 Rights Watch's `t0WatchResult` (new T0 holders of 7 days; never its `t0WatchHolders`, spec t0-rights-watch) — and `POST` / `PUT /api/automations` ignore a `driftState`, `driftResult`, `t0WatchResult` and `t0WatchHolders` in the body, so an object rebuilt from that projection cannot overwrite the engine's snapshot; the engine reads it from the file, never the API. A refused store read states the backend's sentence (`refusalMessage`), never "none"; there is no Operator hook and no no-access page. Do not move a route to Operator without weighing who then reads it.
  - **`POST /api/pim-activation-history/:tenantId/sync` is admin-only although every admin's PIM Overview page feeds it.** The store is a high-water mark every admin trusts, so one forged date would stay for good and make a stale T0 eligibility look recently used; the route also skips observations dated more than 5 minutes ahead of now. The cost is accepted: visits by Operators do not update the store (their page merges what Graph returned into its own view instead), so if no IDemFlow admin opens PIM Overview within Graph's ~30-day window, activations are lost and roles look staler than they are — the safe direction.
  - Public, registered before both mount gates: `GET /api/health` (status, the running `version`, the process's `startedAt`, a timestamp and `paused`, the ISO time a pause began or `null` (ADR 0029); the liveness probe, 200 even while paused, and what `scripts/Deploy-IdemFlowWebApp.ps1` waits on to see a new process, so keep `version` and `startedAt`), `GET /api/auth-config` (`{ clientId, tenantId, selfServiceClientId }` from the normalised env, `""` when unset — what `main.tsx` bootstraps MSAL with) `GET /api/branding`, which the pre-auth splash reads, and `GET /api/branding/logo` (the stored PNG or JPEG, 404 when none, 500 when unreadable; cached long when `?v=` matches the hash). Branding returns a **literal allowlist written in the handler** (logo hash, alt text, team name, the brand tokens), never `CONFIG_STRING_KEYS`, so a setting added later stays private. Do not add a key the splash does not need; `tests/backend-boot.test.ts` pins the exact key set.
  - `POST /api/exo/invoke` (the Exchange relay) takes the ID token on `X-IdemFlow-Id-Token` while the caller's Exchange token stays on `Authorization`; `invokeExoCmdlet` sends it through `adminFetch`. The relay adds no instance credential — Exchange validates the caller's own bearer token, the host is fixed, the tenant id must be a connected tenant and the cmdlets are allowlisted. `adminAppGate` answers before the tenant check, so it is no anonymous "is tenant X connected" oracle. A refusal carrying `gate: true` becomes a plain `Error` with the gate's sentence in `invokeExoCmdlet`, because `mapExchangeError` would misreport it as an Exchange RBAC or consent problem.
  - **`/api/me` is the self-service audience** (ADR 0004, 0005): `app.use("/api/me", selfServiceGate)`, registered after the public routes and before `adminAppGate` and the body parsers, verifies the home-tenant ID token of *IDemFlow Self-Service* (audience `ENTRA_SELF_SERVICE_CLIENT_ID`; an IDemFlow token answers 401) and puts `{ oid, name }` on `req.signedInUser` and the marker `adminAppGate` skips on; it writes the audit line for `/api/me`. It **never passes through** — 503 while the tenant id or the Self-Service id is missing or not a GUID, or equals `ENTRA_CLIENT_ID`, even under the dev switch, because an answer must name who gave it. Behind it, with no per-route middleware: `GET /api/me/app-attestation` and `POST /api/me/app-attestation/answer`, which app owners call from `/me/apps` (ADR 0002). The answer route proves ownership **live** (app-only v1.0 `/applications/{id}/owners`) and **never writes to the directory**; "not needed" deactivates in the browser with the owner's own delegated token. It is the one place a non-admin request makes the backend acquire an app-only token, which is why it only reads — never add a Graph write or a mail send under `/api/me`. `tests/auth-gate.test.ts` pins the gate; `tests/api-route-gate.test.ts` pins that a route is self-service exactly when it is under `/api/me/`, that each one acts on `req.signedInUser`, makes no Graph write and no mail send, and calls `acquireBackendToken` only as a listed reviewed exception (today the answer route).
  - `GET /api/backend-identity` is Admin-only although it only reads: it acquires a token with the instance's credentials to report the backend identity's application permissions (the token itself never leaves the server).
  - Automations and **every mail-sending route** — `send-notification`, the six `lifecycleNotifyHandler` routes (`{apps,devices,groups,users,enterprise-apps}/notify-lifecycle` + `apps/notify-created`), `notification-templates/:key/test-send` and `admin-accounts/send-onboarding` — are Admin-only for a **different reason** than the settings endpoints: in `app-registration` / `managed-identity` mode they execute with the INSTANCE's stored credentials rather than the caller's delegated token, so reaching the port would buy more than the caller's own Entra rights. That is the test for whether a new endpoint belongs behind `requireIdemflowAdmin` — not whether it writes IDemFlow's own config. The send routes make the point concretely: the notify routes accept a free-text `recipientOverride` and `test-send` accepts a free-text recipient **and** arbitrary `content`, so ungated they are an authenticated-instance mail relay. The delegated `Mail.Send` token forwarded in delegated mode is **not** proof of admin — it proves the caller may send as themselves, not as the instance — hence every send call site goes through `adminFetch`, and a new one must too. `tests/mail-route-gate.test.ts` enforces both halves: each route in its `MAIL_ROUTES` list must carry `requireIdemflowAdmin`, and a new `resolveSendToken` call site fails the tripwire until the route it belongs to is added.
  - Hiding the Settings/Tenants navigation (`useIsIdemflowAdmin`) is cosmetic. It keeps the claim rule without the group pin — the UI does not know the group ids — so a role assigned directly to a user shows Settings whose reads and writes state the backend's refusal. Never let a new instance-config endpoint rely on the UI alone.
  - **Both sides must judge the same account.** `homeAccount()` in `src/lib/adminApi.ts` picks the home-tenant account out of `getAllAccounts()`; `useIsIdemflowAdmin` uses the same helper. Never `accounts[0]` — every per-tenant MSAL instance shares one sessionStorage cache, so a connected-tenant account can be first in that list.
- **A test or script that spawns the backend waits for the `[IDemFlow] ready` line, not the listening line** (ADR 0029): until the boot wait ends, every save and a GET that finds a store missing answer 503, and the boot writes (home-tenant seed, stuck-run recovery) run just before that line. `verify.sh` once probed too early and failed.
- **New backend `.cjs` module → keep it flat in `src/gui/`.** The `Dockerfile` copies `*.cjs`, so no list needs updating. It used to name each module explicitly and that silently dropped every module added afterwards — `automation-schedule.cjs` and later `naming-config.cjs` both shipped broken images whose only symptom was `MODULE_NOT_FOUND` at container start. A module in a SUBDIRECTORY would reintroduce exactly that, so don't create one without changing the `COPY` too.
- **The one exception: `dist-server/baselines.cjs`, generated, never edited.** The baseline drift report automation runs the frontend's TypeScript verify engine, and Permission Watch the Permission Check resolver; `npm run build:server` (part of `npm run build`, and run first by `dev:all`) bundles `src/lib/baselines/backendEntry.ts` into it with esbuild. It is gitignored and dockerignored, built in the image's build stage and copied by its own `COPY --from=build` line — not under `dist/`, which `express.static` serves publicly. `automation-engine.cjs` requires it **lazily** (only when that automation runs), so the backend boots without it and the verify gate proves it with its own build + require step instead. After changing `src/lib/baselines/` or `src/lib/access/`, restart `dev:all`: the lazy require caches the bundle for the life of the process.

## Dry Run vs Live (Automation Engine)

Dry Run must not change any Entra ID **governance state** — no creating, modifying, or deleting directory objects; no membership/assignment changes; no credential, session, or policy manipulation. Every such mutation belongs behind `if (mode === "live")`. Communication side effects (mail sends) are allowed in Dry Run only when the admin explicitly opts in per automation (currently the `sendDryRunPreview` flag, which rewrites recipient/subject/body via `dispatchNotificationMail`).

Do NOT use HTTP method as the discriminator for "is this safe in Dry Run". Graph has mutating POSTs that must be blocked (`revokeSignInSessions`, `resetPassword`, `/groups/{id}/members/$ref`, `addPassword`, `removePassword`, `/invitations`) and read-only POSTs that are fine (`/users/getByIds`, `checkMemberGroups`, `getMemberGroups` — POST only because the ID list is too long for a query string). The correct question is always "does this change directory state?", not "what verb is it?".

## Component Organization

- **Feature components**: `src/components/{feature}/` (e.g., `users/`, `admin-accounts/`, `apps/`, `enterprise/`, `dashboard/`)
- **Cross-feature shared**: `src/components/shared/` (`LifecycleStatusBadge`, `AsyncSearchCombobox`, `AssignPopover`) and `src/components/automations/ScheduleFields` — reuse these instead of re-building per feature
- **Base UI**: `src/components/ui/` (shadcn/ui primitives — do not edit manually, add via CLI). One deliberate exception: `dialog.tsx` caps `DialogContent` at the viewport and scrolls only an inner body, so the close button stays in reach on a short viewport; re-adding the file via CLI must keep that
- **Layout**: `src/components/layout/` (AppShell, Sidebar, Header, PageHeader)
- **Types**: `src/types/` — one file per domain (`cloudUser.ts`, `graph.ts`, `appRegistration.ts`)
- **Hooks**: `src/hooks/` — one hook per data source or action set

## Row actions (list pages)

Every per-row "three dots" menu goes through **`components/shared/RowActionsMenu`**. Before it existed, five pages hand-rolled the same `DropdownMenu` and drifted into four destructive-styling conventions, three confirmation mechanisms and two portal-URL idioms — the menu now owns those decisions so a sixth page cannot invent a seventh variant.

- **Declare items, don't build markup.** `RowAction[]` — `{ id, label, icon, onSelect | href, destructive?, disabledReason?, separatorBefore? }`. The trigger (ghost icon button, `stopPropagation`, `aria-label`, pending spinner) is not a per-page decision.
- **Order: entity actions → destructive → navigation/utility.** "Open in Entra Portal" and "Copy object ID" come **last**, so the destructive items are never adjacent to the menu edge the cursor lands on.
- **Destructive items use `destructive: true`**, which maps to shadcn's `DropdownMenuItem variant="destructive"` (it recolours the icon too). Never a hand-rolled `text-red-600` / `text-destructive` className.
- **A disabled item must say why.** `disabledReason` is the only way to disable one — it renders as a tooltip. A greyed-out action with no explanation is the most common "why can't I do this?" support question.
- **Labels are verb-first with no entity noun** — "Delete", "Delete & notify owners". The row already names the entity, so "Delete Group" is redundant; the older "Delete Account & send notification" wording is legacy.
- **Portal links always come from `lib/urls.ts`** (`getEntraGroupUrl`, `getEntraUserUrl`, …), never an inline template literal with a hardcoded blade path.
- **The menu emits intent only.** It never owns a dialog. Confirmations are page-level singletons driven by a `{ target }` / `{ target, mode }` state pair — which is what the `*LifecycleActionDialog`s already do. **Destructive actions always get a real `Dialog`; `window.confirm()` is not acceptable** (three legacy call sites remain in `DevicesPage`, `AppRegistrationsPage` and `DeviceTable`).
- **Handlers arrive via the columns factory** as an optional `actions?` object plus an optional `pending<X>Ids: ReadonlySet<string>`, and the cell renders nothing when `actions` is absent. Memoize the actions object in the page — an inline literal defeats the columns `useMemo`.

Groups is the reference implementation (`GroupColumns.tsx` + `DeleteGroupDialog` + `GroupLifecycleActionDialog`). Enterprise Apps follows it too; Users, Devices, App Registrations and Automations still carry their pre-standard inline menus; converting them is a mechanical follow-up, not a rewrite.

## Naming Convention Validator

`src/lib/naming.ts` must implement the full naming convention as programmatic validation. This is one of the most critical pieces of the GUI — it prevents governance violations at the point of creation.

The validator must:

- Enforce lowercase
- Enforce segment order: `grp-{family}-{scope…}[-{rolename}][-{suffix}]`
- Match the **longest** family token first, so `fabric-ts` wins over `fabric` and `ca-exclude` over `ca`
- Only families that declare `hasRole` carry a trailing role segment; the purpose families do not
- Validate the role name against the reference table, keyed on **(family, role)** — `owner` is T0 under `az` and T1 under `spo`
- Validate suffix against the allowlist (`readonly`, `external`). A trailing segment that is neither a known role nor an allowlisted suffix is a violation, **not** silently absorbed as the role name
- NOT check the reserved scope tokens (`mg`, `st`, `ts`, `all`, `tenantroot`): a name using one is ambiguous rather than detectably wrong, so they are reserved at subscription vending instead (`naming.ts` header, groups.md §7.2)
- Return structured violations per segment with a severity, not just a boolean

The convention is **data**, not hardcoded Sets — same split as `lib/eam/caNaming.ts`: a shipped default (`docs/naming-convention/groups.md` v2.0) that an admin can override instance-wide under Settings → Governance → Naming Conventions. A convention that fails to load or parse falls back to the shipped default rather than reporting every group as a violation.

What stays product-fixed, and why: the `grp-` prefix (it carries the `startsWith` read with which T0 Protection finds the T0 groups by naming convention, `PREFIX_GROUPS_URL` in `lib/tiering/t0ProtectionReads.ts`) and the tier values `t0`/`t1`/`t2` (the T0–T2 scale, which the naming convention keeps as its own, and `parsed.tier` drives the delete-confirmation warning level). An earlier *unenforced* configurable convention was removed; this one is enforced at creation (`canSubmit` respects `parsed.valid`), which is the difference that makes it worth shipping.

## TypeScript

- Strict mode, no `any` — use `unknown` + type narrowing at SDK boundaries
- `noUnusedLocals` and `noUnusedParameters` are enabled
- `verbatimModuleSyntax: true` — always use `import type` for type-only imports (build fails otherwise)

## UX Rules (non-negotiable)

1. **No raw IDs without context.** Never display a GUID, object ID, or tenant ID without a human-readable label. If an ID must be shown (e.g., troubleshooting), display it as secondary/muted text below the display name.
2. **Validation before submission.** Group names validated in real-time (as the admin types or selects options). Show green/red indicators, not just errors after submission.
3. **Error messages in plain language.** Never show raw Graph API error JSON. Map common errors to actionable messages (see Error Handling section).
4. **Destructive actions require confirmation.** Any operation that deletes, removes membership, or modifies a T0/T1 group must show a confirmation dialog with the group name and tier displayed prominently.
5. **Loading states are mandatory.** Every API call must show a loading indicator. Graph API calls can take 2–10 seconds — a blank screen is unacceptable.
6. **Tier-based visual hierarchy.** T0 = red/orange badge, T1 = amber/yellow, T2 = neutral/blue. Applies to lists, detail views, and any place a group is displayed. Azure levels: Level 0 red, 1 amber, 2 blue (`AZURE_LEVEL_BADGE`). Unclassified and Unknown get the plain outline badge, never a tier colour (`TierBadge`, `AzureLevelBadge`).
7. **Domain-page rhythm.** Every Tiering page that checks the tenant against a posture (CA Audit, PIM Overview, T0 Protection; Role Assignments once a posture covers it) follows the same vertical order so the admin can read any page without re-learning its layout: `PageHeader` → optional error block → `DomainDriftBanner` (`@/components/baselines/DomainDriftBanner`) → KPI strip → tier-compliance cards → tabs / detail tables. The banner answers "is this domain aligned with the baseline?" with one severity-coloured row plus a remediation CTA. When the posture catalogue does not yet cover the resource type, gate the CTA via `disabledReason` rather than hiding it — the path stays visible as a roadmap signal; only where a remediation is planned. T0 Protection is read-only by design (ADR 0008), so its banner has no CTA and no counts, and a task list stands where the KPI strip stands: each count there is one fix, with "Show" filtering the table to its objects. Without the banner: Overview and Role Classification, which have no tenant posture behind them; they keep the rest of the order. Role Assignments has no posture behind it yet and opens with its task list (rule 8).
8. **Findings first: what is most critical, what to do, how, where, when.** Every list page and dashboard that judges the tenant opens with its findings, most critical first, before any inventory. Each finding is one task: a severity (critical red, warning amber, hint muted), a count in the unit the admin acts on, one sentence on what to do and how, the admin center path where, and the order says when (a date where a real deadline exists). Every count leads to its rows ("Show" filters the table). What is in order shows as one green line, never as silence. No KPI card that judges nothing: inventory belongs in columns and filters. The table is the evidence, sorted by the same severity by default. An input that could not be read keeps its task open and its count a lower bound. The parts are `components/tiering/TaskList.tsx` (T0 Protection, Role Assignments). Applies to new work and to pages touched anyway; backlog I51 lists the rest.

## Things to Avoid

- No `localStorage` for tokens or sensitive data (MSAL uses `sessionStorage`)
- No global CSS files (Tailwind utilities only; use `@apply` in component-scoped files for rare one-offs)
- No `any` types (use `unknown` + type narrowing at SDK boundaries)
- No client-side filtering when Graph API `$filter` is available server-side
- No hardcoded tenant/client IDs (read them from `getAuthConfig()`)
- No `alert()` or `console.log()` in production code

## Build & Verify

All npm commands run from `src/gui/`. Local development requires **two processes**: the Vite frontend on port 5173 and the Express backend (`server.cjs`) on port 3030. Vite proxies `/api/*` to the backend — without it running, `/api/config`, `/api/automations` etc. fail with `ECONNREFUSED`. (3030 not 3000 — port 3000 collides with Docker/WSL on many dev machines; override via `PORT=` if needed.)

```bash
npm run dev:all      # Start backend + frontend together (recommended)
npm run dev          # Frontend only (Vite at http://localhost:5173)
npm start            # Backend only (Express at http://localhost:3030)
npm run build        # TypeScript check + Vite production build + backend bundle
npm run build:server # Backend bundle only: dist-server/baselines.cjs (baseline drift report, Permission Watch)
npx tsc -b           # Type-check only (no emit)
npm test             # Unit tests (Vitest, pure logic only)
npm run test:integration        # Integration tests against the DEV tenant (device code flow)
npm run test:integration:login  # First-time device-code sign-in for integration tests
```

After changes, run the project verify procedure (`.claude/skills/verify/`). Its first step is `bash .claude/hooks/verify.sh` — type-check, `node --check` on changed `.cjs` files, unit tests, backend boot + API probes, with a real exit code. The same script runs as a `Stop` hook, so a red tree blocks the turn from ending. Integration tests (`tests/integration/`) need a signed-in DEV-tenant session and never start automatically — after Graph-facing changes the verify procedure asks the user interactively (explicit yes required); otherwise run them on demand via the `integration-test` skill.

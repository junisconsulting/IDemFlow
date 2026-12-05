---
name: new-domain-page
description: Scaffold a new domain page (list view for an Entra resource type) in the IDemFlow GUI — type, hook, columns, table, page, route, sidebar entry, scopes. Use when adding a page for a new resource domain (e.g. Named Locations, Access Packages) or when restructuring an existing one to the canonical pattern.
---

# New Domain Page

A domain page spans 6+ files. Do NOT scaffold by copying whichever page you read first — many pages predate the current pattern. The canonical exemplar trio is **Devices**:

- `src/hooks/useDevices.ts` (TanStack Query + `fetchAllPages`)
- `src/pages/DevicesPage.tsx`
- `src/components/devices/columns.tsx` + `DeviceTable.tsx` (thin wrappers over the generic `DataTable`)

Read all three before writing anything.

## Steps (in order)

### 1. Type — `src/types/<domain>.ts`

One file per domain. Model only the Graph fields the UI actually uses (`$select` them, don't fetch everything). No `any` — `unknown` + narrowing at the boundary.

### 2. Hook — `src/hooks/use<Domain>.ts`

- **TanStack Query v5** (the manual `useState`/`useEffect` pattern in older hooks is legacy — never copy it).
- Fetch via `useGraphFetch()` + `fetchAllPages<T>()` from `@/lib/graphHelpers` — never hand-roll the `@odata.nextLink` loop.
- `$filter`/`$count`/`$search` queries need `ConsistencyLevel: eventual` header + `$count=true` (advanced query). Remember: `displayName` filters support only `startsWith()`.
- Query key must include the active tenant (see `useDevices.ts` for the pattern) so tenant switches don't serve stale data.
- Mutations: patch the query cache or invalidate the key — don't refetch manually.

### 3. Scopes — `src/config/authConfig.ts`

Add a per-feature scope constant (least privilege, read scopes separate from write scopes). Never widen an existing constant "because it's close enough" — the security-reviewer agent flags that.

### 4. Columns + table — `src/components/<domain>/columns.tsx`, `<Domain>Table.tsx`

Reuse the generic kit in `src/components/data-table/` (`DataTable`, `DataTableColumnHeader`, `DataTableSearch`, `ExportCsvButton`, `optionsFrom` for enum-filter options, …) and `@/components/shared/DetailField` for expanded-row panels. The table wrapper should be thin: columns definition + DataTable invocation + row actions. **Row actions go through `@/components/shared/RowActionsMenu`** — declare a `RowAction[]`, never hand-roll a `DropdownMenu`; see the "Row actions (list pages)" section in `src/gui/CLAUDE.md` for the ordering, labelling and confirmation rules, and `components/groups/GroupColumns.tsx` for the reference implementation. Do **not** copy one of the older bespoke table wrappers wholesale — they carry duplicated logic that is on the backlog for consolidation (R7). Per-object reads (a relationship per row) never become one plain GET per row: put them into the list read with `$expand`, or read them through `graphBatch` / `useBackgroundEnrichment` — see the *Per-object reads* and *Unknown is never "none"* sections under Graph API Patterns in `src/gui/CLAUDE.md`. Other fan-out (non-Graph, or calls that cannot be batched) goes through `runPool` from `@/lib/concurrency/runPool` — do not hand-roll chunked `Promise.all` waves.

Status/tier badges: tier colors are mandatory (T0 red/orange, T1 amber, T2 neutral/blue — UX rule 6).

### 5. Page — `src/pages/<Domain>Page.tsx`

Two shapes exist, pick by what the page is:

- **Inventory / list pages** (Devices, Enterprise Apps, SCIM, App Proxy): `PageHeader` (count, `DataAge`, Refresh) → optional `ApiDiagnosticsPanel` → table. Error, skeleton and empty states live inside the table wrapper (see `ScimConnectionTable.tsx`). No banner, no KPI strip.
- **Tiering domain pages** (Conditional Access, PIM, T0 Protection — anything that checks the tenant against a posture): the full **domain-page rhythm** (UX rule 7 in `src/gui/CLAUDE.md`), top to bottom: `PageHeader` → optional error block → `DomainDriftBanner` (`@/components/baselines/DomainDriftBanner`) → KPI strip → tier-compliance cards → tabs / detail tables. Exemplar: `TieringCaPage.tsx`. If the catalog does not yet cover the resource, still render the banner CTA gated via `disabledReason` (as T0 Protection does) — the path stays visible as a roadmap signal, never hide it.

An inventory page graduates to the second shape the moment a baseline resource for its domain lands (`new-baseline-resource` skill).

### 6. Route + sidebar (minimal diffs — these are change hotspots)

- `src/App.tsx`: add the `<Route>`; nothing else.
- `src/components/layout/Sidebar.tsx`: add the nav entry; nothing else.

### 7. Verify

Run the `verify` skill (tsc, unit tests, backend probe, `npm run build`). Then check the closing list:

- [ ] No raw GUIDs without display names (UX rule 1)
- [ ] Real-time validation on any inputs (UX rule 2)
- [ ] Errors mapped via `mapGraphError`, shown as Sonner toasts (UX rule 3)
- [ ] Destructive actions behind confirmation dialogs, tier shown prominently (UX rule 4)
- [ ] Loading states everywhere (UX rule 5)
- [ ] Tier colors correct (UX rule 6)
- [ ] Domain-page rhythm respected (UX rule 7)
- [ ] Scopes least-privilege and feature-specific

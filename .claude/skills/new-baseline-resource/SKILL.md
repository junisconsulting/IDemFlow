---
name: new-baseline-resource
description: Add a resource or category to the IDemFlow desired-state posture catalog (baselines engine) — resource definition, desired payload, diff/apply behavior, severity mapping, UI wiring. Use when extending baseline coverage to a new Entra setting or resource type, or when changing verify/apply semantics.
---

# New Baseline Resource

This is the extension point of the baselines engine, with the subtlest semantics in the codebase. Verify, apply and new resources are core (root `CLAUDE.md`, "Product Focus"; ADR 0026): add a resource only when asked, and give it write scopes only when its apply path already exists. Read the "Baselines / Desired-State System" section of `src/gui/CLAUDE.md` (module map + invariants) before touching anything. The three invariants there are non-negotiable — especially: **`buildPatchBody` sends only the projection of diffed paths; a full-object PATCH can clobber live tenant configuration.**

## 1. Resource definition — `src/lib/baselines/postureCatalog.ts`

Add the resource to every posture of its category (postures are mutually exclusive; `style` is `restrictive` / `balanced` / `permissive`, the posture `id` is free). Fields:

- `kind`:
  - `singleton` — one well-known object (e.g. an authorization policy). Verified via direct GET.
  - `aggregate-tier-compliance` — a custom evaluator selected by `aggregateCheck`: PIM tier compliance (`pimAggregateVerifier.ts`) and the Conditional Access governance checks (`caAggregateVerifier.ts`). Verify-only; remediation lives on the domain page.
- `graphEndpoint` — relative Graph path, always: it keys overrides, `resourceKey` and the drift fingerprint. Advanced-query collections need `ConsistencyLevel: eventual`.
- `beta: true` — verify, apply (re-read and PATCH) and the config export use Graph beta (session cloud in the browser, global cloud in the backend). Set it when v1.0 lacks a property: v1.0 may answer 200 without it, which reads as drift, not as an error. Add a P-entry to the backlog for the beta dependency.
- `comparison` — compare by a rule in `appPolicyComparison.ts` or `groupSettings.ts` instead of the generic diff (per-type restriction lists, allowlists, stricter is compliant). The resource stays an overridable `singleton`; a 404 becomes an error, because such a resource always exists. A new rule is a code change there, with its own tests.
- `readScopes` — least privilege, delegated. They decide whether the delegated integration suite runs the category (`INTEGRATION_SCOPES`), and the drift report reads it app-only with exactly its `requiredPermissions`.
- `writeScopes` — **omit entirely to make the resource verify-only.** Apply must then skip it with a reason; never add writeScopes "so apply works" without deciding that writing is actually safe.
- `requiresLicense` (`"P1"` / `"P2"`) — for a setting a tenant without the licence still reads (as its default) but cannot write. Verify reads the tenant's plans first and reports the resource "Not available", neither drift nor error. Check how an unlicensed tenant answers before relying on a read failure instead.
- `nullMeans` — for a top-level property Graph answers with `null` while nobody set it: the default Microsoft documents. Verify compares the `null` as that default; an absent property stays drift. Give its label a value for `null` in `settingLabels.ts`.
- `odataType` — the `@odata.type` apply sends for a polymorphic endpoint (e.g. one authentication method configuration); omit it for a single concrete type.

## 2. Desired payload

`desired` is raw Graph schema (what a GET of the resource returns), containing **only the properties the baseline takes a stance on**. Every property you include becomes a diffable, applyable surface — do not paste whole example objects from Graph docs.

## 3. How the pipeline treats your resource

- **Overrides** (`postureOverrides.ts`): admin customizations are deep-merged onto your `desired` at verify/apply time — your defaults must stay sensible under partial overrides.
- **Diff** (`baselineDiff.ts`): desired-driven recursive deep diff; only paths present in `desired` are compared. Arrays compare as whole values — model array-valued settings deliberately, or give the resource a `comparison` rule. An override replaces an array whole, for compared resources too.
- **Apply** (`useBaselineApply.ts` / `baselineApply.ts`): re-reads live state, then `buildPatchBody()` projects only the selected drifted leaves onto current state (preserves unselected siblings against Graph's replace-the-subtree PATCH semantics).
- **Severity** (`driftSeverity.ts`): add mapping there and ONLY there — no severity logic anywhere else.

## 4. UI wiring

- The category/resource appears automatically in verify/apply flows (`useBaselineVerify`, `useBaselineApply`) once cataloged.
- Domain page: the matching `DomainDriftBanner` stops being `disabledReason`-gated once the catalog covers the resource type — check the domain page for a stale gate.
- Customization UI (`CustomizePostureSheet`) renders from the catalog — verify your property names produce readable labels.

## 5. Verify

1. `npx tsc -b` + unit tests (`npm test`) — extend `baselineDiff`/`baselineApply` tests if you changed engine semantics (not just catalog data).
2. **Verify before apply, always:** run a baseline **verify** (read-only) against the DEV tenant first — via the UI or the integration suite (`baseline-verify.int.test.ts`, see the `integration-test` skill). Confirm drift detection reports the properties you expect and nothing else.
3. Only then test apply — in the DEV tenant, via the apply **preview**, selecting a single property. Inspect the PATCH body before confirming: it must contain only the selected path merged onto live state.
4. Cross-tenant: if the resource is tenant-specific (domains, branding), think through what `graphEndpoint` resolves to in a *different* tenant before shipping.
5. Run the full `verify` skill.

Files a new category touches beyond the catalog (each is pinned by a test):

- `driftSeverity.ts`: a rule for every declared path or an ancestor (coverage test; a `::*` wildcard alone fails it); paths a `comparison` emits below an array leaf need their own test.
- `tenantDocumentation/settingLabels.ts`: a label for every desired leaf (`tenant-documentation-labels.test.ts`).
- `configExport.ts` `desiredOf` when `desired` is a rule, not a Graph body.
- `tests/tenant-documentation-model.test.ts`: fake bodies, file list, `.order`, home sentence, layout hash, GitHub order, picture page ids.
- The fake Graphs of tests that read every category (`configExport.test.ts`, `baseline-drift-report.test.ts`).
- `baseline-verify-apponly.int.test.ts` when the drift report reads something new.
- `docs/features/baselines.md`, the README areas table, `docs/release-notes/unreleased.md`, the `Policy.Read.All` rows of `docs/setup/backend-identity.md`.

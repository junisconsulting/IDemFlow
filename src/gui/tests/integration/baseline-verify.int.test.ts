/**
 * Integration: desired-state VERIFY (read-only) against the real DEV tenant.
 *
 * Runs the actual engine core `verifyPosture` — the product USP — with a
 * Node-bound GraphFetch. This is the test that catches Graph schema drift
 * (Microsoft renaming/removing properties the posture catalog relies on),
 * which no unit test can ever see. Strictly read-only: verify never writes.
 *
 * Categories are selected dynamically: only those whose resources'
 * readScopes are fully covered by the session's consented scope union run;
 * the rest are reported as skipped so widening INTEGRATION_SCOPES later
 * automatically deepens coverage.
 */
import { describe, it, expect, beforeAll } from "vitest";
import { verifyPosture } from "@/lib/baselines/verifyPosture";
import { POSTURE_CATALOG } from "@/lib/baselines/postureCatalog";
import type { BaselineCategory, BaselinePosture } from "@/types/baselines";
import type { GraphFetch } from "@/lib/graph/executeGraphFetch";
import { createNodeGraphFetch } from "@/lib/graph/nodeGraphFetch";
// @ts-expect-error — plain ESM module shared with standalone node scripts; not type-checked.
import { getToken, INTEGRATION_SCOPES } from "./auth.mjs";

let graphFetch: GraphFetch;

/** The default posture of a category (falls back to the first one). */
function defaultPosture(category: BaselineCategory): BaselinePosture {
  return (
    category.postures.find((p) => p.id === category.defaultPostureId) ??
    category.postures[0]
  );
}

/** True when every readScope of every resource is consented to the session. */
function isVerifiable(posture: BaselinePosture): boolean {
  const granted = new Set<string>(INTEGRATION_SCOPES);
  return posture.resources.every((r) =>
    r.readScopes.every((scope) => granted.has(scope)),
  );
}

const verifiable = POSTURE_CATALOG.map((c) => ({
  category: c,
  posture: defaultPosture(c),
})).filter(({ posture }) => isVerifiable(posture));

const skipped = POSTURE_CATALOG.filter(
  (c) => !verifiable.some((v) => v.category.id === c.id),
);

beforeAll(async () => {
  graphFetch = createNodeGraphFetch(() => getToken());
  if (skipped.length > 0) {
    // Not silent: coverage gaps must be visible in the run output.
    console.log(
      `[baseline-verify] skipped (readScopes not in INTEGRATION_SCOPES): ` +
        skipped.map((c) => c.id).join(", "),
    );
  }
});

describe("verifyPosture against the live DEV tenant", () => {
  it("has at least one verifiable category with the consented scopes", () => {
    expect(verifiable.length).toBeGreaterThan(0);
  });

  it.each(verifiable.map(({ category, posture }) => [category.id, category, posture] as const))(
    "category %s verifies without engine errors",
    async (_id, category, posture) => {
      const result = await verifyPosture(graphFetch, category, posture);

      // One result row per catalog resource — nothing dropped, nothing added.
      expect(result.resources).toHaveLength(posture.resources.length);

      // Every resource lands in a defined state. `matches`/`drifts`/`missing`
      // are all valid tenant realities — but `error` means the engine or the
      // Graph schema broke, which is exactly what this suite exists to catch.
      // A check the tenant's licence does not cover is "Not available", not broken.
      for (const r of result.resources) {
        expect(["matches", "drifts", "missing", "error"]).toContain(r.status);
      }
      const errors = result.resources
        .filter((r) => r.status === "error" && !r.licenseRequired)
        .map((r) => `${r.resource.displayName}: ${r.errorMessage}`);
      expect(errors, `verify errors:\n${errors.join("\n")}`).toHaveLength(0);

      // Aggregates stay consistent with the per-resource rows.
      expect(result.errorCount).toBe(0);
      expect(result.totalDriftedProperties).toBe(
        result.resources.reduce((sum, r) => sum + r.driftedProperties.length, 0),
      );
    },
  );
});

/**
 * Integration: the one Permission Watch request shape the delegated session
 * can prove — the audit-log filter of the actor lookup.
 *
 * `startswith` and `eq` on `activityDisplayName` are documented, but their
 * combination with the `activityDateTime` range is not shown anywhere; a
 * rejected filter would silently turn every alert's actor into "could not be
 * read". The rest of a watch run is app-only (permission-watch-apponly).
 * Read-only.
 */
import { describe, it, expect, beforeAll } from "vitest";
import type { GraphFetch } from "@/lib/graph/executeGraphFetch";
import { createNodeGraphFetch } from "@/lib/graph/nodeGraphFetch";
import { GRANT_EVENT_FILTER } from "@/lib/access/resolvers/permissionWatch";
// @ts-expect-error — plain ESM module shared with standalone node scripts; not type-checked.
import { getToken } from "./auth.mjs";

let graphFetch: GraphFetch;

beforeAll(() => {
  graphFetch = createNodeGraphFetch(() => getToken());
});

describe("Permission Watch — audit-log filter", () => {
  it("accepts the date range combined with the grant-activity filter", async () => {
    const since = new Date(Date.now() - 7 * 24 * 3600 * 1000).toISOString();
    const response = await graphFetch(
      `/auditLogs/directoryAudits?$filter=activityDateTime ge ${since} and ${GRANT_EVENT_FILTER}&$top=5`,
    );
    const body = (await response.json()) as { value: { activityDisplayName: string }[] };
    // Whatever came back must be what the filter asked for — proves it was applied, not ignored.
    for (const event of body.value) {
      expect(
        event.activityDisplayName.startsWith("Add") || event.activityDisplayName === "Consent to application",
        event.activityDisplayName,
      ).toBe(true);
    }
    if (body.value.length === 0) {
      process.stderr.write("[permission-watch] audit filter accepted, but no matching event in 7 days — application of the filter not observed.\n");
    }
  });
});

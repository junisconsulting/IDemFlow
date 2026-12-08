/**
 * Integration: the platform facts the service management reference on App
 * Registrations rests on (spec service-management-reference, decisions 17–19),
 * against the real DEV tenant. Verified live 2026-12-08:
 *
 * - beta `$select=serviceManagementReference` projects the value on the single
 *   and the list read of `/applications` (Microsoft documents it on v1.0 only),
 *   and on the recycle bin read of deleted applications.
 * - `PATCH /applications/{id}` with `null` clears it.
 * - Graph accepts 1 to 1024 characters; 1025 answers 400.
 *
 * Writes one credential-less application (`zz-inttest-smr-…`), deleted and
 * purged at the end; leftovers are picked up by the sweeper.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import type { GraphFetch } from "@/lib/graph/executeGraphFetch";
import { createNodeGraphFetch } from "@/lib/graph/nodeGraphFetch";
import { GraphApiError } from "@/lib/errors";
import { SERVICE_MANAGEMENT_REFERENCE_MAX_LENGTH } from "@/types/appRegistration";
// @ts-expect-error — plain ESM module shared with standalone node scripts; not type-checked.
import { getToken } from "./auth.mjs";

const BETA = "https://graph.microsoft.com/beta";
const runId = Date.now().toString(36);

let graphFetch: GraphFetch;
let appObjectId: string | null = null;

/**
 * The value as the App Registrations single-app read sees it (beta), polled
 * until it equals `expected`: a v1.0 write may reach a beta read only after
 * directory replication.
 */
async function readBack(expected: string | null): Promise<string | null> {
  let value: string | null = null;
  for (let i = 0; i < 10; i++) {
    const res = await graphFetch(`${BETA}/applications/${appObjectId}?$select=id,serviceManagementReference`);
    value = (await res.json()).serviceManagementReference;
    if (value === expected) break;
    await new Promise((resolve) => setTimeout(resolve, 3_000));
  }
  return value;
}

/** PATCH the value through v1.0, as the cell popover does. */
function write(value: string | null) {
  return graphFetch(`/applications/${appObjectId}`, {
    method: "PATCH",
    body: JSON.stringify({ serviceManagementReference: value }),
  });
}

beforeAll(async () => {
  graphFetch = createNodeGraphFetch(() => getToken());
  // Created with the reference, as the creation dialog sends it; no credentials.
  const res = await graphFetch("/applications", {
    method: "POST",
    body: JSON.stringify({
      displayName: `zz-inttest-smr-${runId}`,
      signInAudience: "AzureADMyOrg",
      serviceManagementReference: "CI-INTTEST-1",
    }),
  });
  appObjectId = (await res.json()).id;
}, 60_000);

afterAll(async () => {
  if (!appObjectId) return;
  await graphFetch(`/applications/${appObjectId}`, { method: "DELETE" }).catch(() => undefined);
  await graphFetch(`/directory/deletedItems/${appObjectId}`, { method: "DELETE" }).catch(() => undefined);
}, 60_000);

describe("serviceManagementReference on beta reads", () => {
  it("the single and the list read project the value set at creation", async () => {
    expect(await readBack("CI-INTTEST-1")).toBe("CI-INTTEST-1");
    const res = await graphFetch(
      `${BETA}/applications?$filter=id eq '${appObjectId}'&$select=id,serviceManagementReference`
    );
    expect((await res.json()).value).toEqual([{ id: appObjectId, serviceManagementReference: "CI-INTTEST-1" }]);
  });
});

describe("serviceManagementReference writes", () => {
  it("a PATCH sets the value and a PATCH with null clears it", async () => {
    await write("https://cmdb.example.org/ci/42");
    expect(await readBack("https://cmdb.example.org/ci/42")).toBe("https://cmdb.example.org/ci/42");
    await write(null);
    expect(await readBack(null)).toBeNull();
  }, 90_000);

  it("accepts the maximum length and refuses one character more", async () => {
    const longest = "x".repeat(SERVICE_MANAGEMENT_REFERENCE_MAX_LENGTH);
    await write(longest);
    expect(await readBack(longest)).toBe(longest);
    const refused = await write("x".repeat(SERVICE_MANAGEMENT_REFERENCE_MAX_LENGTH + 1)).catch((e) => e);
    expect(refused).toBeInstanceOf(GraphApiError);
    expect((refused as GraphApiError).status).toBe(400);
  }, 60_000);
});

describe("serviceManagementReference on the recycle bin read", () => {
  it("a deleted application keeps its value", async () => {
    await write("CI-INTTEST-2");
    await graphFetch(`/applications/${appObjectId}`, { method: "DELETE" });
    let value: unknown;
    // Deleted items replicate with a delay.
    for (let i = 0; i < 20 && value === undefined; i++) {
      const res = await graphFetch(
        `${BETA}/directory/deletedItems/microsoft.graph.application?$filter=id eq '${appObjectId}'&$select=id,serviceManagementReference`
      );
      value = (await res.json()).value[0]?.serviceManagementReference;
      if (value === undefined) await new Promise((resolve) => setTimeout(resolve, 3_000));
    }
    expect(value).toBe("CI-INTTEST-2");
  }, 90_000);
});

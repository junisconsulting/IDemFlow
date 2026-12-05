/**
 * Integration: security-group lifecycle through the naming convention.
 *
 * Builds a convention-compliant name with the app's own `buildGroupName`,
 * creates the group via live Graph, reads it back, round-trips it through
 * `parseGroupName`, and deletes it again. Proves the naming validator and
 * the real Graph write path agree with each other.
 *
 * The ephemeral group uses scope "inttest<runId>" so the sweeper
 * (`npm run test:integration:cleanup`) can find leftovers via
 * startswith(displayName,'grp-int-st-inttest'). An Intune scope-tag group
 * with a T2 role: no role-assignable quota, no directory role, nothing the
 * tenant reacts to.
 */
import { describe, it, expect, afterAll, beforeAll } from "vitest";
import { buildGroupName, parseGroupName } from "@/lib/naming";
import type { GraphFetch } from "@/lib/graph/executeGraphFetch";
import { createNodeGraphFetch } from "@/lib/graph/nodeGraphFetch";
// @ts-expect-error — plain ESM module shared with standalone node scripts; not type-checked.
import { getToken } from "./auth.mjs";

let graphFetch: GraphFetch;
let createdGroupId: string | null = null;

// Unique per run so aborted runs never collide; lowercase base36 keeps the
// scope segment convention-compliant.
const runId = Date.now().toString(36);
const groupName = buildGroupName({
  family: "int-st",
  scope: `inttest${runId}`,
  roleName: "devicereader", // known role name from the reference table (T2)
});

beforeAll(async () => {
  graphFetch = createNodeGraphFetch(() => getToken());
});

afterAll(async () => {
  // Always clean up the ephemeral group, even when an assertion failed.
  if (createdGroupId) {
    await graphFetch(`/groups/${createdGroupId}`, { method: "DELETE" }).catch(
      () => undefined, // leftover is picked up by the sweeper
    );
  }
});

describe("group lifecycle via naming convention", () => {
  it("buildGroupName produces a name the validator accepts", () => {
    const parsed = parseGroupName(groupName);
    expect(parsed.valid).toBe(true);
    expect(parsed.tier).toBe("t2");
    expect(parsed.roleName).toBe("devicereader");
  });

  it("creates the group via live Graph (description mandatory)", async () => {
    const res = await graphFetch("/groups", {
      method: "POST",
      body: JSON.stringify({
        displayName: groupName,
        // description is a mandatory field per the naming convention rules.
        description: `IDemFlow integration test fixture (run ${runId}) — safe to delete`,
        mailEnabled: false,
        mailNickname: groupName,
        securityEnabled: true,
        // NOT role-assignable: keeps the test away from the 500-group tenant
        // limit and avoids needing RoleManagement write permissions.
      }),
    });
    const group = await res.json();
    expect(group.id).toBeTruthy();
    expect(group.displayName).toBe(groupName);
    createdGroupId = group.id;
  });

  it("reads the group back and the name round-trips through the parser", async () => {
    expect(createdGroupId).toBeTruthy();
    const res = await graphFetch(
      `/groups/${createdGroupId}?$select=id,displayName,description`,
    );
    const group = await res.json();

    // Round-trip: the live displayName parses back into the exact segments
    // we built it from — creation did not mangle the convention.
    const parsed = parseGroupName(group.displayName);
    expect(parsed.valid).toBe(true);
    expect(parsed.family).toBe("int-st");
    expect(parsed.scope).toBe(`inttest${runId}`);

    // The mandatory description survived.
    expect(group.description).toContain("integration test fixture");
  });

  it("deletes the group again (lifecycle complete)", async () => {
    expect(createdGroupId).toBeTruthy();
    await graphFetch(`/groups/${createdGroupId}`, { method: "DELETE" });

    // Graph returns 404 for the deleted (soft-deleted) group id.
    const err = await graphFetch(`/groups/${createdGroupId}`).then(
      () => null,
      (e: unknown) => e,
    );
    expect(err).not.toBeNull();
    createdGroupId = null; // afterAll must not double-delete
  });
});

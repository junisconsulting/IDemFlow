/**
 * Integration: the Enterprise Apps row actions' WRITE paths against the real
 * DEV tenant.
 *
 * ⚠ THIS SUITE WRITES. It creates a credential-less app registration
 * (`zz-inttest-entapp-…`) with its service principal, changes the service
 * principal the way the row actions do, deletes it, and purges it from the
 * recycle bin in `afterAll`. Leftovers of an aborted run are collected by the
 * sweeper (`npm run test:integration:cleanup`).
 *
 * What each test proves, every write read back:
 *   1. Hide/Show: `tags` written back complete gains and loses only `HideApp`,
 *      another tag survives both writes (decision 15).
 *   2. `appRoleAssignmentRequired` can be switched on and off (decision 14).
 *   3. `accountEnabled` can be switched off and on (decision 14).
 *   4. A deleted service principal lands in the recycle bin as a
 *      servicePrincipal — what the delete dialog's restore command relies on
 *      (decision 12).
 *
 * The fixture is an own-tenant app although the UI deletes only third-party
 * ones: a third-party service principal cannot be created in DEV, and the
 * DELETE and the recycle bin behave the same for both. The soft-deleted app
 * registration stays in the recycle bin, as in the other app suites.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import type { GraphFetch } from "@/lib/graph/executeGraphFetch";
import { createNodeGraphFetch } from "@/lib/graph/nodeGraphFetch";
import { isHiddenFromUsers, withHideAppTag } from "@/lib/apps/enterpriseAppActions";
// @ts-expect-error — plain ESM module shared with standalone node scripts; not type-checked.
import { getToken } from "./auth.mjs";

const runId = Date.now().toString(36);
const fixtureName = `zz-inttest-entapp-${runId}`;
/** A custom tag the Hide/Show writes must never drop. */
const KEEP_TAG = "zz-inttest-keep";
const SP_SELECT = "id,tags,appRoleAssignmentRequired,accountEnabled";

interface SpState {
  id: string;
  tags: string[];
  appRoleAssignmentRequired: boolean;
  accountEnabled: boolean;
}

let graphFetch: GraphFetch;
let appObjectId: string | null = null;
let servicePrincipalId: string | null = null;

/** Wait between re-reads — directory writes replicate with a delay. */
const pause = () => new Promise((resolve) => setTimeout(resolve, 3_000));

/** Status of a request: 0 when it succeeded, the HTTP status when Graph refused it. */
async function statusOf(url: string, init?: Parameters<GraphFetch>[1]): Promise<number> {
  try {
    await graphFetch(url, init);
    return 0;
  } catch (err) {
    const status = (err as { status?: number }).status;
    return typeof status === "number" ? status : -1;
  }
}

/** Read the fixture service principal's action-relevant properties live. */
async function readSp(): Promise<SpState> {
  const res = await graphFetch(`/servicePrincipals/${servicePrincipalId}?$select=${SP_SELECT}`);
  return (await res.json()) as SpState;
}

/**
 * Re-read until `done` holds or 60 s pass, and return the last read. The caller asserts on the result, so a timeout
 * fails with the state Graph actually returned.
 */
async function readBackUntil(done: (sp: SpState) => boolean): Promise<SpState> {
  const deadline = Date.now() + 60_000;
  for (;;) {
    const sp = await readSp();
    if (done(sp) || Date.now() > deadline) return sp;
    await pause();
  }
}

/** PATCH the fixture service principal with the given properties. */
async function patchSp(body: Partial<SpState>): Promise<void> {
  await graphFetch(`/servicePrincipals/${servicePrincipalId}`, {
    method: "PATCH",
    body: JSON.stringify(body),
  });
}

beforeAll(async () => {
  graphFetch = createNodeGraphFetch(() => getToken());

  // The fixture carries no credentials — nothing can authenticate as it.
  const appRes = await graphFetch("/applications", {
    method: "POST",
    body: JSON.stringify({ displayName: fixtureName, signInAudience: "AzureADMyOrg" }),
  });
  const app = (await appRes.json()) as { id: string; appId: string };
  appObjectId = app.id;

  const spRes = await graphFetch("/servicePrincipals", {
    method: "POST",
    body: JSON.stringify({ appId: app.appId, tags: [KEEP_TAG] }),
  });
  servicePrincipalId = ((await spRes.json()) as { id: string }).id;

  // The first write must not race the new object's replication.
  const replicated = await readBackUntil((sp) => sp.tags.includes(KEEP_TAG));
  if (!replicated.tags.includes(KEEP_TAG)) {
    throw new Error("Fixture service principal did not replicate within 60 s");
  }
}, 120_000);

afterAll(async () => {
  // Always tear down, even after a failed assertion. The service principal
  // first (the delete test may already have done it), then out of the recycle
  // bin — retried, since a fresh soft delete can take a moment to show there.
  if (servicePrincipalId) {
    await graphFetch(`/servicePrincipals/${servicePrincipalId}`, { method: "DELETE" }).catch(
      () => undefined,
    );
    const deadline = Date.now() + 60_000;
    while (
      (await statusOf(`/directory/deletedItems/${servicePrincipalId}`, { method: "DELETE" })) !== 0 &&
      Date.now() < deadline
    ) {
      await pause();
    }
  }
  if (appObjectId) {
    await graphFetch(`/applications/${appObjectId}`, { method: "DELETE" }).catch(() => undefined);
  }
}, 180_000);

describe("Hide from / show to users (tags)", () => {
  it("adding HideApp to the live tags hides the app and keeps the other tag", async () => {
    const live = await readSp();
    await patchSp({ tags: withHideAppTag(live.tags, true) });

    const after = await readBackUntil((sp) => isHiddenFromUsers(sp.tags));
    expect(isHiddenFromUsers(after.tags)).toBe(true);
    expect(after.tags).toContain(KEEP_TAG);
  });

  it("removing HideApp from the live tags shows the app and keeps the other tag", async () => {
    const live = await readSp();
    await patchSp({ tags: withHideAppTag(live.tags, false) });

    const after = await readBackUntil((sp) => !isHiddenFromUsers(sp.tags));
    expect(isHiddenFromUsers(after.tags)).toBe(false);
    expect(after.tags).not.toContain("HideApp");
    expect(after.tags).toContain(KEEP_TAG);
  });
});

describe("Require assignment (appRoleAssignmentRequired)", () => {
  it("switches on", async () => {
    await patchSp({ appRoleAssignmentRequired: true });
    expect((await readBackUntil((sp) => sp.appRoleAssignmentRequired)).appRoleAssignmentRequired).toBe(true);
  });

  it("switches off again", async () => {
    await patchSp({ appRoleAssignmentRequired: false });
    expect((await readBackUntil((sp) => !sp.appRoleAssignmentRequired)).appRoleAssignmentRequired).toBe(false);
  });
});

describe("Disable / enable (accountEnabled)", () => {
  it("disables", async () => {
    await patchSp({ accountEnabled: false });
    expect((await readBackUntil((sp) => !sp.accountEnabled)).accountEnabled).toBe(false);
  });

  it("enables again", async () => {
    await patchSp({ accountEnabled: true });
    expect((await readBackUntil((sp) => sp.accountEnabled)).accountEnabled).toBe(true);
  });
});

describe("Delete", () => {
  it("removes the service principal and keeps it restorable in the recycle bin", async () => {
    await graphFetch(`/servicePrincipals/${servicePrincipalId}`, { method: "DELETE" });

    // The restore command in the delete dialog takes this id; it must be found
    // under deletedItems as a servicePrincipal.
    const deadline = Date.now() + 60_000;
    let deleted: { "@odata.type"?: string; id?: string; deletedDateTime?: string | null } = {};
    while (deleted.id === undefined && Date.now() < deadline) {
      deleted = await graphFetch(`/directory/deletedItems/${servicePrincipalId}`)
        .then((res) => res.json())
        .catch(async () => {
          await pause();
          return {};
        });
    }
    expect(deleted.id).toBe(servicePrincipalId);
    expect(deleted["@odata.type"]).toBe("#microsoft.graph.servicePrincipal");
    expect(deleted.deletedDateTime).toBeTruthy();

    expect(await statusOf(`/servicePrincipals/${servicePrincipalId}?$select=id`)).toBe(404);
  });
});

/**
 * Integration: the platform facts the App Owner Attestation job rests on,
 * against the real DEV tenant (decided 2026-10-16). Verified live 2026-10-16;
 * each test pins one fact the design depends on, so it goes red when Graph
 * changes underneath it:
 *
 * - v1.0 `GET /applications/{id}/owners` returns service principal owners
 *   too — unlike group members and owners, where only beta does.
 * - `$select` on `/owners`, and a nested `$select` inside `$expand=owners` on
 *   the applications LIST read, project `accountEnabled` and `otherMails`.
 * - v1.0 accepts and projects `isDisabled` (single and list read), although
 *   only the beta resource documents it.
 * - A soft-deleted user drops out of an app's owners at once, on v1.0 and beta.
 * - beta `servicePrincipalSignInActivities` carries `lastSignInActivity` per
 *   app — what Inactive App Lifecycle Notifications and Orphaned App Cleanup
 *   read (2026-10-22; app-only: permission-watch-apponly.int.test.ts).
 *
 * Writes one credential-less application (`zz-inttest-attest-…`), owned by the
 * integration test app's own service principal and two disabled users: one
 * static seed user and one ephemeral user that is soft-deleted mid-test. All
 * are deleted in afterAll; leftovers are picked up by the sweeper.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { randomUUID } from "node:crypto";
import type { GraphFetch } from "@/lib/graph/executeGraphFetch";
import { createNodeGraphFetch } from "@/lib/graph/nodeGraphFetch";
import { ensureSeedUsers } from "./seed";
// @ts-expect-error — plain ESM module shared with standalone node scripts; not type-checked.
import { getToken, getIntegrationConfig } from "./auth.mjs";

const V1 = "https://graph.microsoft.com/v1.0";
const BETA = "https://graph.microsoft.com/beta";
const OWNER_SELECT = "id,displayName,mail,otherMails,accountEnabled,userPrincipalName";

const runId = Date.now().toString(36);

let graphFetch: GraphFetch;
let appObjectId: string | null = null;
let testAppSpId: string;
let seedUserId: string;
let ephemeralUserId: string | null = null;

interface Owner {
  id: string;
  accountEnabled?: boolean;
  otherMails?: string[];
}

/** Poll until `check` is true — directory writes replicate with a delay. */
async function until(check: () => Promise<boolean>, timeoutMs = 90_000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await check()) return true;
    await new Promise((resolve) => setTimeout(resolve, 3_000));
  }
  return false;
}

/** The owner ids of the fixture app, read from one API version. */
async function ownerIds(base: string): Promise<string[]> {
  const res = await graphFetch(`${base}/applications/${appObjectId}/owners?$select=id`);
  return ((await res.json()).value as Owner[]).map((o) => o.id);
}

/** Add a directory object as owner of the fixture app. */
async function addOwner(objectId: string): Promise<void> {
  await graphFetch(`/applications/${appObjectId}/owners/$ref`, {
    method: "POST",
    body: JSON.stringify({ "@odata.id": `${V1}/directoryObjects/${objectId}` }),
  });
}

beforeAll(async () => {
  graphFetch = createNodeGraphFetch(() => getToken());

  const { clientId } = getIntegrationConfig();
  const spRes = await graphFetch(`/servicePrincipals?$filter=appId eq '${clientId}'&$select=id`);
  testAppSpId = (await spRes.json()).value[0].id;

  const [seedUser] = await ensureSeedUsers(graphFetch);
  seedUserId = seedUser.id;
  const domain = seedUser.userPrincipalName.split("@")[1];

  const userRes = await graphFetch("/users", {
    method: "POST",
    body: JSON.stringify({
      accountEnabled: false, // fixture accounts must never be able to sign in
      displayName: `zz-inttest-attest-owner-${runId}`,
      mailNickname: `inttest.attest.${runId}`,
      userPrincipalName: `inttest.attest.${runId}@${domain}`,
      otherMails: [`inttest.attest.${runId}@example.com`],
      passwordProfile: { password: `Fx!${randomUUID()}`, forceChangePasswordNextSignIn: true },
    }),
  });
  ephemeralUserId = (await userRes.json()).id;

  // The fixture carries no credentials — nothing can authenticate as it.
  const appRes = await graphFetch("/applications", {
    method: "POST",
    body: JSON.stringify({ displayName: `zz-inttest-attest-${runId}`, signInAudience: "AzureADMyOrg" }),
  });
  appObjectId = (await appRes.json()).id;

  for (const id of [testAppSpId, seedUserId, ephemeralUserId!]) await addOwner(id);
  const replicated = await until(async () => {
    const ids = await ownerIds(BETA);
    return [testAppSpId, seedUserId, ephemeralUserId!].every((id) => ids.includes(id));
  });
  if (!replicated) throw new Error("Fixture owners did not show up on beta within 90 s");
}, 240_000);

afterAll(async () => {
  if (appObjectId) {
    await graphFetch(`/applications/${appObjectId}`, { method: "DELETE" }).catch(() => undefined);
  }
  if (ephemeralUserId) {
    await graphFetch(`/users/${ephemeralUserId}`, { method: "DELETE" }).catch(() => undefined);
    // Purge it from the recycle bin; a refusal leaves it to expire after 30 days.
    await graphFetch(`/directory/deletedItems/${ephemeralUserId}`, { method: "DELETE" }).catch(
      () => undefined,
    );
  }
}, 120_000);

describe("App owners: v1.0 vs beta", () => {
  it("v1.0 lists the service principal owner next to the user owner, like beta", async () => {
    // Not the group rule: there v1.0 leaves service principals out. If this
    // goes red, reads that classify app owners must move to beta.
    for (const base of [V1, BETA]) {
      expect(await ownerIds(base)).toEqual(expect.arrayContaining([testAppSpId, seedUserId]));
    }
  });
});

describe("Owner fields for the reachability rule", () => {
  it("/owners with $select projects accountEnabled and otherMails on v1.0", async () => {
    const res = await graphFetch(`/applications/${appObjectId}/owners?$select=${OWNER_SELECT}`);
    const owners = (await res.json()).value as Owner[];
    const user = owners.find((o) => o.id === ephemeralUserId)!;
    expect(user.accountEnabled).toBe(false);
    expect(user.otherMails).toEqual([`inttest.attest.${runId}@example.com`]);
  });

  it("a nested $select inside $expand=owners projects them on the LIST read (v1.0)", async () => {
    const res = await graphFetch(
      `/applications?$filter=id eq '${appObjectId}'&$select=id,displayName&$expand=owners($select=${OWNER_SELECT})`,
    );
    const app = (await res.json()).value[0] as { owners: Owner[] };
    const user = app.owners.find((o) => o.id === ephemeralUserId)!;
    expect(user.accountEnabled).toBe(false);
    expect(user.otherMails).toEqual([`inttest.attest.${runId}@example.com`]);
  });
});

describe("isDisabled on v1.0", () => {
  it("v1.0 accepts PATCH isDisabled and projects it on $select", async () => {
    // Throws if v1.0 refuses the property.
    await graphFetch(`${V1}/applications/${appObjectId}`, {
      method: "PATCH",
      body: JSON.stringify({ isDisabled: true }),
    });
    const v1 = await (await graphFetch(`${V1}/applications/${appObjectId}?$select=id,isDisabled`)).json();
    expect(v1.isDisabled).toBe(true);
    // The LIST read projects it too (App Owner Attestation leaves deactivated apps out); unset is null.
    const list = await (await graphFetch(`/applications?$filter=id eq '${appObjectId}'&$select=id,isDisabled`)).json();
    expect(list.value[0].isDisabled).toBe(true);
  });
});

describe("Sign-in report of the older app jobs", () => {
  it("servicePrincipalSignInActivities carries a last sign-in date per app", async () => {
    // enrichAppsWithSignInActivity reads it. Its predecessor applicationSignInDetailedSummary has no
    // such field (and no app-only support), so every app looked never signed in (fixed 2026-10-22).
    const report = await (await graphFetch(`${BETA}/reports/servicePrincipalSignInActivities?$top=5`)).json();
    expect(report.value.length).toBeGreaterThan(0);
    expect(report.value.every((row: Record<string, unknown>) => typeof row.appId === "string" && "lastSignInActivity" in row)).toBe(true);
  });
});

describe("Soft-deleted owner", () => {
  it("a soft-deleted user drops out of the app's owners", async () => {
    await graphFetch(`/users/${ephemeralUserId}`, { method: "DELETE" });
    const gone = await until(async () => {
      const [v1, beta] = await Promise.all([ownerIds(V1), ownerIds(BETA)]);
      return !v1.includes(ephemeralUserId!) && !beta.includes(ephemeralUserId!);
    });
    expect(gone).toBe(true);
  }, 120_000);
});

/**
 * Integration: the audit-log facts the Disabled "since" tooltip rests on,
 * against the real DEV tenant (spec lifecycle-since-tooltip, decisions 15, 16).
 *
 * - `GET /auditLogs/directoryAudits` accepts a per-object filter
 *   `targetResources/any(t: t/id eq '{id}')` with `$orderby=activityDateTime desc`,
 *   APPLIES it (every event targets the id) and returns the newest first.
 * - Disabling a user, a service principal and an app registration logs an
 *   event that names the change in `modifiedProperties` (`AccountEnabled`,
 *   `isDisabled`), which is what the tooltip searches for.
 *
 * Devices are not covered: the DEV tenant has none and the test session holds
 * no scope to create or disable one (spec decision 24).
 *
 * ⚠ THIS SUITE WRITES. It creates a user (`zz-inttest-lifecycle-…`, random
 * unknown password), enables it for a moment and disables it again, creates a
 * credential-less app registration with its service principal and disables
 * both. All three are deleted and purged in afterAll; leftovers are picked up
 * by the sweeper. Audit entries appear with a delay of minutes, so the poll
 * runs up to 15 minutes.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { randomUUID } from "node:crypto";
import type { GraphFetch } from "@/lib/graph/executeGraphFetch";
import { createNodeGraphFetch } from "@/lib/graph/nodeGraphFetch";
import { findDisablingEvent, type AuditTargetKind } from "@/lib/lifecycle/disabledSince";
import { ensureSeedUsers } from "./seed";
// @ts-expect-error — plain ESM module shared with standalone node scripts; not type-checked.
import { getToken } from "./auth.mjs";

const BETA = "https://graph.microsoft.com/beta";
const runId = Date.now().toString(36);
const fixtureName = `zz-inttest-lifecycle-${runId}`;

interface AuditEvent {
  activityDisplayName: string;
  activityDateTime: string;
  initiatedBy?: {
    user?: { userPrincipalName?: string | null; displayName?: string | null } | null;
    app?: { displayName?: string | null } | null;
  } | null;
  targetResources: {
    id: string | null;
    modifiedProperties?: { displayName: string | null; oldValue: string | null; newValue: string | null }[];
  }[];
}

let graphFetch: GraphFetch;
let userId: string | null = null;
let appObjectId: string | null = null;
let spId: string | null = null;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** The per-object audit read the tooltip runs, newest first. */
async function auditEvents(id: string): Promise<AuditEvent[]> {
  const filter = encodeURIComponent(`targetResources/any(t: t/id eq '${id}')`);
  const res = await graphFetch(
    `/auditLogs/directoryAudits?$filter=${filter}&$orderby=activityDateTime desc&$top=50`,
  );
  return ((await res.json()) as { value: AuditEvent[] }).value;
}

/** One line per event, so a run shows the activity names and the value encoding Graph uses. */
function describeEvents(label: string, events: AuditEvent[]): string {
  return events
    .map((e) => {
      const props = e.targetResources
        .flatMap((t) => t.modifiedProperties ?? [])
        .map((p) => `${p.displayName}: ${p.oldValue} → ${p.newValue}`)
        .join("; ");
      return `${label} ${e.activityDateTime} "${e.activityDisplayName}" [${props}]`;
    })
    .join("\n");
}

beforeAll(async () => {
  graphFetch = createNodeGraphFetch(() => getToken());

  const [seedUser] = await ensureSeedUsers(graphFetch);
  const domain = seedUser.userPrincipalName.split("@")[1];
  const userRes = await graphFetch("/users", {
    method: "POST",
    body: JSON.stringify({
      accountEnabled: false, // fixture accounts must never be able to sign in
      displayName: fixtureName,
      mailNickname: `inttest.lifecycle.${runId}`,
      userPrincipalName: `inttest.lifecycle.${runId}@${domain}`,
      passwordProfile: { password: `Fx!${randomUUID()}`, forceChangePasswordNextSignIn: true },
    }),
  });
  userId = ((await userRes.json()) as { id: string }).id;

  // The fixture carries no credentials — nothing can authenticate as it.
  const appRes = await graphFetch("/applications", {
    method: "POST",
    body: JSON.stringify({ displayName: fixtureName, signInAudience: "AzureADMyOrg" }),
  });
  const app = (await appRes.json()) as { id: string; appId: string };
  appObjectId = app.id;
  const spRes = await graphFetch("/servicePrincipals", {
    method: "POST",
    body: JSON.stringify({ appId: app.appId }),
  });
  spId = ((await spRes.json()) as { id: string }).id;

  // A disabling change needs a state to change from: enable the user for a
  // moment (random unknown password), then disable it the way the UI does.
  // The first writes must not race the new objects' replication, so retry.
  const patch = async (url: string, body: object) => {
    for (let attempt = 0; ; attempt++) {
      try {
        await graphFetch(url, { method: "PATCH", body: JSON.stringify(body) });
        return;
      } catch (err) {
        if (attempt >= 10) throw err;
        await sleep(3_000);
      }
    }
  };
  await patch(`/users/${userId}`, { accountEnabled: true });
  await patch(`/users/${userId}`, { accountEnabled: false });
  await patch(`/servicePrincipals/${spId}`, { accountEnabled: false });
  await patch(`${BETA}/applications/${appObjectId}`, { isDisabled: true });
}, 180_000);

afterAll(async () => {
  const purge = async (id: string) => {
    const deadline = Date.now() + 60_000;
    while (Date.now() < deadline) {
      try {
        await graphFetch(`/directory/deletedItems/${id}`, { method: "DELETE" });
        return;
      } catch {
        await sleep(3_000);
      }
    }
  };
  if (spId) {
    await graphFetch(`/servicePrincipals/${spId}`, { method: "DELETE" }).catch(() => undefined);
    await purge(spId);
  }
  if (appObjectId) {
    await graphFetch(`/applications/${appObjectId}`, { method: "DELETE" }).catch(() => undefined);
    await purge(appObjectId);
  }
  if (userId) {
    await graphFetch(`/users/${userId}`, { method: "DELETE" }).catch(() => undefined);
    await purge(userId);
  }
}, 240_000);

describe("Per-object audit read", () => {
  it(
    "finds the disabling change of a user, a service principal and an app registration, newest first",
    async () => {
      // A refused filter or order fails on the first poll, with Graph's text.
      // The user was created disabled, so its creation event also counts as
      // disabling; the disable after the enable must show on its own.
      const targets: { kind: AuditTargetKind; id: string }[] = [
        { kind: "user", id: userId! },
        { kind: "servicePrincipal", id: spId! },
        { kind: "application", id: appObjectId! },
      ];
      // All three in parallel: the run waits once for the audit delay, not three times.
      const results = await Promise.all(
        targets.map(async (t) => {
          const deadline = Date.now() + 15 * 60_000;
          for (;;) {
            const events = await auditEvents(t.id);
            // The matcher the tooltip runs, on the events Graph returned.
            const hit = findDisablingEvent(events, t.id, t.kind);
            // The user's creation event can land after its later updates (seen 2026-12-06), so wait for it too
            const created = t.kind !== "user" || events.some((e) => e.activityDisplayName === "Add user");
            if ((hit && "at" in hit && !hit.atCreation && created) || Date.now() > deadline) return { ...t, events, hit };
            await sleep(20_000);
          }
        }),
      );

      for (const r of results) {
        console.log(describeEvents(r.kind, r.events));
        // The filter was applied, not ignored: every event targets the object.
        for (const e of r.events) expect(e.targetResources.some((t) => t.id === r.id)).toBe(true);
        // Newest first.
        const times = r.events.map((e) => e.activityDateTime);
        expect(times).toEqual([...times].sort().reverse());
        // The disabling change is found, after creation, with an initiator to name.
        expect(r.hit, `${r.kind}: no disabling change in\n${describeEvents(r.kind, r.events)}`).toMatchObject({
          atCreation: false,
          by: expect.any(String),
        });
      }
      // An object created disabled says so in its creation event (spec decision 20).
      const user = results.find((r) => r.kind === "user")!;
      const creation = user.events.filter((e) => e.activityDisplayName === "Add user");
      expect(findDisablingEvent(creation, user.id, "user")).toMatchObject({ atCreation: true });
    },
    20 * 60_000,
  );
});

/**
 * The deletion stage of the three cleanup jobs (ADR 0020) as a run of
 * executeAutomation, through a stubbed fetch and a real records store in a
 * temp folder — no network.
 *
 * Pinned here: a due record is read fresh and deleted in Live, before the
 * run's disables, and forgotten; a guest's successful sign-in after the
 * record keeps it, a failed attempt does not; a failed delete keeps its record; Dry Run
 * says "would delete" with no Graph write and writes no record; an
 * unreadable store stops the run before any Graph write; a grace period of 0
 * deletes nothing, writes no record and leaves the deletion callout out of
 * the mail; a disable writes its record with the date the mail names, and a
 * record that cannot be written leaves that date out and says so in the row.
 * A due object in the run's own query is not read again; an app is deleted
 * whatever the sign-in report shows, and Orphaned App Cleanup re-reads its
 * owners first; a bad minimum app age fails the run before any write.
 * A guest counts as inactive from the later of its last sign-in and the last
 * change of its invitation state (the acceptance), else from its creation
 * (backlog B60).
 */
import { describe, it, expect, afterAll, beforeEach, afterEach, vi } from "vitest";
import { mkdtempSync, rmSync, writeFileSync, existsSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// The engine loads the template store at require time, so DATA_DIR goes first.
const dir = mkdtempSync(join(tmpdir(), "idemflow-cleanup-run-"));
process.env.DATA_DIR = dir;
const { executeAutomation } = require("../automation-engine.cjs");
const { getTemplate } = require("../automation-templates.cjs");
const { buildBrandVariables } = require("../notification-templates.cjs");
const { createCleanupRecordsStore } = require("../cleanup-records.cjs");

afterAll(() => rmSync(dir, { recursive: true, force: true }));

const OLD = "2024-01-01T00:00:00Z";
const DAY = 86_400_000;
const today = () => new Date().toISOString().slice(0, 10);

let calls: { url: string; method: string }[];
let sent: { to: string; body: string }[];
let users: Record<string, unknown>[];
let apps: Record<string, unknown>[];
let fresh: Record<string, Record<string, unknown> | number>;
let deleteStatus: number;
let report: unknown[];
let owners: Record<string, unknown[] | number>;
let storeFile: string;
let files = 0;

beforeEach(() => {
  calls = [];
  sent = [];
  users = [];
  apps = [];
  fresh = {};
  deleteStatus = 204;
  report = [];
  owners = {};
  storeFile = join(dir, `records-${++files}.json`);
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init: RequestInit = {}) => {
      const method = init.method || "GET";
      calls.push({ url, method });
      if (method === "DELETE") return new Response(deleteStatus === 204 ? null : JSON.stringify({ error: { code: "Authorization_RequestDenied", message: "Insufficient privileges to complete the operation." } }), { status: deleteStatus });
      if (method !== "GET") return new Response(null, { status: 204 });
      if (url.includes("/users?")) return Response.json({ value: users });
      if (url.includes("/applications?")) return Response.json({ value: apps });
      if (url.includes("/sponsors")) return Response.json({ value: [{ id: "s", displayName: "Sam", mail: "sam@contoso.test" }] });
      const ownersOf = url.match(/\/applications\/([^/]+)\/owners/);
      if (ownersOf) {
        const found = owners[ownersOf[1]] ?? [];
        return typeof found === "number" ? new Response("boom", { status: found }) : Response.json({ value: found });
      }
      const one = url.match(/\/(?:users|applications)\/([^/?]+)\?/);
      if (one) {
        const found = fresh[one[1]];
        if (typeof found === "number") return new Response("gone", { status: found });
        return found ? Response.json(found) : new Response("gone", { status: 404 });
      }
      // The sign-in report: no app ever signed in, unless a test says otherwise.
      return Response.json({ value: report });
    }),
  );
});
afterEach(() => vi.unstubAllGlobals());

/** The records store of this test */
const store = () => createCleanupRecordsStore(storeFile);

/** A record of `kind` written `daysAgo` days ago, due `dueInDays` from today */
function record(kind: "guest" | "app", objectId: string, daysAgo: number, dueInDays: number) {
  const deleteOn = new Date(Date.now() + dueInDays * DAY).toISOString().slice(0, 10);
  return { kind, objectId, displayName: `Old ${objectId}`, disabledAt: new Date(Date.now() - daysAgo * DAY).toISOString(), deleteOn };
}

/** One run of `templateId` in `mode` with a records store (the real one unless given) */
async function run(templateId: string, mode: "live" | "dry-run", parameters: Record<string, unknown> = {}, cleanupRecords = store()) {
  const context = {
    sendMail: async (mail: { to: string; body: string }) => {
      sent.push(mail);
    },
    senderMailbox: "noreply@contoso.test",
    brandVars: buildBrandVariables({}),
    ownAppIds: [],
    automationId: "auto-1",
    cleanupRecords,
  };
  const params = {
    inactivityThresholdDays: 90,
    minAppAgeDays: 30,
    deletionGracePeriodDays: 90,
    includeNeverSignedIn: true,
    excludedApps: "",
    fallbackRecipient: "iam@contoso.test",
    notifySponsor: true,
    ...parameters,
  };
  return executeAutomation(getTemplate(templateId), params, "token", mode, context);
}

const writes = () => calls.filter((c) => c.method !== "GET");
const rows = (result: { actions: { resourceIdentifier: string; action: string; result: string }[] }) =>
  result.actions.map((a) => [a.resourceIdentifier, a.action, a.result]);

describe("Inactive Guest Cleanup", () => {
  it("deletes a due guest that is still disabled and has not signed in since, before the run's disables", async () => {
    store().add("auto-1", record("guest", "g1", 100, -1));
    // A failed attempt against the disabled account after the record moves the
    // interactive date, not the successful one: it does not keep the guest.
    fresh = {
      g1: {
        id: "g1",
        accountEnabled: false,
        signInActivity: {
          lastSignInDateTime: new Date(Date.now() - DAY).toISOString(),
          lastNonInteractiveSignInDateTime: new Date(Date.now() - DAY).toISOString(),
          lastSuccessfulSignInDateTime: new Date(Date.now() - 200 * DAY).toISOString(),
        },
      },
    };
    users = [{ id: "g2", displayName: "Idle guest", accountEnabled: true, createdDateTime: OLD }];
    const result = await run("inactive-guest-cleanup", "live");

    expect(writes().map((c) => [c.method, c.url])).toEqual([
      ["DELETE", "https://graph.microsoft.com/v1.0/users/g1"],
      ["PATCH", "https://graph.microsoft.com/v1.0/users/g2"],
    ]);
    expect(rows(result)[0][1]).toMatch(/^Deleted guest account/);
    // g1's record is gone; g2's carries the date its mail names.
    const records = store().read("auto-1");
    expect(Object.keys(records)).toEqual(["g2"]);
    expect(sent).toHaveLength(1);
    expect(sent[0].body).toContain(`Permanent deletion on ${records.g2.deleteOn}`);
    expect(sent[0].body).toContain("No further notice follows.");
  });

  it("forgets a guest with a successful sign-in after the record, and does not delete it", async () => {
    store().add("auto-1", record("guest", "g1", 100, -1));
    const since = new Date(Date.now() - 10 * DAY).toISOString();
    fresh = { g1: { id: "g1", accountEnabled: false, signInActivity: { lastSuccessfulSignInDateTime: since } } };
    const result = await run("inactive-guest-cleanup", "live");

    expect(writes()).toEqual([]);
    expect(rows(result)).toEqual([["g1", `Not deleted, record forgotten — Signed in on ${since.slice(0, 10)}, after it was disabled.`, "success"]]);
    expect(store().read("auto-1")).toEqual({});
  });

  it("deletes nothing that is not due yet, and forgets a re-enabled guest", async () => {
    store().add("auto-1", record("guest", "later", 10, 5));
    store().add("auto-1", record("guest", "back", 100, 0));
    fresh = { back: { id: "back", accountEnabled: true } };
    const result = await run("inactive-guest-cleanup", "live");

    expect(writes()).toEqual([]);
    expect(calls.some((c) => c.url.includes("/users/later"))).toBe(false);
    expect(rows(result)).toEqual([["back", "Not deleted, record forgotten — Enabled again since it was disabled.", "success"]]);
    expect(Object.keys(store().read("auto-1"))).toEqual(["later"]);
  });

  it("takes a due guest's state from the run's query, which reads disabled guests too, with no read of its own", async () => {
    store().add("auto-1", record("guest", "g1", 100, -1));
    store().add("auto-1", record("guest", "gone", 100, -1));
    users = [{ id: "g1", displayName: "Old g1", accountEnabled: false, createdDateTime: OLD, signInActivity: { lastSuccessfulSignInDateTime: OLD } }];
    const result = await run("inactive-guest-cleanup", "live");

    expect(getTemplate("inactive-guest-cleanup").steps[0].queryParams.$filter).not.toMatch(/accountEnabled/);
    // g1 came with the query; only the guest missing from it is read on its own.
    expect(calls.filter((c) => /\/users\/[^/?]+\?/.test(c.url)).map((c) => c.url)).toEqual([
      "https://graph.microsoft.com/v1.0/users/gone?$select=id,accountEnabled,signInActivity",
    ]);
    expect(writes().map((c) => [c.method, c.url])).toEqual([["DELETE", "https://graph.microsoft.com/v1.0/users/g1"]]);
    expect(rows(result).map((r) => r[1])).toEqual([
      expect.stringMatching(/^Deleted guest account/),
      "Not deleted, record forgotten — Already deleted by someone else.",
    ]);
  });

  it("keeps the record when the delete fails, and names the error", async () => {
    store().add("auto-1", record("guest", "g1", 100, -1));
    fresh = { g1: { id: "g1", accountEnabled: false } };
    deleteStatus = 403;
    const result = await run("inactive-guest-cleanup", "live");

    expect(rows(result)).toEqual([["g1", "Delete guest account", "failed"]]);
    // Plain language that names the missing permission and Graph's message, never the raw Graph JSON.
    expect(result.actions[0].error).toBe(
      "Not allowed to delete guest accounts (403). Check that the backend identity holds the application permission User.ReadWrite.All, or, when an admin runs the job, a directory role that may delete them. Details: Insufficient privileges to complete the operation. The record stays, the next run tries again.",
    );
    expect(Object.keys(store().read("auto-1"))).toEqual(["g1"]);

    deleteStatus = 500;
    const again = await run("inactive-guest-cleanup", "live");
    expect(again.actions[0].error).toBe(
      "The delete failed (500). Details: Insufficient privileges to complete the operation. The record stays, the next run tries again.",
    );
    expect(Object.keys(store().read("auto-1"))).toEqual(["g1"]);
  });

  it("Dry Run says what it would delete, with no Graph write and no record written", async () => {
    store().add("auto-1", record("guest", "g1", 100, -1));
    fresh = { g1: { id: "g1", accountEnabled: false } };
    users = [{ id: "g2", displayName: "Idle guest", accountEnabled: true, createdDateTime: OLD }];
    const before = readFileSync(storeFile, "utf8");
    const result = await run("inactive-guest-cleanup", "dry-run");

    expect(writes()).toEqual([]);
    expect(rows(result)[0][1]).toMatch(/^\[DRY RUN\] Would delete guest account/);
    expect(readFileSync(storeFile, "utf8")).toBe(before);
  });

  it("stops the whole run before any Graph write when the store is unreadable", async () => {
    writeFileSync(storeFile, "{ not json");
    users = [{ id: "g2", displayName: "Idle guest", accountEnabled: true, createdDateTime: OLD }];
    const result = await run("inactive-guest-cleanup", "live");

    expect(writes()).toEqual([]);
    expect(sent).toEqual([]);
    expect(result.status).toBe("failed");
    expect(rows(result)).toEqual([["cleanup-records", "Read cleanup records", "failed"]]);
  });

  it("with a grace period of 0 deletes nothing, writes no record and names no date", async () => {
    store().add("auto-1", record("guest", "g1", 100, -1));
    users = [{ id: "g2", displayName: "Idle guest", accountEnabled: true, createdDateTime: OLD }];
    await run("inactive-guest-cleanup", "live", { deletionGracePeriodDays: 0 });

    expect(writes().map((c) => c.method)).toEqual(["PATCH"]);
    expect(Object.keys(store().read("auto-1"))).toEqual(["g1"]);
    expect(sent).toHaveLength(1);
    expect(sent[0].body).not.toContain("Permanent deletion");
  });

  it("leaves the date out of the mail when the record cannot be written, and says so in the row", async () => {
    users = [{ id: "g2", displayName: "Idle guest", accountEnabled: true, createdDateTime: OLD }];
    const failing = { read: () => ({}), add: () => { throw new Error("disk full"); }, drop: () => {} };
    const result = await run("inactive-guest-cleanup", "live", {}, failing);

    expect(writes().map((c) => c.method)).toEqual(["PATCH"]);
    expect(rows(result)).toEqual([["g2", "Disabled, deletion date not recorded — will not be deleted automatically", "failed"]]);
    expect(result.actions[0].error).toBe("disk full");
    expect(sent).toHaveLength(1);
    expect(sent[0].body).not.toContain("Permanent deletion");
  });

  it("leaves a guest alone that accepted its invitation a day ago, while Microsoft has recorded no sign-in yet", async () => {
    // Invited long ago, accepted yesterday: the sign-in arrives up to a day late.
    users = [{ id: "g2", displayName: "New guest", accountEnabled: true, createdDateTime: OLD, externalUserStateChangeDateTime: new Date(Date.now() - DAY).toISOString() }];
    const result = await run("inactive-guest-cleanup", "live");

    // Graph returns the acceptance only when the job's read asks for it.
    expect(calls.find((c) => c.url.includes("/users?"))?.url).toContain("externalUserStateChangeDateTime");
    expect(writes()).toEqual([]);
    expect(rows(result)).toEqual([]);
    expect(sent).toEqual([]);
  });

  it("still disables a guest whose acceptance is older than the threshold, and keeps one that signed in since", async () => {
    const longAgo = new Date(Date.now() - 200 * DAY).toISOString();
    const yesterday = new Date(Date.now() - DAY).toISOString();
    users = [
      { id: "g2", displayName: "Idle guest", accountEnabled: true, createdDateTime: OLD, externalUserStateChangeDateTime: longAgo },
      // The later of the two dates counts, whichever it is.
      { id: "g3", displayName: "Active guest", accountEnabled: true, createdDateTime: OLD, externalUserStateChangeDateTime: longAgo, signInActivity: { lastSignInDateTime: yesterday } },
    ];
    await run("inactive-guest-cleanup", "live");

    expect(writes().map((c) => [c.method, c.url])).toEqual([["PATCH", "https://graph.microsoft.com/v1.0/users/g2"]]);
  });

  it("leaves a guest alone whose redemption was reset and who accepted again, whatever its old sign-in", async () => {
    const longAgo = new Date(Date.now() - 200 * DAY).toISOString();
    users = [
      {
        id: "g2",
        displayName: "Returning guest",
        accountEnabled: true,
        createdDateTime: OLD,
        externalUserStateChangeDateTime: new Date(Date.now() - DAY).toISOString(),
        signInActivity: { lastSignInDateTime: longAgo, lastNonInteractiveSignInDateTime: longAgo },
      },
    ];
    await run("inactive-guest-cleanup", "live");

    expect(writes()).toEqual([]);
  });

  it("falls back to the invitation date when the acceptance date cannot be read", async () => {
    users = [{ id: "g2", displayName: "Idle guest", accountEnabled: true, createdDateTime: OLD, externalUserStateChangeDateTime: "not a date" }];
    await run("inactive-guest-cleanup", "live");

    expect(writes().map((c) => [c.method, c.url])).toEqual([["PATCH", "https://graph.microsoft.com/v1.0/users/g2"]]);
  });
});

describe("the app jobs", () => {
  const APP = { id: "a1", appId: "00000000-0000-4000-8000-0000000000a1", displayName: "Old app", isDisabled: true };

  it.each(["orphaned-app-cleanup", "inactive-app-notifications"])("%s deletes a due app registration it disabled", async (templateId) => {
    store().add("auto-1", record("app", "a1", 100, -1));
    fresh = { a1: APP };
    const result = await run(templateId, "live");

    expect(writes().map((c) => [c.method, c.url])).toEqual([["DELETE", "https://graph.microsoft.com/v1.0/applications/a1"]]);
    expect(rows(result)[0][1]).toMatch(/^Deleted app registration/);
    expect(store().read("auto-1")).toEqual({});
  });

  it.each(["orphaned-app-cleanup", "inactive-app-notifications"])("%s in Dry Run says what it would delete, with no Graph write and no record written", async (templateId) => {
    store().add("auto-1", record("app", "a1", 100, -1));
    fresh = { a1: APP };
    apps = [{ id: "a3", appId: "00000000-0000-4000-8000-0000000000a3", displayName: "Idle app", createdDateTime: OLD, signInAudience: "AzureADMyOrg" }];
    const before = readFileSync(storeFile, "utf8");
    const result = await run(templateId, "dry-run");

    expect(writes()).toEqual([]);
    expect(rows(result)[0][1]).toMatch(/^\[DRY RUN\] Would delete app registration/);
    expect(readFileSync(storeFile, "utf8")).toBe(before);
  });

  it("forgets an app that is on the exclusion list now, and one already deleted by someone else", async () => {
    store().add("auto-1", record("app", "a1", 100, -1));
    store().add("auto-1", record("app", "a2", 100, -1));
    fresh = { a1: APP, a2: 404 };
    const result = await run("orphaned-app-cleanup", "live", { excludedApps: APP.appId });

    expect(writes()).toEqual([]);
    expect(rows(result).map((r) => r[1])).toEqual([
      "Not deleted, record forgotten — On the exclusion list now.",
      "Not deleted, record forgotten — Already deleted by someone else.",
    ]);
    expect(store().read("auto-1")).toEqual({});
  });

  it.each(["orphaned-app-cleanup", "inactive-app-notifications"])(
    "%s takes a due app from the run's query with no read of its own, and deletes it whatever the sign-in report shows",
    async (templateId) => {
      store().add("auto-1", record("app", "a1", 100, -1));
      apps = [{ ...APP, createdDateTime: OLD, signInAudience: "AzureADMyOrg" }];
      // A sign-in after the disable in the report does not keep a disabled app (decision 3b).
      report = [{ appId: APP.appId, lastSignInActivity: { lastSignInDateTime: new Date(Date.now() - DAY).toISOString() } }];
      const result = await run(templateId, "live");

      expect(calls.some((c) => c.url.includes("/applications/a1?"))).toBe(false);
      expect(writes().map((c) => [c.method, c.url])).toEqual([["DELETE", "https://graph.microsoft.com/v1.0/applications/a1"]]);
      expect(rows(result)).toEqual([["a1", expect.stringMatching(/^Deleted app registration \(restorable for 30 days\) — Disabled on [\d-]+, due on [\d-]+\.$/), "success"]]);
      // Only Orphaned App Cleanup re-reads the owners before deleting (decision 8c).
      expect(calls.some((c) => c.url.includes("/owners"))).toBe(templateId === "orphaned-app-cleanup");
    },
  );

  it("Orphaned App Cleanup forgets a due app that has an owner now, and keeps one whose owners cannot be read", async () => {
    store().add("auto-1", record("app", "a1", 100, -1));
    store().add("auto-1", record("app", "a2", 100, -1));
    apps = [
      { ...APP, createdDateTime: OLD },
      { ...APP, id: "a2", appId: "00000000-0000-4000-8000-0000000000a2", createdDateTime: OLD },
    ];
    owners = { a1: [{ "@odata.type": "#microsoft.graph.servicePrincipal", id: "sp", displayName: "Deploy pipeline" }], a2: 503 };
    const result = await run("orphaned-app-cleanup", "live");

    expect(writes()).toEqual([]);
    expect(rows(result)).toEqual([
      ["a1", "Not deleted, record forgotten — The app has an owner now.", "success"],
      ["a2", expect.stringMatching(/^Not deleted yet — Could not read the app's owners: /), "failed"],
    ]);
    expect(Object.keys(store().read("auto-1"))).toEqual(["a2"]);
  });

  it.each(["orphaned-app-cleanup", "inactive-app-notifications"])(
    "%s fails on a minimum app age that is not a whole number of at least 1, before any write",
    async (templateId) => {
      for (const minAppAgeDays of [0, 1.5, "", undefined]) {
        store().add("auto-1", record("app", "a1", 100, -1));
        fresh = { a1: APP };
        const result = await run(templateId, "live", { minAppAgeDays });

        expect(writes()).toEqual([]);
        expect(rows(result)).toEqual([["parameters", "Check parameters", "failed"]]);
        expect(result.actions[0].error).toMatch(/whole number of days, at least 1/);
      }
    },
  );

  it("records a disable with the date its mail names", async () => {
    apps = [{ id: "a3", appId: "00000000-0000-4000-8000-0000000000a3", displayName: "Idle app", createdDateTime: OLD, signInAudience: "AzureADMyOrg" }];
    await run("orphaned-app-cleanup", "live");

    const { a3 } = store().read("auto-1");
    expect(a3).toMatchObject({ kind: "app", objectId: "a3", displayName: "Idle app" });
    expect(a3.deleteOn > today()).toBe(true);
    expect(sent.map((m) => m.to)).toEqual(["iam@contoso.test"]);
    expect(sent[0].body).toContain(`Permanent deletion on ${a3.deleteOn}`);
  });

  it("stops the run when the store is unreadable, before reading anything about an app", async () => {
    writeFileSync(storeFile, JSON.stringify({ version: 1, automations: [] }));
    apps = [{ id: "a3", appId: "00000000-0000-4000-8000-0000000000a3", displayName: "Idle app", createdDateTime: OLD }];
    const result = await run("orphaned-app-cleanup", "live");

    expect(writes()).toEqual([]);
    expect(rows(result)).toEqual([["cleanup-records", "Read cleanup records", "failed"]]);
    expect(existsSync(storeFile)).toBe(true);
  });
});

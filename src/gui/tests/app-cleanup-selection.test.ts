/**
 * Which apps the two older app jobs act on (notify-owners in
 * automation-engine.cjs), through a stubbed fetch — no network.
 *
 * Pinned here: Orphaned App Cleanup takes only inactive apps without any
 * owner, a service principal owner counting as one, and Inactive App
 * Lifecycle Notifications only those with one; an app nobody can be told
 * about stays enabled with a "nobody to notify" row; an already disabled app
 * is neither disabled nor mailed again; the minimum app age is applied; an
 * unreadable owner list never reads as "no owner"; an owner is reachable only
 * when enabled and with a mail address, as App Credential Expiry
 * Notifications decides it.
 */
import { describe, it, expect, afterAll, beforeEach, afterEach, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// The engine loads the template store at require time, so DATA_DIR goes first.
const dir = mkdtempSync(join(tmpdir(), "idemflow-app-cleanup-"));
process.env.DATA_DIR = dir;
const { executeAutomation } = require("../automation-engine.cjs");
const { getTemplate } = require("../automation-templates.cjs");
const { buildBrandVariables } = require("../notification-templates.cjs");
const { createCleanupRecordsStore } = require("../cleanup-records.cjs");

afterAll(() => rmSync(dir, { recursive: true, force: true }));

const OLD = "2024-01-01T00:00:00Z";
const USER_OWNER = { "@odata.type": "#microsoft.graph.user", id: "frank", displayName: "frank", mail: "frank@contoso.test", accountEnabled: true };
const SP_OWNER = { "@odata.type": "#microsoft.graph.servicePrincipal", id: "sp", displayName: "Deploy pipeline" };

let calls: { url: string; method: string }[];
let apps: Record<string, unknown>[];
let ownersByApp: Record<string, unknown[] | "fail">;
let sent: { to: string }[];
let runs = 0;
let writeStatus: number;

beforeEach(() => {
  calls = [];
  sent = [];
  apps = [];
  ownersByApp = {};
  writeStatus = 204;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init: RequestInit = {}) => {
      const method = init.method || "GET";
      calls.push({ url, method });
      if (method !== "GET") return new Response(writeStatus === 204 ? null : "denied", { status: writeStatus });
      if (url.includes("/applications?")) return Response.json({ value: apps });
      const owners = url.match(/\/applications\/([^/]+)\/owners/);
      if (owners) {
        const value = ownersByApp[owners[1]] ?? [];
        return value === "fail" ? new Response("boom", { status: 503 }) : Response.json({ value });
      }
      // The sign-in report: no app ever signed in.
      return Response.json({ value: [] });
    }),
  );
});
afterEach(() => vi.unstubAllGlobals());

/** An old, never signed-in, single-tenant app registration */
function app(id: string, fields: Record<string, unknown> = {}) {
  return { id, appId: `00000000-0000-4000-8000-0000000000${id.padStart(2, "0")}`, displayName: `App ${id}`, createdDateTime: OLD, signInAudience: "AzureADMyOrg", ...fields };
}

/** One live run of `templateId` */
async function run(templateId: string, parameters: Record<string, unknown> = {}) {
  const context = {
    sendMail: async (mail: { to: string }) => {
      sent.push(mail);
    },
    senderMailbox: "noreply@contoso.test",
    brandVars: buildBrandVariables({}),
    ownAppIds: [],
    automationId: "auto-1",
    cleanupRecords: createCleanupRecordsStore(join(dir, `records-${++runs}.json`)),
  };
  const params = { minAppAgeDays: 30, inactivityThresholdDays: 180, deletionGracePeriodDays: 90, includeNeverSignedIn: true, excludedApps: "", fallbackRecipient: "", ...parameters };
  return executeAutomation(getTemplate(templateId), params, "token", "live", context);
}

/** The ids of the apps the run disabled */
const disabled = () =>
  calls.filter((c) => c.method === "PATCH").map((c) => c.url.replace("https://graph.microsoft.com/beta/applications/", ""));

/** The run's top-level rows as [app id, action, result] */
const rows = (result: { actions: { resourceIdentifier: string; action: string; result: string }[] }) =>
  result.actions.map((a) => [a.resourceIdentifier, a.action, a.result]);

describe("Orphaned App Cleanup — inactive apps without any owner", () => {
  it("disables and mails the fallback only for the app without an owner; a service principal owner counts", async () => {
    apps = [app("1"), app("2"), app("3")];
    ownersByApp = { "1": [], "2": [USER_OWNER], "3": [SP_OWNER] };
    const result = await run("orphaned-app-cleanup", { fallbackRecipient: "iam@contoso.test" });

    expect(disabled()).toEqual(["1"]);
    expect(sent.map((m) => m.to)).toEqual(["iam@contoso.test"]);
    expect(rows(result)).toEqual([[app("1").appId, "Disabled app registration", "success"]]);
  });

  it("leaves an app without owner enabled when there is no fallback recipient", async () => {
    apps = [app("1")];
    const result = await run("orphaned-app-cleanup");

    expect(disabled()).toEqual([]);
    expect(sent).toEqual([]);
    expect(rows(result)).toEqual([[app("1").appId, "Skipped — nobody to notify: no fallback recipient, so the app stays enabled", "success"]]);
    expect(result.status).toBe("success");
  });

  it("never treats an unreadable owner list as no owner", async () => {
    apps = [app("1")];
    ownersByApp = { "1": "fail" };
    const result = await run("orphaned-app-cleanup", { fallbackRecipient: "iam@contoso.test" });

    expect(disabled()).toEqual([]);
    expect(sent).toEqual([]);
    expect(rows(result)).toEqual([[app("1").appId, "Read app owners", "failed"]]);
  });

  it("applies the minimum app age", async () => {
    const young = new Date(Date.now() - 10 * 86_400_000).toISOString();
    apps = [app("1", { createdDateTime: young }), app("2")];
    await run("orphaned-app-cleanup", { fallbackRecipient: "iam@contoso.test", minAppAgeDays: 30 });

    expect(disabled()).toEqual(["2"]);
  });
});

describe("Inactive App Lifecycle Notifications — inactive apps with an owner", () => {
  it("leaves apps without an owner to Orphaned App Cleanup, even with a fallback", async () => {
    apps = [app("1"), app("2")];
    ownersByApp = { "1": [], "2": [USER_OWNER] };
    const result = await run("inactive-app-notifications", { fallbackRecipient: "iam@contoso.test" });

    expect(disabled()).toEqual(["2"]);
    expect(sent.map((m) => m.to)).toEqual(["frank@contoso.test"]);
    expect(rows(result).map((r) => r[0])).toEqual([app("2").appId]);
  });

  it("leaves an app with no reachable recipient enabled", async () => {
    apps = [app("1")];
    ownersByApp = { "1": [SP_OWNER] };
    const result = await run("inactive-app-notifications");

    expect(disabled()).toEqual([]);
    expect(sent).toEqual([]);
    expect(rows(result)).toEqual([
      [app("1").appId, "Skipped — nobody to notify: no owner with a mail address and no fallback recipient, so the app stays enabled", "success"],
    ]);
  });

  it("counts an owner as reachable only when enabled and with a mail address, never by the UPN", async () => {
    apps = [app("1"), app("2"), app("3")];
    ownersByApp = {
      "1": [{ ...USER_OWNER, accountEnabled: false }],
      "2": [{ ...USER_OWNER, mail: null, userPrincipalName: "frank@contoso.test" }],
      "3": [{ ...USER_OWNER, mail: null, otherMails: ["frank.office@contoso.test"] }],
    };
    const result = await run("inactive-app-notifications");

    expect(disabled()).toEqual(["3"]);
    expect(sent.map((m) => m.to)).toEqual(["frank.office@contoso.test"]);
    expect(rows(result).slice(0, 2).map((r) => r[1])).toEqual([
      "Skipped — nobody to notify: no owner with a mail address and no fallback recipient, so the app stays enabled",
      "Skipped — nobody to notify: no owner with a mail address and no fallback recipient, so the app stays enabled",
    ]);
    // The owner read selects what that rule needs.
    expect(calls.find((c) => c.url.includes("/owners"))?.url).toContain("accountEnabled");
  });

  it("mails the fallback when no owner has a mail address", async () => {
    apps = [app("1")];
    ownersByApp = { "1": [SP_OWNER] };
    await run("inactive-app-notifications", { fallbackRecipient: "iam@contoso.test" });

    expect(disabled()).toEqual(["1"]);
    expect(sent.map((m) => m.to)).toEqual(["iam@contoso.test"]);
  });
});

describe.each(["orphaned-app-cleanup", "inactive-app-notifications"])("%s", (templateId) => {
  it("neither disables nor mails an app that is already disabled, and reads nothing about it", async () => {
    apps = [app("1", { isDisabled: true })];
    const result = await run(templateId, { fallbackRecipient: "iam@contoso.test" });

    expect(disabled()).toEqual([]);
    expect(sent).toEqual([]);
    expect(calls.some((c) => c.url.includes("/owners"))).toBe(false);
    expect(result.actions).toEqual([
      { resourceName: "1 app registration", resourceIdentifier: "already disabled", action: "Not considered — already disabled, by a job or by hand, so neither disabled nor mailed again", result: "success", note: true },
    ]);
    expect(result.processedCount).toBe(0);
  });

  it("still reports a run failed when every disable failed beside an already disabled app", async () => {
    apps = [app("1"), app("2", { isDisabled: true })];
    // The orphaned job acts on an app without owners, the inactive job on one with an owner.
    ownersByApp = templateId === "orphaned-app-cleanup" ? {} : { "1": [USER_OWNER] };
    writeStatus = 403;
    const result = await run(templateId, { fallbackRecipient: "iam@contoso.test" });

    expect(result.status).toBe("failed");
    expect(result.processedCount).toBe(1);
  });

  it("reads isDisabled and shows the minimum app age as an ordinary parameter", () => {
    const template = getTemplate(templateId);
    expect(template.steps[0].queryParams.$select.split(",")).toContain("isDisabled");
    const age = template.parameters.find((p: { key: string }) => p.key === "minAppAgeDays");
    expect(age?.defaultValue).toBe(templateId === "orphaned-app-cleanup" ? 30 : 90);
    expect(template.parameters.find((p: { key: string }) => p.key === "deletionGracePeriodDays")?.defaultValue).toBe(90);
    // Deleting an app registration app-only needs ReadWrite.All.
    expect(template.requiredPermissions).toContain("Application.ReadWrite.All");
    expect(template.requiredPermissions).not.toContain("Application.ReadUpdate.All");
  });
});

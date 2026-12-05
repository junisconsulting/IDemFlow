/**
 * Tests for the Pending Guest Cleanup job (pending-guest-cleanup in
 * automation-templates.cjs, run through executeAutomation) with a stubbed
 * fetch — no network.
 *
 * Pinned here (backlog B58): the acceptance window counts from the last
 * change of the invitation state (externalUserStateChangeDateTime), else from
 * createdDateTime, so a guest whose redemption was reset — old creation date,
 * recent state change — is not deleted; the default window is 28 days; the
 * sponsor mail's "Invited on" names the date the job counted from; and a Dry
 * Run deletes nothing.
 */
import { describe, it, expect, afterAll, beforeEach, afterEach, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// The template store path is resolved at module load, so DATA_DIR must point
// at a throwaway directory first — hence require() rather than a hoisted import.
const dir = mkdtempSync(join(tmpdir(), "idemflow-pending-guest-"));
process.env.DATA_DIR = dir;
const { executeAutomation } = require("../automation-engine.cjs");
const { getTemplate } = require("../automation-templates.cjs");
const { buildBrandVariables } = require("../notification-templates.cjs");

afterAll(() => rmSync(dir, { recursive: true, force: true }));

const daysAgo = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString();

/** A pending guest as the job's /users read returns it */
function guest(id: string, created: string | null, stateChanged: string | null) {
  return {
    id,
    displayName: id,
    userPrincipalName: `${id}#EXT#@contoso.test`,
    mail: `${id}@fabrikam.test`,
    userType: "Guest",
    externalUserState: "PendingAcceptance",
    createdDateTime: created,
    externalUserStateChangeDateTime: stateChanged,
  };
}

const GUESTS = [
  guest("anna", daysAgo(45), daysAgo(40)), // pending 40 days by its state change
  guest("reset", daysAgo(300), daysAgo(10)), // redemption reset 10 days ago
  guest("bert", daysAgo(60), null), // no state change date: falls back to creation
  guest("fresh", daysAgo(20), daysAgo(20)), // inside the default 28 days
];

describe("Pending Guest Cleanup", () => {
  let calls: { url: string; method: string }[];
  let usersUrl: string;

  beforeEach(() => {
    calls = [];
    usersUrl = "";
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init: RequestInit = {}) => {
        const method = init.method || "GET";
        calls.push({ url, method });
        if (method === "DELETE") return new Response(null, { status: 204 });
        if (url.includes("/users?")) {
          usersUrl = decodeURIComponent(url);
          return Response.json({ value: GUESTS });
        }
        // No sponsor anywhere, and no fallback recipient: no mail is due.
        return Response.json({ value: [] });
      }),
    );
  });
  afterEach(() => vi.unstubAllGlobals());

  let sent: { to?: unknown; subject: string; body: string }[] = [];
  const context = () => ({
    authMode: "app-registration",
    sendMail: async (mail: { subject: string; body: string }) => {
      sent.push(mail);
    },
    sendDryRunPreview: false,
    previewRecipients: [] as string[],
    brandVars: buildBrandVariables({}),
  });
  const deleted = () =>
    calls.filter((c) => c.method === "DELETE").map((c) => c.url.replace(/^.*\/users\//, ""));

  it("defaults to a 28-day window", () => {
    const param = getTemplate("pending-guest-cleanup").parameters.find(
      (p: { key: string }) => p.key === "pendingThresholdDays",
    );
    expect(param.defaultValue).toBe(28);
  });

  it("counts from the last change of the invitation state, else the creation date", async () => {
    await executeAutomation(getTemplate("pending-guest-cleanup"), { pendingThresholdDays: 28, fallbackRecipient: "" }, "token", "live", context());

    expect(usersUrl).toContain("externalUserStateChangeDateTime");
    expect(deleted().sort()).toEqual(["anna", "bert"]);
  });

  it("dates the mail from the same day the window counted from", async () => {
    sent = [];
    await executeAutomation(
      getTemplate("pending-guest-cleanup"),
      { pendingThresholdDays: 28, fallbackRecipient: "iam@contoso.test" },
      "token",
      "live",
      context(),
    );

    const anna = sent.find((m) => m.body.includes("anna@fabrikam.test"));
    expect(anna?.body).toContain("(40 days ago)");
    expect(anna?.body).toContain("28-day acceptance window");
  });

  it("deletes nothing in a Dry Run", async () => {
    const result = await executeAutomation(getTemplate("pending-guest-cleanup"), { pendingThresholdDays: 28, fallbackRecipient: "" }, "token", "dry-run", context());

    expect(deleted()).toEqual([]);
    const names = result.actions.map((a: { resourceName?: string; resourceIdentifier?: string }) => a.resourceName ?? a.resourceIdentifier);
    expect(names.join(",")).toMatch(/anna/);
    expect(names.join(",")).not.toMatch(/reset|fresh/);
  });
});

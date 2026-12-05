/**
 * Tests for the App Owner Attestation run (runAppOwnerAttestation in
 * automation-engine.cjs), with the Graph read injected and a recording
 * sendMail — no network.
 *
 * Pinned here: the refusals that stop a run before anything is sent; that a
 * Dry Run previews exactly one sample digest plus the identity-team list to
 * the preview recipients and stores nothing; that Live stores the campaign
 * before its first mail, mails one digest per reachable owner, records every
 * accepted send, retries only what failed and reads nothing when nothing is
 * due; that reminders reach today's owners of unanswered apps only, once per
 * reminder day and only the latest after a pause; that the final notice, the
 * deactivation (the exact v1.0 PATCH, through a stubbed fetch), the
 * "Deactivated" mail and the deadline report happen when due and only then —
 * never in a Dry Run, never under a test redirect; that tenant text
 * reaches the mail escaped; and, through the exclusion list it shares with
 * the older app jobs, that no app job asks about,
 * mails about or disables IDemFlow's own app registration — also one a
 * running campaign took in before it counted as IDemFlow's.
 */
import { describe, it, expect, afterAll, beforeEach, afterEach, vi } from "vitest";
import { mkdtempSync, rmSync, existsSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// The template store path is resolved at module load (the engine requires
// notification-templates.cjs), so DATA_DIR must point at a throwaway
// directory first — hence require() rather than a hoisted import.
const dir = mkdtempSync(join(tmpdir(), "idemflow-attestation-run-"));
process.env.DATA_DIR = dir;
const { runAppOwnerAttestation, buildExclusionMatcher, ownerSignInGap, executeAutomation } = require("../automation-engine.cjs");
const { getTemplate } = require("../automation-templates.cjs");
const { createAttestationStore, summarizeCampaign } = require("../app-attestation.cjs");
const { createCleanupRecordsStore } = require("../cleanup-records.cjs");
const {
  getNotificationTemplate,
  buildBrandVariables,
  renderTemplate,
  renderNotificationTemplate,
  DEFAULT_ENVELOPE_BODY,
  LAYOUT_SAMPLE_VARS,
} = require("../notification-templates.cjs");

afterAll(() => rmSync(dir, { recursive: true, force: true }));

const ACTION_STEP = { type: "action", actionId: "app-owner-attestation", templateKey: "app-attestation-start" };
const PARAMETERS = {
  campaignIntervalMonths: 6,
  responseDeadlineDays: 30,
  reminderDays: "7, 14",
  deactivateWhenNoAnswer: true,
  excludedApps: "",
  fallbackRecipient: "iam-team@contoso.test",
};
const NOW = new Date("2026-10-17T03:00:00Z");

/** A user owner as the Graph $expand returns it */
function user(id: string, fields: Record<string, unknown> = {}) {
  return {
    "@odata.type": "#microsoft.graph.user",
    id,
    displayName: id,
    accountEnabled: true,
    mail: `${id}@contoso.test`,
    ...fields,
  };
}

/** An app registration with its owners */
function app(id: string, displayName: string, owners: unknown[], fields: Record<string, unknown> = {}) {
  return { id, appId: `00000000-0000-4000-8000-00000000000${id}`, displayName, signInAudience: "AzureADMyOrg", createdDateTime: "2025-01-01T00:00:00Z", owners, ...fields };
}

/**
 * The tenant: alice owns two apps (one multi-tenant, with a hostile name),
 * bob is reachable through otherMails only, and two apps have nobody to ask.
 */
const TENANT_APPS = [
  app("1", "Payroll", [user("alice"), user("bob", { mail: null, otherMails: ["bob.office@contoso.test"] })]),
  app("2", "<script>alert(1)</script>", [user("alice")], { signInAudience: "AzureADMultipleOrgs" }),
  app("3", "Lonely", [
    user("carol", { accountEnabled: false }),
    { "@odata.type": "#microsoft.graph.servicePrincipal", id: "sp", displayName: "Pipeline" },
  ]),
  app("4", "Nobody", []),
];

type SentMail = { to: string; subject: string; body: string };

let storeCount = 0;

/** The engine context server.cjs builds, with a recording sendMail and its own store file */
function contextWith(overrides: Record<string, unknown> = {}) {
  const sent: SentMail[] = [];
  const storeFile = join(dir, `store-${++storeCount}.json`);
  const store = createAttestationStore(storeFile);
  const context = {
    authMode: "app-registration",
    idemflowUrl: "https://idemflow.contoso.test/",
    ownerSignInGap: "",
    automationId: "auto-1",
    automationName: "App Owner Attestation",
    attestationStore: store,
    // The older app jobs record what they disable (ADR 0020).
    cleanupRecords: createCleanupRecordsStore(join(dir, `records-${storeCount}.json`)),
    sendMail: async (mail: SentMail) => {
      sent.push(mail);
    },
    sendDryRunPreview: false,
    previewRecipients: [] as string[],
    senderMailbox: "noreply@contoso.test",
    teamName: "IAM Team",
    brandVars: buildBrandVariables({}),
    ...overrides,
  };
  return { context, sent, store, storeFile };
}

/** One run with a counting reader over `apps` */
async function run(
  mode: "live" | "dry-run",
  context: Record<string, unknown>,
  { apps = TENANT_APPS, parameters = PARAMETERS }: { apps?: unknown[]; parameters?: Record<string, unknown> } = {},
) {
  const readApps = vi.fn(async () => structuredClone(apps));
  const result = await runAppOwnerAttestation({ actionStep: ACTION_STEP, parameters, token: "token", mode, context, readApps });
  return { result, readApps };
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
});
afterEach(() => vi.useRealTimers());

describe("refusals — nothing read, nothing sent", () => {
  it("refuses a Live run in delegated mode", async () => {
    const { context, sent } = contextWith({ authMode: "delegated" });
    const { result, readApps } = await run("live", context);
    expect(result.status).toBe("failed");
    expect(result.actions[0].error).toMatch(/delegated mode/);
    expect(readApps).not.toHaveBeenCalled();
    expect(sent).toEqual([]);
  });

  it.each(["", "not a url", "https://idemflow.contoso.test/?x=1"])("refuses Live with IDemFlow URL %j", async (url) => {
    const { context, sent, storeFile } = contextWith({ idemflowUrl: url });
    const { result, readApps } = await run("live", context);
    expect(result.status).toBe("failed");
    expect(result.actions[0].error).toMatch(/Set the IDemFlow URL/);
    expect(readApps).not.toHaveBeenCalled();
    expect(sent).toEqual([]);
    expect(existsSync(storeFile)).toBe(false);
  });

  it("refuses Live without the owner sign-in, naming what is wrong; a Dry Run still works", async () => {
    const { context, sent, storeFile } = contextWith({ ownerSignInGap: "ENTRA_SELF_SERVICE_CLIENT_ID equals ENTRA_CLIENT_ID" });
    const { result, readApps } = await run("live", context);
    expect(result.status).toBe("failed");
    expect(result.actions[0].error).toMatch(/^Owners cannot sign in to answer \(ENTRA_SELF_SERVICE_CLIENT_ID equals ENTRA_CLIENT_ID\)\./);
    expect(result.actions[0].error).toMatch(/Nothing was sent\.$/);
    expect(readApps).not.toHaveBeenCalled();
    expect(sent).toEqual([]);
    expect(existsSync(storeFile)).toBe(false);
    expect((await run("dry-run", context)).result.status).toBe("success");
  });

  it("refuses Live when the context carries no owner sign-in result at all", async () => {
    const { context, sent } = contextWith({ ownerSignInGap: undefined });
    const { result, readApps } = await run("live", context);
    expect(result.status).toBe("failed");
    expect(result.actions[0].error).toMatch(/the owner sign-in was not checked/);
    expect(readApps).not.toHaveBeenCalled();
    expect(sent).toEqual([]);
  });

  it("counts the owner sign-in as configured only when all three env values are GUIDs and the two client ids differ", () => {
    const tenant = "11111111-2222-3333-4444-555555555555";
    const client = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";
    const selfService = "bbbbbbbb-bbbb-cccc-dddd-eeeeeeeeeeee";
    expect(ownerSignInGap(tenant, client, selfService)).toBe("");
    for (const [t, c, ss, missing] of [
      [undefined, client, selfService, "ENTRA_TENANT_ID"],
      [tenant, "", selfService, "ENTRA_CLIENT_ID"],
      ["   ", client, selfService, "ENTRA_TENANT_ID"],
      [tenant, "  \t", selfService, "ENTRA_CLIENT_ID"],
      ["contoso.onmicrosoft.com", client, selfService, "ENTRA_TENANT_ID"],
      [tenant, "my-client-id", selfService, "ENTRA_CLIENT_ID"],
      [` ${tenant}`, client, selfService, "ENTRA_TENANT_ID"],
      [tenant, `${client}\n`, selfService, "ENTRA_CLIENT_ID"],
      [tenant, client, "", "ENTRA_SELF_SERVICE_CLIENT_ID"],
      [tenant, client, undefined, "ENTRA_SELF_SERVICE_CLIENT_ID"],
      [tenant, client, "my-self-service-id", "ENTRA_SELF_SERVICE_CLIENT_ID"],
      ["", "", "", "ENTRA_TENANT_ID, ENTRA_CLIENT_ID, ENTRA_SELF_SERVICE_CLIENT_ID"],
    ]) {
      expect(ownerSignInGap(t, c, ss)).toBe(`not set, or not a GUID: ${missing}`);
    }
    // A copied admin id would collapse the two audiences: owners could not sign in.
    expect(ownerSignInGap(tenant, client, client)).toBe("ENTRA_SELF_SERVICE_CLIENT_ID equals ENTRA_CLIENT_ID");
  });

  it("refuses invalid parameters", async () => {
    const { context, sent } = contextWith();
    const { result, readApps } = await run("live", context, { parameters: { ...PARAMETERS, campaignIntervalMonths: 0 } });
    expect(result.status).toBe("failed");
    expect(result.actions[0].error).toMatch(/interval/);
    expect(readApps).not.toHaveBeenCalled();
    expect(sent).toEqual([]);
  });

  it("refuses a deadline that would run into the next campaign", async () => {
    const { context, sent, storeFile } = contextWith();
    const { result } = await run("live", context, {
      parameters: { ...PARAMETERS, campaignIntervalMonths: 1, responseDeadlineDays: 30 },
    });
    expect(result.status).toBe("failed");
    expect(result.actions[0].error).toMatch(/two days before the next campaign/);
    expect(sent).toEqual([]);
    expect(existsSync(storeFile)).toBe(false);
  });

  it("sends and stores nothing when the read fails", async () => {
    const { context, sent, storeFile } = contextWith();
    const readApps = vi.fn(async () => {
      throw new Error("Graph GET /applications → 403");
    });
    const result = await runAppOwnerAttestation({
      actionStep: ACTION_STEP,
      parameters: PARAMETERS,
      token: "token",
      mode: "live",
      context,
      readApps,
    });
    expect(result.status).toBe("failed");
    expect(result.actions[0].error).toMatch(/could not be read, so nothing was sent.*403/);
    expect(sent).toEqual([]);
    expect(existsSync(storeFile)).toBe(false);
  });
});

describe("Dry Run", () => {
  it("previews one sample digest and the identity-team list, and stores nothing", async () => {
    const { context, sent } = contextWith({ sendDryRunPreview: true, previewRecipients: ["preview@contoso.test"] });
    const before = readdirSync(dir).length;
    const { result } = await run("dry-run", context);

    expect(sent.map((m) => m.to)).toEqual(["preview@contoso.test", "preview@contoso.test"]);
    expect(sent.every((m) => m.subject.startsWith("[DRY RUN PREVIEW] "))).toBe(true);
    // alice sorts first: her digest is the sample, bob is only listed.
    expect(sent[0].body).toContain("alice@contoso.test");
    expect(sent[1].subject).toContain("App registrations without a reachable owner: 2");
    const labels = result.actions.map((a: { action: string }) => a.action);
    expect(labels).toContain("[DRY RUN] Would send the campaign mail (1 app) to bob");
    expect(labels[0]).toMatch(/^\[DRY RUN\] Would start a campaign: 4 apps, 2 owners to mail, 2 apps without a reachable owner/);
    expect(result.processedCount).toBe(4);
    expect(result.driftState).toBeUndefined();
    // No store file was written — not even through another path.
    expect(readdirSync(dir).length).toBe(before);
  });

  it("works without a store, without an IDemFlow URL and in delegated mode", async () => {
    const { context, sent } = contextWith({
      authMode: "delegated",
      idemflowUrl: "",
      attestationStore: undefined,
      sendDryRunPreview: true,
      previewRecipients: ["preview@contoso.test"],
    });
    const { result } = await run("dry-run", context);
    expect(result.status).toBe("success");
    expect(result.actions[1].action).toMatch(/No IDemFlow URL is set/);
    // dropEmptyLinks removed the dead buttons.
    expect(sent[0].body).not.toContain('href=""');
    expect(sent[0].body).not.toContain("Review my apps");
  });

  it("sends nothing without preview recipients", async () => {
    const { context, sent } = contextWith();
    const { result } = await run("dry-run", context);
    expect(sent).toEqual([]);
    expect(result.status).toBe("success");
  });
});

describe("Live", () => {
  it("stores the campaign before the first mail and mails one digest per reachable owner", async () => {
    const { context, sent, store } = contextWith({
      sendMail: async (mail: SentMail) => {
        // The campaign must already be on disk when the first mail leaves.
        expect(store.read("auto-1")).not.toBeNull();
        sent.push(mail);
      },
    });
    const { result } = await run("live", context);

    expect(sent.map((m) => m.to)).toEqual(["alice@contoso.test", "bob.office@contoso.test", "iam-team@contoso.test"]);
    const alice = sent[0];
    expect(alice.subject).toBe("Please confirm your app registrations by 2026-11-16");
    expect(alice.body).toContain("Payroll");
    expect(alice.body).toContain("Multi-tenant: deactivating affects every tenant");
    expect(alice.body).toContain('href="https://idemflow.contoso.test/me/apps"');
    expect(alice.body).toContain("are deactivated on 2026-11-17");
    expect(sent[1].body).toContain("Payroll");
    expect(sent[1].body).not.toContain("alert(1)");
    // The identity team gets the two apps nobody can be asked about, with why.
    const team = sent[2];
    expect(team.body).toContain("Lonely");
    expect(team.body).toContain("carol (disabled) · Pipeline (service principal)");
    expect(team.body).toContain("No owner");
    expect(team.body).toContain('href="https://idemflow.contoso.test/automations/auto-1?tab=campaign"');
    // The apps form a table; only the identity team's has an owners column.
    expect(alice.body).toContain(">App registration</th>");
    expect(alice.body).not.toContain(">Owners</th>");
    expect(team.body).toContain(">Owners</th>");

    const { campaign } = store.read("auto-1");
    // Each accepted mail is recorded on every app it named.
    expect(Object.keys(campaign.apps["1"].mails).sort()).toEqual(["alice", "bob"]);
    expect(Object.keys(campaign.apps["2"].mails)).toEqual(["alice"]);
    expect(campaign.apps["3"].reportedToIdentityTeam).toBe(NOW.toISOString());
    expect(campaign.apps["4"].reportedToIdentityTeam).toBe(NOW.toISOString());
    expect(JSON.stringify(campaign)).not.toContain("@contoso.test");
    expect(result.status).toBe("success");
    expect(result.processedCount).toBe(4);
  });

  it("retries only the mail that failed, then reads nothing once nothing is due", async () => {
    let failBob = true;
    const { context, sent, store } = contextWith({
      sendMail: async (mail: SentMail) => {
        if (failBob && mail.to.startsWith("bob")) throw new Error("Graph sendMail 503");
        sent.push(mail);
      },
    });
    const first = await run("live", context);
    expect(first.result.status).toBe("partial");
    expect(Object.keys(store.read("auto-1").campaign.apps["1"].mails)).toEqual(["alice"]);

    failBob = false;
    sent.length = 0;
    const second = await run("live", context);
    expect(sent.map((m) => m.to)).toEqual(["bob.office@contoso.test"]);
    expect(second.result.actions[0].action).toMatch(/is running — sending the campaign mail to 1 owner/);

    sent.length = 0;
    const third = await run("live", context);
    expect(sent).toEqual([]);
    expect(third.readApps).not.toHaveBeenCalled();
    expect(third.result.processedCount).toBe(0);
    expect(third.result.actions[0].action).toBe(
      "Campaign of 2026-10-17 is running; next campaign starts 2027-04-17. Nothing due today.",
    );
  });

  it("starts the next campaign once the interval is over", async () => {
    const { context, sent, store } = contextWith();
    await run("live", context);
    vi.setSystemTime(new Date("2027-04-17T03:00:00Z"));
    sent.length = 0;
    await run("live", context);
    expect(store.read("auto-1").campaign.startedOn).toBe("2027-04-17");
    expect(sent).toHaveLength(3);
  });

  it("records nothing under a test redirect — the owners were never told", async () => {
    const { context, sent, store } = contextWith({ testRecipient: "me@contoso.test" });
    await run("live", context);
    expect(sent.every((m) => m.to === "me@contoso.test")).toBe(true);
    const { campaign } = store.read("auto-1");
    for (const app of Object.values(campaign.apps) as { mails: object; reportedToIdentityTeam: unknown }[]) {
      expect(app.mails).toEqual({});
      expect(app.reportedToIdentityTeam).toBeNull();
    }
  });

  it("hands an app to the identity team when its last reachable owner is gone before the retry", async () => {
    let failBob = true;
    const { context, sent, store } = contextWith({
      sendMail: async (mail: SentMail) => {
        if (failBob && mail.to.startsWith("bob")) throw new Error("Graph sendMail 503");
        sent.push(mail);
      },
    });
    // bob is the only owner of "Solo"; his mail fails.
    const apps = [...TENANT_APPS, app("5", "Solo", [user("bob", { mail: null, otherMails: ["bob.office@contoso.test"] })])];
    await run("live", context, { apps });
    expect(store.read("auto-1").campaign.apps["5"].mails).toEqual({});

    // By the next run bob was disabled: nobody can be asked about Solo now.
    failBob = false;
    sent.length = 0;
    const later = apps.map((a) =>
      (a as { id: string }).id === "5" ? app("5", "Solo", [user("bob", { accountEnabled: false })]) : a,
    );
    const { result } = await run("live", context, { apps: later });
    const team = sent.find((m) => m.to === "iam-team@contoso.test");
    expect(team?.body).toContain("Solo");
    // Only the newly unreachable app — the start list already named Lonely and Nobody.
    expect(team?.body).not.toContain("Lonely");
    const solo = store.read("auto-1").campaign.apps["5"];
    expect(solo.owners).toEqual([{ id: "bob", displayName: "bob", reachable: false, reason: "disabled" }]);
    expect(solo.reportedToIdentityTeam).toBe(NOW.toISOString());
    expect(result.actions[0].action).toMatch(/1 app without a reachable owner for the identity team/);
  });

  it("counts an owner as mailed only about the apps the mail named", async () => {
    let failBob = true;
    const { context, store } = contextWith({
      sendMail: async (mail: SentMail) => {
        if (failBob && mail.to.startsWith("bob")) throw new Error("Graph sendMail 503");
      },
    });
    // bob owns Payroll and Ledger; his start mail fails.
    const apps = [...TENANT_APPS, app("6", "Ledger", [user("bob", { mail: null, otherMails: ["bob.office@contoso.test"] })])];
    await run("live", context, { apps });
    // Before the retry bob leaves Ledger (alice takes it over and was mailed already for her own apps).
    failBob = false;
    const later = apps.map((a) => ((a as { id: string }).id === "6" ? app("6", "Ledger", [user("alice")]) : a));
    await run("live", context, { apps: later });
    const { campaign } = store.read("auto-1");
    expect(Object.keys(campaign.apps["1"].mails).sort()).toEqual(["alice", "bob"]);
    // bob was never mailed about Ledger; alice, its new owner, was.
    expect(Object.keys(campaign.apps["6"].mails)).toEqual(["alice"]);
  });

  it("drops an app excluded during the campaign on the next run, without reading the tenant", async () => {
    const { context, sent, store } = contextWith();
    await run("live", context);
    sent.length = 0;
    const { result, readApps } = await run("live", context, { parameters: { ...PARAMETERS, excludedApps: "00000000-0000-4000-8000-000000000001" } });
    expect(readApps).not.toHaveBeenCalled();
    expect(sent).toEqual([]);
    expect(store.read("auto-1").campaign.apps["1"]).toBeUndefined();
    expect(result.actions.map((a: { action: string }) => a.action)).toContain("Protected — matched exclusion list (appId 00000000-0000-4000-8000-000000000001)");
  });

  it("drops a waiting app that was deleted from the tenant before the retry", async () => {
    let failBob = true;
    const { context, sent, store } = contextWith({
      sendMail: async (mail: SentMail) => {
        if (failBob && mail.to.startsWith("bob")) throw new Error("Graph sendMail 503");
        sent.push(mail);
      },
    });
    await run("live", context);
    // Payroll (bob still waits for it) is deleted before the next run.
    failBob = false;
    const { result } = await run("live", context, { apps: TENANT_APPS.filter((a) => (a as { id: string }).id !== "1") });
    expect(store.read("auto-1").campaign.apps["1"]).toBeUndefined();
    expect(result.actions.map((a: { action: string }) => a.action)).toContain("No longer in the tenant — left the campaign");
    // Nothing is left to retry: the next run reads nothing.
    const after = await run("live", context);
    expect(after.readApps).not.toHaveBeenCalled();
  });

  it("fails closed when the campaign store cannot be read", async () => {
    const { context, sent, storeFile } = contextWith();
    writeFileSync(storeFile, "{not json");
    const { result, readApps } = await run("live", context);
    expect(result.status).toBe("failed");
    expect(result.actions[0].error).toMatch(/cannot be read, so nothing was sent/);
    expect(readApps).not.toHaveBeenCalled();
    expect(sent).toEqual([]);
  });

  it("stops when the job is deleted while the tenant is being read", async () => {
    let failBob = true;
    const { context, sent, store } = contextWith({
      sendMail: async (mail: SentMail) => {
        if (failBob && mail.to.startsWith("bob")) throw new Error("Graph sendMail 503");
        sent.push(mail);
      },
    });
    await run("live", context);
    failBob = false;
    sent.length = 0;
    const readApps = vi.fn(async () => {
      store.remove("auto-1"); // the delete route, during the read
      return structuredClone(TENANT_APPS);
    });
    const result = await runAppOwnerAttestation({ actionStep: ACTION_STEP, parameters: PARAMETERS, token: "token", mode: "live", context, readApps });
    expect(result.status).toBe("failed");
    expect(result.actions[0].error).toMatch(/campaign is gone/);
    expect(sent).toEqual([]);
  });

  it("records a failed row when nobody is set to receive the identity-team list", async () => {
    const { context, sent } = contextWith();
    const { result } = await run("live", context, { parameters: { ...PARAMETERS, fallbackRecipient: "" } });
    expect(sent).toHaveLength(2);
    expect(result.status).toBe("partial");
    const row = result.actions.find((a: { resourceName: string }) => a.resourceName === "Identity team");
    expect(row.error).toBe("No identity-team recipients are set, so 2 apps without a reachable owner were reported to nobody.");
  });

  it("lists excluded and too-young apps apart, and asks nobody about them", async () => {
    const { context, sent } = contextWith();
    const apps = [
      ...TENANT_APPS,
      app("5", "Fresh", [user("dave")], { createdDateTime: "2026-10-10T00:00:00Z" }),
      app("6", "Critical HR", [user("erin")]),
    ];
    const { result } = await run("live", context, { apps, parameters: { ...PARAMETERS, excludedApps: "00000000-0000-4000-8000-000000000006" } });
    expect(sent.map((m) => m.to)).not.toContain("dave@contoso.test");
    expect(sent.map((m) => m.to)).not.toContain("erin@contoso.test");
    const labels = result.actions.map((a: { action: string }) => a.action);
    expect(labels).toContain("Protected — matched exclusion list (appId 00000000-0000-4000-8000-000000000006)");
    expect(labels).toContain("1 app younger than 30 days joins the next campaign");
    // The history's disable icon keys on "disable": owner reasons avoid it there.
    expect(labels.filter((l: string) => l.startsWith("No reachable owner"))).toEqual([
      "No reachable owner — listed for the identity team. Owners: carol (sign-in blocked) · Pipeline (service principal)",
      "No reachable owner — listed for the identity team. Owners: none",
    ]);
  });

  it("leaves IDemFlow's own app registration out of the campaign, whatever the exclusion list says", async () => {
    const { context, sent, store } = contextWith({ ownAppIds: ["ABCDEF00-0000-4000-8000-000000000007"] });
    const apps = [...TENANT_APPS, app("7", "IDemFlow", [user("frank")], { appId: "abcdef00-0000-4000-8000-000000000007" })];
    const { result } = await run("live", context, { apps });
    const campaign = store.read("auto-1").campaign;
    expect(campaign.apps["1"]).toBeDefined();
    expect(campaign.apps["7"]).toBeUndefined();
    expect(sent.map((m) => m.to)).not.toContain("frank@contoso.test");
    expect(result.actions.map((a: { action: string }) => a.action)).toContain("Protected — IDemFlow's own app registration");
  });

  it("asks nobody about an app that is already deactivated, and says so in the history", async () => {
    const { context, sent, store } = contextWith();
    const apps = [...TENANT_APPS, app("5", "Retired", [user("dave")], { isDisabled: true })];
    const { result } = await run("live", context, { apps });
    expect(sent.map((m) => m.to)).not.toContain("dave@contoso.test");
    expect(store.read("auto-1").campaign.apps["5"]).toBeUndefined();
    expect(result.actions.map((a: { action: string }) => a.action)).toContain(
      "1 app already deactivated is not part of the campaign",
    );
  });

  it("starts a job saved without reminder days with none", async () => {
    const { context, store } = contextWith();
    const { reminderDays: _omit, ...saved } = PARAMETERS;
    const { result } = await run("live", context, { parameters: saved });
    expect(result.status).toBe("success");
    expect(store.read("auto-1").campaign.reminderDays).toEqual([]);
  });
});

describe("reminders", () => {
  /** Jump the clock to this UTC day of the campaign started on NOW */
  const onDay = (date: string) => vi.setSystemTime(new Date(`${date}T03:00:00Z`));

  it("reminds today's owners of unanswered apps on day 7, and nothing twice on a same-day rerun", async () => {
    const { context, sent, store } = contextWith();
    await run("live", context);
    // alice answered for the multi-tenant app; dave became an owner of Payroll.
    store.recordAnswer("auto-1", "2", { value: "kept", byId: "alice", byName: "alice", at: NOW.toISOString() }, "2026-10-17");
    const later = TENANT_APPS.map((a) =>
      (a as { id: string }).id === "1" ? app("1", "Payroll", [...(a as { owners: unknown[] }).owners, user("dave")]) : a,
    );

    onDay("2026-10-24");
    sent.length = 0;
    const { result } = await run("live", context, { apps: later });
    expect(sent.map((m) => m.to)).toEqual(["alice@contoso.test", "bob.office@contoso.test", "dave@contoso.test"]);
    for (const mail of sent) {
      expect(mail.subject).toBe("Reminder: please confirm your app registrations by 2026-11-16");
      expect(mail.body).toContain("Payroll");
      // The answered app is not listed again.
      expect(mail.body).not.toContain("alert(1)");
      expect(mail.subject + mail.body).not.toContain("{{");
    }
    expect(sent[0].body).toContain("Your answer is still missing");
    expect(sent[0].body).toContain('href="https://idemflow.contoso.test/me/apps"');
    expect(result.actions[0].action).toBe(
      "Campaign of 2026-10-17 is running — reminder of day 7 to 3 owners of apps still waiting for an answer",
    );
    expect(result.actions.map((a: { action: string }) => a.action)).toContain("Reminder of day 7 (1 app)");
    const { campaign } = store.read("auto-1");
    expect(Object.keys(campaign.apps["1"].mails).sort()).toEqual(["alice", "bob", "dave"]);
    expect(campaign.apps["1"].mails.dave).toEqual({ "reminder-7": "2026-10-24T03:00:00.000Z" });
    expect(campaign.apps["2"].mails.alice["reminder-7"]).toBeUndefined();
    // The stored owners follow today's read.
    expect(campaign.apps["1"].owners.map((o: { id: string }) => o.id)).toEqual(["alice", "bob", "dave"]);

    sent.length = 0;
    const again = await run("live", context, { apps: later });
    expect(sent).toEqual([]);
    expect(again.readApps).not.toHaveBeenCalled();
    expect(again.result.actions[0].action).toMatch(/Nothing due today/);
  });

  it("reads the tenant on a reminder day even with no stored owner left to remind, and finds a new owner", async () => {
    const { context, sent, store } = contextWith();
    await run("live", context);
    // Every app someone could be asked about is answered; "Nobody" has no owner at all.
    for (const id of ["1", "2"]) {
      store.recordAnswer("auto-1", id, { value: "kept", byId: "alice", byName: "alice", at: NOW.toISOString() }, "2026-10-17");
    }
    // Meanwhile the identity team gave "Nobody" an owner.
    const later = TENANT_APPS.map((a) => ((a as { id: string }).id === "4" ? app("4", "Nobody", [user("erin")]) : a));

    onDay("2026-10-24");
    sent.length = 0;
    const { readApps } = await run("live", context, { apps: later });
    expect(readApps).toHaveBeenCalledTimes(1);
    expect(sent.map((m) => m.to)).toEqual(["erin@contoso.test"]);
    expect(sent[0].body).toContain("Nobody");
    const { campaign } = store.read("auto-1");
    expect(campaign.apps["4"].owners.map((o: { id: string }) => o.id)).toEqual(["erin"]);
    expect(campaign.reminderRuns["7"]).toBe("2026-10-24T03:00:00.000Z");

    // The day's run is done: a rerun reads nothing.
    const again = await run("live", context, { apps: later });
    expect(again.readApps).not.toHaveBeenCalled();
  });

  it("drops an unanswered app deactivated outside the campaign, and mails nobody about it", async () => {
    const { context, sent, store } = contextWith();
    await run("live", context);
    // Before day 7 somebody deactivated Payroll in Entra without answering.
    const later = TENANT_APPS.map((a) => ((a as { id: string }).id === "1" ? { ...(a as object), isDisabled: true } : a));
    onDay("2026-10-24");
    sent.length = 0;
    const { result } = await run("live", context, { apps: later });
    expect(store.read("auto-1").campaign.apps["1"]).toBeUndefined();
    for (const mail of sent) expect(mail.body).not.toContain("Payroll");
    expect(result.actions.map((a: { action: string }) => a.action)).toContain("Deactivated outside the campaign — left the campaign");
  });

  it("after a pause sends only the latest reminder due", async () => {
    const { context, sent, store } = contextWith();
    await run("live", context);
    onDay("2026-11-07"); // day 21: the reminders of day 7 and 14 were both missed
    sent.length = 0;
    await run("live", context);
    expect(sent.map((m) => m.to)).toEqual(["alice@contoso.test", "bob.office@contoso.test"]);
    const mails = store.read("auto-1").campaign.apps["1"].mails;
    expect(Object.keys(mails.alice).sort()).toEqual(["reminder-14", "start"]);
  });

  it("replaces the start-mail retry on a reminder day; the reminder counts as asked", async () => {
    let failBob = true;
    const { context, sent, store } = contextWith({
      sendMail: async (mail: SentMail) => {
        if (failBob && mail.to.startsWith("bob")) throw new Error("Graph sendMail 503");
        sent.push(mail);
      },
    });
    await run("live", context);
    failBob = false;
    onDay("2026-10-24");
    sent.length = 0;
    await run("live", context);
    // bob gets the reminder, not the start mail as well.
    expect(sent.filter((m) => m.to.startsWith("bob")).map((m) => m.subject)).toEqual([
      "Reminder: please confirm your app registrations by 2026-11-16",
    ]);
    expect(store.read("auto-1").campaign.apps["1"].mails.bob).toEqual({ "reminder-7": "2026-10-24T03:00:00.000Z" });
    // Nothing is owed any more the next day.
    onDay("2026-10-25");
    sent.length = 0;
    const next = await run("live", context);
    expect(next.readApps).not.toHaveBeenCalled();
    expect(sent).toEqual([]);
  });
});

type GraphCall = { url: string; method: string; auth: string; body: unknown };

/**
 * Graph for the deactivation: every request the engine sends through fetch
 * is recorded (the reads are injected, so only the PATCH comes here) and
 * answered with `status(url)` — 204, or a Graph error body.
 */
function stubGraph(status: (url: string) => number = () => 204) {
  const calls: GraphCall[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init: RequestInit) => {
      calls.push({
        url,
        method: String(init.method),
        auth: String((init.headers as Record<string, string>).Authorization),
        body: JSON.parse(String(init.body)),
      });
      const s = status(url);
      const body = s < 300 ? null : JSON.stringify({ error: { code: "Authorization_RequestDenied", message: "Insufficient privileges" } });
      return new Response(body, { status: s });
    }),
  );
  return calls;
}

describe("final notice, deactivation and deadline report", () => {
  /** Jump the clock to this UTC day of the campaign started on NOW (day 30 is 2026-11-16) */
  const onDay = (date: string) => vi.setSystemTime(new Date(`${date}T03:00:00Z`));
  const KEPT = { value: "kept", byId: "alice", byName: "alice", at: NOW.toISOString() };
  const LAST_CALL = "Last call: please confirm your app registrations today";
  const PATCH_1 = { url: "https://graph.microsoft.com/v1.0/applications/1", method: "PATCH", auth: "Bearer token", body: { isDisabled: true } };
  let graph: GraphCall[];
  beforeEach(() => {
    graph = stubGraph();
  });
  afterEach(() => vi.unstubAllGlobals());

  /** A campaign started on NOW whose final notice went out on day 30 */
  async function pastFinalNotice(context: Record<string, unknown>, parameters = PARAMETERS) {
    await run("live", context, { parameters });
    onDay("2026-11-16");
    await run("live", context, { parameters });
  }

  it("on the deadline day the final notice replaces reminders and start-mail retries, for unanswered apps only", async () => {
    let failBob = true;
    const { context, sent, store } = contextWith({
      sendMail: async (mail: SentMail) => {
        if (failBob && mail.to.startsWith("bob")) throw new Error("Graph sendMail 503");
        sent.push(mail);
      },
    });
    await run("live", context);
    store.recordAnswer("auto-1", "2", KEPT, "2026-10-17");
    failBob = false;
    onDay("2026-11-16");
    sent.length = 0;
    const { result } = await run("live", context);

    // bob, whose start mail failed, gets the final notice — not the start mail as well.
    expect(sent.map((m) => [m.to, m.subject])).toEqual([
      ["alice@contoso.test", LAST_CALL],
      ["bob.office@contoso.test", LAST_CALL],
    ]);
    for (const mail of sent) {
      expect(mail.body).toContain("Today is the last day to answer");
      expect(mail.body).toContain("Payroll");
      expect(mail.body).not.toContain("alert(1)"); // answered
      expect(mail.body).toContain("Apps that no owner confirms today are deactivated on 2026-11-17.");
      expect(mail.body).toContain('href="https://idemflow.contoso.test/me/apps"');
      expect(mail.subject + mail.body).not.toContain("{{");
    }
    expect(result.actions[0].action).toBe("Campaign of 2026-10-17 is running, answers were due 2026-11-16 — final notice to 2 owners");
    expect(result.actions.map((a: { action: string }) => a.action)).toContain("Final notice (1 app)");
    const { campaign } = store.read("auto-1");
    expect(campaign.finalRun).toBe("2026-11-16T03:00:00.000Z");
    expect(campaign.apps["1"].mails.bob).toEqual({ final: "2026-11-16T03:00:00.000Z" });
    expect(graph).toEqual([]);

    sent.length = 0;
    const again = await run("live", context);
    expect(again.readApps).not.toHaveBeenCalled();
    expect(sent).toEqual([]);
  });

  it("the day after, deactivates what nobody confirmed (v1.0, app-only), tells its owners and reports once", async () => {
    const { context, sent, store } = contextWith();
    await run("live", context);
    store.recordAnswer("auto-1", "2", KEPT, "2026-10-17");
    onDay("2026-11-16");
    await run("live", context);
    onDay("2026-11-17");
    sent.length = 0;
    const { result } = await run("live", context);

    expect(graph).toEqual([PATCH_1]);
    expect(sent.map((m) => [m.to, m.subject])).toEqual([
      ["alice@contoso.test", "Deactivated: 1 of your app registrations"],
      ["bob.office@contoso.test", "Deactivated: 1 of your app registrations"],
      ["iam-team@contoso.test", "App Owner Attestation results: answers were due 2026-11-16"],
    ]);
    expect(sent[0].body).toContain("Each app registration below was deactivated today because nobody confirmed by 2026-11-16");
    expect(sent[0].body).toContain("Payroll");
    const report = sent[2].body;
    expect(report).toMatch(/Deactivated, no answer<\/td>\s*<td[^>]*>1<\/td>/);
    expect(report).toMatch(/Still open<\/td>\s*<td[^>]*>2<\/td>/);
    // The why-not-deactivated note rides with the still-open list, so a report with none open has neither.
    expect(report).toMatch(/Still open<\/p>\s*<p[^>]*>These were not deactivated/);
    expect(report).toContain("carol (disabled) · Pipeline (service principal)");
    expect(report).toContain('href="https://idemflow.contoso.test/automations/auto-1?tab=campaign"');
    // Both sections are tables with an owners column.
    expect(report.match(/>Owners<\/th>/g)).toHaveLength(2);
    for (const mail of sent) expect(mail.subject + mail.body).not.toContain("{{");

    const labels = result.actions.map((a: { action: string }) => a.action);
    expect(labels[0]).toBe(
      "Campaign of 2026-10-17 is running, answers were due 2026-11-16 — deactivated 1 app nobody confirmed",
    );
    expect(labels).toContain("Deactivated — nobody confirmed it by 2026-11-16");
    expect(labels).toContain("Deactivated mail (1 app)");
    expect(labels).toContain("Deadline report: 1 still needed, 0 deactivated by their owner, 1 deactivated with no answer, 2 still open");
    expect(result.status).toBe("success");
    const { campaign } = store.read("auto-1");
    expect(campaign.apps["1"].deactivatedOn).toBe("2026-11-17T03:00:00.000Z");
    expect(campaign.apps["2"].deactivatedOn).toBeUndefined();
    expect(Object.keys(campaign.apps["1"].mails.alice).sort()).toEqual(["deactivated", "final", "start"]);
    expect(campaign.deadlineReportedOn).toBe("2026-11-17T03:00:00.000Z");

    // Nothing more, later either — even after an owner reactivated the app in Entra.
    onDay("2026-11-20");
    sent.length = 0;
    const later = await run("live", context);
    expect(later.readApps).not.toHaveBeenCalled();
    expect(graph).toHaveLength(1);
    expect(sent).toEqual([]);
  });

  it("after a pause through the deadline the final notice goes out first; deactivation and report follow a day later", async () => {
    const { context, sent } = contextWith();
    await run("live", context);
    onDay("2026-11-19"); // day 33
    sent.length = 0;
    const paused = await run("live", context);
    expect(sent.map((m) => m.subject)).toEqual([LAST_CALL, LAST_CALL]);
    expect(sent[0].body).toContain("are deactivated on 2026-11-20");
    expect(graph).toEqual([]);
    expect(paused.result.actions.map((a: { action: string }) => a.action).join("\n")).not.toContain("Deadline report");

    onDay("2026-11-20");
    sent.length = 0;
    await run("live", context);
    expect(graph.map((c) => c.url)).toEqual([PATCH_1.url, "https://graph.microsoft.com/v1.0/applications/2"]);
    expect(sent.map((m) => [m.to, m.subject])).toEqual([
      ["alice@contoso.test", "Deactivated: 2 of your app registrations"],
      ["bob.office@contoso.test", "Deactivated: 1 of your app registrations"],
      ["iam-team@contoso.test", "App Owner Attestation results: answers were due 2026-11-16"],
    ]);
    // Tenant text stays escaped in the new mails.
    expect(sent[0].body).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(sent[2].body).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    for (const mail of sent) expect(mail.body).not.toContain("<script>");
  });

  it("after a mail outage on the deadline day the report waits until the late final notices' apps are deactivated", async () => {
    let outage = false;
    const { context, sent } = contextWith({
      sendMail: async (mail: SentMail) => {
        if (outage) throw new Error("Graph sendMail 503");
        sent.push(mail);
      },
    });
    await run("live", context);
    outage = true;
    onDay("2026-11-16");
    await run("live", context); // every final notice fails
    outage = false;

    onDay("2026-11-17");
    sent.length = 0;
    const late = await run("live", context);
    expect(sent.map((m) => m.subject)).toEqual([LAST_CALL, LAST_CALL]);
    expect(graph).toEqual([]);
    expect(late.result.actions.map((a: { action: string }) => a.action).join("\n")).not.toContain("Deadline report");

    onDay("2026-11-18");
    sent.length = 0;
    await run("live", context);
    expect(graph.map((c) => c.url)).toContain(PATCH_1.url);
    const report = sent.find((m) => m.to === "iam-team@contoso.test");
    expect(report?.body).toMatch(/Deactivated, no answer<\/td>\s*<td[^>]*>2<\/td>/);
  });

  it("switching deactivation off mid-campaign stops it at once; the report still goes", async () => {
    const { context, sent, store } = contextWith();
    await run("live", context);
    const off = { ...PARAMETERS, deactivateWhenNoAnswer: false };
    onDay("2026-11-16");
    sent.length = 0;
    await run("live", context, { parameters: off });
    expect(sent[0].body).toContain("Apps that no owner confirms today are reported to the identity team.");
    // The campaign forgets its deactivation date, so the tab and the owner page stop showing one.
    expect(store.read("auto-1").campaign.deactivateWhenNoAnswer).toBe(false);
    expect(summarizeCampaign(store.read("auto-1")).campaign.deactivationOn).toBeNull();

    onDay("2026-11-17");
    sent.length = 0;
    const { result } = await run("live", context, { parameters: off });
    expect(graph).toEqual([]);
    expect(sent.map((m) => m.to)).toEqual(["iam-team@contoso.test"]);
    expect(result.actions.map((a: { action: string }) => a.action)).toContain(
      "Deadline report: 0 still needed, 0 deactivated by their owner, 0 deactivated with no answer, 4 still open",
    );
  });

  it("switching it on mid-campaign does not start deactivation", async () => {
    const { context } = contextWith();
    await pastFinalNotice(context, { ...PARAMETERS, deactivateWhenNoAnswer: false });
    onDay("2026-11-17");
    await run("live", context);
    expect(graph).toEqual([]);
  });

  it("deactivates nothing under a test redirect — even with final notices recorded before it was set", async () => {
    const { context, sent, store } = contextWith();
    await pastFinalNotice(context);
    onDay("2026-11-17");
    sent.length = 0;
    await run("live", { ...context, testRecipient: "me@contoso.test" });
    expect(graph).toEqual([]);
    expect(sent.map((m) => m.to)).toEqual(["me@contoso.test"]); // the report, to the test address
    const { campaign } = store.read("auto-1");
    expect(campaign.apps["1"].deactivatedOn).toBeUndefined();
    expect(campaign.deadlineReportedOn).toBeUndefined();
  });

  it("under a test redirect the final notice counts for nobody, so nothing becomes due", async () => {
    const { context, sent, store } = contextWith({ testRecipient: "me@contoso.test" });
    await pastFinalNotice(context);
    expect(store.read("auto-1").campaign.finalRun).toBeUndefined();
    onDay("2026-11-17");
    sent.length = 0;
    await run("live", context);
    expect(graph).toEqual([]);
    // Every later run sends again to the test address.
    expect(sent.map((m) => m.subject)).toContain(LAST_CALL);
  });

  it("re-reads the store before each write: an answer given meanwhile is never overridden", async () => {
    const { context, store } = contextWith();
    await pastFinalNotice(context);
    onDay("2026-11-17");
    graph = stubGraph(() => {
      // alice answers for her second app while the first one is being deactivated.
      store.recordAnswer("auto-1", "2", KEPT, "2026-10-17");
      return 204;
    });
    await run("live", context);
    expect(graph.map((c) => c.url)).toEqual([PATCH_1.url]);
    expect(store.read("auto-1").campaign.apps["2"].deactivatedOn).toBeUndefined();
  });

  it("a failed deactivation is a failed row, records nothing, and is tried again on the next run", async () => {
    const { context, sent, store } = contextWith();
    await pastFinalNotice(context);
    onDay("2026-11-17");
    graph = stubGraph((url) => (url.endsWith("/1") ? 403 : 204));
    sent.length = 0;
    const first = await run("live", context);
    const failed = first.result.actions.find((a: { resourceName: string; result: string }) => a.resourceName === "Payroll" && a.result === "failed");
    expect(failed.error).toMatch(/^Graph API 403: .*Insufficient privileges/);
    expect(first.result.status).toBe("partial");
    expect(store.read("auto-1").campaign.apps["1"].deactivatedOn).toBeUndefined();
    // Owners hear only about what was deactivated: bob owns only Payroll.
    expect(sent.map((m) => [m.to, m.subject])).toEqual([
      ["alice@contoso.test", "Deactivated: 1 of your app registrations"],
      ["iam-team@contoso.test", "App Owner Attestation results: answers were due 2026-11-16"],
    ]);

    graph = stubGraph();
    sent.length = 0;
    await run("live", context);
    expect(graph).toEqual([PATCH_1]);
    expect(store.read("auto-1").campaign.apps["1"].deactivatedOn).toBe("2026-11-17T03:00:00.000Z");
    // The report went out once already.
    expect(sent.map((m) => m.to)).toEqual(["alice@contoso.test", "bob.office@contoso.test"]);
  });

  it("a deactivation that landed but reported failure is the job's own on the next run: repeated, recorded, mailed", async () => {
    const { context, sent, store } = contextWith();
    await pastFinalNotice(context);
    onDay("2026-11-17");
    graph = stubGraph((url) => (url.endsWith("/1") ? 504 : 204)); // landed, but the answer timed out
    await run("live", context);
    expect(store.read("auto-1").campaign.apps["1"].deactivatedOn).toBeUndefined();

    graph = stubGraph();
    sent.length = 0;
    const disabled = TENANT_APPS.map((a) => ((a as { id: string }).id === "1" ? { ...(a as object), isDisabled: true } : a));
    const { result } = await run("live", context, { apps: disabled });
    expect(result.actions.map((a: { action: string }) => a.action)).not.toContain("Deactivated outside the campaign — left the campaign");
    expect(graph).toEqual([PATCH_1]);
    expect(store.read("auto-1").campaign.apps["1"].deactivatedOn).toBe("2026-11-17T03:00:00.000Z");
    expect(sent.map((m) => [m.to, m.subject])).toEqual([
      ["alice@contoso.test", "Deactivated: 1 of your app registrations"],
      ["bob.office@contoso.test", "Deactivated: 1 of your app registrations"],
    ]);
  });

  it("undoes the deactivation when an owner confirms the app while the PATCH is on its way", async () => {
    const { context, sent, store } = contextWith();
    await pastFinalNotice(context);
    onDay("2026-11-17");
    let answered = false;
    graph = stubGraph((url) => {
      if (url === PATCH_1.url && !answered) {
        answered = store.recordAnswer("auto-1", "1", KEPT, "2026-10-17");
      }
      return 204;
    });
    sent.length = 0;
    const { result } = await run("live", context);
    expect(answered).toBe(true);
    expect(graph).toEqual([
      PATCH_1,
      { ...PATCH_1, body: { isDisabled: false } },
      { ...PATCH_1, url: "https://graph.microsoft.com/v1.0/applications/2" },
    ]);
    const undone = result.actions.find((a: { resourceName: string }) => a.resourceName === "Payroll");
    expect(undone).toMatchObject({ action: "Deactivation undone — an owner confirmed the app meanwhile", result: "success" });
    expect(store.read("auto-1").campaign.apps["1"].deactivatedOn).toBeUndefined();
    // Only alice's other app was deactivated, and only it is in a "Deactivated" mail.
    const deactivatedMails = sent.filter((m) => m.subject.startsWith("Deactivated"));
    expect(deactivatedMails.map((m) => m.to)).toEqual(["alice@contoso.test"]);
    expect(deactivatedMails[0].body).not.toContain("Payroll");
  });

  it("stops without crashing when the job is deleted during the deactivation PATCH", async () => {
    const { context, sent, store } = contextWith();
    await pastFinalNotice(context);
    onDay("2026-11-17");
    graph = stubGraph(() => {
      store.remove("auto-1"); // the delete route, during the write
      return 204;
    });
    sent.length = 0;
    const { result } = await run("live", context);
    expect(result.status).toBe("partial");
    const gone = result.actions.find((a: { result: string }) => a.result === "failed");
    expect(gone.error).toMatch(/^The campaign is gone/);
    expect(graph).toEqual([PATCH_1]);
    expect(sent).toEqual([]);
  });

  it("drops IDemFlow's own app that a campaign took in before, ahead of the deactivation and every mail", async () => {
    const own = app("7", "Self Portal", [user("frank")]);
    const apps = [...TENANT_APPS, own];
    const { context, sent, store } = contextWith();
    await run("live", context, { apps });
    onDay("2026-11-16");
    await run("live", context, { apps });
    // Anchor: the campaign holds it, and its final notice went out.
    expect(store.read("auto-1").campaign.apps["7"].mails.frank.final).toBeDefined();
    onDay("2026-11-17");
    sent.length = 0;
    const { result } = await run("live", { ...context, ownAppIds: [own.appId.toUpperCase()] }, { apps });

    expect(graph.map((c) => c.url)).toContain(PATCH_1.url);
    expect(graph.some((c) => c.url.endsWith("/applications/7"))).toBe(false);
    expect(sent.map((m) => m.to)).toContain("iam-team@contoso.test");
    expect(sent.map((m) => m.to)).not.toContain("frank@contoso.test");
    for (const mail of sent) expect(mail.body).not.toContain("Self Portal");
    expect(store.read("auto-1").campaign.apps["7"]).toBeUndefined();
    expect(result.actions.map((a: { action: string }) => a.action)).toContain("Protected — IDemFlow's own app registration");
  });

  it("a Dry Run never deactivates: it only plans a campaign start", async () => {
    const { context, store } = contextWith();
    await pastFinalNotice(context);
    onDay("2026-11-17");
    const { result } = await run("dry-run", context);
    expect(graph).toEqual([]);
    expect(result.actions[0].action).toMatch(/^\[DRY RUN\] Would start a campaign/);
    expect(store.read("auto-1").campaign.apps["1"].deactivatedOn).toBeUndefined();
  });
});

describe("mail content", () => {
  it("escapes tenant text and leaves no {{token}} in either mail", async () => {
    const apps = [app("1", "<script>alert(1)</script>", [user("alice", { displayName: "Alice <img src=x>" })]), app("4", "Nobody <b>", [])];
    const { context, sent } = contextWith();
    await run("live", context, { apps });

    const [ownerMail, teamMail] = sent;
    expect(ownerMail.body).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(ownerMail.body).toContain("Hello Alice &lt;img src=x&gt;,");
    expect(ownerMail.body).not.toContain("<script>");
    expect(ownerMail.body).not.toContain("<img src=x>");
    expect(teamMail.body).toContain("Nobody &lt;b&gt;");
    for (const mail of sent) {
      expect(mail.subject).not.toContain("{{");
      expect(mail.body).not.toContain("{{");
    }
  });

  it("says the apps are only reported when deactivation is off", async () => {
    const { context, sent } = contextWith();
    await run("live", context, { parameters: { ...PARAMETERS, deactivateWhenNoAnswer: false } });
    expect(sent[0].body).toContain("Apps that no owner confirms by 2026-11-16 are reported to the identity team.");
  });

  it("the templates exist with the shipped subjects", () => {
    expect(getNotificationTemplate("app-attestation-start").subject).toBe("Please confirm your app registrations by {{deadlineDate}}");
    expect(getNotificationTemplate("app-attestation-unreachable").subject).toBe(
      "App registrations without a reachable owner: {{unreachableCount}}",
    );
    expect(getNotificationTemplate("app-attestation-final").subject).toBe("Last call: please confirm your app registrations today");
    expect(getNotificationTemplate("app-attestation-deactivated").subject).toBe("Deactivated: {{appCount}} of your app registrations");
    expect(getNotificationTemplate("app-attestation-deadline").subject).toBe(
      "App Owner Attestation results: answers were due {{deadlineDate}}",
    );
  });

  it.each(["app-attestation-final", "app-attestation-deactivated", "app-attestation-deadline"])(
    "%s renders from its registered samples with no {{token}} left",
    (key) => {
      const tpl = getNotificationTemplate(key);
      expect(tpl.category).toBe("App Registrations");
      expect(tpl.variables.filter((v: { description: string }) => v.description.includes("unknown variable"))).toEqual([]);
      const vars = {
        ...Object.fromEntries(tpl.variables.map((v: { key: string; sample: string }) => [v.key, v.sample])),
        ...LAYOUT_SAMPLE_VARS,
        ...buildBrandVariables({}),
        contactBlock: "",
        logoBlock: "",
        // Per-template settings, as buildSampleVars in server.cjs supplies them.
        documentUrl: tpl.documentUrl || "",
        faqUrl: tpl.faqUrl || "",
      };
      const body = renderNotificationTemplate(tpl.body, DEFAULT_ENVELOPE_BODY, vars);
      expect(body.length).toBeGreaterThan(200);
      expect(renderTemplate(tpl.subject, vars) + body).not.toContain("{{");
    },
  );
});

describe("buildExclusionMatcher — the exclusion list shared with Orphaned App Cleanup", () => {
  it("matches one appId per line exactly, ignoring case, blank lines and CRLF", () => {
    const m = buildExclusionMatcher("00000000-0000-4000-8000-0000000000AA\r\n\n  \n");
    expect(m.ok).toBe(true);
    expect(m.match({ appId: "00000000-0000-4000-8000-0000000000aa", displayName: "x" })).toBe(
      "appId 00000000-0000-4000-8000-0000000000aa",
    );
    expect(m.match({ appId: "other", displayName: "x" })).toBeNull();
  });

  it("treats an absent or empty value as no exclusions", () => {
    expect(buildExclusionMatcher(undefined).match({ appId: "other" })).toBeNull();
    expect(buildExclusionMatcher("").ok).toBe(true);
  });

  it("fails closed on a line that is not a GUID, and on any shape but a string", () => {
    const named = buildExclusionMatcher("00000000-0000-4000-8000-0000000000AA\nHR");
    expect(named.ok).toBe(false);
    // The run history names the line to remove and where it lives.
    expect(named.ok === false && named.error).toMatch(/holds "HR", which is not an appId.*on the job's page/);
    expect(buildExclusionMatcher(["00000000-0000-4000-8000-0000000000AA"]).ok).toBe(false);
    expect(buildExclusionMatcher({ a: 1 }).ok).toBe(false);
  });

  it("matches IDemFlow's own apps first, ignoring case, before the admin's list", () => {
    const own = "ABCDEF00-0000-4000-8000-0000000000BB";
    const listed = "00000000-0000-4000-8000-0000000000aa";
    const m = buildExclusionMatcher(`${own}\n${listed}`, [own, "", null]);
    expect(m.match({ appId: own.toLowerCase(), displayName: "Payroll" })).toBe("IDemFlow's own app registration");
    expect(m.match({ appId: listed, displayName: "Payroll" })).toBe(`appId ${listed}`);
  });

  it("changes nothing without own apps", () => {
    const appId = "abcdef00-0000-4000-8000-0000000000bb";
    expect(buildExclusionMatcher(appId, []).match({ appId })).toBe(`appId ${appId}`);
    expect(buildExclusionMatcher("", []).match({ appId })).toBeNull();
    expect(buildExclusionMatcher("").match({ appId })).toBeNull();
  });
});

describe("the older app jobs — never touch IDemFlow's own app registration", () => {
  const OWN = "abcdef00-0000-4000-8000-0000000000aa";
  const OTHER = "00000000-0000-4000-8000-0000000000bb";
  const PROTECTED = "Protected — IDemFlow's own app registration";
  let calls: { url: string; method: string }[];
  let reportRows: object[];
  let reportThrottles: number;
  let otherAudience: string | undefined;
  let owners: unknown[];
  // Both apps are old and never signed in, and each has a mail-enabled owner
  // (none for Orphaned App Cleanup, which mails its fallback), so a mail or
  // owner read about the own app would show.
  beforeEach(() => {
    calls = [];
    owners = [{ id: "frank", displayName: "frank", mail: "frank@contoso.test" }];
    reportRows = [];
    reportThrottles = 0;
    otherAudience = undefined;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init: RequestInit = {}) => {
        const method = init.method || "GET";
        calls.push({ url, method });
        if (method !== "GET") return new Response(null, { status: 204 });
        if (url.includes("/applications?")) {
          return Response.json({
            value: [
              { id: "own", appId: OWN, displayName: "Self Portal", createdDateTime: "2024-01-01T00:00:00Z" },
              { id: "other", appId: OTHER, displayName: "Old tool", createdDateTime: "2024-01-01T00:00:00Z", signInAudience: otherAudience },
            ],
          });
        }
        if (url.includes("/owners")) return Response.json({ value: owners });
        if (url.includes("/beta/reports/servicePrincipalSignInActivities")) {
          if (reportThrottles-- > 0) return new Response(null, { status: 429, headers: { "Retry-After": "0" } });
          return Response.json({ value: reportRows });
        }
        return Response.json({ value: [] });
      }),
    );
  });
  afterEach(() => vi.unstubAllGlobals());

  it.each([
    ["orphaned-app-cleanup", "live"],
    ["orphaned-app-cleanup", "dry-run"],
    ["inactive-app-notifications", "live"],
    ["inactive-app-notifications", "dry-run"],
  ] as const)("%s (%s) leaves the own app alone and acts on the other inactive one", async (templateId, mode) => {
    // Padded and upper case: the ids arrive as typed in the env and tenants.json.
    const { context, sent } = contextWith({
      sendDryRunPreview: true,
      previewRecipients: ["preview@contoso.test"],
      ownAppIds: [` ${OWN.toUpperCase()} `],
    });
    if (templateId === "orphaned-app-cleanup") owners = [];
    const parameters = { inactivityThresholdDays: 180, minAppAgeDays: 30, includeNeverSignedIn: true, excludedApps: "", fallbackRecipient: "iam@contoso.test" };
    const result = await executeAutomation(getTemplate(templateId), parameters, "token", mode, context);

    const urls = calls.map((c) => c.url);
    expect(urls.some((u) => /\/applications\/own(\/|\?|$)/.test(u) || u.includes(`'${OWN}'`))).toBe(false);
    // Anchor: the other app is read, mailed about and (Live) disabled.
    expect(urls.some((u) => u.includes("/applications/other/owners"))).toBe(true);
    expect(calls.filter((c) => c.method === "PATCH").map((c) => c.url)).toEqual(
      mode === "live" ? ["https://graph.microsoft.com/beta/applications/other"] : [],
    );
    expect(sent.length).toBeGreaterThan(0);
    for (const mail of sent) expect(mail.subject + mail.body).not.toContain("Self Portal");
    const rows = result.actions.map((a: { resourceIdentifier: string; action: string }) => [a.resourceIdentifier, a.action]);
    expect(rows).toContainEqual([OWN, PROTECTED]);
  });

  it.each(["orphaned-app-cleanup", "inactive-app-notifications"] as const)(
    "%s (live) leaves apps alone that the sign-in report shows as recently used",
    async (templateId) => {
      // One app only through a per-flow date: the newest of all five fields counts.
      const recent = new Date(Date.now() - 86_400_000).toISOString();
      reportRows = [
        { appId: OWN, lastSignInActivity: { lastSignInDateTime: recent } },
        { appId: OTHER, lastSignInActivity: null, delegatedClientSignInActivity: { lastSignInDateTime: recent } },
      ];
      const { context } = contextWith({ ownAppIds: [] });
      const parameters = { inactivityThresholdDays: 180, minAppAgeDays: 30, includeNeverSignedIn: true, excludedApps: "" };
      await executeAutomation(getTemplate(templateId), parameters, "token", "live", context);

      expect(calls.some((c) => c.url.includes("/beta/reports/servicePrincipalSignInActivities"))).toBe(true);
      expect(calls.filter((c) => c.method === "PATCH")).toEqual([]);
    },
  );

  it("retries a throttled sign-in report read instead of failing the run", async () => {
    reportThrottles = 2;
    const recent = new Date(Date.now() - 86_400_000).toISOString();
    reportRows = [OWN, OTHER].map((appId) => ({ appId, lastSignInActivity: { lastSignInDateTime: recent } }));
    const { context } = contextWith({ ownAppIds: [] });
    const parameters = { inactivityThresholdDays: 180, minAppAgeDays: 30, includeNeverSignedIn: true, excludedApps: "" };
    const result = await executeAutomation(getTemplate("orphaned-app-cleanup"), parameters, "token", "live", context);

    expect(calls.filter((c) => c.url.includes("/beta/reports/servicePrincipalSignInActivities"))).toHaveLength(3);
    expect(result.actions.some((a: { result: string }) => a.result === "failed")).toBe(false);
    expect(calls.filter((c) => c.method === "PATCH")).toEqual([]);
  });

  it.each(["orphaned-app-cleanup", "inactive-app-notifications"] as const)(
    "%s (live) skips a multi-tenant app it would otherwise disable",
    async (templateId) => {
      otherAudience = "AzureADMultipleOrgs";
      const { context } = contextWith({ ownAppIds: [OWN] });
      const parameters = { inactivityThresholdDays: 180, minAppAgeDays: 30, includeNeverSignedIn: true, excludedApps: "" };
      const result = await executeAutomation(getTemplate(templateId), parameters, "token", "live", context);

      expect(calls.filter((c) => c.method === "PATCH")).toEqual([]);
      const rows = result.actions.map((a: { resourceIdentifier: string; action: string }) => [a.resourceIdentifier, a.action]);
      expect(rows).toContainEqual([OTHER, "Skipped — multi-tenant app: its sign-ins in other tenants are not visible here"]);
    },
  );
});

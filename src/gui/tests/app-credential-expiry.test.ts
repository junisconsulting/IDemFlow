/**
 * Tests for App Credential Expiry Notifications (template "app-credential-expiry"):
 * the pure selection in app-credential-expiry.cjs, the run
 * (runAppCredentialExpiry in automation-engine.cjs) with the Graph read
 * injected and a recording sendMail, and its two mail templates.
 *
 * Pinned here: the window (first run 24 h, at most 31 days, per mode), which
 * credentials are "expiring" or "expired" and when, one mail per app and
 * kind to all its reachable owners together (each address once, the owners
 * not mailed named), the fallback mail to all fallback recipients together,
 * `{{appName}}` raw in the subject and escaped in the body, when the window moves on (nothing due
 * or somebody reached, never under a test redirect), the refusals, the Dry
 * Run samples, escaping, and that the job never writes to the tenant.
 */
import { describe, it, expect, afterAll, beforeEach, afterEach, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// The template store path is resolved at module load, so DATA_DIR must point
// at a throwaway directory first — hence require() rather than a hoisted import.
const dir = mkdtempSync(join(tmpdir(), "idemflow-credential-expiry-"));
process.env.DATA_DIR = dir;
const { runAppCredentialExpiry, executeAutomation, credentialSampleList } = require("../automation-engine.cjs");
const { checkWindow, selectCredentials, recipientsFor, formatExpiry } = require("../app-credential-expiry.cjs");
const { getTemplate } = require("../automation-templates.cjs");
const {
  getNotificationTemplate,
  updateNotificationTemplate,
  resetNotificationTemplate,
  buildBrandVariables,
  renderTemplate,
  renderNotificationTemplate,
  DEFAULT_ENVELOPE_BODY,
  LAYOUT_SAMPLE_VARS,
} = require("../notification-templates.cjs");

afterAll(() => rmSync(dir, { recursive: true, force: true }));

const DAY = 24 * 60 * 60 * 1000;
const HOUR = 60 * 60 * 1000;
const NOW = new Date("2026-11-26T03:00:00Z");
const at = (offsetMs: number) => new Date(NOW.getTime() + offsetMs).toISOString();
const ACTION_STEP = { type: "action", actionId: "app-credential-expiry", templateKey: "app-credentials-expiring" };
const PARAMETERS = { reminderDays: "30, 14, 7, 1", fallbackRecipient: "iam-team@contoso.test" };

/** A user owner as the Graph $expand returns it */
function user(id: string, fields: Record<string, unknown> = {}) {
  return { "@odata.type": "#microsoft.graph.user", id, displayName: id, accountEnabled: true, mail: `${id}@contoso.test`, ...fields };
}

/** An app registration with its owners and credentials */
function app(id: string, displayName: string, owners: unknown[], fields: Record<string, unknown> = {}) {
  return { id, appId: `00000000-0000-4000-8000-00000000000${id}`, displayName, owners, passwordCredentials: [], keyCredentials: [], ...fields };
}

/** A secret expiring at `endMs` after NOW, with its hint and keyId (which no mail may show) */
const secret = (name: string | null, endMs: number, startMs = -365 * DAY) => ({
  displayName: name,
  hint: "Xy7",
  keyId: "11111111-2222-3333-4444-555555555555",
  startDateTime: at(startMs),
  endDateTime: at(endMs),
});

/** An app name an owner chose to break the mail: raw in the subject, escaped in the body */
const HOSTILE = "R&D <script>alert(1)</script>";
const HOSTILE_ESCAPED = "R&amp;D &lt;script&gt;alert(1)&lt;/script&gt;";

/**
 * The tenant: alice owns Payroll (a secret at the 14-day reminder, a
 * certificate that expired an hour ago); bob, reachable through otherMails only,
 * co-owns Payroll, and so does dave, whose sign-in is blocked; an app with a
 * hostile name; an app nobody can be reached for.
 */
const TENANT_APPS = [
  app("1", "Payroll", [user("alice"), user("bob", { mail: null, otherMails: ["bob.office@contoso.test"] }), user("dave", { accountEnabled: false })], {
    passwordCredentials: [secret("Build pipeline", 14 * DAY - 2 * HOUR)],
    keyCredentials: [{ displayName: "CN=payroll", startDateTime: at(-365 * DAY), endDateTime: at(-HOUR), keyId: "k1" }],
  }),
  app("2", HOSTILE, [user("alice")], { passwordCredentials: [secret(null, 7 * DAY - HOUR)] }),
  app("3", "Lonely", [{ "@odata.type": "#microsoft.graph.servicePrincipal", id: "sp1", displayName: "Build SP" }, user("carol", { accountEnabled: false })], {
    passwordCredentials: [secret("Old", 30 * DAY - HOUR)],
  }),
];

type SentMail = { to: string | string[]; subject: string; body: string };

/** The "To" of a sent mail as a list: one mail may go to several owners together */
const toOf = (mail: SentMail) => ([] as string[]).concat(mail.to);

/** The engine context server.cjs builds, with a recording sendMail */
function contextWith(overrides: Record<string, unknown> = {}) {
  const sent: SentMail[] = [];
  const context = {
    authMode: "app-registration",
    automationName: "App Credential Expiry Notifications",
    driftState: {},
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
  return { context, sent };
}

/** One run with a counting reader over `apps` */
async function run(
  mode: "live" | "dry-run",
  context: Record<string, unknown>,
  { apps = TENANT_APPS, parameters = PARAMETERS, now = NOW }: { apps?: unknown[]; parameters?: Record<string, unknown>; now?: Date } = {},
) {
  const readApps = vi.fn(async () => structuredClone(apps));
  const result = await runAppCredentialExpiry({ actionStep: ACTION_STEP, parameters, token: "token", mode, context, now, readApps });
  return { result, readApps };
}

beforeEach(() => {
  // No Graph call may leave the job but the injected read: any fetch fails the test.
  vi.stubGlobal("fetch", vi.fn(async () => {
    throw new Error("unexpected Graph call");
  }));
});
afterEach(() => vi.unstubAllGlobals());

describe("checkWindow", () => {
  it("looks back 24 hours on the first run of a mode, and when the stored value is no date", () => {
    expect(checkWindow(undefined, NOW)).toEqual({ start: NOW.getTime() - DAY, end: NOW.getTime() });
    expect(checkWindow("not a date", NOW).start).toBe(NOW.getTime() - DAY);
  });

  it("starts at the previous run, but never more than 31 days back", () => {
    expect(checkWindow(at(-3 * DAY), NOW).start).toBe(NOW.getTime() - 3 * DAY);
    expect(checkWindow(at(-200 * DAY), NOW).start).toBe(NOW.getTime() - 31 * DAY);
  });
});

describe("selectCredentials", () => {
  const firstRun = checkWindow(undefined, NOW);
  const one = (credential: Record<string, unknown>, fields: Record<string, unknown> = {}, window = firstRun, reminderDays = [30, 14, 7, 1]) =>
    selectCredentials({ apps: [app("1", "A", [], { passwordCredentials: [credential], ...fields })], window, reminderDays });

  it("reports a reminder day crossed in the window, with the days left rounded up", () => {
    const [item] = one(secret("s", 14 * DAY - 2 * HOUR));
    expect(item.kind).toBe("expiring");
    expect(item.daysLeft).toBe(14);
    expect(item.expiry).toBe(formatExpiry(NOW.getTime() + 14 * DAY - 2 * HOUR));
  });

  it("shows the expiry as UTC date and time", () => {
    expect(formatExpiry(Date.parse("2026-12-10T14:32:59Z"))).toBe("2026-12-10 14:32 UTC");
  });

  it("sends a credential without a start date every reminder", () => {
    const { startDateTime: _start, ...noStart } = secret("s", 14 * DAY - 2 * HOUR);
    expect(one(noStart)[0].kind).toBe("expiring");
  });

  it("reports an expiry inside the window as expired, and nothing outside it", () => {
    expect(one(secret("s", -HOUR))[0].kind).toBe("expired");
    expect(one(secret("s", -2 * DAY))).toEqual([]);
    expect(one(secret("s", 20 * DAY))).toEqual([]);
  });

  it("skips credentials without an end date and disabled apps", () => {
    expect(one({ displayName: "s", endDateTime: null })).toEqual([]);
    expect(one(secret("s", -HOUR), { isDisabled: true })).toEqual([]);
  });

  it("reads certificates as well as secrets", () => {
    const items = selectCredentials({
      apps: [app("1", "A", [], { keyCredentials: [{ displayName: "CN=a", endDateTime: at(-HOUR) }] })],
      window: firstRun,
      reminderDays: [30, 14, 7, 1],
    });
    expect(items.map((i: { credential: { type: string } }) => i.credential.type)).toEqual(["Certificate"]);
  });

  it("gives no reminder for a threshold that passed before the credential existed", () => {
    expect(one(secret("s", 14 * DAY - 2 * HOUR, -HOUR))).toEqual([]);
  });

  it("calls a credential that expired in a long window expired only, never also expiring", () => {
    const weekly = checkWindow(at(-7 * DAY), NOW);
    const items = one(secret("s", -12 * HOUR), {}, weekly);
    expect(items.map((i: { kind: string }) => i.kind)).toEqual(["expired"]);
  });

  it("lists a credential crossing several thresholds in one window once", () => {
    const items = one(secret("s", 6.5 * DAY), {}, checkWindow(at(-8 * DAY), NOW));
    expect(items).toHaveLength(1);
    expect(items[0].daysLeft).toBe(7);
  });

  it("with no reminder days reports expiries only", () => {
    expect(one(secret("s", 14 * DAY - 2 * HOUR), {}, firstRun, [])).toEqual([]);
  });
});

describe("recipientsFor", () => {
  it("builds one mail per app to all its reachable owners, each address once, keeps who was not mailed, and sends ownerless apps to the fallback", () => {
    const items = selectCredentials({
      apps: [
        app("1", "A", [user("alice"), user("alice_eadm", { mail: null, otherMails: ["ALICE@contoso.test"] }), user("dave", { accountEnabled: false })], {
          passwordCredentials: [secret("s", -HOUR)],
        }),
        app("2", "B", [{ "@odata.type": "#microsoft.graph.servicePrincipal", id: "sp", displayName: "SP" }], { passwordCredentials: [secret("s", -HOUR)] }),
        app("3", "c", [user("alice")], { passwordCredentials: [secret("s", -HOUR)] }),
      ],
      window: checkWindow(undefined, NOW),
      reminderDays: [],
    });
    const { mails, orphans } = recipientsFor(items);
    // One mail per app, also when the owners are the same; sorted by the app's name, case-insensitively.
    expect(mails.map((m: { app: { displayName: string }; addresses: string[] }) => [m.app.displayName, m.addresses])).toEqual([
      ["A", ["alice@contoso.test"]],
      ["c", ["alice@contoso.test"]],
    ]);
    expect(mails[0].notMailed.map((o: { displayName: string; reason: string }) => [o.displayName, o.reason])).toEqual([["dave", "disabled"]]);
    expect(mails[1].notMailed).toEqual([]);
    expect(orphans.map((o: { app: { displayName: string } }) => o.app.displayName)).toEqual(["B"]);
    expect(orphans[0].owners[0].reason).toBe("service principal");
  });
});

describe("runAppCredentialExpiry — Live", () => {
  it("mails each app once per kind to all its reachable owners together, the fallback the apps nobody can be reached for, and moves the window on", async () => {
    const { context, sent } = contextWith();
    const { result } = await run("live", context);
    const to = (subject: string) => sent.filter((m) => m.subject === subject).map(toOf);
    expect(to("Action required: credentials of Payroll expire soon")).toEqual([["alice@contoso.test", "bob.office@contoso.test"]]);
    expect(to(`Action required: credentials of ${HOSTILE} expire soon`)).toEqual([["alice@contoso.test"]]);
    expect(to("Action required: credentials of apps without a reachable owner expire soon")).toEqual([["iam-team@contoso.test"]]);
    expect(to("Credentials of Payroll expired")).toEqual([["alice@contoso.test", "bob.office@contoso.test"]]);
    expect(sent).toHaveLength(4);
    expect(result.status).toBe("success");
    expect(result.processedCount).toBe(4);
    expect(result.driftState).toEqual({ mode: "live", state: { checkedAt: NOW.toISOString() } });
    expect(result.actions[0].action).toContain("3 credentials expiring soon, 1 expired");
  });

  it("records one row per app naming all recipients, and the owners not mailed without failing the row", async () => {
    const { context } = contextWith();
    const { result } = await run("live", context);
    const payroll = result.actions.filter((a: { resourceName: string }) => a.resourceName === "Payroll" && a.children);
    expect(payroll.map((a: { action: string }) => a.action)).toEqual([
      "Expire-soon mail (1 credential). Not mailed: dave (sign-in blocked)",
      "Expired mail (1 credential). Not mailed: dave (sign-in blocked)",
    ]);
    expect(payroll.every((a: { result: string; resourceIdentifier: string }) => a.result === "success" && a.resourceIdentifier === "00000000-0000-4000-8000-000000000001")).toBe(true);
    expect(payroll[0].children[0].action).toBe("Send mail to alice@contoso.test, bob.office@contoso.test");
  });

  it("sends the fallback mail once, to all fallback recipients together", async () => {
    const { context, sent } = contextWith();
    await run("live", context, { parameters: { reminderDays: "30", fallbackRecipient: "iam-team@contoso.test\nsec@contoso.test" } });
    const fallback = sent.filter((m) => m.subject.includes("apps without a reachable owner"));
    expect(fallback.map(toOf)).toEqual([["iam-team@contoso.test", "sec@contoso.test"]]);
  });

  it("lists the app's credentials, escaped, with its link and the owners not mailed, and never the hint or keyId", async () => {
    const { context, sent } = contextWith();
    await run("live", context);
    const payroll = sent.find((m) => m.subject === "Action required: credentials of Payroll expire soon")!;
    expect(payroll.body).toContain("Build pipeline");
    expect(payroll.body).toContain("in 14 days");
    expect(payroll.body).toContain("/ApplicationMenuBlade/~/Credentials/appId/00000000-0000-4000-8000-000000000001/");
    expect(payroll.body).toContain("Also owners, not mailed: dave (sign-in blocked)");
    expect(payroll.body).toContain("use Reply all to agree who takes care of each credential");
    expect(payroll.body).not.toContain("Xy7");
    expect(payroll.body).not.toContain("11111111-2222-3333-4444-555555555555");
    const hostile = sent.find((m) => m.subject === `Action required: credentials of ${HOSTILE} expire soon`)!;
    expect(hostile.body).toContain(HOSTILE_ESCAPED);
    expect(hostile.body).not.toContain("<script>alert(1)");
    expect(hostile.body).toContain("(no description)");
    expect(hostile.body).not.toContain("Also owners, not mailed");
    const fallback = sent.find((m) => toOf(m).includes("iam-team@contoso.test"))!;
    expect(fallback.body).toContain("Build SP (service principal) · carol (sign-in blocked)");
    expect(fallback.body).not.toContain("Also owners, not mailed");
  });

  it("escapes {{appName}} where an edited template puts it in the body", async () => {
    const frame = getNotificationTemplate("app-credentials-expiring").content;
    updateNotificationTemplate("app-credentials-expiring", { content: { ...frame, greeting: "Hello owners of {{appName}}," } });
    try {
      const { context, sent } = contextWith();
      await run("live", context);
      const hostile = sent.find((m) => m.subject === `Action required: credentials of ${HOSTILE} expire soon`)!;
      expect(hostile.body).toContain(`Hello owners of ${HOSTILE_ESCAPED},`);
      expect(hostile.body).not.toContain("<script>alert(1)");
    } finally {
      resetNotificationTemplate("app-credentials-expiring");
    }
  });

  it("finds nothing when the previous run of the same mode covered the window", async () => {
    const { context, sent } = contextWith({ driftState: { live: { checkedAt: NOW.toISOString() } } });
    const { result } = await run("live", context);
    expect(sent).toEqual([]);
    expect(result.status).toBe("success");
    expect(result.actions).toHaveLength(1);
    expect(result.driftState.state.checkedAt).toBe(NOW.toISOString());
  });

  it("does not let a Dry Run's window cover Live", async () => {
    const { context, sent } = contextWith({ driftState: { "dry-run": { checkedAt: NOW.toISOString() } } });
    await run("live", context);
    expect(sent.length).toBeGreaterThan(0);
  });

  it("without fallback recipients fails the rows of an app nobody can be reached for, and ends partial", async () => {
    const { context, sent } = contextWith();
    const { result } = await run("live", context, { parameters: { reminderDays: "30, 14, 7, 1", fallbackRecipient: "" } });
    expect(sent.some((m) => m.to === "iam-team@contoso.test")).toBe(false);
    expect(result.status).toBe("partial");
    const lonely = result.actions.find((a: { resourceName: string }) => a.resourceName === "Lonely");
    expect(lonely.result).toBe("failed");
    expect(lonely.error).toBe("not notified (no reachable owner)");
    expect(result.driftState).toBeDefined();
  });

  it("keeps the window when only apps nobody can be reached for were due", async () => {
    const { context } = contextWith();
    const { result } = await run("live", context, { apps: [TENANT_APPS[2]], parameters: { reminderDays: "30", fallbackRecipient: "" } });
    expect(result.status).toBe("failed");
    expect(result.driftState).toEqual({ mode: "live", state: { checkedAt: at(-DAY) } });
  });

  it("keeps the window when every send failed, and moves it on when one got through", async () => {
    const failing = contextWith({
      sendMail: async () => {
        throw new Error("Graph sendMail 503");
      },
    });
    const all = await run("live", failing.context);
    expect(all.result.status).toBe("failed");
    // A first run that reached nobody stores its window's start, so the next run checks it again.
    expect(all.result.driftState).toEqual({ mode: "live", state: { checkedAt: at(-DAY) } });
    const next = contextWith({ driftState: { live: all.result.driftState.state } });
    await run("live", next.context, { now: new Date(NOW.getTime() + DAY) });
    expect(next.sent.some((m) => m.subject === "Credentials of Payroll expired")).toBe(true);

    const sent: SentMail[] = [];
    const some = contextWith({
      sendMail: async (mail: SentMail) => {
        if (toOf(mail).some((to) => to.startsWith("bob"))) throw new Error("Graph sendMail 503");
        sent.push(mail);
      },
    });
    const partly = await run("live", some.context);
    expect(partly.result.status).toBe("partial");
    expect(partly.result.driftState.state.checkedAt).toBe(NOW.toISOString());
    // Payroll's mails went to alice and bob together, so both failed with them.
    const payrollRows = partly.result.actions.filter((a: { resourceName: string; children?: unknown[] }) => a.resourceName === "Payroll" && a.children);
    expect(payrollRows).toHaveLength(2);
    expect(payrollRows.every((a: { error: string }) => a.error === "Graph sendMail 503")).toBe(true);
  });

  it("never moves the window on under a test redirect", async () => {
    const { context, sent } = contextWith({ testRecipient: "tester@contoso.test" });
    const { result } = await run("live", context);
    expect(sent.every((m) => m.to === "tester@contoso.test")).toBe(true);
    expect(sent).toHaveLength(4);
    const payroll = result.actions.find((a: { resourceName: string; children?: unknown[] }) => a.resourceName === "Payroll" && a.children);
    expect(payroll.children[0].action).toBe("Send mail to alice@contoso.test, bob.office@contoso.test → tester@contoso.test (test mode)");
    expect(result.driftState).toBeUndefined();
  });

  it("fails closed when the read fails: nothing sent, window kept", async () => {
    const { context, sent } = contextWith();
    const readApps = vi.fn(async () => {
      throw new Error("Graph 503");
    });
    const result = await runAppCredentialExpiry({ actionStep: ACTION_STEP, parameters: PARAMETERS, token: "t", mode: "live", context, now: NOW, readApps });
    expect(result.status).toBe("failed");
    expect(result.actions[0].error).toContain("Graph 503");
    expect(result.driftState).toBeUndefined();
    expect(sent).toEqual([]);
  });
});

describe("runAppCredentialExpiry — parameters and refusals", () => {
  it("refuses reminder days that do not parse before reading anything", async () => {
    const { context } = contextWith();
    const { result, readApps } = await run("live", context, { parameters: { reminderDays: "14, soon" } });
    expect(result.status).toBe("failed");
    expect(result.actions[0].error).toContain('"14, soon"');
    expect(readApps).not.toHaveBeenCalled();
  });

  it("sends only the expired mails for an empty or missing value", async () => {
    for (const parameters of [{ reminderDays: "" }, {}]) {
      const empty = contextWith();
      await run("live", empty.context, { parameters });
      expect(empty.sent.map((m) => m.subject).every((s) => s === "Credentials of Payroll expired")).toBe(true);
      expect(empty.sent.length).toBeGreaterThan(0);
    }
  });

  it("refuses a Live run in delegated mode, and runs the Dry Run there", async () => {
    const live = await run("live", contextWith({ authMode: "delegated" }).context);
    expect(live.result.status).toBe("failed");
    expect(live.readApps).not.toHaveBeenCalled();
    const dry = await run("dry-run", contextWith({ authMode: "delegated" }).context);
    expect(dry.result.status).toBe("success");
  });
});

describe("runAppCredentialExpiry — Dry Run", () => {
  it("previews one app per template, preferably one with several owners, plus the fallback mail, and lists the other apps", async () => {
    const { context, sent } = contextWith({ sendDryRunPreview: true, previewRecipients: ["reviewer@contoso.test"] });
    // Alpha sorts first but has one owner, so Payroll, mailed to two, is the sample.
    const alpha = app("4", "Alpha", [user("erin")], { passwordCredentials: [secret("a", 14 * DAY - 2 * HOUR)] });
    const { result } = await run("dry-run", context, { apps: [alpha, ...TENANT_APPS] });
    expect(sent.every((m) => m.to === "reviewer@contoso.test")).toBe(true);
    // Expiring: Payroll's sample + fallback; expired: Payroll's sample (Lonely has nothing expired).
    expect(sent.map((m) => m.subject)).toEqual([
      "[DRY RUN PREVIEW] Action required: credentials of Payroll expire soon",
      "[DRY RUN PREVIEW] Action required: credentials of apps without a reachable owner expire soon",
      "[DRY RUN PREVIEW] Credentials of Payroll expired",
    ]);
    const payroll = result.actions.find((a: { resourceName: string; children?: unknown[] }) => a.resourceName === "Payroll" && a.children);
    expect(payroll.children[0].action).toBe("[DRY RUN PREVIEW] Send mail to reviewer@contoso.test (would go to alice@contoso.test, bob.office@contoso.test)");
    const listed = result.actions.filter((a: { action: string }) => a.action.includes("not previewed"));
    expect(listed.map((a: { resourceName: string; action: string }) => [a.resourceName, a.action])).toEqual([
      ["Alpha", "[DRY RUN] Expire-soon mail (1 credential) to erin@contoso.test — not previewed, one sample per mail"],
      [HOSTILE, "[DRY RUN] Expire-soon mail (1 credential) to alice@contoso.test — not previewed, one sample per mail"],
    ]);
    expect(result.driftState).toEqual({ mode: "dry-run", state: { checkedAt: NOW.toISOString() } });
  });

  it("previews the first app when none has several owners", async () => {
    const { context, sent } = contextWith({ sendDryRunPreview: true, previewRecipients: ["reviewer@contoso.test"] });
    await run("dry-run", context, { apps: [TENANT_APPS[1]] });
    expect(sent.map((m) => m.subject)).toEqual([`[DRY RUN PREVIEW] Action required: credentials of ${HOSTILE} expire soon`]);
  });

  it("without previews sends nothing and keeps the Dry Run window", async () => {
    const { context, sent } = contextWith();
    const { result } = await run("dry-run", context);
    expect(sent).toEqual([]);
    expect(result.driftState).toEqual({ mode: "dry-run", state: { checkedAt: at(-DAY) } });
  });
});

describe("executeAutomation dispatch", () => {
  it("runs the template's single action step through one paged GET of the apps with their credentials and owners", async () => {
    const fetchMock = vi.fn(async (_url: string, _init?: { method?: string }) =>
      new Response(JSON.stringify({ value: [] }), { status: 200, headers: { "content-type": "application/json" } }),
    );
    vi.stubGlobal("fetch", fetchMock);
    const { context } = contextWith();
    const result = await executeAutomation(getTemplate("app-credential-expiry"), PARAMETERS, "token", "live", context);
    expect(result.status).toBe("success");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const url = decodeURIComponent(String(fetchMock.mock.calls[0][0]));
    expect(url).toContain("/v1.0/applications?");
    expect(url).toContain("$select=id,appId,displayName,isDisabled,passwordCredentials,keyCredentials");
    expect(url).toContain("$expand=owners($select=id,displayName,mail,otherMails,accountEnabled,userPrincipalName)");
    expect(fetchMock.mock.calls[0][1]?.method ?? "GET").toBe("GET");
  });

  it("is a read-only template that needs Directory.Read.All only", () => {
    const tpl = getTemplate("app-credential-expiry");
    expect(tpl.name).toBe("App Credential Expiry Notifications");
    expect(tpl.readOnly).toBe(true);
    expect(tpl.requiresBackendIdentity).toBeUndefined();
    expect(tpl.requiredPermissions).toEqual(["Directory.Read.All"]);
    expect(tpl.steps).toEqual([{ type: "action", actionId: "app-credential-expiry", templateKey: "app-credentials-expiring" }]);
  });
});

describe("mail templates", () => {
  it.each(["app-credentials-expiring", "app-credentials-expired"])(
    "%s renders from its registered samples with no {{token}} left and every token filled by the job",
    (key) => {
      const tpl = getNotificationTemplate(key);
      expect(tpl.category).toBe("App Registrations");
      expect(tpl.variables.filter((v: { description: string }) => v.description.includes("unknown variable"))).toEqual([]);
      // What the run supplies: its own two variables plus the shared mail frame.
      const fromJob = new Set(["appName", "credentialCount", "credentialListBlock", "teamName", "documentUrl", "faqUrl", "senderMailbox", "contactBlock", "logoBlock", "notificationDate"]);
      const tokens = [...new Set([...(tpl.subject + tpl.body).matchAll(/\{\{(\w+)\}\}/g)].map((m) => m[1]))];
      expect(tokens.filter((t) => !fromJob.has(t) && !t.startsWith("brand"))).toEqual([]);
      const vars = {
        ...Object.fromEntries(tpl.variables.map((v: { key: string; sample: string }) => [v.key, v.sample])),
        ...LAYOUT_SAMPLE_VARS,
        ...buildBrandVariables({}),
        contactBlock: "",
        logoBlock: "",
        documentUrl: "",
        faqUrl: "",
        credentialListBlock: credentialSampleList(key),
      };
      const body = renderNotificationTemplate(tpl.body, DEFAULT_ENVELOPE_BODY, vars);
      expect(body).toContain("HR Portal API");
      expect(renderTemplate(tpl.subject, vars)).toContain("HR Portal API");
      expect(body).toContain("Also owners, not mailed: Jane Doe (sign-in blocked)");
      expect(body).toContain("If this mail went to more than one person, use Reply all");
      expect(body).toContain("or you are the contact for apps whose owners cannot be reached by mail");
      expect(renderTemplate(tpl.subject, vars) + body).not.toContain("{{");
    },
  );
});

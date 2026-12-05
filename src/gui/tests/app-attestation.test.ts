/**
 * Tests for the pure campaign logic of App Owner Attestation
 * (app-attestation.cjs) and the month arithmetic it borrows from the
 * scheduler (addMonthsClamped in automation-schedule.cjs).
 *
 * Pinned here: who counts as a reachable owner (and that the UPN never is an
 * address), the parameter rules, what a campaign covers and leaves out, the
 * dates it freezes, the API body of the Campaign tab, and the store's file
 * shape and re-read-before-write behaviour. From P2: the owners' answers
 * (statuses, the answer rules, the owner page's list) and which reminder is
 * due to whom. From P3: when the final notice is owed, the four conditions of
 * a deactivation (and never twice), when the deadline report is due, and what
 * it counts.
 */
import { describe, it, expect, afterAll, vi } from "vitest";
import { mkdtempSync, rmSync, writeFileSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
// CommonJS imports — Vitest handles the CJS interop; tests/ is outside tsc -b.
import {
  isMultiTenant,
  classifyOwner,
  parseReminderDays,
  validateAttestationParams,
  buildCampaign,
  campaignDates,
  isCampaignDue,
  appStatus,
  pendingStartPairs,
  dueReminder,
  reminderOwed,
  inFinalPhase,
  finalOwed,
  deactivationDue,
  deadlineReportDue,
  deadlineSummary,
  isCampaignRunning,
  answerAsOwner,
  unreportedUnreachable,
  retryDigests,
  waitingDigests,
  deactivatedDigests,
  ownerApps,
  runsLiveOnSchedule,
  recordOwnerAnswer,
  summarizeCampaign,
  createAttestationStore,
} from "../app-attestation.cjs";
import { addMonthsClamped } from "../automation-schedule.cjs";

const dir = mkdtempSync(join(tmpdir(), "idemflow-attestation-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const USER = "#microsoft.graph.user";

/** A Graph owner as the $expand returns it */
function owner(id: string, fields: Record<string, unknown> = {}) {
  return { "@odata.type": USER, id, displayName: `Owner ${id}`, accountEnabled: true, mail: `${id}@contoso.test`, ...fields };
}

/** A Graph application as the attestation read returns it */
function app(id: string, displayName: string, owners: unknown[], fields: Record<string, unknown> = {}) {
  return {
    id,
    appId: `app-${id}`,
    displayName,
    signInAudience: "AzureADMyOrg",
    createdDateTime: "2025-01-01T00:00:00Z",
    owners,
    ...fields,
  };
}

const PARAMS = { intervalMonths: 6, deadlineDays: 30, reminderDays: [7, 14], deactivateWhenNoAnswer: true };
const TODAY = "2026-10-17";

describe("classifyOwner", () => {
  it("an enabled user with mail is reachable at that address", () => {
    expect(classifyOwner(owner("a"))).toEqual({
      id: "a",
      displayName: "Owner a",
      reachable: true,
      reason: null,
      address: "a@contoso.test",
    });
  });

  it("falls back to the first non-empty otherMails entry", () => {
    const o = classifyOwner(owner("a", { mail: null, otherMails: ["", "office@contoso.test"] }));
    expect(o.reachable).toBe(true);
    expect(o.address).toBe("office@contoso.test");
  });

  it("never uses the UPN as an address", () => {
    const o = classifyOwner(owner("a", { mail: null, otherMails: [], userPrincipalName: "a_adm@contoso.test" }));
    expect(o).toMatchObject({ reachable: false, reason: "no address", address: null });
  });

  it("a disabled user is not reachable", () => {
    expect(classifyOwner(owner("a", { accountEnabled: false }))).toMatchObject({ reachable: false, reason: "disabled" });
  });

  it("a user whose accountEnabled did not come back is unreadable, never enabled", () => {
    expect(classifyOwner(owner("a", { accountEnabled: undefined }))).toMatchObject({
      reachable: false,
      reason: "unreadable",
    });
    expect(classifyOwner(owner("a", { accountEnabled: null })).reason).toBe("unreadable");
  });

  it("a service principal (or anything not a user) is not reachable", () => {
    const sp = { "@odata.type": "#microsoft.graph.servicePrincipal", id: "sp", displayName: "Pipeline", mail: "x@y.z" };
    expect(classifyOwner(sp)).toMatchObject({ reachable: false, reason: "service principal", address: null });
    expect(classifyOwner({ id: "x", accountEnabled: true, mail: "x@y.z" }).reason).toBe("service principal");
  });

  it("shows the UPN, then a placeholder, when the display name is missing", () => {
    expect(classifyOwner(owner("a", { displayName: null, userPrincipalName: "a@contoso.test" })).displayName).toBe(
      "a@contoso.test",
    );
    expect(classifyOwner(owner("a", { displayName: null })).displayName).toBe("(unnamed)");
  });
});

describe("isMultiTenant", () => {
  it.each(["AzureADMultipleOrgs", "AzureADandPersonalMicrosoftAccount", "PersonalMicrosoftAccount"])("%s is", (a) => {
    expect(isMultiTenant({ signInAudience: a })).toBe(true);
  });
  it("AzureADMyOrg is not", () => {
    expect(isMultiTenant({ signInAudience: "AzureADMyOrg" })).toBe(false);
  });
});

describe("validateAttestationParams", () => {
  const valid = { campaignIntervalMonths: 6, responseDeadlineDays: 30, reminderDays: "7, 14", deactivateWhenNoAnswer: true };

  it("accepts numbers and numeric strings", () => {
    expect(validateAttestationParams(valid)).toEqual({ ok: true, params: PARAMS });
    // A missing value, like "", means no reminders.
    expect(validateAttestationParams({ ...valid, reminderDays: null }).params.reminderDays).toEqual([]);
    expect(validateAttestationParams({ ...valid, reminderDays: "" }).params.reminderDays).toEqual([]);
    expect(
      validateAttestationParams({ ...valid, campaignIntervalMonths: "12", responseDeadlineDays: "14", reminderDays: "3" }),
    ).toEqual({
      ok: true,
      params: { ...PARAMS, intervalMonths: 12, deadlineDays: 14, reminderDays: [3] },
    });
  });

  it("leaves the reminder days' fit to the deadline to the campaign start", () => {
    // Day 14 is the deadline day itself; buildCampaign judges that, not the saved job.
    expect(validateAttestationParams({ ...valid, responseDeadlineDays: 14 }).params.reminderDays).toEqual([7, 14]);
  });

  it("refuses reminder days that are not whole numbers of at least 1", () => {
    const r = validateAttestationParams({ ...valid, reminderDays: "7, 0" });
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/Reminder days must be whole numbers of at least 1/);
  });

  it.each([0, 25, 1.5, "", "abc", undefined])("refuses an interval of %s", (v) => {
    const r = validateAttestationParams({ ...valid, campaignIntervalMonths: v });
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/interval/);
  });

  it.each([0, -3, 2.5, "", "x", undefined])("refuses a deadline of %s", (v) => {
    const r = validateAttestationParams({ ...valid, responseDeadlineDays: v });
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/deadline/);
  });

  it("deactivation is on unless explicitly off", () => {
    expect(validateAttestationParams({ ...valid, deactivateWhenNoAnswer: undefined }).params.deactivateWhenNoAnswer).toBe(
      true,
    );
    expect(validateAttestationParams({ ...valid, deactivateWhenNoAnswer: false }).params.deactivateWhenNoAnswer).toBe(false);
  });
});

describe("parseReminderDays", () => {
  it("reads whole numbers separated by commas and/or spaces", () => {
    expect(parseReminderDays("7, 14")).toEqual({ ok: true, days: [7, 14] });
    expect(parseReminderDays("14 7,7 ,, 1")).toEqual({ ok: true, days: [14, 7, 7, 1] });
    expect(parseReminderDays(7)).toEqual({ ok: true, days: [7] });
    // No upper bound here: the deadline is checked when a campaign starts.
    expect(parseReminderDays("30, 31")).toEqual({ ok: true, days: [30, 31] });
  });

  it.each(["", "  ", undefined, null])("%j means no reminders", (text) => {
    expect(parseReminderDays(text)).toEqual({ ok: true, days: [] });
  });

  it.each(["0", "1.5", "-1", "x", "7;14", "7, 14, abc", "1e1"])("refuses %j", (text) => {
    const r = parseReminderDays(text);
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/whole numbers of at least 1.*Nothing was sent/);
  });
});

describe("addMonthsClamped", () => {
  it("keeps the day of the month", () => {
    expect(addMonthsClamped("2026-10-17", 6)).toBe("2027-04-17");
  });
  it("clamps to the last day of a shorter month", () => {
    expect(addMonthsClamped("2026-08-31", 6)).toBe("2027-02-28");
    expect(addMonthsClamped("2027-08-31", 6)).toBe("2028-02-29");
    expect(addMonthsClamped("2027-01-31", 1)).toBe("2027-02-28");
  });
  it("crosses the year end", () => {
    expect(addMonthsClamped("2026-12-15", 24)).toBe("2028-12-15");
  });
});

describe("buildCampaign", () => {
  const none = () => null;

  it("groups each reachable owner's apps into one digest, sorted by name", () => {
    const apps = [
      app("1", "Zeta", [owner("b"), owner("a")]),
      app("2", "alpha", [owner("b")]),
      app("3", "Mid", [owner("a", { accountEnabled: false }), owner("c")]),
    ];
    const { digests, campaign } = buildCampaign({ apps, params: PARAMS, today: TODAY, isExcluded: none });
    expect(digests.map((d: { ownerId: string; appIds: string[] }) => [d.ownerId, d.appIds])).toEqual([
      ["a", ["1"]],
      ["b", ["2", "1"]],
      ["c", ["3"]],
    ]);
    expect(digests[0].address).toBe("a@contoso.test");
    // The store keeps reachability but no address.
    expect(campaign.apps["3"].owners).toEqual([
      { id: "a", displayName: "Owner a", reachable: false, reason: "disabled" },
      { id: "c", displayName: "Owner c", reachable: true, reason: null },
    ]);
    expect(JSON.stringify(campaign)).not.toContain("@contoso.test");
  });

  it("freezes the dates and the switch, and starts every app with no mails", () => {
    const { campaign } = buildCampaign({ apps: [app("1", "One", [owner("a")])], params: PARAMS, today: TODAY, isExcluded: none });
    expect(campaign).toMatchObject({
      startedOn: TODAY,
      deadlineDays: 30,
      reminderDays: [7, 14],
      deactivateWhenNoAnswer: true,
      nextCampaignOn: "2027-04-17",
    });
    expect(campaign.apps["1"]).toMatchObject({ mails: {}, reportedToIdentityTeam: null });
  });

  it("leaves out blueprints, excluded and too-young apps — and reports the last two", () => {
    const apps = [
      app("bp", "Blueprint", [owner("a")], { "@odata.type": "#microsoft.graph.agentIdentityBlueprint" }),
      app("ex", "Excluded App", [owner("a")]),
      app("young", "Young", [owner("a")], { createdDateTime: "2026-10-01T00:00:00Z" }),
      app("edge", "Thirty days", [owner("a")], { createdDateTime: "2026-09-17T00:00:00Z" }),
      app("old", "No date", [owner("a")], { createdDateTime: undefined }),
      app("typed", "Typed", [owner("a")], { "@odata.type": "#microsoft.graph.application" }),
    ];
    const r = buildCampaign({
      apps,
      params: PARAMS,
      today: TODAY,
      isExcluded: (a: { id: string }) => (a.id === "ex" ? 'name "excluded"' : null),
    });
    expect(Object.keys(r.campaign.apps).sort()).toEqual(["edge", "old", "typed"]);
    expect(r.excluded.map((e: { app: { id: string }; reason: string }) => [e.app.id, e.reason])).toEqual([
      ["ex", 'name "excluded"'],
    ]);
    expect(r.tooYoung.map((a: { id: string }) => a.id)).toEqual(["young"]);
  });

  it("marks multi-tenant apps and keeps apps without a reachable owner", () => {
    const apps = [
      app("mt", "Partner", [owner("a")], { signInAudience: "AzureADMultipleOrgs" }),
      app("lonely", "Lonely", []),
    ];
    const { campaign, digests } = buildCampaign({ apps, params: PARAMS, today: TODAY, isExcluded: none });
    expect(campaign.apps.mt.multiTenant).toBe(true);
    expect(campaign.apps.lonely).toMatchObject({ multiTenant: false, owners: [] });
    expect(appStatus(campaign.apps.lonely)).toBe("no-reachable-owner");
    expect(appStatus(campaign.apps.mt)).toBe("pending");
    expect(digests).toHaveLength(1);
  });

  it("refuses a deadline that does not end two days before the next campaign", () => {
    // 2027-01-31 + 1 month = 2027-02-28: 28 days apart, so 26 is the longest deadline.
    const ok = buildCampaign({ apps: [], params: { ...PARAMS, intervalMonths: 1, deadlineDays: 26 }, today: "2027-01-31", isExcluded: none });
    expect(ok.invalid).toBeUndefined();
    const bad = buildCampaign({ apps: [], params: { ...PARAMS, intervalMonths: 1, deadlineDays: 27 }, today: "2027-01-31", isExcluded: none });
    expect(bad.invalid).toMatch(/2027-02-28/);
  });

  it("leaves out apps that are already deactivated and reports them apart", () => {
    const apps = [
      app("off", "Retired", [owner("a")], { isDisabled: true }),
      app("on", "Active", [owner("a")], { isDisabled: false }),
      app("unset", "Never touched", [owner("b")], { isDisabled: null }),
      app("missing", "Not read", [owner("b")]),
    ];
    const r = buildCampaign({ apps, params: PARAMS, today: TODAY, isExcluded: none });
    expect(r.deactivated.map((a: { id: string }) => a.id)).toEqual(["off"]);
    expect(Object.keys(r.campaign.apps).sort()).toEqual(["missing", "on", "unset"]);
    expect(r.digests.flatMap((d: { appIds: string[] }) => d.appIds)).not.toContain("off");
  });

  it.each([
    [[7, 14], 14, 14],
    [[7, 31], 30, 31],
  ])("refuses the reminder days %j the admin set with a deadline of %i", (reminderDays, deadlineDays, late) => {
    // The deadline day itself belongs to the final notice, not a reminder.
    const r = buildCampaign({ apps: [], params: { ...PARAMS, reminderDays, deadlineDays }, today: TODAY, isExcluded: none });
    expect(r.invalid).toBe(
      `Reminder day ${late} is not before the response deadline of ${deadlineDays} days. Remove it or lengthen the deadline. Nothing was sent.`,
    );
  });
});

/** A stored campaign with three apps: a's two, b's one, and one nobody can be asked about */
function storedCampaign() {
  return buildCampaign({
    apps: [
      app("1", "One", [owner("a"), owner("b")]),
      app("2", "Two", [owner("a")]),
      app("3", "Three", [owner("x", { accountEnabled: false })]),
    ],
    params: PARAMS,
    today: TODAY,
    isExcluded: () => null,
  }).campaign;
}

describe("campaign state", () => {
  it("campaignDates counts calendar days from the start", () => {
    expect(campaignDates(storedCampaign())).toEqual({
      deadlineOn: "2026-11-16",
      deactivationOn: "2026-11-17",
      nextCampaignOn: "2027-04-17",
    });
    expect(campaignDates({ ...storedCampaign(), deactivateWhenNoAnswer: false }).deactivationOn).toBeNull();
  });

  it("isCampaignDue: no campaign, or the interval is over", () => {
    expect(isCampaignDue(null, TODAY)).toBe(true);
    expect(isCampaignDue({ campaign: storedCampaign() }, "2027-04-16")).toBe(false);
    expect(isCampaignDue({ campaign: storedCampaign() }, "2027-04-17")).toBe(true);
  });

  it("pendingStartPairs tracks the start mail per app: an owner waits until mailed about every app", () => {
    const c = storedCampaign();
    const pairs = () => pendingStartPairs(c).map((p: { appObjectId: string; ownerId: string }) => `${p.appObjectId}:${p.ownerId}`);
    expect(pairs()).toEqual(["1:a", "1:b", "2:a"]);
    c.apps["1"].mails.a = { start: "2026-10-17T03:00:00.000Z" };
    // a was mailed about One only — Two still waits.
    expect(pairs()).toEqual(["1:b", "2:a"]);
    c.apps["2"].mails.a = { start: "2026-10-17T03:00:00.000Z" };
    expect(pairs()).toEqual(["1:b"]);
  });

  it("retryDigests re-reads the waiting apps' owners and mails who can be reached now", () => {
    const c = storedCampaign();
    c.apps["1"].mails.a = { start: "2026-10-17T03:00:00.000Z" };
    c.apps["2"].mails.a = { start: "2026-10-17T03:00:00.000Z" };
    const fresh = [
      app("1", "One renamed", [owner("a"), owner("b"), owner("new")]),
      app("2", "Two", [owner("b")]),
      app("9", "Not in the campaign", [owner("b")]),
    ];
    const { digests, refreshed } = retryDigests(c, fresh);
    // Only One still waits (for b); its owners now include "new", who gets it too.
    expect(digests.map((d: { ownerId: string; appIds: string[] }) => [d.ownerId, d.appIds])).toEqual([
      ["b", ["1"]],
      ["new", ["1"]],
    ]);
    expect(Object.keys(refreshed)).toEqual(["1"]);
    expect(refreshed["1"].map((o: { id: string }) => o.id)).toEqual(["a", "b", "new"]);
  });

  it("retryDigests and waitingDigests (reminder) name waiting apps deactivated outside the campaign, and mail nobody about them", () => {
    const c = storedCampaign();
    const read = [app("1", "One", [owner("a")], { isDisabled: true }), app("2", "Two", [owner("a")], { isDisabled: null })];
    for (const r of [retryDigests(c, read), waitingDigests(c, read, "reminder-7")]) {
      expect(r.deactivated).toEqual(["1"]);
      expect(r.digests.flatMap((d: { appIds: string[] }) => d.appIds)).not.toContain("1");
    }
  });

  it("retryDigests names the waiting apps today's read no longer contains", () => {
    const c = storedCampaign();
    // One and Two still wait; only One is still in the tenant.
    expect(retryDigests(c, [app("1", "One", [owner("a")])]).gone).toEqual(["2"]);
  });

  it("an app that lost its last reachable owner before anyone was mailed goes to the identity team", () => {
    const c = storedCampaign();
    // b's and a's mails about One failed; since then a was removed and b disabled.
    const { digests, refreshed } = retryDigests(c, [app("1", "One", [owner("b", { accountEnabled: false })])]);
    expect(digests).toEqual([]);
    c.apps["1"].owners = refreshed["1"];
    expect(appStatus(c.apps["1"])).toBe("no-reachable-owner");
    expect(unreportedUnreachable(c).map((a: { id: string }) => a.id).sort()).toEqual(["1", "3"]);
  });

  it("an app someone was mailed about stays pending even when its owners become unreachable", () => {
    const c = storedCampaign();
    c.apps["2"].mails.a = { start: "2026-10-17T03:00:00.000Z" };
    c.apps["2"].owners = [{ id: "a", displayName: "Owner a", reachable: false, reason: "disabled" }];
    expect(appStatus(c.apps["2"])).toBe("pending");
  });

  it("unreportedUnreachable leaves out apps the identity team was told of", () => {
    const c = storedCampaign();
    expect(unreportedUnreachable(c).map((a: { id: string }) => a.id)).toEqual(["3"]);
    c.apps["3"].reportedToIdentityTeam = "2026-10-17T03:05:00.000Z";
    expect(unreportedUnreachable(c)).toEqual([]);
  });

  it("summarizeCampaign is the Campaign tab's body", () => {
    expect(summarizeCampaign(null)).toEqual({ campaign: null });
    // Fresh: a waits on One and Two, b on One — two owners, not three pairs.
    expect(summarizeCampaign({ campaign: storedCampaign() }).campaign.counts.ownersPending).toBe(2);
    const c = storedCampaign();
    c.apps["1"].mails.a = { start: "2026-10-17T03:00:00.000Z" };
    c.apps["2"].mails.a = { start: "2026-10-17T03:00:00.000Z" };
    const { campaign } = summarizeCampaign({ campaign: c });
    expect(campaign).toMatchObject({
      startedOn: TODAY,
      deadlineOn: "2026-11-16",
      deactivationOn: "2026-11-17",
      nextCampaignOn: "2027-04-17",
      paused: false,
      counts: { apps: 3, pending: 2, noReachableOwner: 1, ownersMailed: 1, ownersPending: 1 },
    });
    // Without a scheduled Live run the campaign names no deactivation date.
    expect(summarizeCampaign({ campaign: c }, true).campaign).toMatchObject({ deadlineOn: "2026-11-16", deactivationOn: null, paused: true });
    // Without deactivation there is nothing to pause.
    expect(summarizeCampaign({ campaign: { ...c, deactivateWhenNoAnswer: false } }, true).campaign).toMatchObject({ deactivationOn: null, paused: false });
    expect(campaign.apps.map((a: { displayName: string }) => a.displayName)).toEqual(["One", "Three", "Two"]);
    expect(campaign.apps[0]).toEqual({
      id: "1",
      appId: "app-1",
      displayName: "One",
      multiTenant: false,
      status: "pending",
      answer: null,
      owners: [
        { id: "a", displayName: "Owner a", reachable: true, reason: null, mailedAt: "2026-10-17T03:00:00.000Z" },
        { id: "b", displayName: "Owner b", reachable: true, reason: null, mailedAt: null },
      ],
    });
    expect(campaign.apps[1]).toMatchObject({ status: "no-reachable-owner", owners: [{ reason: "disabled", mailedAt: null }] });
  });
});

/** An owner's answer as the store keeps it */
const answer = (value: string, byName = "Owner a") => ({ value, byId: "a", byName, at: "2026-10-20T09:00:00.000Z" });

describe("answers", () => {
  it("an answer decides the status: kept, or deactivated by the owner", () => {
    const c = storedCampaign();
    c.apps["1"].answer = answer("kept");
    c.apps["2"].answer = answer("not-needed");
    expect(appStatus(c.apps["1"])).toBe("kept");
    expect(appStatus(c.apps["2"])).toBe("deactivated-by-owner");
    // Even an app nobody could be asked about: someone answered.
    c.apps["3"].answer = answer("kept");
    expect(appStatus(c.apps["3"])).toBe("kept");
    expect(unreportedUnreachable(c)).toEqual([]);
  });

  it("an answered app is not pending: no start mail is owed for it", () => {
    const c = storedCampaign();
    c.apps["1"].answer = answer("kept");
    expect(pendingStartPairs(c).map((p: { appObjectId: string; ownerId: string }) => `${p.appObjectId}:${p.ownerId}`)).toEqual([
      "2:a",
    ]);
  });

  it("any mail about the app counts as asked, not only the start mail", () => {
    const c = storedCampaign();
    // b was added during the campaign and got the reminder of day 7 only.
    c.apps["1"].mails.b = { "reminder-7": "2026-10-24T03:00:00.000Z" };
    expect(pendingStartPairs(c).map((p: { appObjectId: string; ownerId: string }) => `${p.appObjectId}:${p.ownerId}`)).toEqual([
      "1:a",
      "2:a",
    ]);
    const { digests } = retryDigests(c, [app("1", "One", [owner("a"), owner("b")]), app("2", "Two", [owner("a")])]);
    expect(digests.map((d: { ownerId: string; appIds: string[] }) => [d.ownerId, d.appIds])).toEqual([["a", ["1", "2"]]]);
  });
});

describe("reminders", () => {
  /** A stored campaign started on TODAY with a frozen reminder list */
  const campaignWith = (reminderDays: number[]) => ({ ...storedCampaign(), reminderDays });

  it.each([
    ["2026-10-23", null], // day 6
    ["2026-10-24", 7], // day 7
    ["2026-10-30", 7], // day 13
    ["2026-11-07", 14], // day 21: after a pause only the latest
    ["2026-11-15", 14], // day 29
    ["2026-11-16", null], // day 30: the deadline day belongs to the final notice
    ["2026-12-01", null], // after the deadline
  ])("dueReminder on %s is %j", (today, due) => {
    expect(dueReminder(campaignWith([7, 14]), today)).toBe(due);
  });

  it("reminderOwed: the day's first run always reads the tenant; afterwards only failed sends are owed", () => {
    const c = storedCampaign();
    expect(reminderOwed(c, null)).toBe(false);
    // Not run yet: only the read can find an owner added since (decision 13).
    expect(reminderOwed(c, 7)).toBe(true);
    c.reminderRuns = { 7: "2026-10-24T03:00:00.000Z" };
    // Run, but a stored reachable owner of an unanswered app lacks it: a failed send.
    expect(reminderOwed(c, 7)).toBe(true);
    c.apps["1"].answer = answer("kept");
    c.apps["2"].mails.a = { start: "2026-10-17T03:00:00.000Z", "reminder-7": "2026-10-24T03:00:00.000Z" };
    // Three's only owner cannot be reached: nothing left for day 7.
    expect(reminderOwed(c, 7)).toBe(false);
    expect(reminderOwed(c, 14)).toBe(true);
  });

  it("waitingDigests (reminder): one digest per owner with all their pending apps, from today's owners", () => {
    const c = storedCampaign();
    const fresh = [
      app("1", "One", [owner("a"), owner("b")]),
      app("2", "Two", [owner("a"), owner("new")]),
      app("3", "Three", [owner("x", { accountEnabled: false })]),
    ];
    const { digests, refreshed, gone } = waitingDigests(c, fresh, "reminder-7");
    expect(digests.map((d: { ownerId: string; appIds: string[] }) => [d.ownerId, d.appIds])).toEqual([
      ["a", ["1", "2"]],
      ["b", ["1"]],
      ["new", ["2"]],
    ]);
    // Every unanswered app is re-read — Three too, in case it gained an owner.
    expect(Object.keys(refreshed).sort()).toEqual(["1", "2", "3"]);
    expect(gone).toEqual([]);
    // Three gained an owner who can be asked: they are reminded about it.
    const gained = waitingDigests(c, [...fresh.slice(0, 2), app("3", "Three", [owner("x", { accountEnabled: false }), owner("c")])], "reminder-7");
    expect(gained.digests.find((d: { ownerId: string }) => d.ownerId === "c").appIds).toEqual(["3"]);
  });

  it("waitingDigests (reminder) skips answered apps and owners already reminded, and names deleted pending apps", () => {
    const c = storedCampaign();
    c.apps["1"].answer = answer("kept");
    c.apps["2"].mails.a = { start: "2026-10-17T03:00:00.000Z", "reminder-7": "2026-10-24T03:00:00.000Z" };
    const three = app("3", "Three", [owner("x", { accountEnabled: false })]);
    const { digests, refreshed } = waitingDigests(c, [app("1", "One", [owner("a")]), app("2", "Two", [owner("a"), owner("new")]), three], "reminder-7");
    expect(digests.map((d: { ownerId: string; appIds: string[] }) => [d.ownerId, d.appIds])).toEqual([["new", ["2"]]]);
    expect(Object.keys(refreshed).sort()).toEqual(["2", "3"]);
    expect(waitingDigests(c, [app("1", "One", [owner("a")]), three], "reminder-7").gone).toEqual(["2"]);
  });
});

describe("final notice, deactivation and deadline report", () => {
  // The campaign started on TODAY (2026-10-17): day 30 is 2026-11-16, day 31 2026-11-17.
  const DAY_30 = "2026-11-16";
  const DAY_31 = "2026-11-17";
  const AT_30 = "2026-11-16T03:00:00.000Z";

  /** One, asked and given its final notice on day 30; Two, asked at the start only; Three, nobody to ask */
  function finalCampaign() {
    const c = storedCampaign();
    c.apps["1"].mails.a = { start: "2026-10-17T03:00:00.000Z", final: AT_30 };
    c.apps["2"].mails.a = { start: "2026-10-17T03:00:00.000Z" };
    return c;
  }

  it("an app the job deactivated is 'deactivated-no-answer' until an owner answers, and gets no more mail", () => {
    const c = storedCampaign();
    c.apps["1"].deactivatedOn = "2026-11-17T03:00:00.000Z";
    expect(appStatus(c.apps["1"])).toBe("deactivated-no-answer");
    // Neither start-mail retries nor reminders — a deactivated app is not waiting.
    expect(pendingStartPairs(c).map((p: { appObjectId: string }) => p.appObjectId)).toEqual(["2"]);
    const r = waitingDigests(c, [app("1", "One", [owner("a"), owner("b")], { isDisabled: true }), app("2", "Two", [owner("a")])], "reminder-7");
    // Not "deactivated outside the campaign" either: the job did it.
    expect(r.deactivated).toEqual([]);
    expect(Object.keys(r.refreshed)).toEqual(["2"]);
    expect(r.digests.flatMap((d: { appIds: string[] }) => d.appIds)).toEqual(["2"]);
    // The last answer wins: "Still needed" on the owner page reactivated it.
    c.apps["1"].answer = answer("kept");
    expect(appStatus(c.apps["1"])).toBe("kept");
  });

  it("the final notice is owed from the deadline day: the first run reads, later runs retry failed sends only", () => {
    const c = storedCampaign();
    expect(inFinalPhase(c, "2026-11-15")).toBe(false);
    expect(finalOwed(c, "2026-11-15")).toBe(false);
    expect(inFinalPhase(c, DAY_30)).toBe(true);
    expect(finalOwed(c, DAY_30)).toBe(true);
    // After a pause: owed on the first run after the deadline, never skipped.
    expect(finalOwed(c, "2026-11-20")).toBe(true);
    c.finalRun = AT_30;
    // a and b, the reachable owners of One and Two, have not got it: failed sends.
    expect(finalOwed(c, DAY_30)).toBe(true);
    c.apps["1"].mails = { a: { final: AT_30 }, b: { final: AT_30 } };
    expect(finalOwed(c, DAY_30)).toBe(true);
    c.apps["2"].mails = { a: { final: AT_30 } };
    expect(finalOwed(c, DAY_30)).toBe(false);
    // A new owner of an answered or deactivated app is owed nothing.
    c.apps["1"].owners.push({ id: "n", displayName: "New", reachable: true, reason: null });
    c.apps["1"].answer = answer("kept");
    expect(finalOwed(c, DAY_30)).toBe(false);
  });

  it("waitingDigests (final) lists each owner's waiting apps, skipping owners who have it", () => {
    const c = storedCampaign();
    c.apps["2"].mails.a = { final: AT_30 };
    c.apps["3"].deactivatedOn = AT_30; // not waiting any more
    const { digests } = waitingDigests(c, [
      app("1", "One", [owner("a"), owner("b")]),
      app("2", "Two", [owner("a"), owner("c")]),
      app("3", "Three", [owner("d")]),
    ], "final");
    expect(digests.map((d: { ownerId: string; appIds: string[] }) => [d.ownerId, d.appIds])).toEqual([
      ["a", ["1"]],
      ["b", ["1"]],
      ["c", ["2"]],
    ]);
  });

  it("deactivatedDigests: today's reachable owners of the apps just deactivated", () => {
    const c = finalCampaign();
    c.apps["1"].deactivatedOn = DAY_31;
    const digests = deactivatedDigests(c, [app("1", "One", [owner("a"), owner("x", { accountEnabled: false })]), app("2", "Two", [owner("a")])], ["1"]);
    expect(digests.map((d: { ownerId: string; appIds: string[] }) => [d.ownerId, d.appIds])).toEqual([["a", ["1"]]]);
  });

  it("deactivation is due the day after a final notice, only with every condition", () => {
    const c = finalCampaign();
    // Too early: the deadline day itself.
    expect(deactivationDue(c, DAY_30)).toEqual([]);
    // Two had no final notice, Three nobody was ever mailed about.
    expect(deactivationDue(c, DAY_31)).toEqual(["1"]);
    // The final went out today, not on an earlier day: tomorrow at the earliest.
    c.apps["1"].mails.a.final = "2026-11-17T09:00:00.000Z";
    expect(deactivationDue(c, DAY_31)).toEqual([]);
    expect(deactivationDue(c, "2026-11-18")).toEqual(["1"]);
  });

  it("deactivation waits for EVERY final notice to be from an earlier day: a last call sent today promised tomorrow", () => {
    const c = finalCampaign();
    // a got it on day 30; b, an owner added since, only on day 31.
    c.apps["1"].mails.b = { final: "2026-11-17T09:00:00.000Z" };
    expect(deactivationDue(c, DAY_31)).toEqual([]);
    expect(deactivationDue(c, "2026-11-18")).toEqual(["1"]);
  });

  it("deactivation needs the campaign's switch on (the job's off is written into it, decision 92)", () => {
    const c = finalCampaign();
    expect(deactivationDue({ ...c, deactivateWhenNoAnswer: false }, DAY_31)).toEqual([]);
  });

  it("never deactivates an answered app, nor one twice in a campaign", () => {
    const answered = finalCampaign();
    answered.apps["1"].answer = answer("kept");
    expect(deactivationDue(answered, DAY_31)).toEqual([]);
    const done = finalCampaign();
    done.apps["1"].deactivatedOn = "2026-11-17T03:00:00.000Z";
    // Even after someone reactivated it, on any later day.
    expect(deactivationDue(done, "2026-12-01")).toEqual([]);
  });

  it("deadlineReportDue: once, from the day after the deadline, not while an app's first final went out today", () => {
    const c = storedCampaign();
    expect(deadlineReportDue(c, DAY_30)).toBe(false);
    c.apps["1"].mails.a = { start: "2026-10-17T03:00:00.000Z", final: AT_30 };
    expect(deadlineReportDue(c, DAY_31)).toBe(true);
    // A mail outage on day 30: app 2's first final notice is accepted only on day 31,
    // so it is deactivated on day 32 — the report waits for that.
    c.apps["2"].mails.a = { start: "2026-10-17T03:00:00.000Z", final: "2026-11-17T03:00:00.000Z" };
    expect(deadlineReportDue(c, DAY_31)).toBe(false);
    expect(deadlineReportDue(c, "2026-11-18")).toBe(true);
    // An app whose final notice never went out does not hold the report back (app 3).
    c.deadlineReportedOn = "2026-11-18T03:00:00.000Z";
    expect(deadlineReportDue(c, "2026-11-19")).toBe(false);
  });

  it("deadlineReportDue: without deactivation a final notice sent today holds nothing back", () => {
    const c = storedCampaign();
    c.apps["2"].mails.a = { start: "2026-10-17T03:00:00.000Z", final: "2026-11-17T03:00:00.000Z" };
    // The anchor: with deactivation on, this app holds the report until tomorrow.
    expect(deadlineReportDue(c, DAY_31)).toBe(false);
    c.deactivateWhenNoAnswer = false;
    expect(deadlineReportDue(c, DAY_31)).toBe(true);
  });

  it("deadlineSummary counts the outcome and lists the deactivated and the still-open apps", () => {
    const c = storedCampaign();
    c.apps["1"].deactivatedOn = "2026-11-17T03:00:00.000Z";
    c.apps["2"].answer = answer("not-needed");
    const four = buildCampaign({ apps: [app("4", "Four", [owner("a")])], params: PARAMS, today: TODAY, isExcluded: () => null }).campaign.apps["4"];
    c.apps["4"] = { ...four, answer: answer("kept") };
    const report = deadlineSummary(c);
    expect(report.counts).toEqual({ kept: 1, deactivatedByOwner: 1, deactivatedNoAnswer: 1, open: 1 });
    expect(report.deactivated.map((a: { id: string }) => a.id)).toEqual(["1"]);
    expect(report.open.map((a: { id: string; owners: unknown[] }) => [a.id, a.owners.length])).toEqual([["3", 1]]);
    expect(summarizeCampaign({ campaign: c }).campaign.counts).toMatchObject({ deactivatedNoAnswer: 1, pending: 0, noReachableOwner: 1 });
  });
});

describe("runsLiveOnSchedule", () => {
  const job = { status: "enabled", executionMode: "live", schedule: { frequency: "daily" } };
  const config = { schedulerEnabled: true, backendAuthMode: "app-registration" };

  it("is true only when a scheduled Live run would deactivate", () => {
    expect(runsLiveOnSchedule(job, config)).toBe(true);
    expect(runsLiveOnSchedule(job, { ...config, backendAuthMode: "managed-identity" })).toBe(true);
    // Running now, enabled before the run.
    expect(runsLiveOnSchedule({ ...job, status: "running", statusBeforeRun: "enabled" }, config)).toBe(true);
  });

  it("is false for each scheduler gate, Dry Run and a backend without identity (B68)", () => {
    expect(runsLiveOnSchedule(undefined, config)).toBe(false);
    expect(runsLiveOnSchedule({ ...job, status: "disabled" }, config)).toBe(false);
    expect(runsLiveOnSchedule({ ...job, status: "running", statusBeforeRun: "disabled" }, config)).toBe(false);
    expect(runsLiveOnSchedule({ ...job, schedule: { frequency: "manual" } }, config)).toBe(false);
    expect(runsLiveOnSchedule({ ...job, executionMode: "dry-run" }, config)).toBe(false);
    expect(runsLiveOnSchedule({ ...job, executionMode: undefined }, config)).toBe(false);
    expect(runsLiveOnSchedule(job, { ...config, schedulerEnabled: false })).toBe(false);
    expect(runsLiveOnSchedule(job, { ...config, backendAuthMode: "delegated" })).toBe(false);
    expect(runsLiveOnSchedule(job, { ...config, backendAuthMode: "none" })).toBe(false);
  });
});

describe("the owner page", () => {
  it("ownerApps lists, per campaign, the apps whose stored owners include the caller", () => {
    const c1 = storedCampaign();
    c1.apps["1"].answer = answer("kept", "Owner b");
    const c2 = buildCampaign({ apps: [app("9", "Other", [owner("z")])], params: PARAMS, today: TODAY, isExcluded: () => null }).campaign;
    const result = ownerApps({ "auto-1": { campaign: c1 }, "auto-2": { campaign: c2 }, "auto-3": { campaign: null } }, "a", TODAY);
    expect(result).toEqual([
      {
        automationId: "auto-1",
        deadlineOn: "2026-11-16",
        deactivationOn: "2026-11-17",
        paused: false,
        apps: [
          // The answer names who and when — never the answering user's id.
          { id: "1", appId: "app-1", displayName: "One", multiTenant: false, status: "kept", answer: { value: "kept", byName: "Owner b", at: "2026-10-20T09:00:00.000Z" } },
          { id: "2", appId: "app-2", displayName: "Two", multiTenant: false, status: "pending", answer: null },
        ],
      },
    ]);
    // An owner who cannot be mailed still owns the app and may answer.
    expect(ownerApps({ "auto-1": { campaign: c1 } }, "x", TODAY)[0].apps.map((a: { id: string }) => a.id)).toEqual(["3"]);
    expect(ownerApps({ "auto-1": { campaign: c1 } }, "nobody", TODAY)).toEqual([]);
    // A campaign whose interval is over is not running any more: nothing to answer.
    expect(isCampaignRunning({ campaign: c1 }, "2027-04-16")).toBe(true);
    expect(isCampaignRunning({ campaign: c1 }, "2027-04-17")).toBe(false);
    expect(ownerApps({ "auto-1": { campaign: c1 } }, "a", "2027-04-17")).toEqual([]);
    // Without a scheduled Live run the campaign still lists the apps, without a deactivation date.
    const isPaused = (id: string) => id === "auto-1";
    expect(ownerApps({ "auto-1": { campaign: c1 } }, "a", TODAY, undefined, isPaused)[0]).toMatchObject({ deadlineOn: "2026-11-16", deactivationOn: null, paused: true });
    expect(ownerApps({ "auto-1": { campaign: c1 } }, "a", TODAY, undefined, isPaused)[0].apps).toHaveLength(2);
    expect(ownerApps({ "auto-1": { campaign: { ...c1, deactivateWhenNoAnswer: false } } }, "a", TODAY, undefined, isPaused)[0]).toMatchObject({ deactivationOn: null, paused: false });
  });

  describe("answerAsOwner — the answer endpoint without HTTP", () => {
    const owner_a = { oid: "a", name: "Owner a" };
    const body = { automationId: "auto-1", appObjectId: "1", answer: "kept" };
    /** A store holding one campaign, recording answers in memory */
    const storeWith = (entry: unknown, answers: unknown[] = []) => ({
      read: (id: string) => (id === "auto-1" ? entry : null),
      recordAnswer: (...args: unknown[]) => {
        answers.push(args);
        return true;
      },
    });
    const live = (ownerIds: string[], isDisabled: boolean) => vi.fn(async () => ({ ownerIds, isDisabled }));

    it("answers 400 for a malformed body, before anything is read", async () => {
      const readLive = live(["a"], false);
      for (const bad of [null, { ...body, answer: "maybe" }, { ...body, appObjectId: 1 }]) {
        const r = await answerAsOwner({ store: storeWith({ campaign: storedCampaign() }), body: bad, user: owner_a, today: TODAY, readLive });
        expect(r.status).toBe(400);
      }
      expect(readLive).not.toHaveBeenCalled();
    });

    it.each([
      ["an app outside the campaign", { ...body, appObjectId: "9" }, owner_a, TODAY],
      ["a caller who is not a stored owner", body, { oid: "stranger", name: "S" }, TODAY],
      ["a campaign that is over", body, owner_a, "2027-04-17"],
      ["another job", { ...body, automationId: "auto-2" }, owner_a, TODAY],
    ])("answers the same 404 for %s, without reading Graph", async (_label, b, user, today) => {
      const readLive = live(["a"], false);
      const r = await answerAsOwner({ store: storeWith({ campaign: storedCampaign() }), body: b, user, today, readLive });
      expect(r).toEqual({ status: 404, body: { error: "This app is not part of a running attestation campaign." } });
      expect(readLive).not.toHaveBeenCalled();
    });

    it("hides Graph and store details from the caller", async () => {
      const failing = vi.fn(async () => {
        throw new Error("Graph GET /applications/1/owners → 403: secret detail");
      });
      const r = await answerAsOwner({ store: storeWith({ campaign: storedCampaign() }), body, user: owner_a, today: TODAY, readLive: failing });
      expect(r).toEqual({ status: 502, body: { error: "The app's owners could not be checked. Try again later." } });
      const broken = { read: () => { throw new Error("EACCES /data/app-attestations.json"); }, recordAnswer: vi.fn() };
      const s2 = await answerAsOwner({ store: broken, body, user: owner_a, today: TODAY, readLive: live(["a"], false) });
      expect(s2.status).toBe(500);
      expect(JSON.stringify(s2.body)).not.toContain("EACCES");
    });

    it("refuses a stored owner who is no owner any more, and an answer the app's state contradicts", async () => {
      const entry = { campaign: storedCampaign() };
      expect((await answerAsOwner({ store: storeWith(entry), body, user: owner_a, today: TODAY, readLive: live(["b"], false) })).status).toBe(403);
      expect((await answerAsOwner({ store: storeWith(entry), body, user: owner_a, today: TODAY, readLive: live(["a"], true) })).status).toBe(409);
    });

    it("records the answer of a live owner", async () => {
      const answers: unknown[][] = [];
      const r = await answerAsOwner({ store: storeWith({ campaign: storedCampaign() }, answers), body, user: owner_a, today: TODAY, readLive: live(["a", "b"], false) });
      expect(r).toEqual({ status: 200, body: { ok: true } });
      expect(answers).toHaveLength(1);
      expect(answers[0].slice(0, 2)).toEqual(["auto-1", "1"]);
      expect(answers[0][2]).toMatchObject({ value: "kept", byId: "a", byName: "Owner a" });
      // Only into the campaign that was checked: the one started on TODAY.
      expect(answers[0][3]).toBe(TODAY);
    });

    it("never offers IDemFlow's own app, nor records an answer for it, while a campaign still holds it", async () => {
      // A campaign that took the app in before it counted as IDemFlow's (a
      // paused or Dry Run job never drops it); server.cjs passes the app jobs' rule.
      const entry = { campaign: storedCampaign() };
      const isOwnApp = (a: { appId: string }) => (a.appId === "app-1" ? "IDemFlow's own app registration" : null);
      expect(ownerApps({ "auto-1": entry }, "a", TODAY)[0].apps.map((a: { id: string }) => a.id)).toEqual(["1", "2"]);
      expect(ownerApps({ "auto-1": entry }, "a", TODAY, isOwnApp)[0].apps.map((a: { id: string }) => a.id)).toEqual(["2"]);
      expect(ownerApps({ "auto-1": entry }, "b", TODAY, isOwnApp)).toEqual([]);
      const answers: unknown[][] = [];
      const readLive = live(["a"], true);
      const r = await answerAsOwner({
        store: storeWith(entry, answers),
        body: { ...body, answer: "not-needed" },
        user: owner_a,
        today: TODAY,
        readLive,
        isOwnApp,
      });
      expect(r).toEqual({ status: 404, body: { error: "This app is not part of a running attestation campaign." } });
      expect(readLive).not.toHaveBeenCalled();
      expect(answers).toEqual([]);
    });

    it("answers 409 when the campaign changed while Graph was read", async () => {
      const store = { read: () => ({ campaign: storedCampaign() }), recordAnswer: vi.fn(() => false) };
      const r = await answerAsOwner({ store, body, user: owner_a, today: TODAY, readLive: live(["a"], false) });
      expect(r).toEqual({
        status: 409,
        body: { error: "The campaign changed while your answer was being checked. Reload the page and answer again." },
      });
      expect(store.recordAnswer).toHaveBeenCalledTimes(1);
    });
  });

  describe("recordOwnerAnswer", () => {
    const user = { oid: "a", name: "Owner a" };
    const base = { app: storedCampaign().apps["1"], user, isOwner: true };

    it("403 for a caller who is no owner (any more)", () => {
      expect(recordOwnerAnswer({ ...base, answer: "kept", isOwner: false, isDisabled: false })).toEqual({
        ok: false,
        status: 403,
        error: "You are not an owner of this app registration (any more).",
      });
    });

    it.each([false, undefined, null])("409 for not-needed while the app is active (isDisabled %j)", (isDisabled) => {
      expect(recordOwnerAnswer({ ...base, answer: "not-needed", isDisabled })).toEqual({
        ok: false,
        status: 409,
        error: "The app is still active, so the answer was not recorded. Deactivate it first.",
      });
    });

    it("409 for kept while the app is deactivated", () => {
      expect(recordOwnerAnswer({ ...base, answer: "kept", isDisabled: true })).toEqual({
        ok: false,
        status: 409,
        error: "The app is still deactivated, so the answer was not recorded. Reactivate it first.",
      });
    });

    it("records who answered what, and when", () => {
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(new Date("2026-10-20T09:00:00Z"));
      try {
        expect(recordOwnerAnswer({ ...base, answer: "kept", isDisabled: false })).toEqual({
          ok: true,
          record: { value: "kept", byId: "a", byName: "Owner a", at: "2026-10-20T09:00:00.000Z" },
        });
        expect(recordOwnerAnswer({ ...base, answer: "not-needed", isDisabled: true }).record.value).toBe("not-needed");
        // The directory name of the stored owner wins over the token's; an owner not stored
        // takes the token's name, and without one is "An owner" — never a sign-in name.
        expect(recordOwnerAnswer({ ...base, answer: "kept", isDisabled: false, user: { oid: "a", name: "Token Name" } }).record.byName).toBe("Owner a");
        expect(recordOwnerAnswer({ ...base, answer: "kept", isDisabled: false, user: { oid: "zz", name: "Token Name" } }).record.byName).toBe("Token Name");
        expect(recordOwnerAnswer({ ...base, answer: "kept", isDisabled: false, user: { oid: "zz", name: "" } }).record.byName).toBe("An owner");
      } finally {
        vi.useRealTimers();
      }
    });
  });

  it("summarizeCampaign counts answered apps apart and shows the answer", () => {
    const c = storedCampaign();
    c.apps["1"].answer = answer("kept");
    c.apps["2"].answer = answer("not-needed");
    // An owner reached only by a reminder counts as mailed, from that reminder on.
    c.apps["1"].mails.b = { "reminder-7": "2026-10-24T03:00:00.000Z" };
    const { campaign } = summarizeCampaign({ campaign: c });
    expect(campaign.counts).toMatchObject({ apps: 3, pending: 0, kept: 1, deactivatedByOwner: 1, noReachableOwner: 1 });
    const one = campaign.apps.find((a: { id: string }) => a.id === "1");
    expect(one.answer).toEqual({ value: "kept", byName: "Owner a", at: "2026-10-20T09:00:00.000Z" });
    expect(one.owners.find((o: { id: string }) => o.id === "b").mailedAt).toBe("2026-10-24T03:00:00.000Z");
  });
});

describe("createAttestationStore", () => {
  const file = join(dir, "app-attestations.json");

  it("reads empty without touching the disk", () => {
    const store = createAttestationStore(file);
    expect(store.read("auto-1")).toBeNull();
    store.remove("auto-1");
    store.recordMail("auto-1", "a", ["1"], "start", "2026-10-17T03:00:00.000Z");
    expect(existsSync(file)).toBe(false);
  });

  it("stores a campaign, records mails and reports per app, refreshes owners, and removes it", () => {
    const store = createAttestationStore(file);
    store.startCampaign("auto-1", storedCampaign());
    store.recordMail("auto-1", "a", ["1", "2", "gone"], "start", "2026-10-17T03:00:00.000Z");
    store.recordIdentityTeamReport("auto-1", ["3"], "2026-10-17T03:05:00.000Z");
    store.refreshOwners("auto-1", { "1": [{ id: "b", displayName: "Owner b", reachable: false, reason: "disabled" }] });
    const onDisk = JSON.parse(readFileSync(file, "utf-8"));
    const apps = onDisk.automations["auto-1"].campaign.apps;
    expect(onDisk.version).toBe(1);
    expect(apps["1"].mails).toEqual({ a: { start: "2026-10-17T03:00:00.000Z" } });
    expect(apps["2"].mails).toEqual({ a: { start: "2026-10-17T03:00:00.000Z" } });
    expect(apps["3"].mails).toEqual({});
    expect(apps.gone).toBeUndefined();
    expect(apps["3"].reportedToIdentityTeam).toBe("2026-10-17T03:05:00.000Z");
    expect(apps["1"].owners).toEqual([{ id: "b", displayName: "Owner b", reachable: false, reason: "disabled" }]);
    store.remove("auto-1");
    expect(store.read("auto-1")).toBeNull();
  });

  it("re-reads before every write, so another writer's change survives", () => {
    const store = createAttestationStore(file);
    store.startCampaign("auto-1", storedCampaign());
    // Another writer (the P2 answer endpoint) adds an entry behind its back.
    const other = JSON.parse(readFileSync(file, "utf-8"));
    other.automations["auto-2"] = { campaign: storedCampaign() };
    writeFileSync(file, JSON.stringify(other));
    store.recordMail("auto-1", "b", ["1"], "start", "2026-10-17T03:00:00.000Z");
    expect(store.read("auto-2")).not.toBeNull();
    expect(store.read("auto-1").campaign.apps["1"].mails.b.start).toBe("2026-10-17T03:00:00.000Z");
  });

  it("refuses a corrupt file instead of reading it as empty", () => {
    writeFileSync(file, "{not json");
    const store = createAttestationStore(file);
    // Read as empty, the next run would start over and overwrite every job's campaign.
    expect(() => store.read("auto-1")).toThrow(/cannot be read, so nothing was sent/);
    expect(() => store.startCampaign("auto-1", storedCampaign())).toThrow(/cannot be read/);
    expect(readFileSync(file, "utf-8")).toBe("{not json");
  });

  it("readAll returns every job's entry", () => {
    const f = join(dir, "all.json");
    const store = createAttestationStore(f);
    expect(store.readAll()).toEqual({});
    store.startCampaign("auto-1", storedCampaign());
    store.startCampaign("auto-2", storedCampaign());
    expect(Object.keys(store.readAll()).sort()).toEqual(["auto-1", "auto-2"]);
  });

  it("recordAnswer re-reads before it writes and is a no-op for an app, job or campaign that is gone", () => {
    const f = join(dir, "answers.json");
    const store = createAttestationStore(f);
    store.startCampaign("auto-1", storedCampaign());
    // A run records a mail behind the answer's back; both must survive.
    const other = createAttestationStore(f);
    other.recordMail("auto-1", "b", ["1"], "reminder-7", "2026-10-24T03:00:00.000Z");
    expect(store.recordAnswer("auto-1", "1", answer("kept"), TODAY)).toBe(true);
    const app1 = store.read("auto-1").campaign.apps["1"];
    expect(app1.answer).toEqual(answer("kept"));
    expect(app1.mails.b).toEqual({ "reminder-7": "2026-10-24T03:00:00.000Z" });
    // The last answer wins.
    expect(store.recordAnswer("auto-1", "1", answer("not-needed"), TODAY)).toBe(true);
    expect(store.read("auto-1").campaign.apps["1"].answer.value).toBe("not-needed");
    store.dropApps("auto-1", ["2"]);
    const before = readFileSync(f, "utf-8");
    // An app that left the campaign, another job, and a campaign that is not the job's any more.
    expect(store.recordAnswer("auto-1", "2", answer("kept"), TODAY)).toBe(false);
    expect(store.recordAnswer("auto-9", "1", answer("kept"), TODAY)).toBe(false);
    expect(store.recordAnswer("auto-1", "1", answer("kept"), "2026-04-17")).toBe(false);
    expect(readFileSync(f, "utf-8")).toBe(before);
  });

  it("records the final run, a deactivation and the deadline report once, re-reading first", () => {
    const f = join(dir, "p3.json");
    const store = createAttestationStore(f);
    store.startCampaign("auto-1", storedCampaign());
    store.recordFinalRun("auto-1", "2026-11-16T03:00:00.000Z");
    store.recordFinalRun("auto-1", "2026-11-17T03:00:00.000Z");
    store.recordDeactivation("auto-1", "1", "2026-11-17T03:00:00.000Z");
    // Another writer records an answer in between; it survives.
    createAttestationStore(f).recordAnswer("auto-1", "2", answer("kept"), TODAY);
    store.recordDeactivation("auto-1", "1", "2026-11-18T03:00:00.000Z");
    store.recordDeactivation("auto-1", "gone", "2026-11-17T03:00:00.000Z");
    store.recordDeadlineReport("auto-1", "2026-11-17T03:05:00.000Z");
    store.recordDeadlineReport("auto-1", "2026-11-18T03:05:00.000Z");
    const { campaign } = store.read("auto-1");
    expect(campaign.finalRun).toBe("2026-11-16T03:00:00.000Z");
    expect(campaign.apps["1"].deactivatedOn).toBe("2026-11-17T03:00:00.000Z");
    expect(campaign.apps["2"].answer.value).toBe("kept");
    expect(campaign.apps.gone).toBeUndefined();
    expect(campaign.deadlineReportedOn).toBe("2026-11-17T03:05:00.000Z");
    // No campaign: nothing is written.
    store.recordDeactivation("auto-9", "1", "2026-11-17T03:00:00.000Z");
    expect(store.read("auto-9")).toBeNull();
  });

  it("drops apps from the running campaign", () => {
    const store = createAttestationStore(join(dir, "drop.json"));
    store.startCampaign("auto-1", storedCampaign());
    store.dropApps("auto-1", ["2", "missing"]);
    expect(Object.keys(store.read("auto-1").campaign.apps).sort()).toEqual(["1", "3"]);
  });
});

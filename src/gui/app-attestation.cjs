/**
 * App Owner Attestation — the pure campaign logic and its store.
 *
 * A campaign asks every owner of an app registration, in one digest mail,
 * whether their apps are still needed (docs/features/scheduled-jobs.md,
 * ADRs 0002 and 0003).
 * This module decides who is asked about what and which apps are deactivated
 * when, and remembers which mails Graph accepted, what the owners answered and
 * what the job deactivated; the engine branch in automation-engine.cjs reads
 * the tenant, sends the mails and deactivates, the owner
 * endpoints in server.cjs take the answers. No I/O happens at require time: the store touches its file
 * only when one of its methods is called.
 */

const path = require("path");
const { readJsonOr, writeJsonAtomic } = require("./store.cjs");
const { addMonthsClamped } = require("./automation-schedule.cjs");

/** Sign-in audiences that reach beyond the home tenant */
const MULTI_TENANT_AUDIENCES = ["AzureADMultipleOrgs", "AzureADandPersonalMicrosoftAccount", "PersonalMicrosoftAccount"];

/** Apps younger than this join the next campaign: their owners are still setting them up. */
const MIN_APP_AGE_DAYS = 30;

const DAY_MS = 24 * 60 * 60 * 1000;

/** Whether deactivating this app would affect other tenants too */
function isMultiTenant(app) {
  return MULTI_TENANT_AUDIENCES.includes(app.signInAudience);
}

/**
 * Whether an owner can be asked, and at which address. Only an enabled user
 * with `mail`, else the first non-empty `otherMails` entry, is reachable —
 * never the UPN, which for a dedicated admin account is no mailbox. An owner
 * whose `accountEnabled` did not come back counts as "unreadable", never as
 * enabled. The display name falls back to the UPN for display only.
 */
function classifyOwner(owner) {
  const base = { id: owner.id, displayName: owner.displayName || owner.userPrincipalName || "(unnamed)" };
  const unreachable = (reason) => ({ ...base, reachable: false, reason, address: null });
  if (owner["@odata.type"] !== "#microsoft.graph.user") return unreachable("service principal");
  if (typeof owner.accountEnabled !== "boolean") return unreachable("unreadable");
  if (!owner.accountEnabled) return unreachable("disabled");
  const address = owner.mail?.trim() || owner.otherMails?.find((m) => m?.trim())?.trim();
  return address ? { ...base, reachable: true, reason: null, address } : unreachable("no address");
}

/**
 * The reminder days of the job's text field: whole numbers of at least 1,
 * separated by commas and/or spaces; a duplicate is harmless (each day's
 * reminder is sent once). Empty means no reminders; anything else fails,
 * never a silently shortened list. Whether they fit the deadline is checked
 * when a campaign starts (buildCampaign) — a running campaign keeps the
 * deadline and the days it froze, whatever the job says today.
 */
function parseReminderDays(text) {
  const raw = String(text ?? "").trim();
  const parts = raw.split(/[\s,]+/).filter(Boolean);
  if (parts.some((p) => !/^\d+$/.test(p) || Number(p) < 1)) {
    return {
      ok: false,
      error: `Reminder days must be whole numbers of at least 1, separated by commas, not "${raw}". Nothing was sent.`,
    };
  }
  return { ok: true, days: parts.map(Number) };
}

/**
 * The job's numbers, validated and never clamped: an interval of 1–24 whole
 * months, a deadline of at least one whole day and the reminder days. Values arrive as stored — strings or numbers. "Deactivate when nobody
 * answers" is on unless it is explicitly off.
 */
function validateAttestationParams(parameters = {}) {
  const intervalMonths = Number(parameters.campaignIntervalMonths);
  const deadlineDays = Number(parameters.responseDeadlineDays);
  if (!Number.isInteger(intervalMonths) || intervalMonths < 1 || intervalMonths > 24) {
    return {
      ok: false,
      error: `The campaign interval must be a whole number of months from 1 to 24, not "${parameters.campaignIntervalMonths}". Nothing was sent.`,
    };
  }
  if (!Number.isInteger(deadlineDays) || deadlineDays < 1) {
    return {
      ok: false,
      error: `The response deadline must be a whole number of days, at least 1, not "${parameters.responseDeadlineDays}". Nothing was sent.`,
    };
  }
  const reminders = parseReminderDays(parameters.reminderDays);
  if (!reminders.ok) return reminders;
  return {
    ok: true,
    params: {
      intervalMonths,
      deadlineDays,
      reminderDays: reminders.days,
      deactivateWhenNoAnswer: parameters.deactivateWhenNoAnswer !== false,
    },
  };
}

/** A "YYYY-MM-DD" date plus whole days (UTC) */
function addDays(date, days) {
  return new Date(Date.parse(`${date}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10);
}

/** Whole days from one "YYYY-MM-DD" date to another */
function daysBetween(from, to) {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY_MS);
}

/** Compare by display name, case-insensitively — the order owners read their lists in */
const byName = (a, b) => a.displayName.localeCompare(b.displayName, "en", { sensitivity: "base" });

/**
 * One digest per reachable owner, listing every app they own: owners and
 * their apps sorted by display name, so a Dry Run always picks the same
 * sample. `apps` carry classified owners.
 */
function digestsFor(apps) {
  const byOwner = new Map();
  for (const app of [...apps].sort(byName)) {
    for (const owner of app.owners) {
      if (!owner.reachable) continue;
      if (!byOwner.has(owner.id)) {
        byOwner.set(owner.id, { ownerId: owner.id, displayName: owner.displayName, address: owner.address, appIds: [] });
      }
      byOwner.get(owner.id).appIds.push(app.id);
    }
  }
  return [...byOwner.values()].sort(byName);
}

/** Keep a campaign app's owners without their addresses: the store holds none, mails re-read them. */
const storedOwner = ({ id, displayName, reachable, reason }) => ({ id, displayName, reachable, reason });

/**
 * Plan a campaign that starts `today` ("YYYY-MM-DD", UTC) from the Graph read
 * of every app registration with its complete owners. Agent identity
 * blueprints are skipped, excluded and too-young apps reported apart. Fails
 * (`invalid`) when the deadline would not end at least two days before the
 * next campaign starts. Returns the campaign as it is stored, plus one digest
 * per reachable owner.
 */
function buildCampaign({ apps, params, today, isExcluded }) {
  const nextCampaignOn = addMonthsClamped(today, params.intervalMonths);
  const span = daysBetween(today, nextCampaignOn);
  if (params.deadlineDays + 2 > span) {
    return {
      invalid:
        `A response deadline of ${params.deadlineDays} days does not end at least two days before the next campaign starts on ${nextCampaignOn}, ${span} days after this one. ` +
        "Shorten the deadline or lengthen the interval. Nothing was sent.",
    };
  }
  // Every reminder day must fall before the deadline.
  const late = params.reminderDays.filter((d) => d >= params.deadlineDays);
  if (late.length > 0) {
    return {
      invalid: `Reminder day ${late[0]} is not before the response deadline of ${params.deadlineDays} days. Remove it or lengthen the deadline. Nothing was sent.`,
    };
  }
  const youngAfter = Date.parse(`${today}T00:00:00Z`) - MIN_APP_AGE_DAYS * DAY_MS;
  const excluded = [];
  const tooYoung = [];
  const deactivated = [];
  const inScope = [];
  const campaignApps = {};
  for (const app of apps) {
    // GET /applications also returns agent identity blueprints (backlog I2).
    if (app["@odata.type"] && app["@odata.type"] !== "#microsoft.graph.application") continue;
    const reason = isExcluded(app);
    if (reason) {
      excluded.push({ app, reason });
      continue;
    }
    // Already deactivated: nobody needs to be asked, and an owner must not be
    // led to reactivate an app the identity team switched off. Unset is null.
    if (app.isDisabled === true) {
      deactivated.push(app);
      continue;
    }
    // A missing creation date counts as old, as in Orphaned App Cleanup.
    if (Date.parse(app.createdDateTime) > youngAfter) {
      tooYoung.push(app);
      continue;
    }
    const displayName = app.displayName || app.appId || "(unnamed app)";
    const owners = (app.owners || []).map(classifyOwner);
    inScope.push({ id: app.id, displayName, owners });
    campaignApps[app.id] = {
      appId: app.appId,
      displayName,
      multiTenant: isMultiTenant(app),
      owners: owners.map(storedOwner),
      mails: {},
      reportedToIdentityTeam: null,
    };
  }
  return {
    campaign: {
      startedOn: today,
      deadlineDays: params.deadlineDays,
      reminderDays: params.reminderDays,
      deactivateWhenNoAnswer: params.deactivateWhenNoAnswer,
      nextCampaignOn,
      apps: campaignApps,
    },
    digests: digestsFor(inScope),
    excluded,
    tooYoung,
    deactivated,
  };
}

/** The dates a campaign froze at its start: answer deadline, deactivation (null when off), next campaign */
function campaignDates(campaign) {
  const deadlineOn = addDays(campaign.startedOn, campaign.deadlineDays);
  return {
    deadlineOn,
    deactivationOn: campaign.deactivateWhenNoAnswer ? addDays(deadlineOn, 1) : null,
    nextCampaignOn: campaign.nextCampaignOn,
  };
}

/** Whether a new campaign starts today: none yet, or the running one's interval is over */
function isCampaignDue(entry, today) {
  return !entry || !entry.campaign || today >= entry.campaign.nextCampaignOn;
}

/**
 * An app's state: an owner's answer decides it ("kept", or
 * "deactivated-by-owner" for "not needed") — also after the job deactivated
 * it, since the last answer wins. Unanswered, it is "deactivated-no-answer"
 * once the job deactivated it, "pending" once someone can be or was asked
 * about it, "no-reachable-owner" while nobody can. An owner mailed about the
 * app keeps it pending even if they cannot be reached any more: somebody was
 * asked.
 */
function appStatus(campaignApp) {
  if (campaignApp.answer?.value === "kept") return "kept";
  if (campaignApp.answer?.value === "not-needed") return "deactivated-by-owner";
  if (campaignApp.deactivatedOn) return "deactivated-no-answer";
  const asked = Object.keys(campaignApp.mails || {}).length > 0;
  return asked || campaignApp.owners.some((o) => o.reachable) ? "pending" : "no-reachable-owner";
}

/**
 * Whether the campaign still waits for an answer about this app: nobody
 * answered and the job has not deactivated it. Only such apps get mails,
 * and only they can be deactivated.
 */
const isWaiting = (app) => !app.answer && !app.deactivatedOn;

/** Whether Graph accepted any mail of this campaign (start or reminder) to this owner about this app */
const mailedAbout = (app, ownerId) => Object.keys(app.mails?.[ownerId] || {}).length > 0;

/**
 * The (app, owner) pairs still waiting to be asked: reachable owners of a
 * waiting app that Graph has delivered no mail about it to yet.
 */
function pendingStartPairs(campaign) {
  const pairs = [];
  for (const [appObjectId, app] of Object.entries(campaign.apps)) {
    if (!isWaiting(app)) continue;
    for (const o of app.owners) if (o.reachable && !mailedAbout(app, o.id)) pairs.push({ appObjectId, ownerId: o.id });
  }
  return pairs;
}

/** Whether a stored reachable owner of a waiting app has no accepted mail of `event` about it (a failed send) */
const someOwnerLacks = (campaign, event) =>
  Object.values(campaign.apps).some((app) => isWaiting(app) && app.owners.some((o) => o.reachable && !app.mails?.[o.id]?.[event]));

/**
 * The reminder due today, or null: the latest reminder day the campaign has
 * reached, as long as its deadline has not (from the deadline day on, P3's
 * final notice takes over). Only the latest — after a pause, the missed ones
 * are not sent in a row.
 */
function dueReminder(campaign, today) {
  const dayIndex = daysBetween(campaign.startedOn, today);
  if (dayIndex >= campaign.deadlineDays) return null;
  const due = campaign.reminderDays.filter((d) => d <= dayIndex);
  return due.length > 0 ? Math.max(...due) : null;
}

/**
 * Whether the reminder of `day` still has work: the day's run has not read
 * the tenant yet (only that read finds an owner added since, decision 13), or
 * a stored reachable owner of a waiting app has not got it (a failed send).
 */
function reminderOwed(campaign, day) {
  if (day === null) return false;
  if (!campaign.reminderRuns?.[day]) return true;
  return someOwnerLacks(campaign, `reminder-${day}`);
}

/** Whether the campaign has reached its deadline day: from then on the final notice replaces reminders and start-mail retries */
function inFinalPhase(campaign, today) {
  return daysBetween(campaign.startedOn, today) >= campaign.deadlineDays;
}

/** Whether the day after the deadline has come — deactivation and the deadline report start then */
function pastDeadline(campaign, today) {
  return daysBetween(campaign.startedOn, today) >= campaign.deadlineDays + 1;
}

/**
 * Whether the final notice still has work: from the deadline day on, the
 * first run reads the tenant (`finalRun` not yet recorded — after a pause that
 * is the first run after the deadline, never skipped), later runs only retry
 * a send that failed.
 */
function finalOwed(campaign, today) {
  if (!inFinalPhase(campaign, today)) return false;
  return !campaign.finalRun || someOwnerLacks(campaign, "final");
}

/**
 * Whether the job deactivates this app today (decision 80). All of these
 * must hold: the campaign's switch is on — frozen at the start, and turned
 * off for good once the job's switch goes off (switchOffDeactivation, run
 * before every read of a running campaign), so switching it off stops
 * deactivation at once and switching it on mid-campaign does not start it;
 * the day after the deadline has come; nobody answered and the job has not
 * deactivated it before in this campaign (never twice, even when someone
 * reactivated it); and its final notice went out, every one of them on an
 * earlier UTC day than today — which also proves an owner received a mail of
 * this campaign, and keeps the promise of a last call sent today (an owner
 * added since) that the app stays until tomorrow.
 */
function isDeactivationDue(campaign, appObjectId, today) {
  const app = Object.hasOwn(campaign.apps, appObjectId) ? campaign.apps[appObjectId] : null;
  if (!app || !isWaiting(app)) return false;
  if (!campaign.deactivateWhenNoAnswer || !pastDeadline(campaign, today)) return false;
  const finals = Object.values(app.mails || {}).map((m) => m.final).filter((f) => typeof f === "string");
  return finals.length > 0 && finals.every((f) => f.slice(0, 10) < today);
}

/** The object ids of the apps the job deactivates today (isDeactivationDue) */
function deactivationDue(campaign, today) {
  return Object.keys(campaign.apps).filter((id) => isDeactivationDue(campaign, id, today));
}

/**
 * Whether the identity team's deadline report is due: once, from the day
 * after the deadline on, but not while a waiting app got its FIRST accepted
 * final notice today (after a pause, or after a mail outage on the deadline
 * day): that app is deactivated only tomorrow, and a report sent now would
 * list it as still open. An app whose final notice never went out does not
 * hold the report back — it stays open, and the report says so.
 */
function deadlineReportDue(campaign, today) {
  if (!pastDeadline(campaign, today) || campaign.deadlineReportedOn) return false;
  // Without deactivation nothing changes tomorrow: no reason to wait.
  if (!campaign.deactivateWhenNoAnswer) return true;
  return !Object.values(campaign.apps).some((app) => {
    if (!isWaiting(app)) return false;
    const finals = Object.values(app.mails || {}).map((m) => m.final).filter(Boolean).sort();
    return finals.length > 0 && finals[0].startsWith(today);
  });
}

/**
 * What the deadline report says: how many apps were kept, deactivated by
 * their owner, deactivated for no answer, or are still open (unanswered and
 * not deactivated — nobody could be asked, or deactivation is off), plus the
 * deactivated and the still-open apps with their stored owners, by name.
 */
function deadlineSummary(campaign) {
  const apps = Object.entries(campaign.apps)
    .map(([id, app]) => ({ id, ...app, status: appStatus(app) }))
    .sort(byName);
  const having = (...statuses) => apps.filter((a) => statuses.includes(a.status));
  const deactivated = having("deactivated-no-answer");
  const open = having("pending", "no-reachable-owner");
  return {
    counts: {
      kept: having("kept").length,
      deactivatedByOwner: having("deactivated-by-owner").length,
      deactivatedNoAnswer: deactivated.length,
      open: open.length,
    },
    deactivated,
    open,
  };
}

/** Apps nobody can be asked about that the identity team has not been told of yet */
function unreportedUnreachable(campaign) {
  return Object.entries(campaign.apps)
    .filter(([, app]) => appStatus(app) === "no-reachable-owner" && !app.reportedToIdentityTeam)
    .map(([id, app]) => ({ id, ...app }));
}

/**
 * The mails a running campaign owes about the `waiting` apps, from today's
 * read: each waiting app gets its owners re-classified (decision 13: owners
 * are re-read before every mail), and each of today's reachable owners for
 * whom `owes(storedApp, ownerId)` holds gets it in their digest. Returns the
 * digests and the refreshed owners per app, so the store can record who the
 * app's owners are now — an app that lost its last reachable owner before
 * anyone was asked then becomes "no-reachable-owner" and goes to the identity
 * team. `gone` names the waiting apps today's (complete) read no longer
 * contains: they were deleted and leave the campaign. `deactivated` names the
 * waiting apps someone deactivated outside the campaign since: they leave it
 * too, so no mail leads an owner to switch them back on.
 */
function digestsFromRead(campaign, apps, waiting, owes) {
  const present = new Set(apps.map((app) => app.id));
  const refreshed = {};
  const toMail = [];
  const deactivated = [];
  for (const app of apps) {
    if (!waiting.has(app.id)) continue;
    if (app.isDisabled === true) {
      deactivated.push(app.id);
      continue;
    }
    const stored = campaign.apps[app.id];
    const owners = (app.owners || []).map(classifyOwner);
    refreshed[app.id] = owners.map(storedOwner);
    toMail.push({ id: app.id, displayName: stored.displayName, owners: owners.filter((o) => o.reachable && owes(stored, o.id)) });
  }
  return { digests: digestsFor(toMail), refreshed, gone: [...waiting].filter((id) => !present.has(id)), deactivated };
}

/** The start mails a running campaign still owes: today's reachable owners of the waiting apps not yet asked about them */
function retryDigests(campaign, apps) {
  const waiting = new Set(pendingStartPairs(campaign).map((p) => p.appObjectId));
  return digestsFromRead(campaign, apps, waiting, (app, ownerId) => !mailedAbout(app, ownerId));
}

/**
 * The mails of `event` (a reminder `reminder-<day>`, or the final notice
 * `final`): for every waiting app — those nobody could be asked about too,
 * since an owner may have been added — today's reachable owners without that
 * mail about it. One digest per owner, listing all their waiting apps.
 */
function waitingDigests(campaign, apps, event) {
  const waiting = new Set(Object.keys(campaign.apps).filter((id) => isWaiting(campaign.apps[id])));
  return digestsFromRead(campaign, apps, waiting, (app, ownerId) => !app.mails?.[ownerId]?.[event]);
}

/**
 * The "Deactivated" mails about the apps the job deactivated in this run:
 * today's reachable owners of each (from the run's read, taken before the
 * write), one digest per owner. Every app named here was deactivated by the
 * job, so the read's isDisabled — already true when an earlier, unrecorded
 * PATCH had landed — must not make digestsFromRead skip it as "outside".
 */
function deactivatedDigests(campaign, apps, appObjectIds) {
  const ours = apps.map((app) => (app.isDisabled === true ? { ...app, isDisabled: false } : app));
  return digestsFromRead(campaign, ours, new Set(appObjectIds), (app, ownerId) => !app.mails?.[ownerId]?.deactivated).digests;
}

/** One app as both pages show it: what it is, its status and the last answer (who, what, when — never the answering user's id) */
function ownerAppRow(id, app) {
  return {
    id,
    appId: app.appId,
    displayName: app.displayName,
    multiTenant: app.multiTenant,
    status: appStatus(app),
    answer: app.answer ? { value: app.answer.value, byName: app.answer.byName, at: app.answer.at } : null,
  };
}

/** Whether the job's campaign is still running today: started, and its interval not yet over */
function isCampaignRunning(entry, today) {
  return Boolean(entry?.campaign) && today < entry.campaign.nextCampaignOn;
}

/** A campaign's app by object id, or null — never an inherited property */
function campaignApp(entry, appObjectId) {
  const apps = entry?.campaign?.apps;
  return apps && Object.hasOwn(apps, appObjectId) ? apps[appObjectId] : null;
}

/**
 * The owner page's list: across every App Owner Attestation job
 * (`{ [automationId]: entry }`), the apps of each campaign still running
 * `today` whose STORED owners include `oid`, per campaign with its dates.
 * Campaigns without such an app are left out. The answer itself is checked
 * live (answerAsOwner). `isOwnApp` is the app jobs' own-app rule
 * (buildExclusionMatcher with no list, built by server.cjs): IDemFlow's own
 * app registrations are never offered, even while a campaign that took one in
 * before it counted as IDemFlow's still holds it — the job's next Live run
 * drops it, but a paused or Dry Run job never does. `isPaused(automationId)`
 * tells a job without a scheduled Live run (runsLiveOnSchedule): its campaign
 * stays open for answers but names no deactivation date, as no scheduled run
 * would deactivate.
 */
function ownerApps(entries, oid, today, isOwnApp = () => null, isPaused = () => false) {
  const result = [];
  for (const [automationId, entry] of Object.entries(entries)) {
    if (!isCampaignRunning(entry, today)) continue;
    const campaign = entry.campaign;
    const apps = Object.entries(campaign.apps)
      .filter(([, app]) => app.owners.some((o) => o.id === oid) && !isOwnApp(app))
      .map(([id, app]) => ownerAppRow(id, app))
      .sort(byName);
    if (apps.length === 0) continue;
    const { deadlineOn, deactivationOn } = campaignDates(campaign);
    // Paused only where there is a deactivation to pause.
    const paused = deactivationOn !== null && isPaused(automationId);
    result.push({ automationId, deadlineOn, deactivationOn: paused ? null : deactivationOn, paused, apps });
  }
  return result;
}

/** The 404 of the answer decision, shared with the answer endpoint's check before it reads Graph */
const NOT_IN_CAMPAIGN = "This app is not part of a running attestation campaign.";

/**
 * Whether an owner's answer may be recorded, as a pure decision over a
 * campaign app the caller already reached (answerAsOwner checked the
 * campaign, the app and the answer's shape): the caller must be one of its
 * owners right now (`isOwner`, read live), and the app's live `isDisabled`
 * must already match the answer — the owner page deactivates ("not needed")
 * or reactivates ("still needed") the app with the owner's own token before
 * it posts. Returns `{ ok: true, record }` or `{ ok: false, status, error }`.
 */
function recordOwnerAnswer({ app, answer, user, isOwner, isDisabled }) {
  if (!isOwner) return { ok: false, status: 403, error: "You are not an owner of this app registration (any more)." };
  if (answer === "not-needed" && isDisabled !== true) {
    return { ok: false, status: 409, error: "The app is still active, so the answer was not recorded. Deactivate it first." };
  }
  if (answer === "kept" && isDisabled === true) {
    return { ok: false, status: 409, error: "The app is still deactivated, so the answer was not recorded. Reactivate it first." };
  }
  // The directory name of the stored owner, else the token's display name — never a sign-in name.
  const byName = app.owners.find((o) => o.id === user.oid)?.displayName || user.name || "An owner";
  return { ok: true, record: { value: answer, byId: user.oid, byName, at: new Date().toISOString() } };
}

/** What a non-admin caller sees when the store fails; the detail goes to the server log */
const STORE_UNREADABLE = "The attestation campaigns cannot be read right now. Ask your identity team.";

/**
 * The answer endpoint (POST /api/me/app-attestation/answer) without HTTP, so its
 * order is testable: shape check, then the job's campaign must still run
 * `today` and the app must be in it with the caller among its STORED owners —
 * all without a Graph call, and with the same 404 whether the app is outside
 * the campaign or the caller is not its owner (no oracle, no app-only token
 * spent on strangers). IDemFlow's own app registrations (`isOwnApp`, as in
 * ownerApps) answer that 404 too. Only then `readLive(appObjectId)` reads the live
 * owners and isDisabled with the instance's identity; recordOwnerAnswer
 * decides, and the store records. Store and Graph details go to the server
 * log only. Never writes to the directory. Returns `{ status, body }`.
 */
async function answerAsOwner({ store, body, user, today, readLive, isOwnApp = () => null }) {
  const { automationId, appObjectId, answer } = body || {};
  if (typeof automationId !== "string" || typeof appObjectId !== "string" || (answer !== "kept" && answer !== "not-needed")) {
    return { status: 400, body: { error: 'Send automationId, appObjectId and an answer of "kept" or "not-needed".' } };
  }
  let entry;
  try {
    entry = store.read(automationId);
  } catch (err) {
    console.error(`[app-attestation] ${err.message}`);
    return { status: 500, body: { error: STORE_UNREADABLE } };
  }
  const app = isCampaignRunning(entry, today) ? campaignApp(entry, appObjectId) : null;
  if (!app || isOwnApp(app) || !app.owners.some((o) => o.id === user.oid)) return { status: 404, body: { error: NOT_IN_CAMPAIGN } };

  let live;
  try {
    live = await readLive(appObjectId);
  } catch (err) {
    console.error(`[app-attestation] Owner check of app ${appObjectId} failed: ${err.message}`);
    return { status: 502, body: { error: "The app's owners could not be checked. Try again later." } };
  }
  const decision = recordOwnerAnswer({ app, answer, user, isOwner: live.ownerIds.includes(user.oid), isDisabled: live.isDisabled });
  if (!decision.ok) return { status: decision.status, body: { error: decision.error } };
  let recorded;
  try {
    // Only into the campaign checked above: a new campaign may have started,
    // or the app left it, while Graph was read.
    recorded = store.recordAnswer(automationId, appObjectId, decision.record, entry.campaign.startedOn);
  } catch (err) {
    console.error(`[app-attestation] ${err.message}`);
    return { status: 500, body: { error: STORE_UNREADABLE } };
  }
  if (!recorded) {
    return { status: 409, body: { error: "The campaign changed while your answer was being checked. Reload the page and answer again." } };
  }
  return { status: 200, body: { ok: true } };
}

/**
 * Whether a scheduled run of this App Owner Attestation job would deactivate
 * anything: the job is switched on (enabled, or running now and enabled
 * before the run), has a schedule other than "Manual only", runs Live (a Dry
 * Run deactivates nothing), the Settings master switch lets the scheduler run
 * jobs, and the backend has an identity of its own (in delegated mode the
 * scheduler skips every job; with none a run fails). When false, the campaign
 * names no deactivation date, though a Run Now still deactivates. A run that
 * fails a check of its own (no IDemFlow URL, a missing sign-in client) is not
 * foreseen here: the run history shows it.
 */
function runsLiveOnSchedule(automation, config) {
  const switchedOn = automation?.status === "enabled" || (automation?.status === "running" && automation.statusBeforeRun === "enabled");
  return (
    switchedOn &&
    Boolean(automation.schedule) &&
    automation.schedule.frequency !== "manual" &&
    automation.executionMode === "live" &&
    config.schedulerEnabled === true &&
    (config.backendAuthMode === "app-registration" || config.backendAuthMode === "managed-identity")
  );
}

/**
 * The Campaign tab's view of a stored entry: dates, counts and every app with
 * its owners. `jobPaused` (no scheduled Live run, runsLiveOnSchedule) clears
 * the deactivation date, as no scheduled run would deactivate.
 */
function summarizeCampaign(entry, jobPaused = false) {
  const campaign = entry?.campaign;
  if (!campaign) return { campaign: null };
  const dates = campaignDates(campaign);
  // Paused only where there is a deactivation to pause.
  const paused = jobPaused && dates.deactivationOn !== null;
  const apps = Object.entries(campaign.apps)
    .map(([id, app]) => ({
      ...ownerAppRow(id, app),
      // The first mail Graph accepted to this owner about the app: the start
      // mail, or a reminder for an owner added during the campaign.
      owners: app.owners.map((o) => ({ ...storedOwner(o), mailedAt: Object.values(app.mails?.[o.id] || {}).sort()[0] ?? null })),
    }))
    .sort(byName);
  const mailed = new Set(Object.values(campaign.apps).flatMap((a) => Object.keys(a.mails || {})));
  return {
    campaign: {
      startedOn: campaign.startedOn,
      ...dates,
      ...(paused && { deactivationOn: null }),
      paused,
      counts: {
        apps: apps.length,
        pending: apps.filter((a) => a.status === "pending").length,
        kept: apps.filter((a) => a.status === "kept").length,
        deactivatedByOwner: apps.filter((a) => a.status === "deactivated-by-owner").length,
        deactivatedNoAnswer: apps.filter((a) => a.status === "deactivated-no-answer").length,
        noReachableOwner: apps.filter((a) => a.status === "no-reachable-owner").length,
        ownersMailed: mailed.size,
        ownersPending: new Set(pendingStartPairs(campaign).map((p) => p.ownerId)).size,
      },
      apps,
    },
  };
}

/**
 * The campaign store (`app-attestations.json` in DATA_DIR):
 * `{ version: 1, automations: { [automationId]: { campaign } } }`. Every
 * method re-reads the file first, so nothing is carried across an await and a
 * write never undoes another writer's; a missing file reads empty, a corrupt
 * one throws.
 */
function createAttestationStore(filePath) {
  /**
   * The whole file, or the empty shape when there is none. A file that exists
   * but cannot be read throws: read as empty, the next run would start a new
   * campaign, mail every owner again and overwrite the other jobs' campaigns.
   */
  const load = () => {
    let data = null;
    try {
      // A missing file is the empty shape; while paused, the pause's error instead (ADR 0029).
      data = readJsonOr(filePath, { version: 1, automations: {} });
    } catch (err) {
      if (!err.unreadableStore) throw err; // the pause's error; an unreadable file gets this store's own sentence below
    }
    if (!data || typeof data.automations !== "object" || data.automations === null) {
      throw new Error(
        `The campaign store ${path.basename(filePath)} cannot be read, so nothing was sent. ` +
          "Restore it from a backup, or remove it to start a new campaign.",
      );
    }
    return data;
  };
  /** One automation's entry of a loaded file, or null */
  const entryOf = (data, automationId) =>
    Object.hasOwn(data.automations, automationId) ? data.automations[automationId] : null;
  /** Re-read, change the running campaign, write — no write when there is none */
  const updateCampaign = (automationId, change) => {
    const data = load();
    const campaign = entryOf(data, automationId)?.campaign;
    if (!campaign) return;
    change(campaign);
    writeJsonAtomic(filePath, data);
  };
  return {
    /** The automation's entry, or null */
    read: (automationId) => entryOf(load(), automationId),
    /** Every automation's entry, `{ [automationId]: entry }` (the owner page reads across jobs) */
    readAll: () => load().automations,
    /** Replace the automation's campaign with a new one */
    startCampaign(automationId, campaign) {
      const data = load();
      data.automations[automationId] = { campaign };
      writeJsonAtomic(filePath, data);
    },
    /** Record that Graph accepted an owner's mail of `event` about these apps */
    recordMail(automationId, ownerId, appObjectIds, event, atIso) {
      updateCampaign(automationId, (c) => {
        for (const id of appObjectIds) {
          const app = c.apps[id];
          if (!app) continue;
          app.mails = { ...app.mails, [ownerId]: { ...app.mails?.[ownerId], [event]: atIso } };
        }
      });
    },
    /** Replace the stored owners of these apps with today's read (`{ [appObjectId]: owners }`) */
    refreshOwners(automationId, ownersByApp) {
      updateCampaign(automationId, (c) => {
        for (const [id, owners] of Object.entries(ownersByApp)) if (c.apps[id]) c.apps[id].owners = owners;
      });
    },
    /**
     * Record an owner's answer on an app of the campaign that started on
     * `startedOn`. Returns false, writing nothing, when that campaign is no
     * longer the job's or the app has left it.
     */
    recordAnswer(automationId, appObjectId, record, startedOn) {
      let recorded = false;
      updateCampaign(automationId, (c) => {
        if (c.startedOn !== startedOn || !Object.hasOwn(c.apps, appObjectId)) return;
        c.apps[appObjectId].answer = record;
        recorded = true;
      });
      return recorded;
    },
    /** Record that the reminder of `day` read the tenant and sent what it could */
    recordReminderRun(automationId, day, atIso) {
      updateCampaign(automationId, (c) => {
        c.reminderRuns = { ...c.reminderRuns, [day]: atIso };
      });
    },
    /** Record the first run of the final notice (it read the tenant and sent what it could); later calls keep that first time */
    recordFinalRun(automationId, atIso) {
      updateCampaign(automationId, (c) => {
        c.finalRun ??= atIso;
      });
    },
    /** Record that the job deactivated this app — once per campaign; a no-op when the app has left it */
    recordDeactivation(automationId, appObjectId, atIso) {
      updateCampaign(automationId, (c) => {
        const app = c.apps[appObjectId];
        if (app && !app.deactivatedOn) app.deactivatedOn = atIso;
      });
    },
    /** Turn the running campaign's automatic deactivation off for good (the job's switch went off) */
    switchOffDeactivation(automationId) {
      if (!entryOf(load(), automationId)?.campaign?.deactivateWhenNoAnswer) return;
      updateCampaign(automationId, (c) => {
        c.deactivateWhenNoAnswer = false;
      });
    },
    /** Record that Graph accepted the identity team's deadline report — once per campaign */
    recordDeadlineReport(automationId, atIso) {
      updateCampaign(automationId, (c) => {
        c.deadlineReportedOn ??= atIso;
      });
    },
    /** Take apps out of the running campaign (excluded since, or deleted from the tenant) */
    dropApps(automationId, appObjectIds) {
      if (appObjectIds.length === 0) return;
      updateCampaign(automationId, (c) => {
        for (const id of appObjectIds) delete c.apps[id];
      });
    },
    /** Record that Graph accepted the identity team's list naming these apps */
    recordIdentityTeamReport(automationId, appObjectIds, atIso) {
      updateCampaign(automationId, (c) => {
        for (const id of appObjectIds) if (c.apps[id]) c.apps[id].reportedToIdentityTeam = atIso;
      });
    },
    /** Forget the automation's campaign (the automation was deleted) */
    remove(automationId) {
      const data = load();
      if (!entryOf(data, automationId)) return;
      delete data.automations[automationId];
      writeJsonAtomic(filePath, data);
    },
  };
}

module.exports = {
  MULTI_TENANT_AUDIENCES,
  isMultiTenant,
  classifyOwner,
  parseReminderDays,
  validateAttestationParams,
  buildCampaign,
  addDays,
  campaignDates,
  isCampaignDue,
  appStatus,
  pendingStartPairs,
  dueReminder,
  reminderOwed,
  inFinalPhase,
  finalOwed,
  isDeactivationDue,
  deactivationDue,
  deadlineReportDue,
  deadlineSummary,
  isCampaignRunning,
  answerAsOwner,
  STORE_UNREADABLE,
  unreportedUnreachable,
  retryDigests,
  waitingDigests,
  deactivatedDigests,
  ownerApps,
  runsLiveOnSchedule,
  ownerAppRow,
  campaignApp,
  recordOwnerAnswer,
  NOT_IN_CAMPAIGN,
  summarizeCampaign,
  createAttestationStore,
};

/**
 * The start page (spec dashboard-priorities; the metrics, thresholds and
 * reads of spec ui-refocus 10-14, 18-24 stay): every finding as a row of
 * "Needs attention" in one of three levels, the notice naming what could not
 * be checked completely, the five status tiles, and the Automate card.
 *
 * Pure: every source arrives with its state (loading, failed, refused, read)
 * and "now", and plain data comes out, so the page only renders and every
 * rule is unit-tested. Unknown is never none: a value that was not read is
 * counted as unknown, never as 0 or as a finding.
 */

import type { AdminRoles, CloudUser } from "@/types/cloudUser";
import { getAccountCategory } from "@/types/cloudUser";
import type { AppRegistration } from "@/types/appRegistration";
import { appTier, appTierRank } from "@/types/appRegistration";
import type { EnterpriseApp } from "@/types/enterpriseApp";
import type { EnrichedGroup } from "@/hooks/useGroups";
import type { ProtectionRow, T0Protection } from "@/lib/tiering/t0Protection";
import type { Automation } from "@/types/automation";
import { formatDate, formatDateTime, getEffectiveLastSignIn, toLocalDay } from "@/lib/dateUtils";
import { daysAgo } from "@/lib/listUrlFilters";
import {
  automate,
  driftedChecks,
  driftResultStale,
  driftSignal,
  lastRunFailed,
  t0WatchSignal,
  unreadableCategories,
  threshold,
  type Automate,
  type Jobs,
  type Source,
  type SourceState,
  type Threshold,
  type ThresholdKind,
} from "@/lib/dashboard/jobs";

/**
 * One row of the authentication-method registration report for an admin
 * account (ui-refocus decision 14); the data hook reads it in this shape.
 */
export interface AdminRegistration {
  userPrincipalName: string;
  /** Microsoft's method names, e.g. "passKeyDeviceBound" */
  methodsRegistered: readonly string[];
}

/** Everything the start page reads, each with its own state, plus "now". */
export interface DashboardInput {
  now: Date;
  t0: Source<T0Protection>;
  appRegistrations: Source<AppRegistration[]>;
  /**
   * The app sign-in activity sweep: failed when one of its sources failed, so
   * an app without a recent value is unknown, not unused. Rows still carry
   * `lastActivity: undefined` until their value is final.
   */
  appActivity: SourceState;
  /** Enterprise Apps' full application read: it also carries every app's granted permissions (its tier). */
  enterpriseApps: Source<EnterpriseApp[]>;
  users: Source<CloudUser[]>;
  /** The instance's admin-account UPN suffixes (its settings, which only an IDemFlow Operator may read). */
  adminAccountSuffixes: Source<readonly string[]>;
  /** The admin accounts by their T0/T1 roles, synced holders included (ADR 0027). */
  adminRoles: AdminRoles;
  adminRegistrations: Source<AdminRegistration[]>;
  groups: Source<EnrichedGroup[]>;
  jobs: Source<Jobs>;
  /**
   * The home tenant is the active one: the drift report and the T0 Rights
   * Watch check it only (spec drift-signal, decision 7; spec t0-rights-watch, decision 14).
   */
  homeTenantActive: boolean;
}

/** A read the page can start again from the notice's "Try again" (decision 25). */
export type SourceKey = "t0" | "apps" | "users" | "groups" | "jobs" | "authMethods";

/** What each source is called in the notice. */
const SOURCE_LABEL: Record<SourceKey, string> = {
  t0: "T0 Protection",
  apps: "Apps",
  users: "Users",
  groups: "Groups",
  jobs: "Scheduled jobs",
  authMethods: "Admin account passkeys",
};

/** One object a metric lists: its name and where to act on it (the start page shows names only). */
export interface Entry {
  id: string;
  name: string;
  link: string;
  /** Sort key within its metric: smaller is worse. */
  rank: number;
}

/**
 * Why a metric is not complete although its source was read: objects that
 * could not be judged, or a part T0 Protection could not read. `refused`:
 * a missing role or licence, so no retry; `signIn`: where the admin signs in
 * for a part the start page reads silently only (ui-refocus decision 10b).
 */
export interface Gap {
  reason: string;
  refused?: boolean;
  signIn?: string;
  /** The count stays exact despite the gap: an old drift result (spec drift-signal, decision 11a). */
  countExact?: boolean;
}

/** What every metric carries, whatever its state. */
interface MetricBase {
  id: string;
  label: string;
  /** The list a click opens (decision 19). */
  link: string;
  /** The threshold the metric used, e.g. "> 90 days" (ui-refocus decision 18). */
  threshold?: string;
  /** The read whose failure "Try again" starts again; none for a read that retries on its own. */
  retry?: SourceKey;
  /** A line shown below the label, e.g. "since Nov 20, 2026 · checked 11:45" (spec drift-signal, decision 6). */
  detail?: string;
}

/**
 * One kind of finding as read. When read: `count` objects found, `entries`
 * them worst first, `unknown` objects that could not be judged, `gaps` why
 * the metric is not complete.
 */
export type Metric = MetricBase &
  (
    | { state: "loading" }
    | { state: "failed" | "refused"; reason: string }
    | { state: "ok"; count: number; entries: Entry[]; unknown: number; gaps: Gap[] }
  );

/** The three levels of "Needs attention" (decision 10), most urgent first. */
export type Level = "critical" | "high" | "cleanup";
export const LEVELS: readonly Level[] = ["critical", "high", "cleanup"];

/** The five status tiles (decision 27). */
export type StatusTileId = "tier0" | "unused" | "owners" | "expiring" | "adminAccounts";
export const STATUS_TILES: readonly StatusTileId[] = ["tier0", "unused", "owners", "expiring", "adminAccounts"];

/** Every kind of finding (decision 11). */
export type FindingId =
  | "t0Unprotected"
  | "t0AppsWithoutOwner"
  | "t0EnterpriseAppsWithoutOwner"
  | "expiredCredentials"
  | "credentialsWithin7Days"
  | "failedJobs"
  | "configurationDrift"
  | "newT0Holders"
  | "adminsWithoutPasskey"
  | "inactiveAdmins"
  | "inactiveT0Apps"
  | "t0CredentialsExpiringSoon"
  | "inactiveApps"
  | "neverSignedIn"
  | "inactiveGuests"
  | "pendingGuests"
  | "appsWithoutOwner"
  | "enterpriseAppsWithoutOwner"
  | "groupsWithoutOwner"
  | "guestsWithoutSponsor"
  | "namingViolations"
  | "credentialsExpiringSoon";

/** Where a kind of finding stands and how the admin acts on it. */
interface FindingInfo {
  level: Level;
  /** The status tile it counts toward; none for failed jobs (decision 11). */
  tile: StatusTileId | null;
  /** The action verb, a link to the list (decision 18). */
  verb: string;
  /** One sentence: why it matters and what the verb opens (decision 20). */
  why: string;
}

/**
 * Decision 11's table in its order (the row order on the page), with the verbs
 * of decision 18 and the sentences of decision 20.
 */
export const FINDINGS: Record<FindingId, FindingInfo> = {
  t0Unprotected: {
    level: "critical",
    tile: "tier0",
    verb: "Protect",
    why: "Admins with lower rights can reset the password or sign-in methods of a T0 account outside a role-assignable group, and take over its role with it; Protect opens T0 Protection.",
  },
  t0AppsWithoutOwner: {
    level: "critical",
    tile: "tier0",
    verb: "Assign owner",
    why: "An app with T0 application permissions can take over the tenant without anyone signing in, and nobody answers for it; Assign owner opens these app registrations.",
  },
  t0EnterpriseAppsWithoutOwner: {
    level: "critical",
    tile: "tier0",
    verb: "Assign owner",
    why: "A third-party app with T0 application permissions can take over the tenant without anyone signing in, and nobody here answers for it; Assign owner opens these enterprise apps.",
  },
  expiredCredentials: {
    level: "high",
    tile: "expiring",
    verb: "Renew",
    why: "An expired secret or certificate no longer signs in: the app may already be failing; Renew opens the app registrations with expired credentials.",
  },
  credentialsWithin7Days: {
    level: "high",
    tile: "expiring",
    verb: "Renew",
    why: "These apps stop signing in within a week unless the credential is renewed; Renew opens the app registrations with credentials expiring within 7 days.",
  },
  failedJobs: {
    level: "high",
    tile: null,
    verb: "View run",
    why: "A job whose last run failed did not clean up or did not send its mails; View run opens the scheduled jobs.",
  },
  configurationDrift: {
    level: "high",
    tile: null,
    verb: "Review",
    why: "A tenant setting that moved away from its chosen posture weakens a protection until someone sets it back; Review opens the Drift Overview.",
  },
  newT0Holders: {
    level: "high",
    tile: "tier0",
    verb: "Review",
    why: "A new holder of a T0 right can take over the tenant, whether someone meant to grant it or not; Review opens T0 Protection.",
  },
  adminsWithoutPasskey: {
    level: "high",
    tile: "adminAccounts",
    verb: "Set up passkey",
    why: "An admin account without a device-bound passkey signs in with methods that can be phished; Set up passkey opens the admin accounts.",
  },
  inactiveAdmins: {
    level: "high",
    tile: "adminAccounts",
    verb: "Review",
    why: "An admin account nobody uses keeps its rights, and a takeover of it goes unnoticed; Review opens the inactive admin accounts. The job Revoke Inactive Admin Account Sessions revokes the sessions of accounts with the admin name suffix only.",
  },
  inactiveT0Apps: {
    level: "high",
    tile: "unused",
    verb: "Review",
    why: "An unused app with T0 application permissions keeps a takeover path that serves nobody; Review opens these app registrations.",
  },
  t0CredentialsExpiringSoon: {
    level: "high",
    tile: "expiring",
    verb: "Renew",
    why: "An app with T0 application permissions needs its credential renewed in time, or removed if the app is no longer needed; Renew opens these app registrations.",
  },
  inactiveApps: {
    level: "cleanup",
    tile: "unused",
    verb: "Review",
    why: "An app that has not signed in for a long time keeps its permissions and credentials; Review opens the inactive app registrations.",
  },
  neverSignedIn: {
    level: "cleanup",
    tile: "unused",
    verb: "Review",
    why: "An account created a while ago that never signed in is often left over, yet it can still sign in; Review opens these accounts.",
  },
  inactiveGuests: {
    level: "cleanup",
    tile: "unused",
    verb: "Review",
    why: "A guest who no longer signs in still reaches everything shared with them; Review opens the inactive guests.",
  },
  pendingGuests: {
    level: "cleanup",
    tile: "unused",
    verb: "Review",
    why: "An invitation that was never accepted can still be redeemed, often long after the access was needed; Review opens the pending guests.",
  },
  appsWithoutOwner: {
    level: "cleanup",
    tile: "owners",
    verb: "Assign owner",
    why: "Without an owner, nobody renews the app's credentials or answers for its permissions; Assign owner opens the app registrations without owners.",
  },
  enterpriseAppsWithoutOwner: {
    level: "cleanup",
    tile: "owners",
    verb: "Assign owner",
    why: "Without an owner, nobody here answers for a third-party app's access; Assign owner opens the enterprise apps without owners.",
  },
  groupsWithoutOwner: {
    level: "cleanup",
    tile: "owners",
    verb: "Assign owner",
    why: "Without an owner, nobody reviews who is in the group or what it grants; Assign owner opens the groups without owners.",
  },
  guestsWithoutSponsor: {
    level: "cleanup",
    tile: "owners",
    verb: "Assign sponsor",
    why: "A guest without a sponsor has nobody inside who answers for their access; Assign sponsor opens the guests without a sponsor.",
  },
  namingViolations: {
    level: "cleanup",
    tile: "owners",
    verb: "Rename",
    why: "A name outside the naming convention hides the group's purpose and tier; Rename opens the managed groups that break it.",
  },
  credentialsExpiringSoon: {
    level: "cleanup",
    tile: "expiring",
    verb: "Renew",
    why: "Renew these credentials before they expire, or remove them if the app is no longer needed; Renew opens the app registrations with credentials expiring soon.",
  },
};

/** One row of "Needs attention": a kind of finding as read, with its level, tile, verb and sentence. */
export type Row = Metric & FindingInfo & { id: FindingId };

const DAY = 86_400_000;

/** Days the High credential row looks ahead (decision 11). */
const HIGH_EXPIRY_DAYS = 7;

/**
 * "More than N days ago" (ui-refocus decision 18b): the date's local day lies
 * at least N+1 calendar days back, with the cutoff built exactly as
 * listUrlFilters' date filters build theirs, so a row and the list it links
 * to agree.
 */
export function olderThanDays(iso: string, days: number, now: Date): boolean {
  return toLocalDay(new Date(iso)) <= daysAgo(days + 1, now);
}

/** Epoch ms of an ISO date, for ranking: older is smaller, so worse. */
function time(iso: string | null | undefined): number {
  return iso ? new Date(iso).getTime() : 0;
}

/** An object that could not be judged, and why. */
type Unknown = { unknown: string; refused?: boolean };

/** How one object fares under a metric's rule. */
type Verdict = Omit<Entry, "link"> | false | "pending" | Unknown;

/**
 * A metric from a read source: any object still pending keeps it loading;
 * objects that cannot be judged count as unknown, and when no object could be
 * judged at all the metric takes their reason (refused when they say so).
 */
function judge<T>(base: MetricBase, rows: readonly T[], verdict: (row: T) => Verdict, gaps: Gap[] = []): Metric {
  const entries: Entry[] = [];
  const reasons = new Map<string, boolean>();
  let unknown = 0;
  let judged = 0;
  for (const row of rows) {
    const v = verdict(row);
    if (v === "pending") return { ...base, state: "loading" };
    if (v === false) {
      judged++;
      continue;
    }
    if ("unknown" in v) {
      unknown++;
      reasons.set(v.unknown, reasons.get(v.unknown) === true || v.refused === true);
      continue;
    }
    judged++;
    entries.push({ ...v, link: base.link });
  }
  if (judged === 0 && unknown > 0) {
    const refused = [...reasons.values()].some(Boolean);
    return { ...base, state: refused ? "refused" : "failed", reason: [...reasons.keys()].join(" ") };
  }
  entries.sort((a, b) => a.rank - b.rank || a.name.localeCompare(b.name));
  const unjudged = [...reasons]
    .filter(([reason]) => !gaps.some((g) => g.reason === reason))
    .map(([reason, refused]) => (refused ? { reason, refused } : { reason }));
  return { ...base, state: "ok", count: entries.length, entries, unknown, gaps: [...gaps, ...unjudged] };
}

/**
 * A metric of a source that is not read: its state and reason, named after
 * the source and retried through it, else the metric built from its value.
 */
function from<T>(source: Source<T>, key: SourceKey | undefined, base: MetricBase, build: (value: T) => Metric): Metric {
  if (source.state === "ok") return build(source.value);
  if (source.state === "loading") return { ...base, state: "loading" };
  return { ...base, state: source.state, reason: key ? `${SOURCE_LABEL[key]}: ${source.reason}` : source.reason, retry: key };
}

/** A metric that needs a threshold from the jobs: loading until the jobs answered (jobs.ts `threshold`). */
function withThreshold(
  jobs: Source<Jobs>,
  kind: ThresholdKind,
  base: Omit<MetricBase, "link" | "threshold">,
  link: (days: number) => string,
  text: (days: number) => string,
  build: (base: MetricBase, t: Threshold) => Metric
): Metric {
  const t = threshold(jobs, kind);
  // While loading, the plain list: the number is not shown, so nothing links to it yet.
  if (!t) return { ...base, link: link(0).split("?")[0], state: "loading" };
  return build({ ...base, link: link(t.days), threshold: text(t.days) }, t);
}

/** "> 90 days" */
const moreThan = (days: number) => `> ${days} days`;

/** Rows that still exist: a deleted object sits in the recycle bin and is judged by no rule. */
const live = <T extends { userStatus: string } | { registrationStatus: string }>(rows: readonly T[]) =>
  rows.filter((r) => ("userStatus" in r ? r.userStatus : r.registrationStatus) !== "deleted");

/**
 * Why a user's sign-in activity is unknown: the read was refused. CloudUser
 * carries no reason, and Graph refuses it for these two causes only.
 */
const SIGN_IN_UNREAD = {
  unknown:
    "Sign-in activity could not be read: it needs Microsoft Entra ID P1 and a role that may read sign-in logs (Reports Reader, Security Reader or Global Reader).",
  refused: true,
} as const;

/** The effective last sign-in of a read user (ui-refocus decision 14: the latest of interactive and non-interactive). */
function lastSignIn(user: CloudUser): string | null | "unread" {
  return user.signInActivity === undefined ? "unread" : getEffectiveLastSignIn(user.signInActivity);
}

/** Whether a user is a guest that still exists. */
const isGuest = (u: CloudUser) => u.userType === "Guest" && u.userStatus !== "deleted";

// ── App tiers (decisions 12, 13, 24) ────────────────────────────────────

/** Why an app registration's tier is unknown: its granted permissions could not be read. */
const GRANTS_UNREAD = "The granted permissions of some app registrations could not be read, so their tier is unknown.";

/** Why an app's tier is unknown although its permissions were read: one permission's tier could not be read. */
const TIER_UNREAD = "Some apps hold a permission whose tier could not be read.";

/** An app's tier as the rows need it: still loading, T0, anything else, or unknown and why. */
type TierRead = "pending" | "t0" | "other" | Unknown;

/** The tier read of permissions that were read (appTier: undefined is a tier that could not be read). */
function tierOf(tier: ReturnType<typeof appTier>): TierRead {
  return tier === "t0" ? "t0" : tier === undefined ? { unknown: TIER_UNREAD } : "other";
}

/** An app registration's tier from the granted-permissions read: loading until it is read (decision 24). */
function registrationTier(app: AppRegistration): TierRead {
  if (app.grantedPermissions === undefined) return "pending";
  if (app.grantedPermissions === null) return { unknown: GRANTS_UNREAD };
  return tierOf(appTier(app.grantedPermissions));
}

/**
 * A verdict split by tier (decisions 12, 13): "t0" judges only apps with tier
 * T0 (an app whose tier is unknown is unknown there, never a finding),
 * "rest" every other app, "all" every app. Each waits for the tier.
 */
function byTier(tier: TierRead, part: "t0" | "rest" | "all", verdict: () => Verdict): Verdict {
  if (tier === "pending") return "pending";
  if (part === "all") return verdict();
  if (part === "rest") return tier === "t0" ? false : verdict();
  if (tier === "other") return false;
  const v = verdict();
  // An unknown tier makes a finding unknown: the app could be T0.
  return tier !== "t0" && v !== false && v !== "pending" && !("unknown" in v) ? tier : v;
}

/**
 * The gap a failed granted-permissions read leaves in the rows that judge by
 * tier T0 (decision 24): whatever they found, Critical and High cannot turn
 * green while some app registration's tier is unknown.
 */
function grantsGap(apps: readonly AppRegistration[]): Gap[] {
  return live(apps).some((a) => a.grantedPermissions === null) ? [{ reason: GRANTS_UNREAD }] : [];
}

/** A link with the T0 tier filter added (decision 19's raised rows). */
const withT0 = (link: string) => `${link}${link.includes("?") ? "&" : "?"}tier=t0`;

// ── Verdicts shared by several rows ─────────────────────────────────────

/**
 * Inactive admin accounts (the Revoke Inactive Admin Account Sessions
 * criterion): enabled, last sign-in more than N days back; never signed in
 * does not count (ui-refocus decision 14).
 */
function inactiveVerdict(user: CloudUser, days: number, now: Date): Verdict {
  if (user.userStatus !== "enabled") return false;
  const last = lastSignIn(user);
  if (last === "unread") return SIGN_IN_UNREAD;
  if (!last || !olderThanDays(last, days, now)) return false;
  return { id: user.id, name: user.displayName || user.userPrincipalName, rank: time(last) };
}

/**
 * Inactive guests (ui-refocus decision 11b): enabled, last sign-in more than
 * N days back, or created more than N days back when the guest never signed
 * in. Inactive Guest Cleanup also counts the last change of the invitation
 * state, which this row leaves out (docs/features/dashboard.md). A guest
 * without either date is left out, as the job and the list's date filter
 * leave it out.
 */
function idleVerdict(user: CloudUser, days: number, now: Date): Verdict {
  if (user.userStatus !== "enabled") return false;
  const last = lastSignIn(user);
  if (last === "unread") return SIGN_IN_UNREAD;
  // Graph answers null for the creation date of some old accounts.
  const since = last ?? user.createdDateTime;
  if (!since || !olderThanDays(since, days, now)) return false;
  return { id: user.id, name: user.displayName || user.userPrincipalName, rank: time(since) };
}

/**
 * An app registration with no sign-in for more than N days, or none ever and created more than
 * N days ago, so an app registered this week is not "inactive" (the App Registrations list's
 * `usage=inactive:N` includes every never-used app). After a failed activity source, an old or
 * missing value may hide newer use.
 */
function inactiveAppVerdict(app: AppRegistration, days: number, input: DashboardInput): Verdict {
  const activity = app.lastActivity;
  if (activity === undefined) return "pending";
  const last = activity?.lastActivityDateTime ?? null;
  const since = last ?? app.createdDateTime;
  if (!since || !olderThanDays(since, days, input.now)) return false;
  if (input.appActivity.state === "failed" || input.appActivity.state === "refused")
    return { unknown: input.appActivity.reason, refused: input.appActivity.state === "refused" };
  return { id: app.id, name: app.displayName, rank: time(last) };
}

/** An ownerless app ranked most privileged first; a tier still unknown ranks as Unknown, since it could be T0. */
function noOwnerEntry(id: string, name: string, tier: ReturnType<typeof appTier>): Omit<Entry, "link"> {
  return { id, name, rank: tier === "none" ? 9 : appTierRank(tier) };
}

/** The credentials of an app that carry an expiry date. */
type DatedCredential = AppRegistration["credentials"][number] & { expiryDateTime: string };

/** The credentials of an app with an expiry date. */
const dated = (app: AppRegistration) =>
  app.credentials.filter((c): c is DatedCredential => c.expiryDateTime !== null);

/** An app's most recently expired credential (the likeliest to break something now), or false. */
function expiredVerdict(app: AppRegistration, now: Date): Verdict {
  const worst = dated(app)
    .filter((c) => new Date(c.expiryDateTime) < now)
    .sort((a, b) => time(b.expiryDateTime) - time(a.expiryDateTime))[0];
  return worst ? { id: app.id, name: app.displayName, rank: -time(worst.expiryDateTime) } : false;
}

/**
 * An app whose soonest credential not yet expired expires after `afterDays`
 * and within `days` (decision 11), soonest first: an app sits in at most one
 * of the "within 7 days" and "8 to N days" rows.
 */
function expiringVerdict(app: AppRegistration, afterDays: number, days: number, now: Date): Verdict {
  const soonest = dated(app)
    .filter((c) => new Date(c.expiryDateTime) >= now)
    .sort((a, b) => time(a.expiryDateTime) - time(b.expiryDateTime))[0];
  if (!soonest) return false;
  const left = time(soonest.expiryDateTime) - now.getTime();
  return left > afterDays * DAY && left <= days * DAY
    ? { id: app.id, name: app.displayName, rank: time(soonest.expiryDateTime) }
    : false;
}

/** When a drift check ran: "14:05" today, else with its date (spec drift-signal, decision 6). */
function checkedText(iso: string, now: Date): string {
  const at = new Date(iso);
  return at.toDateString() === now.toDateString()
    ? at.toLocaleTimeString("en-US", { hour: "2-digit", minute: "2-digit", hourCycle: "h23" })
    : formatDateTime(iso);
}

/**
 * Configuration drift (spec drift-signal, decisions 6-11a): the drifted
 * checks of the newest result among the switched-on drift reports, worst
 * first, with since when the oldest drifts and when it was checked. No job,
 * none switched on, none ran or nothing drifted: no row, which keeps nothing
 * from turning green. A check that could not be read, and a result older than
 * twice its job's interval, are gaps without a retry: the page cannot run a
 * scheduled check again.
 */
function driftMetric(base: MetricBase, automations: readonly Automation[], now: Date): Metric {
  const signal = driftSignal(automations);
  if (signal.state !== "ran") return judge(base, [], () => false);
  const gaps: Gap[] = unreadableCategories(signal.result).map((c) => ({ reason: `Drift check: ${c} could not be read.`, refused: true }));
  if (driftResultStale(signal, now))
    gaps.push({ reason: `Drift check has not run since ${formatDateTime(signal.result.checkedAt)}.`, refused: true, countExact: true });
  const checks = driftedChecks(signal.result).map((c, rank) => ({ c, rank }));
  const oldest = checks.flatMap(({ c }) => (c.since ? [c.since] : [])).sort()[0];
  const detail = checks.length > 0
    ? [oldest ? `since ${formatDate(oldest)}` : null, `checked ${checkedText(signal.result.checkedAt, now)}`].filter(Boolean).join(" · ")
    : undefined;
  return judge(
    { ...base, detail },
    checks,
    ({ c, rank }) => ({
      id: `${c.categoryId}/${c.resourceKey}`,
      name: `${c.categoryName} · ${c.name}`,
      rank,
    }),
    gaps
  );
}

/**
 * New T0 holders (spec t0-rights-watch, decisions 12-15): the switched-on T0
 * Rights Watches' new holders of the last 7 days, newest first, each holder
 * once. No job, none switched on, none ran or no new holder in 7 days: no
 * row. A path that could not be read, and a result older than twice its
 * job's interval, are gaps without a retry, as for the drift row.
 */
function t0HoldersMetric(base: MetricBase, automations: readonly Automation[], now: Date): Metric {
  const signal = t0WatchSignal(automations);
  if (signal.state !== "ran") return judge(base, [], () => false);
  const gaps: Gap[] = signal.result.unreadable.map((label) => ({ reason: `T0 Rights Watch: ${label} could not be read.`, refused: true }));
  if (driftResultStale(signal, now))
    gaps.push({ reason: `T0 Rights Watch has not run since ${formatDateTime(signal.result.checkedAt)}.`, refused: true, countExact: true });
  const entries = signal.result.entries
    .filter((e) => now.getTime() - new Date(e.foundAt).getTime() <= 7 * DAY)
    .map((e, rank) => ({ e, rank }));
  const detail = entries.length > 0 ? `checked ${checkedText(signal.result.checkedAt, now)}` : undefined;
  return judge(
    { ...base, detail },
    entries,
    ({ e, rank }) => ({
      id: e.key,
      name: `${e.holder} · ${e.right} · ${e.path}`,
      rank,
    }),
    gaps
  );
}

/** A T0 Protection row's name; one T0 Protection could not read has none, and its id is no name (UX rule 1). */
const protectionName = (r: ProtectionRow) =>
  r.displayName ?? `${r.kind === "user" ? "Account" : r.kind === "group" ? "Group" : "App"} that could not be read`;

/** The registration report's value for a device-bound passkey (FIDO2 key, Authenticator passkey, Windows Hello). */
export const DEVICE_BOUND_PASSKEY = "passKeyDeviceBound";

// ── The rows (decision 11) ──────────────────────────────────────────────

/**
 * T0 Protection as the rows read it: a pending note (a part still being read)
 * keeps it loading (decision 22); every other note is a gap of each T0 row,
 * a sign-in note with the link to T0 Protection (ui-refocus decision 10b).
 */
function t0Read(input: DashboardInput): { source: Source<T0Protection>; gaps: Gap[] } {
  const { t0 } = input;
  if (t0.state !== "ok") return { source: t0, gaps: [] };
  if (t0.value.notes.some((n) => n.pending)) return { source: { state: "loading" }, gaps: [] };
  return {
    source: t0,
    gaps: t0.value.notes.map((n) => ({
      reason: `${n.label}: ${n.reason}`,
      ...(n.signInRequired ? { signIn: "/tiering/protection", refused: true } : {}),
    })),
  };
}

/** The admin-account roles once read (ADR 0027). */
type AdminRolesRead = Extract<AdminRoles, { state: "ok" }>;

/** The admin-account roles as a source: "failed" lists no role holder at all. */
const rolesSource = (r: AdminRoles): Source<AdminRolesRead> =>
  r.state === "ok" ? { state: "ok", value: r } : r.state === "failed" ? { state: "failed", reason: r.reason } : { state: "loading" };

/** The live admin accounts: the users list plus the role holders it leaves out (synced). */
const adminAccountsOf = (users: readonly CloudUser[], s: readonly string[], r: AdminRolesRead) =>
  live([...users, ...r.extraUsers]).filter((u) => getAccountCategory(u, s, r) === "Admin Account");

/** The T0 accounts T0 Protection lists. */
const t0Accounts = (p: T0Protection) => p.rows.filter((r) => r.tier === "t0" && r.kind === "user");

/**
 * Every row of decision 11 in its order, as read. The two "8 to N days" rows
 * are left out when N ≤ 7 (decision 11).
 */
export function buildRows(input: DashboardInput): Row[] {
  const { now, jobs } = input;
  const { source: t0, gaps: t0Gaps } = t0Read(input);
  const apps = input.appRegistrations;
  const expiringDays = threshold(jobs, "expiringCredentials")?.days;
  const soonRows = expiringDays === undefined || expiringDays > HIGH_EXPIRY_DAYS;

  /** The inactive-apps rows, split by tier. */
  const inactiveApps = (id: string, label: string, part: "t0" | "rest", t0Link: boolean) =>
    withThreshold(jobs, "inactiveApps", { id, label, retry: "apps" },
      (d) => (t0Link ? withT0 : (l: string) => l)(`/app-registrations?usage=inactive:${d}`), moreThan,
      (base, t) =>
        from(apps, "apps", base, (rows) =>
          judge(base, live(rows), (app) => byTier(registrationTier(app), part, () => inactiveAppVerdict(app, t.days, input)), part === "t0" ? grantsGap(rows) : [])
        )
    );

  /** The "8 to N days" credential rows, split by tier. */
  const expiringSoon = (id: string, label: string, part: "t0" | "rest", t0Link: boolean) =>
    withThreshold(jobs, "expiringCredentials", { id, label, retry: "apps" },
      (d) => (t0Link ? withT0 : (l: string) => l)(`/app-registrations?credentials=expiring:${d}`), (d) => `in 8 to ${d} days`,
      (base, t) =>
        from(apps, "apps", base, (rows) =>
          judge(base, live(rows), (app) => byTier(registrationTier(app), part, () => expiringVerdict(app, HIGH_EXPIRY_DAYS, t.days, now)), part === "t0" ? grantsGap(rows) : [])
        )
    );

  /** App registrations without owners, split by tier. */
  const appsWithoutOwner = (id: string, label: string, part: "t0" | "rest", link: string) => {
    const base = { id, label, link, retry: "apps" as const };
    return from(apps, "apps", base, (rows) =>
      judge(base, live(rows), (app) => {
        if (app.owners.length > 0) return false;
        return byTier(registrationTier(app), part, () =>
          noOwnerEntry(app.id, app.displayName, app.grantedPermissions ? appTier(app.grantedPermissions) : undefined)
        );
      }, part === "t0" ? grantsGap(rows) : [])
    );
  };

  /**
   * Third-party enterprise apps without owners, split by tier: an own app
   * counts through its app registration, Microsoft's apps are Microsoft's,
   * and managed identities cannot hold owners (ui-refocus decision 12b).
   */
  const enterpriseWithoutOwner = (id: string, label: string, part: "t0" | "rest", link: string) => {
    const base = { id, label, link, retry: "apps" as const };
    return from(input.enterpriseApps, "apps", base, (rows) =>
      judge(base, rows.filter((sp) => sp.appType === "thirdParty"), (sp) => {
        if (sp.owners.length > 0) return false;
        const tier = appTier(sp.permissions);
        return byTier(tierOf(tier), part, () => noOwnerEntry(sp.id, sp.displayName, tier));
      })
    );
  };

  // Without the naming, no account can be told to be an admin account; the
  // settings read retries on its own, so it offers no "Try again".
  const suffixes = input.adminAccountSuffixes;
  /** An admin-account row once the naming is read. */
  const adminRow = (base: MetricBase, build: (suffixes: readonly string[]) => Metric) =>
    from(suffixes, undefined, base, build);
  // ADR 0027: the role holders too. A role read that listed no account makes the
  // row unknown; one that may miss some holders makes it a lower bound.
  const roles = rolesSource(input.adminRoles);
  const withRoles = (base: MetricBase, build: (roles: AdminRolesRead) => Metric) => from(roles, "t0", base, build);
  const roleGaps = (r: AdminRolesRead): Gap[] => r.gaps.map((reason) => ({ reason }));

  const t0UnprotectedBase = { id: "t0Unprotected", label: "T0 accounts without protection", link: "/tiering/protection", retry: "t0" as const };
  const expiredBase = { id: "expiredCredentials", label: "Apps with expired credentials", link: "/app-registrations?credentials=expired", retry: "apps" as const };
  const within7Base = {
    id: "credentialsWithin7Days",
    label: `Apps with credentials expiring within ${HIGH_EXPIRY_DAYS} days`,
    link: `/app-registrations?credentials=expiring:${HIGH_EXPIRY_DAYS}`,
    retry: "apps" as const,
  };
  const failedBase = { id: "failedJobs", label: "Jobs whose last run failed", link: "/automations", retry: "jobs" as const };
  const driftBase = { id: "configurationDrift", label: "Configuration drift", link: "/configuration", retry: "jobs" as const };
  const t0HoldersBase = { id: "newT0Holders", label: "New T0 holders", link: "/tiering/protection", retry: "jobs" as const };
  const passkeyBase = { id: "adminsWithoutPasskey", label: "Admin accounts without a passkey", link: "/users?type=admin", retry: "users" as const };
  const neverBase = { id: "neverSignedIn", label: "Accounts that never signed in", link: "/users?signin=never", threshold: moreThan(30), retry: "users" as const };
  const sponsorBase = { id: "guestsWithoutSponsor", label: "Guests without a sponsor", link: "/users?type=guest&sponsor=none", retry: "users" as const };
  const groupsBase = { id: "groupsWithoutOwner", label: "Groups without owners", link: "/groups?owners=none", retry: "groups" as const };
  const namingBase = { id: "namingViolations", label: "Managed groups breaking the naming convention", link: "/groups?lens=managed&signal=naming", retry: "groups" as const };

  const metrics: (Metric | null)[] = [
    // ── Critical
    from(t0, "t0", t0UnprotectedBase, (p) =>
      judge(
        t0UnprotectedBase,
        t0Accounts(p),
        (r) =>
          r.roleAssignment?.state === "no"
            ? { id: r.id, name: protectionName(r), rank: 0 }
            : r.roleAssignment?.state === "unknown"
              ? { unknown: r.roleAssignment.reason }
              : false,
        t0Gaps
      )
    ),
    appsWithoutOwner("t0AppsWithoutOwner", "App registrations with T0 application permissions and no owner", "t0", "/app-registrations?owners=none&tier=t0"),
    enterpriseWithoutOwner("t0EnterpriseAppsWithoutOwner", "Enterprise apps with T0 application permissions and no owner", "t0", "/enterprise-applications?owners=none&tier=t0"),
    // ── High
    from(apps, "apps", expiredBase, (rows) =>
      judge(expiredBase, live(rows), (app) => byTier(registrationTier(app), "all", () => expiredVerdict(app, now)))
    ),
    from(apps, "apps", within7Base, (rows) =>
      // -1: no lower bound; expired credentials never reach it, expiringVerdict skips them.
      judge(within7Base, live(rows), (app) => byTier(registrationTier(app), "all", () => expiringVerdict(app, -1, HIGH_EXPIRY_DAYS, now)))
    ),
    // Every template's failed runs, frozen areas' jobs included; a switched-off job never counts (decision 34).
    from(jobs, "jobs", failedBase, (j) =>
      judge(failedBase, j.automations, (a) =>
        lastRunFailed(a) ? { id: a.id, name: a.name, rank: time(a.lastRunAt) } : false
      )
    ),
    // Spec drift-signal, decision 7: in another tenant no row and no notice line.
    input.homeTenantActive
      ? from(jobs, "jobs", driftBase, (j) => driftMetric(driftBase, j.automations, now))
      : judge(driftBase, [], () => false),
    // Spec t0-rights-watch, decision 14: home tenant only, as the drift row.
    input.homeTenantActive
      ? from(jobs, "jobs", t0HoldersBase, (j) => t0HoldersMetric(t0HoldersBase, j.automations, now))
      : judge(t0HoldersBase, [], () => false),
    // The users first: the passkey read starts only once they are read, so
    // unread users would otherwise leave this row loading for good.
    adminRow(passkeyBase, (s) =>
      from(input.users, "users", passkeyBase, (users) =>
        from(input.adminRegistrations, "authMethods", { ...passkeyBase, retry: "authMethods" }, (regs) => {
          const byUpn = new Map(regs.map((r) => [r.userPrincipalName.toLowerCase(), r]));
          return withRoles(passkeyBase, (r) =>
            judge({ ...passkeyBase, retry: "authMethods" }, adminAccountsOf(users, s, r).filter((u) => u.userStatus === "enabled"), (u) => {
              const reg = byUpn.get(u.userPrincipalName.toLowerCase());
              if (!reg) return { unknown: "The registration report holds no row for some admin accounts yet." };
              return reg.methodsRegistered.includes(DEVICE_BOUND_PASSKEY)
                ? false
                : { id: u.id, name: u.displayName || u.userPrincipalName, rank: 0 };
            }, roleGaps(r))
          );
        })
      )
    ),
    withThreshold(jobs, "inactiveAdmins", { id: "inactiveAdmins", label: "Inactive admin accounts", retry: "users" },
      (d) => `/users?type=admin&signin=inactive:${d}&status=enabled`, moreThan,
      (base, t) =>
        adminRow(base, (s) =>
          from(input.users, "users", base, (users) =>
            withRoles(base, (r) => judge(base, adminAccountsOf(users, s, r), (u) => inactiveVerdict(u, t.days, now), roleGaps(r)))
          )
        )
    ),
    inactiveApps("inactiveT0Apps", "Inactive apps with T0 permissions", "t0", true),
    soonRows ? expiringSoon("t0CredentialsExpiringSoon", "Apps with T0 permissions and credentials expiring soon", "t0", true) : null,
    // ── Clean up
    inactiveApps("inactiveApps", "Inactive apps", "rest", false),
    // ui-refocus decision 18a: created more than 30 days ago, never signed in;
    // an account without a creation date is left out, as the Users list's date filter leaves it out.
    from(input.users, "users", neverBase, (users) =>
      judge(neverBase, live(users), (u) => {
        const last = lastSignIn(u);
        if (last === "unread") return SIGN_IN_UNREAD;
        if (last || !u.createdDateTime || !olderThanDays(u.createdDateTime, 30, now)) return false;
        return { id: u.id, name: u.displayName || u.userPrincipalName, rank: time(u.createdDateTime) };
      })
    ),
    withThreshold(jobs, "inactiveGuests", { id: "inactiveGuests", label: "Inactive guests", retry: "users" },
      (d) => `/users?type=guest&signin=idle:${d}&status=enabled`, moreThan,
      (base, t) => from(input.users, "users", base, (users) => judge(base, users.filter(isGuest), (u) => idleVerdict(u, t.days, now)))
    ),
    // Pending since creation: CloudUser does not carry the invitation state's
    // last change, which the job prefers. Without a creation date, not counted.
    withThreshold(jobs, "pendingGuests", { id: "pendingGuests", label: "Pending guests", retry: "users" },
      () => "/users?type=guestPending", moreThan,
      (base, t) =>
        from(input.users, "users", base, (users) =>
          judge(base, users.filter(isGuest), (u) =>
            u.externalUserState === "PendingAcceptance" && u.createdDateTime && olderThanDays(u.createdDateTime, t.days, now)
              ? { id: u.id, name: u.displayName || u.userPrincipalName, rank: time(u.createdDateTime) }
              : false
          )
        )
    ),
    appsWithoutOwner("appsWithoutOwner", "App registrations without owners", "rest", "/app-registrations?owners=none"),
    enterpriseWithoutOwner("enterpriseAppsWithoutOwner", "Enterprise apps without owners", "rest", "/enterprise-applications?owners=none"),
    from(input.groups, "groups", groupsBase, (rows) =>
      judge(groupsBase, rows, (g) => {
        if (g.owners === undefined) return "pending";
        if (g.owners === null) return { unknown: "The owners of some groups could not be read." };
        return g.owners.length === 0
          ? {
              id: g.id,
              name: g.displayName,
              // Role-assignable groups first, then the oldest.
              rank: (g.isAssignableToRole ? 0 : 1e15) + time(g.createdDateTime),
            }
          : false;
      })
    ),
    from(input.users, "users", sponsorBase, (users) =>
      judge(sponsorBase, users.filter(isGuest), (u) => {
        if (u.sponsors === undefined) return u.relationsSettled ? { unknown: "The sponsors of some guests could not be read." } : "pending";
        return u.sponsors.length === 0
          ? { id: u.id, name: u.displayName || u.userPrincipalName, rank: time(u.createdDateTime) }
          : false;
      })
    ),
    // The Groups list's amber naming warning (hasNamingViolation in GroupColumns).
    from(input.groups, "groups", namingBase, (rows) =>
      judge(namingBase, rows, (g) =>
        g.isManaged && !g.parsed.valid ? { id: g.id, name: g.displayName, rank: 0 } : false
      )
    ),
    soonRows ? expiringSoon("credentialsExpiringSoon", "Apps with credentials expiring soon", "rest", false) : null,
  ];
  return metrics
    .filter((m): m is Metric => m !== null)
    .map((m) => ({ ...m, ...FINDINGS[m.id as FindingId], id: m.id as FindingId }));
}

// ── Levels, notice, tiles (decisions 19-29) ─────────────────────────────

/** A row read completely: nothing left loading, failed, refused, unjudged or unread (decision 21). */
const isComplete = (m: Metric) => m.state === "ok" && m.unknown === 0 && m.gaps.length === 0;

/**
 * Why a row's count is only a lower bound, for its "+" tooltip (decision 23):
 * objects it could not judge, or a part of its data it could not read.
 * Undefined when the count is exact.
 */
export function lowerBound(m: Metric): string | undefined {
  if (m.state !== "ok" || (m.unknown === 0 && m.gaps.every((g) => g.countExact))) return undefined;
  return m.unknown > 0
    ? `At least ${m.count}; ${m.unknown} could not be judged.`
    : `At least ${m.count}; part of the data could not be read.`;
}

/** A row with something to show. */
const hasFindings = <M extends Metric>(m: M): m is M & { state: "ok"; count: number; entries: Entry[] } =>
  m.state === "ok" && m.count > 0;

/**
 * One level of "Needs attention": the rows with findings, whether any of its
 * rows still loads (decision 21: "Loading…" below), and whether all were read
 * completely (only then the green line when it has no finding).
 */
export interface LevelView {
  level: Level;
  rows: Row[];
  loading: boolean;
  complete: boolean;
}

/**
 * One line of the notice (decision 25): a cause that kept a check from
 * running completely. `retry`: the failed read "Try again" starts again;
 * `signIn`: where the admin signs in (T0 Protection's Azure part).
 */
export interface Cause {
  reason: string;
  retry?: SourceKey;
  signIn?: string;
}

/**
 * A status tile (decision 28): the highest level among its rows with
 * findings and the number of distinct objects there, "not fully checked" when
 * a level above it is not complete, else all good, not fully checked or
 * loading; plus its context sub-line (decision 14) and the list it opens.
 */
export interface StatusTile {
  id: StatusTileId;
  state: "loading" | "findings" | "allGood" | "incomplete";
  level?: Level;
  count?: number;
  /** A row behind the number is only a lower bound, so it shows "+" (decision 23). */
  lowerBound?: boolean;
  unchecked: boolean;
  context?: string;
  link: string;
  /**
   * The rows behind the number, each with its own list, when there is more
   * than one: a tile spanning several lists opens none of them as a whole.
   */
  parts?: TilePart[];
}

/** One row behind a status tile's number: its count and the list it opens. */
export interface TilePart {
  id: FindingId;
  label: string;
  count: number;
  /** Why the count is only a lower bound, as on its row (decision 23). */
  lowerBound?: string;
  link: string;
}

export interface Dashboard {
  levels: LevelView[];
  notice: Cause[];
  tiles: StatusTile[];
  /** The Automate card (decisions 30-35). */
  automate: Source<Automate>;
}

/**
 * The notice's causes, one line per cause however many rows it hit (decision
 * 25): failed and refused rows, the gaps of rows that were read, and reads
 * whose refresh failed over older data. A refused cause offers no retry.
 */
function buildNotice(rows: readonly Metric[], input: DashboardInput): Cause[] {
  const causes = new Map<string, Cause>();
  const add = (cause: Cause) => {
    const known = causes.get(cause.reason);
    causes.set(cause.reason, { ...known, ...cause, retry: known?.retry ?? cause.retry });
  };
  for (const m of rows) {
    if (m.state === "failed") add({ reason: m.reason, retry: m.retry });
    else if (m.state === "refused") add({ reason: m.reason });
    else if (m.state === "ok")
      for (const g of m.gaps)
        add({ reason: g.reason, ...(g.signIn ? { signIn: g.signIn } : {}), ...(g.refused ? {} : { retry: m.retry }) });
  }
  const refreshes: [Source<unknown>, SourceKey][] = [
    [input.t0, "t0"],
    [input.appRegistrations, "apps"],
    [input.enterpriseApps, "apps"],
    [input.users, "users"],
    [input.groups, "groups"],
    [input.adminRegistrations, "authMethods"],
    [input.jobs, "jobs"],
  ];
  for (const [source, key] of refreshes)
    if (source.state === "ok" && source.refreshFailed)
      add({ reason: `${SOURCE_LABEL[key]} could not be reloaded: ${source.refreshFailed}`, retry: key });
  return [...causes.values()];
}

/** "4 T0 accounts", "1 admin account": a context number as its tile's sub-line. */
const plural = (count: number, singular: string) => `${count} ${singular}${count === 1 ? "" : "s"}`;

/** The context numbers (decision 14), once their sources are read: T0 accounts and admin accounts. */
function contextLines(input: DashboardInput): Partial<Record<StatusTileId, string>> {
  const t0 = t0Read(input).source;
  const { users, adminAccountSuffixes: suffixes } = input;
  const roles = rolesSource(input.adminRoles);
  // Decision 22 of admin-account-detection: enabled accounts only; "+" when role holders may be missing.
  const admins =
    users.state === "ok" && suffixes.state === "ok" && roles.state === "ok"
      ? adminAccountsOf(users.value, suffixes.value, roles.value).filter((u) => u.userStatus === "enabled").length
      : undefined;
  return {
    tier0: t0.state === "ok" ? plural(t0Accounts(t0.value).length, "T0 account") : undefined,
    adminAccounts:
      admins === undefined || roles.state !== "ok"
        ? undefined
        : `${admins}${roles.value.gaps.length > 0 ? "+" : ""} admin account${admins === 1 ? "" : "s"}`,
  };
}

/** A status tile from its rows (decision 11's tile column). */
function buildStatusTile(id: StatusTileId, rows: readonly Row[], context: string | undefined): StatusTile {
  const own = rows.filter((r) => r.tile === id);
  const link = (own.find(hasFindings) ?? own[0]).link;
  for (const level of LEVELS) {
    const found = own.filter((r) => r.level === level).filter(hasFindings);
    if (found.length === 0) continue;
    const above = LEVELS.slice(0, LEVELS.indexOf(level));
    return {
      id,
      state: "findings",
      level,
      // Distinct objects, not the sum of the rows: a guest in three rows counts once.
      count: new Set(found.flatMap((r) => r.entries.map((e) => e.id))).size,
      lowerBound: found.some((r) => lowerBound(r) !== undefined),
      unchecked: own.some((r) => above.includes(r.level) && !isComplete(r)),
      context,
      link,
      parts:
        found.length > 1
          ? found.map((r) => ({ id: r.id, label: r.label, count: r.count, lowerBound: lowerBound(r), link: r.link }))
          : undefined,
    };
  }
  const state = own.some((r) => r.state === "loading") ? "loading" : own.every(isComplete) ? "allGood" : "incomplete";
  return { id, state, unchecked: false, context, link };
}

/** The whole start page from its sources (decisions 10-35). */
export function buildDashboard(input: DashboardInput): Dashboard {
  const rows = buildRows(input);
  const context = contextLines(input);
  return {
    levels: LEVELS.map((level) => {
      const own = rows.filter((r) => r.level === level);
      return {
        level,
        rows: own.filter(hasFindings),
        loading: own.some((r) => r.state === "loading"),
        complete: own.every(isComplete),
      };
    }),
    notice: buildNotice(rows, input),
    tiles: STATUS_TILES.map((id) => buildStatusTile(id, rows, context[id])),
    automate: input.jobs.state === "ok" ? { state: "ok", value: automate(input.jobs.value) } : input.jobs,
  };
}

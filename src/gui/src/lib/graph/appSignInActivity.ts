import {
  isPremiumLicenseError,
  isPermissionError,
  isRoleRestrictionError,
} from "@/lib/errors";
import { fetchAllPages, type GraphFetchFn } from "@/lib/graphHelpers";
import {
  APP_READ_SCOPES,
  APP_ACTIVITY_REPORT_SCOPES,
} from "@/config/authConfig";
import type { ActivitySourceDiagnostic } from "@/types/appRegistration";
import type { AppActivitySummary, SharedSignInWindow } from "@/types/enterpriseApp";

// ── Raw Graph API shapes ────────────────────────────────────────────────

interface GraphSignInActivityDetail {
  lastSignInDateTime?: string | null;
}

interface GraphServicePrincipalSignInActivity {
  appId: string;
  applicationAuthenticationClientSignInActivity?: GraphSignInActivityDetail;
  applicationAuthenticationResourceSignInActivity?: GraphSignInActivityDetail;
  delegatedClientSignInActivity?: GraphSignInActivityDetail;
  delegatedResourceSignInActivity?: GraphSignInActivityDetail;
  lastSignInActivity?: GraphSignInActivityDetail;
}

interface GraphProvisioningLogEntry {
  activityDateTime: string;
  servicePrincipal?: { id: string };
}

// ── Merge + diagnostics helpers ─────────────────────────────────────────

/**
 * Fold one (appId, timestamp, type) observation into the activity map:
 * keeps the newest timestamp per breakdown type and the overall newest
 * as lastActivityDateTime. The breakdown stays sorted newest-first after
 * every merge, so the dominant kind of use reads off the top even in a
 * partial result that is shown before the sweep ends.
 */
function mergeActivity(
  activityMap: Map<string, AppActivitySummary>,
  appId: string,
  dateTime: string,
  type: AppActivitySummary["breakdown"][number]["type"]
) {
  const d = new Date(dateTime);
  if (isNaN(d.getTime())) return;

  const existing = activityMap.get(appId);
  if (!existing) {
    activityMap.set(appId, {
      lastActivityDateTime: dateTime,
      breakdown: [{ type, lastDateTime: dateTime }],
    });
    return;
  }

  const idx = existing.breakdown.findIndex((b) => b.type === type);
  if (idx >= 0) {
    const prev = new Date(existing.breakdown[idx].lastDateTime);
    if (d > prev) existing.breakdown[idx].lastDateTime = dateTime;
  } else {
    existing.breakdown.push({ type, lastDateTime: dateTime });
  }
  existing.breakdown.sort(
    (a, b) => new Date(b.lastDateTime).getTime() - new Date(a.lastDateTime).getTime()
  );

  if (d > new Date(existing.lastActivityDateTime)) {
    existing.lastActivityDateTime = dateTime;
  }
}

/**
 * Map a fetch error to an admin-actionable hint for the diagnostics panel.
 *
 * Order matters: a directory-role restriction also surfaces as a 403, so it
 * must be recognised before the generic missing-permission branch — otherwise
 * the panel blames the consent (which is granted) and sends the admin to the
 * wrong screen.
 */
function diagHint(err: unknown, requiredScope: string): string {
  if (isPremiumLicenseError(err)) return "Requires an Entra ID P1 or P2 license.";
  // No scope here: both sources' role hints must read alike to merge into one sentence on the start page.
  if (isRoleRestrictionError(err))
    return "App sign-in activity could not be read: your account is not in a directory role that may read it. Assign or activate (PIM) a role such as Reports Reader, Security Reader, or Global Reader, then reload.";
  if (isPermissionError(err))
    return `Missing permission: ${requiredScope}. Grant admin consent in Entra ID.`;
  return err instanceof Error ? err.message : "Unexpected error";
}

/**
 * Sign-in activity for ONE application, filtered server-side by appId.
 *
 * Separate from fetchAppSignInActivity() below, which sweeps the whole tenant
 * from two sources to fill a list page. Here exactly one principal is being
 * analyzed, so a tenant-wide sweep would be wasteful against the tightest
 * throttling limit in Graph — the reports endpoint allows 5 requests per 10
 * seconds per tenant — and the extra sources exist to improve COVERAGE across
 * hundreds of apps, which is not the problem a single lookup has.
 *
 * Returns null when nothing is known, alongside a diagnostic row so the UI can
 * say WHY: on this endpoint a 403 usually means the signed-in account lacks a
 * directory role (Reports Reader / Security Reader / Global Reader) rather than
 * a missing consent, and blank must never be presented as "unused".
 */
export async function fetchSignInActivityForApp(
  graphFetch: GraphFetchFn,
  appId: string,
): Promise<{
  activity: AppActivitySummary | null;
  diagnostic: ActivitySourceDiagnostic;
}> {
  const source = "Activity Report (Reports.Read.All)";
  try {
    const entries = await fetchAllPages<GraphServicePrincipalSignInActivity>(
      graphFetch,
      `https://graph.microsoft.com/beta/reports/servicePrincipalSignInActivities?$filter=appId eq '${appId}'`,
      APP_ACTIVITY_REPORT_SCOPES,
    );
    const activityMap = new Map<string, AppActivitySummary>();
    for (const entry of entries) mergeReportEntry(activityMap, entry);
    const activity = activityMap.get(appId) ?? null;
    return {
      activity,
      diagnostic: { source, status: "ok", itemCount: entries.length },
    };
  } catch (err) {
    return {
      activity: null,
      diagnostic: {
        source,
        status: "error",
        errorMessage: err instanceof Error ? err.message : String(err),
        hint: diagHint(err, "Reports.Read.All"),
      },
    };
  }
}

/**
 * The report's four activity properties and how each reads to an admin.
 * `applicationAuthenticationClientSignInActivity` is the one that matters for
 * an app-only service principal: the principal signing in as ITSELF.
 */
const REPORT_ACTIVITY_TYPES = [
  {
    key: "applicationAuthenticationClientSignInActivity" as const,
    label: "App-only auth" as const,
  },
  { key: "delegatedClientSignInActivity" as const, label: "Delegated" as const },
  {
    key: "applicationAuthenticationResourceSignInActivity" as const,
    label: "App-only resource" as const,
  },
  {
    key: "delegatedResourceSignInActivity" as const,
    label: "Delegated resource" as const,
  },
];

/**
 * A report date, or undefined when there is none. The report writes
 * 0001-01-01 for a row without a date (seen live in every flow): that is no
 * sign-in, so the app reads "Never", not "used in year 1".
 */
function reportDate(detail: GraphSignInActivityDetail | undefined): string | undefined {
  const dt = detail?.lastSignInDateTime;
  return dt && !dt.startsWith("0001-01-01") ? dt : undefined;
}

/**
 * Fold one report row into the activity map, one breakdown entry per typed
 * field. `lastSignInActivity` is the row's newest sign-in of ANY kind,
 * resource-side included, so it never carries a type of its own: it counts
 * only for a row whose typed fields are all empty, as "Unspecified". Booking
 * it as app-only auth made a resource sign-in (a token requested FOR the
 * app) read as the app signing in itself.
 */
function mergeReportEntry(
  activityMap: Map<string, AppActivitySummary>,
  entry: GraphServicePrincipalSignInActivity
) {
  let typed = false;
  for (const { key, label } of REPORT_ACTIVITY_TYPES) {
    const dt = reportDate(entry[key]);
    if (dt) {
      mergeActivity(activityMap, entry.appId, dt, label);
      typed = true;
    }
  }
  const any = reportDate(entry.lastSignInActivity);
  if (!typed && any) mergeActivity(activityMap, entry.appId, any, "Unspecified");
}

// ── Shared sign-in windows ──────────────────────────────────────────────

// Calibrated on one large tenant (2026-11): they mark the bursts seen there
// and leave the report's daily data end alone, whose ramp holds 30–41 % in
// the 2 hours before.
const SHARED_WINDOW_MIN_VALUES = 100;
const SHARED_WINDOW_SPAN_MS = 30 * 60_000;
const SHARED_WINDOW_LEAD_MS = 2 * 60 * 60_000;
const SHARED_WINDOW_MAX_LEAD_SHARE = 0.05;
// Every busy app's newest value piles up just before the report's data end
// (the previous day, 23:59 UTC); in a tenant of frequent pollers that ramp
// looks like a burst. Windows that end this close to it are not judged, so a
// real burst there is marked a day later, once the data end has moved on.
const SHARED_WINDOW_DATA_END_MS = 2 * 60 * 60_000;

/** First index of the ascending list whose value is >= t. */
function lowerBound(sorted: number[], t: number): number {
  let lo = 0;
  let hi = sorted.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (sorted[mid] < t) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/**
 * Mark every report value that lies in a shared sign-in window: per sign-in
 * type, every value is a possible start t, and [t, t + 30 min) counts when it
 * holds at least 100 values while [t − 2 h, t) holds less than 5 % of that,
 * and its last value lies at least 2 h before the type's newest value (the
 * report's data end). Overlapping windows merge. Provisioning and "Unspecified" values are never
 * judged. Nothing is discarded: the newest value stays the app's last use,
 * so decisions keep their upper bound and only the admin's reading changes.
 *
 * Counts across the whole report, rows of deleted apps included, so it only
 * means something on a sweep that read every page. Returns a new map; only
 * apps with a marked value get a copied summary, so snapshots already handed
 * out never change.
 */
export function markSharedSignInWindows(
  activityMap: ReadonlyMap<string, AppActivitySummary>
): Map<string, AppActivitySummary> {
  const marks = new Map<string, Map<string, SharedSignInWindow>>();

  for (const { label } of REPORT_ACTIVITY_TYPES) {
    const values: { appId: string; time: number; iso: string }[] = [];
    for (const [appId, summary] of activityMap) {
      const entry = summary.breakdown.find((b) => b.type === label);
      if (entry) values.push({ appId, time: new Date(entry.lastDateTime).getTime(), iso: entry.lastDateTime });
    }
    values.sort((a, b) => a.time - b.time);
    const times = values.map((v) => v.time);
    const dataEnd = times[times.length - 1];

    // Qualifying windows as index ranges, overlapping ones merged.
    const windows: { first: number; last: number }[] = [];
    for (let i = 0; i < times.length; i++) {
      // Equal times start the same window; only the first of them sees the right lead-in.
      if (i > 0 && times[i] === times[i - 1]) continue;
      const end = lowerBound(times, times[i] + SHARED_WINDOW_SPAN_MS);
      const count = end - i;
      if (count < SHARED_WINDOW_MIN_VALUES) continue;
      const lead = i - lowerBound(times, times[i] - SHARED_WINDOW_LEAD_MS);
      if (lead >= SHARED_WINDOW_MAX_LEAD_SHARE * count) continue;
      if (times[end - 1] > dataEnd - SHARED_WINDOW_DATA_END_MS) continue;
      const previous = windows[windows.length - 1];
      if (previous && i <= previous.last) previous.last = Math.max(previous.last, end - 1);
      else windows.push({ first: i, last: end - 1 });
    }

    for (const { first, last } of windows) {
      const window = { count: last - first + 1, start: values[first].iso, end: values[last].iso };
      for (let k = first; k <= last; k++) {
        const byType = marks.get(values[k].appId) ?? new Map<string, SharedSignInWindow>();
        byType.set(label, window);
        marks.set(values[k].appId, byType);
      }
    }
  }

  const result = new Map(activityMap);
  for (const [appId, byType] of marks) {
    const summary = activityMap.get(appId)!;
    result.set(appId, {
      ...summary,
      breakdown: summary.breakdown.map((b) => {
        const window = byType.get(b.type);
        return window ? { ...b, sharedWindow: window } : b;
      }),
    });
  }
  return result;
}

/**
 * Show an app's "App-only auth" value as "Delegated", for an app that
 * provably holds no credential and so cannot sign in as itself. The report
 * books non-interactive user sign-ins as app-only client sign-ins (seen live
 * 2026-12-15: its app-only value carried the request id of a user sign-in),
 * so for such an app the value is a user's. Merged into an existing
 * "Delegated" entry, the newer date wins and keeps its shared-window mark;
 * the breakdown stays newest first and lastActivityDateTime cannot change.
 * Display only, on a new object: run after markSharedSignInWindows, never on
 * cached activity data.
 */
export function rebookAppOnlyAsDelegated(summary: AppActivitySummary): AppActivitySummary {
  const appOnly = summary.breakdown.find((b) => b.type === "App-only auth");
  if (!appOnly) return summary;
  const delegated = summary.breakdown.find((b) => b.type === "Delegated");
  const winner =
    delegated && new Date(delegated.lastDateTime) >= new Date(appOnly.lastDateTime) ? delegated : appOnly;
  const breakdown = [
    ...summary.breakdown.filter((b) => b !== appOnly && b !== delegated),
    { ...winner, type: "Delegated" as const },
  ].sort((a, b) => new Date(b.lastDateTime).getTime() - new Date(a.lastDateTime).getTime());
  return { ...summary, breakdown };
}

// ── The two activity sources ────────────────────────────────────────────

/**
 * The tenant-wide activity report. It holds one row per appId that ever
 * signed in — in a large tenant far more rows than service principals, since
 * rows outlive deleted ones (seen live 2026-10) — and its pages chain through
 * `$skiptoken`, so they can only be read one after another. Each page is
 * merged as it lands and its appIds are added to `reported`, then `onPage`
 * runs, so the caller can show those apps without waiting for the last page.
 */
async function fetchActivityFromReport(
  graphFetch: GraphFetchFn,
  activityMap: Map<string, AppActivitySummary>,
  reported: Set<string>,
  onPage: () => void,
  logPrefix: string
): Promise<ActivitySourceDiagnostic> {
  const source = "Activity Report (Reports.Read.All)";
  try {
    const activities = await fetchAllPages<GraphServicePrincipalSignInActivity>(
      graphFetch,
      "https://graph.microsoft.com/beta/reports/servicePrincipalSignInActivities?$top=999",
      APP_ACTIVITY_REPORT_SCOPES,
      undefined,
      (_, page) => {
        for (const entry of page) {
          mergeReportEntry(activityMap, entry);
          reported.add(entry.appId);
        }
        onPage();
      }
    );
    return { source, status: "ok", itemCount: activities.length };
  } catch (err) {
    console.warn(`${logPrefix} Failed to fetch aggregated activity report:`, err);
    return { source, status: "error", errorMessage: err instanceof Error ? err.message : String(err), hint: diagHint(err, "Reports.Read.All") };
  }
}

async function fetchActivityFromProvisioningLogs(
  graphFetch: GraphFetchFn,
  activityMap: Map<string, AppActivitySummary>,
  spIdToAppId: Map<string, string> | Promise<Map<string, string>>,
  logPrefix: string
): Promise<ActivitySourceDiagnostic> {
  const source = "Provisioning Logs (AuditLog.Read.All)";
  try {
    // Awaited together, so a failing id map is always handled here.
    const [resp, idMap] = await Promise.all([
      graphFetch(`/auditLogs/provisioning?$top=999`, { scopes: APP_READ_SCOPES }),
      spIdToAppId,
    ]);
    const data: { value: GraphProvisioningLogEntry[] } = await resp.json();
    const seen = new Set<string>();
    for (const entry of data.value ?? []) {
      const spId = entry.servicePrincipal?.id;
      if (!spId || seen.has(spId)) continue;
      seen.add(spId);
      const appId = idMap.get(spId);
      if (!appId) continue;
      mergeActivity(activityMap, appId, entry.activityDateTime, "Provisioning");
    }
    return { source, status: "ok", itemCount: seen.size };
  } catch (err) {
    console.warn(`${logPrefix} Failed to fetch provisioning logs:`, err);
    return { source, status: "error", errorMessage: err instanceof Error ? err.message : String(err), hint: diagHint(err, "AuditLog.Read.All") };
  }
}

/**
 * What the activity sweep knows at one moment — the final result, or a
 * partial one published while the sweep still runs.
 *
 * An app's value is the newest of two sources, so while the sweep runs it
 * is final only once the provisioning logs have been read AND the report row
 * for that appId has been read (the report holds one row per appId). Before
 * that a later source could still bring a newer date, and a value that may
 * still move must never be shown — "unused for 400 days" in a delete dialog
 * that becomes "used yesterday" a minute later is worse than a spinner.
 */
export interface AppActivitySnapshot {
  activityMap: ReadonlyMap<string, AppActivitySummary>;
  /** appIds whose activity is final while the sweep still runs. */
  settled: ReadonlySet<string>;
  /** Every source has finished — successfully, or with an error diagnostic. */
  complete: boolean;
  /** Empty in a partial snapshot — the pages show them once loading ends. */
  diagnostics: ActivitySourceDiagnostic[];
}

/**
 * One app's activity from a snapshot: undefined while it is not known yet
 * (still loading — never "Never"), null once no source has an entry for it.
 * That null means "no activity" only while no diagnostic has status
 * "error"; after a failed source (a report 403 without Reports Reader, say)
 * it means "unknown", which is why the cells check the diagnostics before
 * rendering "Never".
 */
export function activityOf(
  snapshot: AppActivitySnapshot | undefined,
  appId: string
): AppActivitySummary | null | undefined {
  if (!snapshot || (!snapshot.complete && !snapshot.settled.has(appId))) return undefined;
  return snapshot.activityMap.get(appId) ?? null;
}

/**
 * Resolve per-app sign-in activity from two independent sources (activity
 * report, provisioning logs), keyed by appId.
 * Shared by useAppRegistrations and useEnterpriseApps — each source
 * degrades gracefully into a diagnostics row instead of failing the load.
 *
 * `spIdToAppId` correlates provisioning-log entries (which reference SP
 * object ids) back to appIds, and may still be loading when the sweep
 * starts; `logPrefix` tags console warnings with the calling feature (e.g.
 * "[App Registrations]").
 *
 * The report takes minutes in a large tenant, so `onProgress` receives a
 * partial snapshot once the provisioning logs have been read and after every
 * report page from then on. The report lists the most recent sign-ins first
 * (observed, not documented), so active apps settle within the first pages;
 * correctness does not depend on that order, only how soon they appear.
 */
export async function fetchAppSignInActivity(
  graphFetch: GraphFetchFn,
  spIdToAppId: Map<string, string> | Promise<Map<string, string>>,
  logPrefix: string,
  onProgress?: (partial: AppActivitySnapshot) => void
): Promise<AppActivitySnapshot> {
  const activityMap = new Map<string, AppActivitySummary>();
  const reported = new Set<string>();
  let provisioningDone = false;

  // A copy per publish: the sweep keeps writing into its own map and set,
  // and a snapshot already handed to the query cache must not change under
  // React. Entries are shared, but a settled entry is not written again.
  const publish = () => {
    if (!provisioningDone || !onProgress) return;
    onProgress({
      activityMap: new Map(activityMap),
      settled: new Set(reported),
      complete: false,
      diagnostics: [],
    });
  };

  const [reportDiagnostic, provisioningDiagnostic] = await Promise.all([
    fetchActivityFromReport(graphFetch, activityMap, reported, publish, logPrefix),
    fetchActivityFromProvisioningLogs(graphFetch, activityMap, spIdToAppId, logPrefix).then(
      (diagnostic) => {
        provisioningDone = true;
        publish();
        return diagnostic;
      }
    ),
  ]);

  return {
    // Windows are judged on the whole report only: a partial or failed read
    // could lack the lead-in and make an ordinary rise look like a burst.
    activityMap: reportDiagnostic.status === "ok" ? markSharedSignInWindows(activityMap) : activityMap,
    settled: reported,
    complete: true,
    diagnostics: [reportDiagnostic, provisioningDiagnostic],
  };
}

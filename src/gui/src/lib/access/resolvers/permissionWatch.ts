/**
 * Permission Watch resolver — the Graph reads of one watch run.
 *
 * IMPURE: takes a graphFetch. It runs the Permission Check for every entry
 * the watch saved, then asks the audit log who granted the new rows. What a
 * run decides from that lives in `lib/access/permissionWatch.ts` (pure).
 *
 * Runs in the backend, app-only (dist-server/baselines.cjs via
 * lib/baselines/backendEntry.ts), but has no backend dependency itself — the
 * never-writes test drives it with a fake graphFetch.
 */

import { getErrorMessage } from "@/lib/errors";
import { runPermissionCheck } from "@/lib/access/resolvers/permissionCheck";
import type { ProgressFn } from "@/lib/access/resolvers/permissionCheck";
import {
  alertLine,
  countHolders,
  countWatchedRights,
  decideWatchFailure,
  decideWatchRun,
  inheritViaActors,
  matchGrantEvent,
  watchRightIds,
} from "@/lib/access/permissionWatch";
import type {
  RawDirectoryAudit,
  WatchAlertLine,
  WatchMail,
  WatchRead,
  WatchSelection,
  WatchState,
} from "@/lib/access/permissionWatch";
import type { GraphFetchFn } from "@/lib/graphHelpers";
import type { PimReadStatus } from "@/types/access";
import type { PathObject, PermissionCheckRow } from "@/types/permissionCheck";
import type { GraphPagedResponse } from "@/types/graph";

const AUDIT_SCOPES = ["AuditLog.Read.All"];

/**
 * Pages of audit events one run reads at most. A long outage or a busy
 * tenant can put far more events in the window than are worth reading for a
 * best-effort "who".
 */
const MAX_AUDIT_PAGES = 20;

/**
 * Only the activities `matchGrantEvent` can use, filtered on the server:
 * directory sync alone writes an "Update user" per changed user, which would
 * eat the page budget. `startswith` and `eq` on `activityDisplayName` are
 * documented; `category` is not documented as filterable, so it is not used.
 * Exported for the integration test that pins the shape.
 */
export const GRANT_EVENT_FILTER =
  "(startswith(activityDisplayName,'Add') or activityDisplayName eq 'Consent to application')";

/** How the actor lookup went — the mail words a missing actor after it. */
export type AuditStatus = "ok" | "truncated" | "unreadable" | "notNeeded";

/** Everything the backend needs to mail a run and remember it. */
export interface WatchRunResult {
  mail: WatchMail;
  recovered: boolean;
  /** Rights the watch covers. */
  watchedRights: number;
  /** Distinct principals holding them at this run (0 when the run failed). */
  holderCount: number;
  alerts: WatchAlertLine[];
  /** Every holding this run read (empty when the run failed): the T0 Rights Watch's record compares them. */
  rows: PermissionCheckRow[];
  /** Names of the objects whose members, owners or PIM for Groups could not be read. */
  unreadable: string[];
  pimStatus: PimReadStatus | null;
  audit: AuditStatus;
  /** Why the run failed, when it did. */
  error?: string;
  /** Since when runs fail (ISO), when they do. */
  failingSince?: string;
  nextState: WatchState;
}

/**
 * Run a watch once: read, decide, and look up who granted what is new.
 *
 * A failed read is not thrown: it becomes a "failing" decision, so the
 * recipients hear once that the watch is blind — and the snapshot stays, so
 * the grants made meanwhile are reported when it reads again.
 */
export async function runWatch(
  graphFetch: GraphFetchFn,
  betaBase: string,
  input: {
    selection: WatchSelection;
    audience: string;
    previousState: WatchState | null;
    now: string;
  },
): Promise<WatchRunResult> {
  const { selection, audience, previousState, now } = input;
  const watchedRights = countWatchedRights(selection);

  let read: WatchRead;
  try {
    read = await readWatchedRights(graphFetch, betaBase, selection, { skipActivations: true });
  } catch (err) {
    return failedWatchRun(previousState, now, watchedRights, err);
  }

  const decision = decideWatchRun(previousState, read, {
    rights: watchRightIds(selection),
    audience,
    now,
  });

  let audit: AuditStatus = "notNeeded";
  let events: RawDirectoryAudit[] = [];
  if (decision.alerts.length > 0 && previousState) {
    ({ events, status: audit } = await readGrantEvents(graphFetch, previousState.takenAt));
  }

  return {
    mail: decision.mail,
    recovered: decision.recovered,
    watchedRights,
    holderCount: countHolders(read.rows),
    alerts: inheritViaActors(decision.alerts.map((a) => alertLine(a, matchGrantEvent(a.row, events)))),
    rows: read.rows,
    unreadable: read.unreadable.map((o) => o.displayName || o.id),
    pimStatus: read.pimStatus,
    audit,
    nextState: decision.nextState,
  };
}

/**
 * The result of a run that could not read the tenant: a "failing" decision,
 * mailed once, with the snapshot kept. Also the T0 Rights Watch's, when its
 * lookup of Microsoft Graph's service principal fails before the watch read.
 */
export function failedWatchRun(
  previousState: WatchState | null,
  now: string,
  watchedRights: number,
  err: unknown,
): WatchRunResult {
  const failure = decideWatchFailure(previousState, now);
  return {
    mail: failure.mail,
    recovered: false,
    watchedRights,
    holderCount: 0,
    alerts: [],
    rows: [],
    unreadable: [],
    pimStatus: null,
    audit: "notNeeded",
    error: getErrorMessage(err),
    failingSince: failure.nextState.failingSince ?? now,
    nextState: failure.nextState,
  };
}

/**
 * Every holder of every watched right: one Permission Check per saved entry,
 * one after another — they draw from the tenant's shared throttling budget.
 * Rows are merged by key, so a holder reached by two entries is one row.
 *
 * Also the Permission Check page's run (one entry, or every entry of a watch
 * opened from its mail). The backend run skips PIM activations; the page
 * keeps them, because the SPA never requests the PIM for Groups activation
 * scope that skipping needs.
 */
export async function readWatchedRights(
  graphFetch: GraphFetchFn,
  betaBase: string,
  selection: WatchSelection,
  options: { skipActivations: boolean; onProgress?: ProgressFn },
): Promise<WatchRead> {
  const rows = new Map<string, PermissionCheckRow>();
  const unreadable = new Map<string, PathObject>();
  let pimStatus: PimReadStatus | null = null;

  for (const request of selection) {
    const result = await runPermissionCheck(graphFetch, betaBase, request, options.onProgress ?? (() => {}), {
      skipActivations: options.skipActivations,
    });
    for (const row of result.rows) if (!rows.has(row.key)) rows.set(row.key, row);
    for (const object of result.unreadable) unreadable.set(`${object.kind}:${object.id}`, object);
    pimStatus = worsePimStatus(pimStatus, result.pimStatus);
  }

  return { rows: [...rows.values()], unreadable: [...unreadable.values()], pimStatus };
}

/** The less complete of two PIM verdicts: unreadable beats unlicensed beats ok. */
function worsePimStatus(a: PimReadStatus | null, b: PimReadStatus | null): PimReadStatus | null {
  const rank = (s: PimReadStatus | null) => (s === "unreadable" ? 3 : s === "unlicensed" ? 2 : s === "ok" ? 1 : 0);
  return rank(b) > rank(a) ? b : a;
}

/**
 * Audit events since the previous run, for the actor lookup. Best effort: a
 * refusal (no AuditLog.Read.All) or any other failure is a status the mail
 * explains, never a failed run — the grant itself was already detected.
 *
 * Hand-rolled paging instead of fetchAllPages, for the page cap.
 */
async function readGrantEvents(
  graphFetch: GraphFetchFn,
  since: string,
): Promise<{ events: RawDirectoryAudit[]; status: AuditStatus }> {
  const events: RawDirectoryAudit[] = [];
  let url: string | null = `/auditLogs/directoryAudits?$filter=activityDateTime ge ${since} and ${GRANT_EVENT_FILTER}`;
  try {
    for (let page = 0; url; page++) {
      if (page === MAX_AUDIT_PAGES) return { events, status: "truncated" };
      const response = await graphFetch(url, { scopes: AUDIT_SCOPES });
      const data = (await response.json()) as GraphPagedResponse<RawDirectoryAudit>;
      events.push(...data.value);
      url = data["@odata.nextLink"] ?? null;
    }
  } catch {
    return { events, status: "unreadable" };
  }
  return { events, status: "ok" };
}

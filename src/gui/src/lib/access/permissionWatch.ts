/**
 * Permission Watch — the pure rules. No I/O.
 *
 * A watch is a scheduled Permission Check: the backend re-reads the holders of
 * the watched rights on every run and tells the responsible people about each
 * holder that was not there the run before. Detection is a snapshot diff over
 * the Permission Check row keys; the audit log only adds who granted a right
 * and when (docs/adr/0001-permission-watch-detection.md).
 *
 * What lives here, so it is unit-testable:
 *
 * - `decideWatchRun` / `decideWatchFailure`: which mail a run sends and what
 *   the next run compares against. A row a gap of this run could have hidden
 *   stays in the snapshot — a path that failed to read must not come back as
 *   a "new grant" once it reads again.
 * - `matchGrantEvent`: which audit event most likely granted a new row;
 *   `inheritViaActors` lends a path row the actor of its path object's grant.
 * - `alertLine`: a new row in the words the mail uses; `watchHolderCards`
 *   groups those per holder with the Entra page that shows the grant, and
 *   `watchMailSubject` words the subject.
 */

import {
  HOLDER_KIND_LABEL,
  RIGHT_TYPE_LABEL,
  onBehalfOfLabel,
  pathExplanation,
  pathLabel,
  rowKeyPath,
  scopeLabel,
} from "@/lib/access/permissionCheck";
import {
  getEntraAppRegistrationUrl,
  getEntraGroupUrl,
  getEntraServicePrincipalPermissionsUrl,
  getEntraServicePrincipalUrl,
  getEntraUserRolesUrl,
  getEntraUserUrl,
} from "@/lib/urls";
import { highestTier, TIER_LABEL_SHORT, tierText } from "@/lib/tiers";
import type { PimReadStatus } from "@/types/access";
import type {
  PathObject,
  PermissionCheckRequest,
  PermissionCheckRow,
} from "@/types/permissionCheck";

// ── Selection ────────────────────────────────────────────────────────────

/** What one watch covers: the Permission Check requests saved with it. */
export type WatchSelection = PermissionCheckRequest[];

/**
 * Read the watched rights from the stored parameter (a JSON string). Entries
 * that do not have the shape of a Permission Check request are dropped, so a
 * hand-edited store cannot crash the run — it watches less and says so in the
 * count the page and the run history show.
 */
export function parseWatchSelection(raw: unknown): WatchSelection {
  let parsed: unknown;
  try {
    parsed = typeof raw === "string" ? JSON.parse(raw || "[]") : raw;
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];
  return parsed.filter((entry): entry is PermissionCheckRequest => {
    if (!entry || typeof entry !== "object") return false;
    const e = entry as Record<string, unknown>;
    if (e.category === "apiPermissions") {
      const resource = e.resource as Record<string, unknown> | undefined;
      return typeof resource?.id === "string" && Array.isArray(e.permissions) && e.permissions.length > 0;
    }
    if (e.category === "entraRoles") return Array.isArray(e.roles) && e.roles.length > 0;
    return false;
  });
}

/**
 * The selection as the watch's parameter stores it (a JSON string), with the
 * rights' fields only. A tier the picker attached, or an older watch stored,
 * is left out: it would go stale, and runs resolve tiers themselves (decision 78).
 */
export function serializeWatchSelection(selection: WatchSelection): string {
  return JSON.stringify(
    selection.map((entry) =>
      entry.category === "apiPermissions"
        ? {
            category: entry.category,
            resource: entry.resource,
            permissions: entry.permissions.map(({ name, appRoleIds, hasDelegated }) => ({ name, appRoleIds, hasDelegated })),
          }
        : { category: entry.category, roles: entry.roles.map(({ id, displayName, isBuiltIn }) => ({ id, displayName, isBuiltIn })) },
    ),
  );
}

/** How many rights a selection watches — for the list page and the run history. */
export function countWatchedRights(selection: WatchSelection): number {
  return selection.reduce(
    (n, entry) => n + (entry.category === "apiPermissions" ? entry.permissions.length : entry.roles.length),
    0,
  );
}

/**
 * The selection without one right of one entry. An entry left with no right
 * is dropped rather than stored empty — it would watch nothing, and
 * parseWatchSelection discards it anyway.
 */
export function removeWatchedRight(selection: WatchSelection, entryIndex: number, rightIndex: number): WatchSelection {
  return selection.flatMap((entry, i) => {
    if (i !== entryIndex) return [entry];
    const next: PermissionCheckRequest =
      entry.category === "apiPermissions"
        ? { ...entry, permissions: entry.permissions.filter((_, j) => j !== rightIndex) }
        : { ...entry, roles: entry.roles.filter((_, j) => j !== rightIndex) };
    return countWatchedRights([next]) > 0 ? [next] : [];
  });
}

/**
 * The watched rights as the rows name them: `api:<permission>` or
 * `role:<role name>`, sorted. The snapshot keeps them, so a run can tell a
 * right added to the watch — whose existing holders are not new grants —
 * from a right it already watched.
 *
 * shortcut: a permission name, not API + name, because a row carries only
 * the name. Sites.* exists on Microsoft Graph AND SharePoint Online; a watch
 * that adds the second API's Sites.* after the first treats its holders as
 * already watched (and alerts on them). Carry the resource id on the row if
 * that combination shows up in practice.
 */
export function watchRightIds(selection: WatchSelection): string[] {
  const ids = new Set<string>();
  for (const entry of selection) {
    if (entry.category === "apiPermissions") for (const p of entry.permissions) ids.add(`api:${p.name}`);
    else for (const r of entry.roles) ids.add(`role:${r.displayName}`);
  }
  return [...ids].sort();
}

/** The watched right a row is about, in `watchRightIds`' terms. */
export function rightIdOf(row: PermissionCheckRow): string {
  return `${row.rightType === "role" ? "role" : "api"}:${row.right}`;
}

// ── Run decisions ────────────────────────────────────────────────────────

/** What a watch remembers between runs, one per execution mode. */
export interface WatchState {
  /** `watchRightIds` of the rights the snapshot was taken for. */
  rights: string[];
  /** Who the watch reached (sorted, lowercase) — a new audience gets the inventory. */
  audience: string;
  /** Permission Check row keys of every holding seen. */
  keys: string[];
  /**
   * What could not be read at that run: the ids of objects whose members,
   * owners or PIM for Groups were unreadable, plus "pim" when PIM was.
   */
  gaps: string[];
  /** When the snapshot was taken (ISO) — the next run reads the audit log from here. */
  takenAt: string;
  /** Set while runs fail: since when (ISO). Its first failure was mailed. */
  failingSince: string | null;
}

/** One successful read of every watched right. */
export interface WatchRead {
  rows: PermissionCheckRow[];
  unreadable: PathObject[];
  /** Worst PIM status across the role entries, null when the watch has none. */
  pimStatus: PimReadStatus | null;
}

/** Which mail a run sends, or null for none. */
export type WatchMail = "inventory" | "alert" | "failing" | "recovered" | null;

/** A holding the previous run did not have. */
export interface WatchAlert {
  row: PermissionCheckRow;
  /** Its path could not be read at the previous run, so the grant may be older. */
  mayBeOlder: boolean;
}

export interface WatchDecision {
  mail: WatchMail;
  /** New holdings, in the order of the read. */
  alerts: WatchAlert[];
  /** The previous run failed and this one read the tenant again. */
  recovered: boolean;
  nextState: WatchState;
}

/**
 * Decide what a successful read means.
 *
 * - First run (no snapshot): an inventory mail, no alerts.
 * - Otherwise every row key the snapshot lacks is a new grant — except the
 *   holders of a right just added to the watch, which were not granted,
 *   only newly watched. A changed configuration never resets the comparison:
 *   a reset would absorb every grant made since the previous run. When a
 *   changed configuration finds no new grant, the inventory confirms it.
 * - A previous row missing from an incomplete read is kept only if a gap of
 *   THIS read could have hidden it — its path object is unreadable, or it is
 *   eligible while PIM is. Every other missing row is believed removed, so a
 *   permanent gap elsewhere cannot freeze the snapshot.
 */
export function decideWatchRun(
  previous: WatchState | null,
  read: WatchRead,
  context: { rights: string[]; audience: string; now: string },
): WatchDecision {
  const gaps = [...read.unreadable.map((o) => o.id), ...(read.pimStatus === "unreadable" ? ["pim"] : [])];
  const keys = [...new Set(read.rows.map((r) => r.key))];
  const recovered = !!previous?.failingSince;

  // Rows arrive unique by key (buildRows and the watch's merge dedupe them).
  const alerts: WatchAlert[] = [];
  let configChanged = false;
  let carried: string[] = [];
  if (previous) {
    const known = new Set(previous.keys);
    const newlyWatched = new Set(context.rights.filter((r) => !previous.rights.includes(r)));
    for (const row of read.rows) {
      if (known.has(row.key) || newlyWatched.has(rightIdOf(row))) continue;
      alerts.push({ row, mayBeOlder: pathWasUnreadable(row, previous.gaps) });
    }
    configChanged = previous.rights.join("\n") !== context.rights.join("\n") || previous.audience !== context.audience;
    const seen = new Set(keys);
    carried = gaps.length === 0 ? [] : previous.keys.filter((key) => !seen.has(key) && couldBeHidden(key, gaps));
  }

  const mail: WatchMail =
    alerts.length > 0 ? "alert" : !previous || configChanged ? "inventory" : recovered ? "recovered" : null;

  return {
    mail,
    alerts,
    recovered,
    nextState: {
      rights: context.rights,
      audience: context.audience,
      keys: [...keys, ...carried],
      gaps,
      takenAt: context.now,
      failingSince: null,
    },
  };
}

/**
 * Decide what a failed run means: one mail when failing starts, none while it
 * goes on. The snapshot stays as it was, so the first run that reads again
 * reports every grant made in the meantime.
 */
export function decideWatchFailure(
  previous: WatchState | null,
  now: string,
): { mail: "failing" | null; nextState: WatchState } {
  if (previous?.failingSince) return { mail: null, nextState: previous };
  return {
    mail: "failing",
    nextState: {
      ...(previous ?? { rights: [], audience: "", keys: [], gaps: [], takenAt: now }),
      failingSince: now,
    },
  };
}

/** Whether a previous row missing from this read may only be hidden by one of its gaps. */
export function couldBeHidden(key: string, gaps: readonly string[]): boolean {
  const path = rowKeyPath(key);
  if (!path.parsed) return true;
  if (path.viaId && gaps.includes(path.viaId)) return true;
  return path.eligible && gaps.includes("pim");
}

/** Whether a row runs through something the previous run could not read. */
export function pathWasUnreadable(row: PermissionCheckRow, gaps: readonly string[]): boolean {
  if (row.via && gaps.includes(row.via.id)) return true;
  return gaps.includes("pim") && (row.eligible || row.viaEligible);
}

/** Distinct principals among the rows — the inventory mail's count. */
export function countHolders(rows: readonly PermissionCheckRow[]): number {
  return new Set(rows.map((r) => r.holder.id)).size;
}

// ── Audit log ────────────────────────────────────────────────────────────

/** The fields of a directoryAudit the matching reads. */
export interface RawDirectoryAudit {
  activityDisplayName?: string | null;
  activityDateTime?: string | null;
  result?: string | null;
  initiatedBy?: {
    user?: { displayName?: string | null; userPrincipalName?: string | null } | null;
    app?: { displayName?: string | null; appId?: string | null } | null;
  } | null;
  targetResources?:
    | {
        id?: string | null;
        displayName?: string | null;
        modifiedProperties?: { displayName?: string | null; newValue?: string | null }[] | null;
      }[]
    | null;
}

/** Who granted a right, as the audit log names them. */
export interface GrantActor {
  actor: string;
  /** ISO timestamp of the event. */
  at: string;
  /** The event names the right — `inheritViaActors` lends only such a match. */
  namesRight: boolean;
  /** The event names the row's path object, e.g. "Add owner to …". */
  namesVia: boolean;
}

const GUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;

/**
 * Whether an audit text names the right as a whole name: a quoted value, a list entry, or one
 * word of a scope list. Never a substring: "Mail.Read" is not in "Mail.ReadWrite", and
 * "Application Administrator" is not in "Cloud Application Administrator".
 */
function namesWhole(text: string, right: string): boolean {
  return text
    .toLowerCase()
    .split(/["[\],]/)
    .some((part) => part.trim() === right || part.trim().split(/\s+/).includes(right));
}

/**
 * The audit event that most likely granted a row, or null.
 *
 * shortcut: a heuristic over display strings, because Microsoft gives no
 * stable contract for activity names or for where an event puts the object
 * it changed (target, or only a GUID inside a modified property). It can
 * name the wrong event when one principal got several rights in one window;
 * the mail then shows a plausible actor, never an invented one. Replace it
 * when Graph offers a documented link from an assignment to its audit event.
 *
 * Candidates: successful "Add …" or "Consent to application" events that
 * mention the holder and also the path object or the right. An event naming
 * only the holder is no evidence: a new user's dynamic-group add would then
 * be named as the granter of a T0 role (wave 3, 2026-12-04). Among the
 * candidates, events naming the path object win, then events naming the
 * right, then the newest.
 */
export function matchGrantEvent(
  row: Pick<PermissionCheckRow, "holder" | "via" | "right">,
  events: readonly RawDirectoryAudit[],
): GrantActor | null {
  const holderId = row.holder.id.toLowerCase();
  const viaId = row.via?.id.toLowerCase();
  const right = row.right.toLowerCase();

  let best: { event: RawDirectoryAudit; score: number; at: string; namesRight: boolean; namesVia: boolean } | null = null;
  for (const event of events) {
    const activity = event.activityDisplayName ?? "";
    if (event.result && event.result.toLowerCase() !== "success") continue;
    if (!activity.startsWith("Add") && activity !== "Consent to application") continue;

    const ids = new Set<string>();
    const texts: string[] = [];
    for (const target of event.targetResources ?? []) {
      if (target.id) ids.add(target.id.toLowerCase());
      if (target.displayName) texts.push(target.displayName);
      for (const property of target.modifiedProperties ?? []) {
        const value = property.newValue ?? "";
        texts.push(value);
        for (const guid of value.match(GUID) ?? []) ids.add(guid.toLowerCase());
      }
    }
    if (!ids.has(holderId)) continue;

    const namesVia = !!viaId && ids.has(viaId);
    const namesRight = texts.some((t) => namesWhole(t, right));
    const score = (namesVia ? 2 : 0) + (namesRight ? 1 : 0);
    if (score === 0) continue;
    const at = event.activityDateTime ?? "";
    if (!best || score > best.score || (score === best.score && at > best.at)) best = { event, score, at, namesRight, namesVia };
  }
  if (!best) return null;

  const by = best.event.initiatedBy;
  const actor =
    by?.user?.userPrincipalName || by?.user?.displayName || by?.app?.displayName || "an unnamed principal";
  return { actor, at: best.at, namesRight: best.namesRight, namesVia: best.namesVia };
}

// ── Mail wording ─────────────────────────────────────────────────────────

/** A new grant in the words of the mail — plain text; the backend escapes it. */
export interface WatchAlertLine {
  holder: string;
  holderType: string;
  /** UPN or client id, "" when none. */
  holderDetail: string;
  right: string;
  rightType: string;
  /** "T0" to "T2" or "Unclassified" — the mail styles only the T0–T2 labels. */
  tier: string;
  path: string;
  /** Why the path reaches the right, "" for a plain direct assignment. */
  pathNote: string;
  assignment: "Eligible" | "Active";
  /** Role scope, or who a delegated grant acts for; "" when neither applies. */
  scope: string;
  /** Who granted it, null when the audit log did not say. */
  actor: GrantActor | null;
  /** The path object whose grant `actor` comes from (`inheritViaActors`), "" when the actor is the row's own. */
  actorThrough: string;
  mayBeOlder: boolean;
  /** The row behind the wording: the mail groups by holder and links into Entra. */
  row: PermissionCheckRow;
  /** Entra page of the object the path runs through, "" when there is none to link. */
  viaUrl: string;
  /** The T0 Rights Watch's line on a custom role: why it is T0 (ADR 0025). Absent otherwise. */
  whyT0?: string;
}

/** Turn an alert into the line the mail renders, with its audit match. */
export function alertLine(alert: WatchAlert, actor: GrantActor | null): WatchAlertLine {
  const { row } = alert;
  const behalf = onBehalfOfLabel(row.onBehalfOf);
  return {
    holder: row.holder.displayName,
    holderType: HOLDER_KIND_LABEL[row.holder.kind],
    holderDetail: row.holder.subtitle ?? "",
    right: row.right,
    rightType: RIGHT_TYPE_LABEL[row.rightType],
    tier: tierText(row.tier),
    path: pathLabel(row),
    pathNote: pathExplanation(row) ?? "",
    assignment: row.eligible || row.viaEligible ? "Eligible" : "Active",
    scope: scopeLabel(row.scope) || (behalf ? `For ${behalf}` : ""),
    actor,
    actorThrough: "",
    mayBeOlder: alert.mayBeOlder,
    row,
    viaUrl: viaEntraUrl(row.via),
  };
}

/**
 * A member or owner line takes the actor of the grant to its path object,
 * when that grant is new in the same run: adding a group to a role names the
 * group, never its members. Only a strong source lends — its event names the
 * right and it is no maybe-older line — and the line's own match wins only
 * when it names the path object. Matched by id, never by name; an
 * application path by its client id, which a service principal holder
 * carries as its subtitle. Same right, scope and eligibility, because the
 * path row is built from exactly that holding. No chains: sources hold the
 * right themselves.
 */
export function inheritViaActors(lines: readonly WatchAlertLine[]): WatchAlertLine[] {
  const key = (object: string, row: PermissionCheckRow, eligible: boolean) =>
    [object, row.right, row.rightType, row.scope?.id, eligible].join("|");
  // Sources indexed once; the first in read order wins.
  const sources = new Map<string, WatchAlertLine>();
  for (const line of lines) {
    const { row } = line;
    if (row.via || line.mayBeOlder || !line.actor?.namesRight) continue;
    const objects = [row.holder.id];
    if (row.holder.kind === "servicePrincipal" && row.holder.subtitle) objects.push(`app:${row.holder.subtitle}`);
    for (const object of objects) {
      const k = key(object, row, row.eligible);
      if (!sources.has(k)) sources.set(k, line);
    }
  }
  return lines.map((line) => {
    const { row } = line;
    const via = row.via;
    if (!via || line.actor?.namesVia) return line;
    const grant = sources.get(key(via.kind === "application" ? `app:${via.id}` : via.id, row, row.viaEligible));
    return grant ? { ...line, actor: grant.actor, actorThrough: via.displayName } : line;
  });
}

/**
 * A path names an application by its client id, and the ownership shows on
 * its registration. A service principal's page needs the client id, which
 * the path does not carry — no link.
 */
function viaEntraUrl(via: PathObject | undefined): string {
  if (via?.kind === "group") return getEntraGroupUrl(via.id);
  if (via?.kind === "application") return getEntraAppRegistrationUrl(via.id);
  return "";
}

/** One holder in the mail: who it is, where Entra shows the grant, and its new grants. */
export interface WatchHolderCard {
  holder: string;
  holderType: string;
  holderDetail: string;
  /** The holder's Entra page that shows the grant, "" when none can be named. */
  entraUrl: string;
  grants: WatchAlertLine[];
}

/**
 * The new grants per holder, in the order the read first met each holder.
 * Grouped by object id — two holders can share a display name.
 */
export function watchHolderCards(lines: readonly WatchAlertLine[]): WatchHolderCard[] {
  const byHolder = new Map<string, WatchAlertLine[]>();
  for (const line of lines) {
    const grants = byHolder.get(line.row.holder.id);
    if (grants) grants.push(line);
    else byHolder.set(line.row.holder.id, [line]);
  }
  return [...byHolder.values()].map((grants) => ({
    holder: grants[0].holder,
    holderType: grants[0].holderType,
    holderDetail: grants[0].holderDetail,
    entraUrl: holderEntraUrl(grants),
    grants,
  }));
}

/**
 * The page that shows the grant, not the app registration: that is not the
 * holder. A service principal's pages need its client id (its holderDetail).
 */
function holderEntraUrl(grants: readonly WatchAlertLine[]): string {
  const { row, holderDetail: appId } = grants[0];
  const { id, kind } = row.holder;
  if (kind === "user") {
    const directRole = grants.some((g) => g.row.rightType === "role" && g.row.relation === "direct");
    return directRole ? getEntraUserRolesUrl(id) : getEntraUserUrl(id);
  }
  if (kind === "group") return getEntraGroupUrl(id);
  if ((kind === "servicePrincipal" || kind === "managedIdentity") && appId) {
    const apiPermission = grants.some((g) => g.row.rightType !== "role");
    return apiPermission ? getEntraServicePrincipalPermissionsUrl(id, appId) : getEntraServicePrincipalUrl(id, appId);
  }
  return "";
}

/**
 * The plain-text subject of a run's mail, "" when the run sends none. An
 * alert names the right and the highest tier among the new grants, never a
 * holder: subjects show on lock screens and in push previews.
 */
export function watchMailSubject(run: { mail: WatchMail; alerts: readonly WatchAlertLine[] }, watchName: string): string {
  if (run.mail === null) return "";
  if (run.mail === "inventory") return `[Permission Watch] Watch active – ${watchName}`;
  if (run.mail === "failing") return `[Permission Watch] Watch not working – ${watchName}`;
  if (run.mail === "recovered") return `[Permission Watch] Watch working again – ${watchName}`;

  const tier = highestTier(run.alerts.map((a) => a.row.tier));
  const prefix = tier ? `[${TIER_LABEL_SHORT[tier]}] ` : "";
  const holders = new Set(run.alerts.map((a) => a.row.holder.id)).size;
  if (holders > 1) return `${prefix}${holders} new holders of watched permissions – ${watchName}`;
  const rights = new Set(run.alerts.map((a) => a.right));
  const what = rights.size === 1 ? [...rights][0] : `${rights.size} watched permissions`;
  return `${prefix}New holder of ${what} – ${watchName}`;
}

/**
 * T0 Rights Watch — the pure rules. No I/O (spec .scratch/t0-rights-watch).
 *
 * The ready-made core job watches every T0 right of IDemFlow's tier data
 * with Permission Watch's own run (`runWatch`), so its mail and alerts are
 * Permission Watch's. What lives here:
 *
 * - `t0WatchSelection`: the watched rights, built from the tier data on every
 *   run, so a tier-data update needs no change to the job (decisions 1-3).
 * - `buildT0WatchResult`: the job's own result record, which the start page
 *   reads. "New" is judged against the record's own holder list, never the
 *   mail-gated, per-mode snapshot of the watch (decision 10a).
 * - `watchCustomRoles`: the custom roles judged T0 in the tenant (ADR 0025,
 *   spec custom-role-consent-tier), which both snapshots keep, because a
 *   custom role that turns T0 is a change in the tenant: its holders are
 *   reported, unlike those of a right a tier-data update added.
 */

import { HOLDER_KIND_LABEL, pathLabel } from "@/lib/access/permissionCheck";
import { couldBeHidden, pathWasUnreadable, rightIdOf, type WatchSelection, type WatchState } from "@/lib/access/permissionWatch";
import type { WatchRunResult } from "@/lib/access/resolvers/permissionWatch";
import type { CustomRoleVerdict } from "@/lib/tiering/customRoleTier";
import { APPLICATION_PERMISSIONS, ENTRA_ROLES, MICROSOFT_GRAPH_APP_ID } from "@/lib/tiering/roleTiering";
import type { Read } from "@/lib/tiering/t0Protection";
import type { T0HolderEntry, T0WatchResult } from "@/types/automation";
import type { ResourceApi, RoleRight } from "@/types/permissionCheck";

/** How long a new holder stays in the record after it was found (decision 10). */
const ENTRY_DAYS = 7;

/** The label of an unreadable PIM read in the record (a missing licence is no gap). */
const PIM_UNREADABLE = "PIM";

/**
 * Every T0 right the watch covers: each T0 Entra role by its template id,
 * and each T0 Microsoft Graph application permission by its app role id on
 * `graph`, Microsoft Graph's service principal in this tenant. Application
 * permissions only: `hasDelegated` false, so no delegated grant is read
 * (decision 2). Plus the custom roles judged T0 in this tenant, which carry
 * their tier themselves: the tier data does not know them.
 */
export function t0WatchSelection(graph: ResourceApi, customRoles: readonly WatchedCustomRole[] = []): WatchSelection {
  const roles: RoleRight[] = [
    ...ENTRA_ROLES.filter((r) => r.tier === "t0").map((r) => ({ id: r.id, displayName: r.name, isBuiltIn: true })),
    ...customRoles.map((r) => ({ id: r.id, displayName: r.displayName, isBuiltIn: false, judgedTier: "t0" as const })),
  ];
  const permissions = APPLICATION_PERMISSIONS.filter(
    (p) => p.tier === "t0" && p.resourceAppId.toLowerCase() === MICROSOFT_GRAPH_APP_ID,
  ).map((p) => ({ name: p.name, appRoleIds: [p.id], hasDelegated: false }));
  return [
    { category: "entraRoles" as const, roles },
    { category: "apiPermissions" as const, resource: graph, permissions },
  ].filter((entry) => (entry.category === "entraRoles" ? entry.roles.length : entry.permissions.length) > 0);
}

/**
 * What a successful run keeps on the server for the next one to compare
 * against, never handed out: its holder keys, the rights it watched (in
 * `watchRightIds` terms) and the gaps of its read. The record judges "new"
 * from these alone, never from the watch's mail-gated, per-mode snapshot.
 */
export interface T0WatchHolders {
  holders: string[];
  rights: string[];
  gaps: string[];
  /** The custom roles that run held as T0; absent before the first run that judged them. */
  customRoles?: WatchedCustomRole[];
}

// ── Custom roles judged T0 in the tenant (ADR 0025) ─────────────────────

/** A T0 custom role as the watch's snapshots keep it. */
export interface WatchedCustomRole {
  id: string;
  displayName: string;
}

/** The watch's per-mode snapshot: Permission Watch's, plus the custom roles it held as T0. */
export type T0WatchState = WatchState & { customRoles?: WatchedCustomRole[] };

/** What the custom-role verdicts mean for one run. */
export interface CustomRoleWatch {
  /** The custom roles to watch as T0 rights, each with the mail's "Why T0" line. */
  roles: (WatchedCustomRole & { whyT0: string })[];
  /** What the next run compares against; undefined while no run has judged the custom roles. */
  snapshot: WatchedCustomRole[] | undefined;
  /** What could not be read, in the words of the run's gaps. */
  unreadable: string[];
}

/**
 * The custom roles this run watches, from the verdicts and the previous
 * snapshot's T0 custom roles (undefined: none was taken yet). `held` is the
 * holder record's: a role either one holds is carried over below, since a
 * mail that reached nobody saves the holder record alone.
 *
 * - T0 now: watched. Not in the previous snapshot, it is "T0 since this
 *   check" — its policy or its actions changed, or it is new; the snapshot
 *   cannot tell which, so the line does not claim one.
 * - Unknown now (its policy could not be read): named as a gap, and watched
 *   on with its last verdict when the previous snapshot held it as T0.
 *   Dropping it would bring it back later as "newly watched", and the grants
 *   made meanwhile would never be reported.
 * - The list itself unread: the previous snapshot's roles are watched on and
 *   the snapshot stays as it was, so the first run that reads again compares
 *   with it.
 */
export function watchCustomRoles(
  verdicts: Read<CustomRoleVerdict[]>,
  previous: readonly WatchedCustomRole[] | undefined,
  held?: readonly WatchedCustomRole[],
): CustomRoleWatch {
  const carried = previous || held ? [...new Map([...(previous ?? []), ...(held ?? [])].map((r) => [r.id.toLowerCase(), r])).values()] : undefined;
  if (!verdicts.ok) {
    return {
      roles: (carried ?? []).map((r) => ({
        ...r,
        whyT0: `Custom role, T0 at the last check. The custom roles could not be read now: ${verdicts.reason}`,
      })),
      snapshot: carried,
      unreadable: ["the custom roles of the tenant"],
    };
  }
  const before = new Set(previous?.map((r) => r.id));
  const wasT0 = new Set(carried?.map((r) => r.id.toLowerCase()));
  const roles: CustomRoleWatch["roles"] = [];
  const unreadable: string[] = [];
  for (const v of verdicts.value) {
    const role = { id: v.roleId, displayName: v.displayName };
    if (v.tier === "t0") {
      roles.push({ ...role, whyT0: `Custom role${previous && !before.has(v.roleId) ? ", T0 since this check" : ""}. ${v.reason}` });
    } else if (v.tier === undefined) {
      unreadable.push(`the consent policy of the custom role ${v.displayName}`);
      if (wasT0.has(v.roleId.toLowerCase())) roles.push({ ...role, whyT0: `Custom role, T0 at the last check. ${v.reason}` });
    }
  }
  return { roles, snapshot: roles.map(({ id, displayName }) => ({ id, displayName })), unreadable };
}

/**
 * A previous snapshot's rights as this run compares against them: with the
 * custom roles watched now added, so none of them counts as "newly watched"
 * and its holders the snapshot does not know are reported. Unchanged while
 * the snapshot holds no custom roles yet: that first run only records them.
 * Sorted like `watchRightIds`, so an unchanged watch stays an unchanged
 * configuration.
 */
export function withCustomRoleRights(
  rights: readonly string[],
  previous: readonly WatchedCustomRole[] | undefined,
  roles: readonly WatchedCustomRole[],
): string[] {
  if (!previous) return [...rights];
  return [...new Set([...rights, ...roles.map((r) => `role:${r.displayName}`)])].sort();
}

/** What the previous successful run of the same job left behind. */
export interface T0WatchPrevious {
  /** Its holder list; null before the first successful run. */
  state: T0WatchHolders | null;
  /** Its record; null before the first successful run. */
  result: T0WatchResult | null;
}

/**
 * The record of one successful run, plus the holder list the next run
 * compares against.
 *
 * - A holder (right + holder + path, the row key) not in the previous list is
 *   new, found now; the first run records none (decision 4).
 * - Holders of a right the previous run did not watch (`rights`, in
 *   `watchRightIds` terms) are not new (decision 3).
 * - A new holder whose path the previous run could not read may be older
 *   than this run: it is recorded, marked `mayBeOlder`, as the mail marks it.
 * - Who granted it comes from this run's alerts, when one names the same row.
 * - Previous entries stay 7 days after they were found; a holder found again
 *   keeps one entry with its newest time. Newest first.
 * - A previous holder this read may only have missed because of one of its
 *   gaps stays in the list: unknown is never "gone", and its return must not
 *   count as new.
 * - Unreadable: the objects the read could not read, plus PIM when it could
 *   not be read; PIM missing for lack of a licence is no gap.
 */
export function buildT0WatchResult(
  run: Pick<WatchRunResult, "rows" | "alerts" | "unreadable" | "pimStatus" | "nextState">,
  previous: T0WatchPrevious,
  rights: readonly string[],
  now: string,
): { result: T0WatchResult; holders: T0WatchHolders } {
  const keys = [...new Set(run.rows.map((r) => r.key))];
  const seen = new Set(keys);
  const gaps = run.nextState.gaps;
  const prior = previous.state;
  const carried = (prior?.holders ?? []).filter((key) => !seen.has(key) && couldBeHidden(key, gaps));

  const found: T0HolderEntry[] = [];
  if (prior) {
    const known = new Set(prior.holders);
    const added = new Set(rights.filter((r) => !prior.rights.includes(r)));
    const actors = new Map(run.alerts.map((a) => [a.row.key, a.actor?.actor ?? null]));
    for (const row of run.rows) {
      if (known.has(row.key) || added.has(rightIdOf(row))) continue;
      found.push({
        key: row.key,
        holder: row.holder.displayName,
        holderType: HOLDER_KIND_LABEL[row.holder.kind],
        right: row.right,
        path: pathLabel(row),
        grantedBy: actors.get(row.key) ?? null,
        foundAt: now,
        ...(pathWasUnreadable(row, prior.gaps) ? { mayBeOlder: true as const } : {}),
      });
    }
  }

  const cutoff = Date.parse(now) - ENTRY_DAYS * 24 * 60 * 60 * 1000;
  const renewed = new Set(found.map((e) => e.key));
  const kept = (previous.result?.entries ?? []).filter((e) => !renewed.has(e.key) && Date.parse(e.foundAt) > cutoff);

  return {
    result: {
      checkedAt: now,
      entries: [...found, ...kept].sort((a, b) => b.foundAt.localeCompare(a.foundAt)),
      unreadable: [...run.unreadable, ...(run.pimStatus === "unreadable" ? [PIM_UNREADABLE] : [])],
    },
    holders: { holders: [...keys, ...carried], rights: [...rights], gaps: [...gaps] },
  };
}

/**
 * User-vs-user comparison for the Access Analyzer.
 *
 * Pure set math over two single-user analyses — no Graph call of its own. Each
 * function merges person A's and person B's rows by identity into one diff list,
 * tagging each row with which side(s) hold it. Kept pure so every rule is
 * testable without Graph.
 *
 * Role planes merge on the SAME `grantKey` the dedupe engine uses
 * (role + scope + path, see dedupe.ts), so the comparison agrees with what the
 * single-user view already collapses. Group memberships merge on the group id.
 */

import { grantKey } from "@/lib/access/dedupe";
import type {
  AccessAssignment,
  AppPermissionGrant,
  GroupMembership,
} from "@/types/access";

/**
 * How a merged row relates the two people:
 * - `only-a` / `only-b`: one person holds the grant, the other does not.
 * - `both`: both hold it identically.
 * - `changed`: both hold the same grant (role + scope + path) but in different
 *   states — e.g. A has it permanently while B must activate it via PIM. Access
 *   parity, activation parity not: worth surfacing as a difference.
 */
export type DiffStatus = "only-a" | "only-b" | "both" | "changed";

/**
 * One merged role-plane row. The two sides' assignments are kept whole (`a`/`b`,
 * null where that person lacks the grant) rather than flattened into copied
 * fields: the shared display columns (role, via, scope, tier) read off whichever
 * side is present — identical by construction, since `grantKey` fixes them — and
 * each per-person column reads its own side's state.
 */
export interface AccessComparisonRow {
  /** Stable React key — the `grantKey`, unique within the merged set. */
  key: string;
  a: AccessAssignment | null;
  b: AccessAssignment | null;
  status: DiffStatus;
}

/**
 * One merged API-permission row.
 *
 * Merged on (type, resource, permission) — the delegated `consentType` is
 * deliberately NOT part of the identity, so "tenant-wide on A, per-user on B"
 * reads as `changed` rather than as two unrelated rows. That difference in
 * breadth is exactly what a reviewer comparing two applications is looking for.
 */
export interface PermissionComparisonRow {
  key: string;
  a: AppPermissionGrant | null;
  b: AppPermissionGrant | null;
  status: DiffStatus;
}

/** One merged membership row (memberships carry no state, so no `changed`). */
export interface MembershipComparisonRow {
  /** Stable React key — the group's directory id. */
  key: string;
  /** The group itself — identical whichever side it came from. */
  group: GroupMembership;
  inA: boolean;
  inB: boolean;
  status: "only-a" | "only-b" | "both";
}

/** A difference is anything but a clean "both" — the interesting rows. */
function isDifference(status: DiffStatus): boolean {
  return status !== "both";
}

/** Differences first (so they sit at the top even in "show all"), then by name. */
function byDifferenceThenName(
  aStatus: DiffStatus,
  bStatus: DiffStatus,
  aName: string,
  bName: string,
): number {
  const rank = Number(isDifference(bStatus)) - Number(isDifference(aStatus));
  return rank !== 0 ? rank : aName.localeCompare(bName);
}

/**
 * Merge two people's assignments for one plane into a diff list. Both inputs are
 * expected already deduped (the resolver runs `suppressActivatedEligibles`), so
 * each `grantKey` maps to at most one assignment per side.
 */
export function compareAccessPlane(
  a: AccessAssignment[],
  b: AccessAssignment[],
): AccessComparisonRow[] {
  const byA = new Map(a.map((x) => [grantKey(x), x]));
  const byB = new Map(b.map((x) => [grantKey(x), x]));

  const rows: AccessComparisonRow[] = [];
  for (const key of new Set([...byA.keys(), ...byB.keys()])) {
    const ax = byA.get(key) ?? null;
    const bx = byB.get(key) ?? null;
    const status: DiffStatus =
      ax && !bx
        ? "only-a"
        : !ax && bx
          ? "only-b"
          : ax!.state === bx!.state
            ? "both"
            : "changed";
    rows.push({ key, a: ax, b: bx, status });
  }

  return rows.sort((r1, r2) =>
    byDifferenceThenName(
      r1.status,
      r2.status,
      (r1.a ?? r1.b)!.roleName,
      (r2.a ?? r2.b)!.roleName,
    ),
  );
}

/** Merge two people's direct group memberships into a diff list, by group id. */
export function compareMemberships(
  a: GroupMembership[],
  b: GroupMembership[],
): MembershipComparisonRow[] {
  const byA = new Map(a.map((g) => [g.id, g]));
  const byB = new Map(b.map((g) => [g.id, g]));

  const rows: MembershipComparisonRow[] = [];
  for (const id of new Set([...byA.keys(), ...byB.keys()])) {
    const ga = byA.get(id);
    const gb = byB.get(id);
    const inA = !!ga;
    const inB = !!gb;
    rows.push({
      key: id,
      group: (ga ?? gb)!,
      inA,
      inB,
      status: inA && inB ? "both" : inA ? "only-a" : "only-b",
    });
  }

  return rows.sort((r1, r2) =>
    byDifferenceThenName(
      r1.status,
      r2.status,
      r1.group.displayName,
      r2.group.displayName,
    ),
  );
}

/**
 * Merge two principals' API permissions into one diff list.
 *
 * Identity is (permissionType, resourceId, permission): the same permission on
 * the same resource is the same grant. `changed` marks a grant both hold with
 * different consent breadth — tenant-wide versus per-user — which is a real
 * difference in exposure even though both "have" the permission.
 */
export function comparePermissions(
  a: AppPermissionGrant[],
  b: AppPermissionGrant[],
): PermissionComparisonRow[] {
  const key = (p: AppPermissionGrant) =>
    `${p.permissionType}|${p.resourceId}|${p.permission}`;
  const byA = new Map(a.map((p) => [key(p), p]));
  const byB = new Map(b.map((p) => [key(p), p]));

  const rows: PermissionComparisonRow[] = [];
  for (const k of new Set([...byA.keys(), ...byB.keys()])) {
    const pa = byA.get(k) ?? null;
    const pb = byB.get(k) ?? null;
    const status: DiffStatus =
      pa && pb
        ? pa.consentType === pb.consentType
          ? "both"
          : "changed"
        : pa
          ? "only-a"
          : "only-b";
    rows.push({ key: k, a: pa, b: pb, status });
  }

  return rows.sort((r1, r2) =>
    byDifferenceThenName(
      r1.status,
      r2.status,
      (r1.a ?? r1.b)!.permission,
      (r2.a ?? r2.b)!.permission,
    ),
  );
}

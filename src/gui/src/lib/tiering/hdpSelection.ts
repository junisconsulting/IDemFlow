/**
 * Which objects the Hard Deletion Protection job protects (spec hard-deletion-protection-job).
 *
 * The job writes something that cannot be undone, so it takes exactly T0 Protection's rows
 * (decisions 6, 35) and protects only those its own run read as unprotected (decision 12, ADR 0031).
 * Everything else is skipped with its reason or counted as already protected; a source the run
 * could not read is one gap, since the objects it would have listed are unknown (decision 28).
 *
 * Pure: the reads and the rules are T0 Protection's own; the write lives in the backend engine.
 */

import type { ProtectionObjectKind, ProtectionRow, T0Protection } from "@/lib/tiering/t0Protection";

/** What the admin picked on the job: tiers (decision 3) and object types (decision 4). */
export interface HdpOptions {
  tiers: { t0: boolean; t1: boolean };
  kinds: Record<ProtectionObjectKind, boolean>;
}

/** Why an object is left alone: synced (10), Microsoft's own (9, 36), role-assignable (37), not read (12, 27). */
export type HdpSkipReason = "synced" | "microsoft" | "roleAssignable" | "unreadable";

/** One object the job names in its run. */
export interface HdpTarget {
  kind: ProtectionObjectKind;
  id: string;
  displayName: string;
  tier: "t0" | "t1";
}

export interface HdpSelection {
  toProtect: HdpTarget[];
  skipped: Array<HdpTarget & { reason: HdpSkipReason; detail?: string }>;
  /** Decision 11: one summary line, never a row per object. */
  alreadyProtected: Record<ProtectionObjectKind, number>;
  /** One per T0 Protection source note (decision 28). */
  gaps: Array<{ label: string; reason: string }>;
  /** No Entra ID P2: eligible roles not read (decision 22). */
  activeOnly: boolean;
}

/**
 * Sort T0 Protection's rows into what the job protects, skips and counts as protected. A row is
 * first filtered by the chosen tiers and object types; then, in this order, already protected,
 * not applicable (synced or Microsoft's own), unreadable protection state, role-assignable group,
 * an object, sync state or Microsoft ownership the run could not read, and only then "to protect".
 */
export function selectHdpTargets(p: T0Protection, o: HdpOptions): HdpSelection {
  const selection: HdpSelection = {
    toProtect: [],
    skipped: [],
    alreadyProtected: { user: 0, group: 0, application: 0, servicePrincipal: 0 },
    gaps: p.notes.map((n) => ({ label: n.label, reason: n.reason })),
    activeOnly: p.activeOnly,
  };
  for (const row of p.rows) {
    if (!o.tiers[row.tier] || !o.kinds[row.kind]) continue;
    const target: HdpTarget = { kind: row.kind, id: row.id, displayName: row.displayName ?? row.id, tier: row.tier };
    const skip = skipOf(row);
    if (skip === "protected") selection.alreadyProtected[row.kind] += 1;
    else if (skip) selection.skipped.push({ ...target, ...skip });
    else selection.toProtect.push(target);
  }
  return selection;
}

/** Why one row is not protected, "protected" when it already is, null when the job protects it. */
function skipOf(row: ProtectionRow): "protected" | { reason: HdpSkipReason; detail?: string } | null {
  const hd = row.hardDeletion;
  if (hd.state === "yes") return "protected";
  // Not applicable means Microsoft's own app on a service principal, synced from on-premises on a user or group.
  if (hd.state === "notApplicable") return { reason: row.kind === "servicePrincipal" ? "microsoft" : "synced" };
  if (hd.state === "unknown") return { reason: "unreadable", detail: hd.reason };
  if (row.kind === "group" && row.roleAssignment?.state === "yes") return { reason: "roleAssignable" };
  if (row.displayName === null) return { reason: "unreadable", detail: "The object could not be read." };
  if (row.readUnknown) return { reason: "unreadable", detail: row.readUnknown };
  return null;
}

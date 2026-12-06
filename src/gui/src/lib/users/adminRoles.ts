/**
 * The admin accounts by their roles (ADR 0027), taken from T0 Protection's
 * account rows: one definition, so the Users list, the start page and T0
 * Protection never disagree about who holds a T0 or T1 Entra role.
 */

import type { AdminRoles } from "@/types/cloudUser";
import type { T0Protection } from "@/lib/tiering/t0Protection";

/**
 * Every account T0 Protection lists, with its reasons (duplicates dropped:
 * an activated eligible role is listed both ways). Only the notes T0
 * Protection marks as account gaps count; Azure, naming and app notes never
 * change who is an admin account. `extraUsers` is left to the caller.
 */
export function adminRolesFrom(protection: T0Protection): AdminRoles {
  const unread = protection.notes.find((n) => n.accounts === "unread");
  if (unread) return { state: "failed", reason: `${unread.label}: ${unread.reason}` };
  const reasons = new Map<string, readonly string[]>();
  for (const row of protection.rows) if (row.kind === "user") reasons.set(row.id, [...new Set(row.listedBecause)]);
  return {
    state: "ok",
    reasons,
    gaps: protection.notes.filter((n) => n.accounts === "partial").map((n) => `${n.label}: ${n.reason}`),
    activeOnly: protection.activeOnly,
    extraUsers: [],
  };
}

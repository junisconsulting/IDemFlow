/**
 * Privilege classification for owned applications (Access Analyzer,
 * ownership plane).
 *
 * Owning an app registration is an escalation path, not a label: the owner can
 * add credentials and then authenticate as the service principal, inheriting
 * everything that principal may do. So the interesting question is not "does
 * this user own an app" but "what can the app do".
 *
 * Two sources feed the answer, both tiered by the tier data (ADR 0017):
 *   - directory roles held by the service principal, resolved by the caller;
 *   - Microsoft Graph application permissions held by the service principal.
 * Permissions of other APIs carry no tier: the data tiers Microsoft Graph only.
 */

import { highestTier } from "@/lib/tiers";
import type { Tier } from "@/lib/tiers";
import { applicationPermissionEntry, applicationPermissionTier } from "@/lib/tiering/roleTiering";

/** An application permission a service principal holds, with the API it belongs to. */
export interface HeldAppPermission {
  /** The resource application's appId (Microsoft Graph: 00000003-0000-0000-c000-000000000000); undefined when its API could not be read. */
  resourceAppId: string | undefined;
  /** The appRole id, when known. */
  id?: string;
  /** The permission's name, e.g. RoleManagement.ReadWrite.Directory. */
  name: string;
}

/** A directory role held by a service principal, already tier-classified. */
export interface ClassifiedRole {
  name: string;
  /** null = Unclassified. */
  tier: Tier | null;
}

export interface PrivilegeVerdict {
  /**
   * The most privileged tier found; null when nothing is classified; undefined when a
   * permission's API could not be read and no T0 is known.
   */
  tier: Tier | null | undefined;
  /**
   * What produced that tier — permission names and role names. Shown to the
   * admin, because a bare T0 badge with no stated cause is not actionable.
   */
  reasons: string[];
}

/**
 * Combine app permissions and directory roles into one verdict for a principal.
 * The tier is the maximum of both sources; the reasons list only the inputs
 * that actually reached that maximum, so it explains the badge rather than
 * dumping every permission.
 */
export function tierForPrivileges(
  permissions: readonly HeldAppPermission[],
  directoryRoles: readonly ClassifiedRole[],
): PrivilegeVerdict {
  const scored: { label: string; tier: Tier }[] = [];
  let unknown = false;

  for (const p of permissions) {
    const tier = applicationPermissionTier(p.resourceAppId, p);
    if (tier === undefined) unknown = true;
    // The tier data's name: the caller's fallback for an unnamed permission is the raw appRole id.
    else if (tier) scored.push({ label: applicationPermissionEntry(p.resourceAppId, p)!.name, tier });
  }
  for (const r of directoryRoles) {
    if (r.tier) scored.push({ label: r.name, tier: r.tier });
  }
  const top = highestTier(scored.map((s) => s.tier));
  // A permission of an unread API may be T0, so only a known T0 outranks it.
  if (unknown && top !== "t0") return { tier: undefined, reasons: [] };
  if (!top) return { tier: null, reasons: [] };

  // Dedupe: the same permission can be granted by more than one resource.
  const reasons = [
    ...new Set(scored.filter((s) => s.tier === top).map((s) => s.label)),
  ].sort();

  return { tier: top, reasons };
}

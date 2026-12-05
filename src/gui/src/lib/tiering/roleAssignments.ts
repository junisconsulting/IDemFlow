/**
 * The tier and the summary of the Role Assignments page (spec custom-role-consent-tier,
 * decision 30). Pure, so both are unit-tested.
 */
import { roleTierLookup, type CustomRoleVerdict } from "@/lib/tiering/customRoleTier";
import { entraRoleTier } from "@/lib/tiering/roleTiering";
import type { Read } from "@/lib/tiering/t0Protection";
import type {
  DirectoryRoleAssignment,
  EnrichedRoleAssignment,
  RoleAssignmentSummary,
} from "@/types/directoryRole";

/** Global Administrator role template ID */
const GLOBAL_ADMIN_ROLE_ID = "62e90394-69f5-4237-9190-012177145e10";

/**
 * The tier of an assignment's role: a built-in role's from the tier data at once, whatever state
 * the custom-role read is in; a custom role's from its verdict, Unknown (undefined) while the
 * verdicts load (`verdicts` undefined) or when they could not be read.
 */
export function assignmentTierLookup(
  verdicts: Read<CustomRoleVerdict[]> | undefined,
): (a: Pick<DirectoryRoleAssignment, "roleDefinitionId" | "isBuiltInRole">) => EnrichedRoleAssignment["tier"] {
  const customTier = verdicts ? roleTierLookup(verdicts) : undefined;
  return (a) => (a.isBuiltInRole ? entraRoleTier(a.roleDefinitionId) : customTier?.(a.roleDefinitionId));
}

/** The page's KPIs; a direct user assignment with an Unknown tier counts as unknown, never as none. */
export function summarizeRoleAssignments(assignments: EnrichedRoleAssignment[]): RoleAssignmentSummary {
  const directUser = assignments.filter((a) => a.assignmentMethod === "direct-user");
  return {
    totalAssignments: assignments.length,
    directUserAssignments: directUser.length,
    groupAssignments: assignments.filter((a) => a.assignmentMethod === "via-group").length,
    spAssignments: assignments.filter((a) => a.assignmentMethod === "service-principal").length,
    globalAdminCount: assignments.filter((a) => a.roleDefinitionId.toLowerCase() === GLOBAL_ADMIN_ROLE_ID).length,
    directUserT0T1Count: directUser.filter((a) => a.tier === "t0" || a.tier === "t1").length,
    directUserUnknownTierCount: directUser.filter((a) => a.tier === undefined).length,
  };
}

/** The direct-user KPI's subtitle: the all-clear only when no direct assignment has an Unknown tier. */
export function directUserTierSubtitle(s: RoleAssignmentSummary): string {
  const unknown = s.directUserUnknownTierCount > 0 ? ` plus ${s.directUserUnknownTierCount} with unknown tier` : "";
  if (s.directUserT0T1Count > 0) return `${s.directUserT0T1Count} on T0/T1 roles (anti-pattern)${unknown}`;
  return unknown ? `No known T0/T1 direct user assignments,${unknown}` : "No T0/T1 direct user assignments";
}

/**
 * The tier, the state and the summary of the Role Assignments page (spec custom-role-consent-tier,
 * decision 30; spec role-assignment-state). Pure, so all of it is unit-tested.
 */
import { formatDate } from "@/lib/dateUtils";
import { roleTierLookup, type CustomRoleVerdict } from "@/lib/tiering/customRoleTier";
import { entraRoleTier } from "@/lib/tiering/roleTiering";
import { grantKey, type ActiveInstance, type Read } from "@/lib/tiering/t0Protection";
import type {
  AssignmentState,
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

/** Why a state is Unknown: the schedule read failed, or no schedule matched (decision 18). */
export const SCHEDULES_UNREADABLE = "PIM schedules could not be read, so this may be permanent.";
export const NO_SCHEDULE = "No PIM schedule was found for an active role, so whether it is permanent is unknown.";

const PERMANENT: AssignmentState = { kind: "permanent" };

/**
 * The state of an active assignment, by T0 Protection's rule (decisions 4, 6, 7): its own (Direct)
 * schedule instance, matched on principal, role and scope. Without P2 there is no PIM, so every
 * active assignment is permanent; any other failed read leaves it Unknown.
 */
export function activeStateLookup(
  instances: Read<ActiveInstance[]>,
): (a: Pick<DirectoryRoleAssignment, "principalId" | "roleDefinitionId" | "directoryScopeId">) => AssignmentState {
  if (!instances.ok) {
    const state: AssignmentState = instances.unlicensed ? PERMANENT : { kind: "unknown", reason: SCHEDULES_UNREADABLE };
    return () => state;
  }
  const byKey = new Map<string, AssignmentState>();
  for (const i of instances.value) {
    const activated = i.assignmentType?.toLowerCase() === "activated";
    // A member's copy of a group's grant is listed as the group's row; an activation names its own principal.
    if (!activated && i.memberType && i.memberType !== "Direct") continue;
    const state: AssignmentState =
      activated
        ? { kind: "activated" }
        : i.endDateTime
          ? { kind: "until", endDateTime: i.endDateTime }
          : PERMANENT;
    // As in T0 Protection, a permanent instance wins over any other for the same grant.
    if (byKey.get(grantKey(i))?.kind !== "permanent") byKey.set(grantKey(i), state);
  }
  return (a) => byKey.get(grantKey(a)) ?? { kind: "unknown", reason: NO_SCHEDULE };
}

/** The "Assigned to" badge text (decision 1). */
export const ASSIGNED_TO_LABEL: Record<DirectoryRoleAssignment["principalType"], string> = {
  user: "User",
  group: "Group",
  servicePrincipal: "Service principal",
};

/** The "Assignment" badge text (decision 1), shared by the table and the CSV export. */
export function stateLabel(state: AssignmentState): string {
  switch (state.kind) {
    case "permanent":
      return "Permanent";
    case "until":
      return `Active until ${formatDate(state.endDateTime)}`;
    case "activated":
      return "Activated via PIM";
    case "eligible":
      return "Eligible";
    case "unknown":
      return "Unknown";
  }
}

/** Sort rank of the Assignment column, most standing first (decision 22). */
export const STATE_ORDER: Record<AssignmentState["kind"], number> = {
  permanent: 0,
  unknown: 1,
  until: 2,
  activated: 3,
  eligible: 4,
};

/** A user's T0/T1 role, not on a declared break-glass account: what the warning is about (decisions 2, 8). */
function isWatchedUserRow(a: EnrichedRoleAssignment): boolean {
  return a.principalType === "user" && a.isBreakGlass !== true;
}

/** The permanent T0/T1 role of a user that is not a declared break-glass account: red and warned (decision 2). */
export function isStandingT0T1(a: EnrichedRoleAssignment): boolean {
  return isWatchedUserRow(a) && (a.tier === "t0" || a.tier === "t1") && a.state.kind === "permanent";
}

/** The page's KPIs; an Unknown tier or state counts as unknown, never as none. */
export function summarizeRoleAssignments(assignments: EnrichedRoleAssignment[]): RoleAssignmentSummary {
  // Per account, not per row: an activated eligibility is two rows (decision 12). Permanent wins, then eligible.
  const globalAdmins = new Map<string, AssignmentState["kind"]>();
  for (const a of assignments) {
    if (a.roleDefinitionId.toLowerCase() !== GLOBAL_ADMIN_ROLE_ID) continue;
    const rank = (k: AssignmentState["kind"] | undefined) => (k === "permanent" ? 0 : k === "eligible" ? 1 : k ? 2 : 3);
    if (rank(a.state.kind) < rank(globalAdmins.get(a.principalId))) globalAdmins.set(a.principalId, a.state.kind);
  }
  const globalAdminKinds = [...globalAdmins.values()];
  const watched = assignments.filter(isWatchedUserRow);
  return {
    totalAssignments: assignments.length,
    groupAssignments: assignments.filter((a) => a.principalType === "group").length,
    spAssignments: assignments.filter((a) => a.principalType === "servicePrincipal").length,
    globalAdmin: {
      total: globalAdminKinds.length,
      permanent: globalAdminKinds.filter((k) => k === "permanent").length,
      eligible: globalAdminKinds.filter((k) => k === "eligible").length,
    },
    permanentT0T1UserCount: assignments.filter(isStandingT0T1).length,
    possiblyPermanentT0T1UserCount: watched.filter(
      (a) => (a.tier === "t0" || a.tier === "t1") && a.state.kind === "unknown",
    ).length,
    unknownTierUserCount: watched.filter(
      (a) => a.tier === undefined && (a.state.kind === "permanent" || a.state.kind === "unknown"),
    ).length,
  };
}

/** The "Permanent T0/T1 (users)" KPI's subtitle: the all-clear only when nothing is unknown. */
export function permanentT0T1Subtitle(s: RoleAssignmentSummary): string {
  const extras = [
    s.possiblyPermanentT0T1UserCount > 0 ? `${s.possiblyPermanentT0T1UserCount} possibly permanent` : "",
    s.unknownTierUserCount > 0 ? `${s.unknownTierUserCount} with unknown tier` : "",
  ].filter(Boolean);
  const plus = extras.length > 0 ? `plus ${extras.join(" and ")}` : "";
  if (s.permanentT0T1UserCount > 0) return plus ? `Should be PIM-eligible; ${plus}` : "Should be PIM-eligible";
  return plus ? `None known, ${plus}` : "None held permanently";
}

/** The Global Admins KPI's subtitle (decision 21). */
export function globalAdminSubtitle({ total, permanent, eligible }: RoleAssignmentSummary["globalAdmin"]): string {
  const other = total - permanent - eligible;
  return `${permanent} permanent, ${eligible} eligible${other > 0 ? `, ${other} other active` : ""}`;
}

/**
 * The warning above the table (decisions 6, 8, 13, 20, 24), or null when there is nothing to warn
 * about. `breakGlassUnknown`: the declared break-glass accounts are not known (unread or unreadable).
 */
export function standingT0T1Warning(
  s: RoleAssignmentSummary,
  { pimUnlicensed, breakGlassUnknown }: { pimUnlicensed: boolean; breakGlassUnknown: boolean },
): string | null {
  const known = s.permanentT0T1UserCount;
  const possibly = s.possiblyPermanentT0T1UserCount;
  if (known === 0 && possibly === 0) return null;
  const assignments = (n: number) => (n === 1 ? "assignment" : "assignments");
  const parts: string[] = [];
  if (known > 0) {
    const verb = known === 1 ? "is" : "are";
    parts.push(`${possibly > 0 ? "At least " : ""}${known} T0/T1 role ${assignments(known)} ${verb} held permanently by users.`);
  }
  if (possibly > 0) {
    const what = known > 0 ? "more" : `T0/T1 role ${assignments(possibly)} of users`;
    parts.push(`${possibly} ${what} may be permanent: whether they are could not be determined.`);
  }
  parts.push(
    pimUnlicensed
      ? "Making them PIM-eligible needs Entra ID P2, which this tenant does not have."
      : "Make them PIM-eligible so they are active only when needed.",
  );
  if (breakGlassUnknown) {
    parts.push("Break-glass accounts are counted too, because the declared ones are not known (CA governance, readable with IDemFlow Operator).");
  }
  return parts.join(" ");
}

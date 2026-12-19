/**
 * The tier, the state and the cell texts of the Role Assignments page (spec custom-role-consent-tier,
 * decision 30; spec role-assignment-state). Pure, so all of it is unit-tested.
 */
import { formatDate } from "@/lib/dateUtils";
import { roleTierLookup, type CustomRoleVerdict } from "@/lib/tiering/customRoleTier";
import { entraRoleTier } from "@/lib/tiering/roleTiering";
import { grantKey, type ActiveInstance, type Read } from "@/lib/tiering/t0Protection";
import type { AppKind, AssignmentState, DirectoryRoleAssignment, EnrichedRoleAssignment } from "@/types/directoryRole";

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

/**
 * The principal's kind from its `@odata.type`. Agent identities are service principals (spec
 * role-assignments-tasks, decision 28); an `agentUser` is a user. A principal that did not expand
 * counts as a user, as before, so it is counted rather than hidden.
 */
export function principalTypeOf(odataType: string | null | undefined): DirectoryRoleAssignment["principalType"] {
  const type = (odataType ?? "").toLowerCase();
  if (type.endsWith(".group")) return "group";
  if (type.endsWith(".serviceprincipal") || type.endsWith(".agentidentity") || type.endsWith(".agentidentityblueprintprincipal")) {
    return "servicePrincipal";
  }
  return "user";
}

/** What the "Assigned to" column shows and filters on: the principal kind, for apps their kind (decision 24). */
export type AssignedTo = "user" | "group" | AppKind | "app";

export function assignedTo(a: Pick<EnrichedRoleAssignment, "principalType" | "appKind">): AssignedTo {
  if (a.principalType !== "servicePrincipal") return a.principalType;
  return a.appKind ?? "app";
}

/** The "Assigned to" badge text, shared by the table, its filter and the CSV export. */
export const ASSIGNED_TO_LABEL: Record<AssignedTo, string> = {
  user: "User",
  group: "Group",
  microsoft: "App · Microsoft",
  thirdParty: "App · third party",
  myOrg: "App · this tenant",
  managedIdentity: "Managed identity",
  ownerUnknown: "App · owner unknown",
  app: "App",
};

/** The Scope cell's text: names, never a raw id (decisions 20, 25). */
export function scopeText(a: Pick<EnrichedRoleAssignment, "directoryScopeId" | "scopeName">): { label: string; id?: string } {
  const scope = a.directoryScopeId;
  if (scope === "/") return { label: "Tenant-wide" };
  const au = scope.match(/^\/administrativeUnits\/(.+)$/i);
  if (au) return { label: `Administrative unit: ${a.scopeName ?? "name not readable"}`, id: au[1] };
  return { label: a.scopeName ?? "One object, name not readable", id: scope.replace(/^\//, "") };
}

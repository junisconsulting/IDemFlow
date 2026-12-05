/**
 * The reads behind `customRoleTier.ts` (impure, read-only): the tenant's
 * custom roles, then once each app consent policy their actions name.
 * Node-safe: T0 Protection, Role Assignments and Role Classification share
 * it through `useCustomRoleVerdicts`, and the backend's T0 Rights Watch
 * calls it directly.
 */
import { DIRECTORY_ROLE_READ_SCOPES, CONSENT_POLICY_READ_SCOPES } from "@/config/authConfig";
import { GraphApiError, getErrorMessage } from "@/lib/errors";
import { fetchAllPages, type GraphFetchFn } from "@/lib/graphHelpers";
import {
  consentPolicyIds,
  judgeCustomRole,
  type ConsentPolicy,
  type CustomRoleDefinition,
  type CustomRoleVerdict,
  type PolicyRead,
} from "@/lib/tiering/customRoleTier";
import type { Read } from "@/lib/tiering/t0Protection";

const CUSTOM_ROLES_URL = "/roleManagement/directory/roleDefinitions?$filter=isBuiltIn eq false&$select=id,displayName,rolePermissions";

/**
 * One app consent policy. A plain GET returns its includes and excludes
 * (`$expand=includes,excludes` answers 400, DEV 2026-12-02). Never
 * interactive: nobody clicked for this read, so a missing consent makes the
 * role Unknown instead of redirecting the page.
 */
async function readPolicy(graphFetch: GraphFetchFn, id: string): Promise<PolicyRead> {
  try {
    const response = await graphFetch(`/policies/permissionGrantPolicies/${encodeURIComponent(id)}`, {
      scopes: CONSENT_POLICY_READ_SCOPES,
      interactive: false,
    });
    return { policy: (await response.json()) as ConsentPolicy };
  } catch (err) {
    if (err instanceof GraphApiError && err.status === 404) return { gone: true };
    // By name: importing MSAL's class would pull the browser library into the backend bundle.
    if (err instanceof Error && err.name === "InteractionRequiredAuthError") {
      return { unreadable: "IDemFlow has no consent for Policy.Read.PermissionGrant in this tenant." };
    }
    return { unreadable: getErrorMessage(err) };
  }
}

/**
 * The verdict on every custom role of the tenant. Never rejects: a failed
 * list read is the `Read`'s reason (so no refusal toast fires for it), and a
 * failed policy read makes the roles that name it Unknown.
 */
export async function readCustomRoleVerdicts(graphFetch: GraphFetchFn): Promise<Read<CustomRoleVerdict[]>> {
  let roles: CustomRoleDefinition[];
  try {
    roles = await fetchAllPages<CustomRoleDefinition>(graphFetch, CUSTOM_ROLES_URL, DIRECTORY_ROLE_READ_SCOPES);
  } catch (err) {
    return { ok: false, reason: getErrorMessage(err) };
  }
  const policyIds = [...new Set(roles.flatMap(consentPolicyIds))];
  const reads = new Map(await Promise.all(policyIds.map(async (id) => [id, await readPolicy(graphFetch, id)] as const)));
  return { ok: true, value: roles.map((role) => judgeCustomRole(role, reads)) };
}

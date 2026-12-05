/**
 * Microsoft Defender XDR Unified RBAC resolver for the Access Analyzer.
 *
 * IMPURE: takes a graphFetch (plain Graph scope, but a BETA endpoint) and
 * returns rows. The pure attribution rules live in
 * `lib/access/defenderAccess.ts`.
 *
 * A per-user reverse index like Fabric, but on Microsoft Graph: read every
 * Unified RBAC assignment and its role definitions, then keep the ones the
 * principal holds directly or through a group — reusing the transitive group
 * set the Entra plane already built, so no extra call. A tenant that has not
 * activated Unified RBAC simply returns nothing: an empty section, not an error.
 */

import { fetchAllPages } from "@/lib/graphHelpers";
import type { GraphFetchFn } from "@/lib/graphHelpers";
import { DEFENDER_READ_SCOPES } from "@/config/authConfig";
import { GraphApiError, getErrorMessage } from "@/lib/errors";
import { buildDefenderRows } from "@/lib/access/defenderAccess";
import type { RawDefenderAssignment } from "@/lib/access/defenderAccess";
import type { AccessAssignment } from "@/types/access";

/** Beta base URL — graphFetch forwards absolute URLs untouched. */
const GRAPH_BETA = "https://graph.microsoft.com/beta";

/** Resolve the Defender XDR Unified RBAC roles a principal holds. */
export async function resolveDefenderAccess(
  graphFetch: GraphFetchFn,
  principalId: string,
  groupNameById: Map<string, string>,
): Promise<AccessAssignment[]> {
  const [rawAssignments, rawRoleDefs] = await Promise.all([
    fetchAllPages<RawDefenderAssignment>(
      graphFetch,
      `${GRAPH_BETA}/roleManagement/defender/roleAssignments`,
      DEFENDER_READ_SCOPES,
    ),
    fetchAllPages<{ id: string; displayName?: string }>(
      graphFetch,
      `${GRAPH_BETA}/roleManagement/defender/roleDefinitions?$select=id,displayName`,
      DEFENDER_READ_SCOPES,
    ),
  ]);
  const roleNameById = new Map(
    rawRoleDefs.map((r) => [r.id, r.displayName ?? r.id]),
  );
  return buildDefenderRows(
    rawAssignments,
    roleNameById,
    groupNameById,
    principalId,
  );
}

/**
 * Map a Defender Unified RBAC read failure to an actionable, plain-language
 * note. Unlike an unactivated tenant (which returns an empty 200, not an error),
 * a 403 here means either the RoleManagement.Read.Defender consent is missing or
 * the signed-in account lacks a Security-tier directory role — Microsoft
 * documents no read-only-without-a-role path for the Defender portal.
 */
export function mapDefenderError(err: unknown): string {
  if (err instanceof GraphApiError) {
    if (err.status === 403)
      return (
        "Defender refused the read. Reading Unified RBAC assignments needs the " +
        "RoleManagement.Read.Defender consent on the app registration and, most " +
        "likely, a Security-tier directory role (Security Administrator or " +
        "Security Reader) on the signed-in account — there is no read-only " +
        "alternative for the Defender portal's permissions."
      );
    if (err.status === 401)
      return (
        "Defender refused the token. The usual cause is a missing one-time " +
        "consent for RoleManagement.Read.Defender on the app registration — " +
        "reload the page so a fresh token is issued and run the analysis again."
      );
  }
  const msg = getErrorMessage(err);
  if (/consent|interaction|popup|cancel|window/i.test(msg))
    return "Defender sign-in was cancelled or blocked. Click Analyze again to retry.";
  return `Couldn't load Defender access: ${msg}`;
}

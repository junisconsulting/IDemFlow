/**
 * Exchange Online APPLICATION RBAC resolver for the Access Analyzer.
 *
 * IMPURE: takes a graphFetch (plain Graph scope, BETA endpoint) and returns
 * rows. The pure mapping lives in `lib/access/exchangeAppRbac.ts`.
 *
 * Deliberately NOT the /api/exo/invoke relay the user Exchange plane uses. That
 * relay exists because outlook.office365.com sends no CORS headers, and it
 * targets an undocumented admin API (backlog P1). This path is a documented
 * Graph beta reverse index on the token the analyzer already holds, so nothing
 * about the relay's ceilings applies here.
 */

import { fetchAllPages } from "@/lib/graphHelpers";
import type { GraphFetchFn } from "@/lib/graphHelpers";
import { EXCHANGE_APP_RBAC_SCOPES } from "@/config/authConfig";
import { GraphApiError, getErrorMessage } from "@/lib/errors";
import {
  buildExchangeAppRbacRows,
  exchangePrincipalId,
  guidsInFilter,
  isUnknownExchangePrincipal,
  labelFilterGuids,
} from "@/lib/access/exchangeAppRbac";
import { invokeExoCmdlet } from "@/lib/exo/adminApi";
import type { ActiveTenantSession } from "@/contexts/TenantContext";
import type { RawExchangeAppRoleAssignment } from "@/lib/access/exchangeAppRbac";
import { resolveAuNames } from "@/lib/access/resolvers/entra";
import type { AccessAssignment } from "@/types/access";

/** Beta base URL — graphFetch forwards absolute URLs untouched. */
const GRAPH_BETA = "https://graph.microsoft.com/beta";

/** One entry from the roleDefinitions / customAppScopes lookup collections. */
interface NamedExchangeObject {
  id: string;
  displayName?: string;
  /** customAppScopes only: the recipient filter behind the scope. */
  customAttributes?: { RecipientFilter?: string } | null;
}

/**
 * Resolve the Exchange application roles one service principal holds.
 *
 * The assignments read comes first on its own: the provider rejects an
 * unfiltered LIST, so a filter is mandatory — and when it comes back empty
 * (the common case) the two name-lookup reads are skipped entirely rather than
 * fetched for nobody. The lookups then degrade to GUIDs on their own instead of
 * sinking rows that already resolved, because a row with an unreadable role name
 * still tells the admin the principal holds something.
 */
export async function resolveExchangeAppRbac(
  graphFetch: GraphFetchFn,
  spObjectId: string,
  session: ActiveTenantSession,
): Promise<AccessAssignment[]> {
  let assignments: RawExchangeAppRoleAssignment[];
  try {
    assignments = await fetchAllPages<RawExchangeAppRoleAssignment>(
      graphFetch,
      `${GRAPH_BETA}/roleManagement/exchange/roleAssignments` +
        `?$filter=principalId eq '${exchangePrincipalId(spObjectId)}'`,
      EXCHANGE_APP_RBAC_SCOPES,
    );
  } catch (err) {
    // Exchange does not know this principal — application RBAC was never set
    // up for it, so it holds none. An empty section, not a failure.
    if (
      err instanceof GraphApiError &&
      isUnknownExchangePrincipal(err.status, err.body?.error?.message ?? "")
    )
      return [];
    throw err;
  }
  if (assignments.length === 0) return [];

  const [roleDefs, appScopes] = await Promise.all([
    fetchAllPages<NamedExchangeObject>(
      graphFetch,
      `${GRAPH_BETA}/roleManagement/exchange/roleDefinitions?$select=id,displayName`,
      EXCHANGE_APP_RBAC_SCOPES,
    ).catch(() => [] as NamedExchangeObject[]),
    // Only read the custom scopes when an assignment actually uses one.
    assignments.some((a) => a.appScopeId)
      ? fetchAllPages<NamedExchangeObject>(
          graphFetch,
          `${GRAPH_BETA}/roleManagement/exchange/customAppScopes`,
          EXCHANGE_APP_RBAC_SCOPES,
        ).catch(() => [] as NamedExchangeObject[])
      : Promise.resolve([] as NamedExchangeObject[]),
  ]);

  // customAppScopes is an unfiltered LIST — every scope in the TENANT, most of
  // which this principal does not use. Narrow to the ones actually referenced
  // before doing anything per-scope, or the recipient lookup below would resolve
  // ids for scopes that never appear in the output.
  const usedScopeIds = new Set(
    assignments.map((a) => a.appScopeId).filter(Boolean),
  );
  const usedScopes = appScopes.filter((s) => usedScopeIds.has(s.id));

  const labelById = await resolveRecipients(
    session,
    usedScopes.flatMap((s) =>
      guidsInFilter(s.customAttributes?.RecipientFilter ?? ""),
    ),
  );

  const rows = buildExchangeAppRbacRows(
    assignments,
    new Map(roleDefs.map((r) => [r.id, r.displayName ?? r.id])),
    // The recipient filter IS the scope for an admin reading this — a scope
    // called "Finance mailboxes" says less than the filter it applies.
    new Map(
      usedScopes.map((s) => {
        const name = s.displayName ?? s.id;
        const filter = s.customAttributes?.RecipientFilter;
        return [
          s.id,
          filter ? `${name} — ${labelFilterGuids(filter, labelById)}` : name,
        ];
      }),
    ),
  );
  // Same pass the Entra plane uses, so an AU-scoped row shows a name not a GUID.
  await resolveAuNames(graphFetch, rows);
  return rows;
}

/** One row from Get-Recipient — the two fields that identify a mailbox. */
interface ExoRecipient {
  Name?: string;
  DisplayName?: string;
  PrimarySmtpAddress?: string;
}

/**
 * Resolve the Exchange recipient ids a management scope filters on, to names.
 *
 * The ONLY way to do this. Graph cannot: a mailbox carries three different
 * GUIDs and the filter names the one Entra does not know, with no query
 * translating between them (see guidsInFilter, and backlog P18). So this is the
 * one place the application path touches the Exchange relay — for a label, not
 * for a finding.
 *
 * `Get-Recipient` rather than `Get-Mailbox`: a management scope can target any
 * recipient type, and a distribution group scope would otherwise show a raw id.
 *
 * Best-effort in every direction. The token is acquired SILENTLY ONLY, so a
 * tenant that has not consented Exchange.Manage degrades to showing the id
 * rather than being interrupted by a sign-in dialog for a cosmetic lookup; and
 * an id that does not resolve — Exchange returns an error per unknown identity
 * — leaves that one id alone without touching the others.
 */
async function resolveRecipients(
  session: ActiveTenantSession,
  ids: string[],
): Promise<Map<string, string>> {
  const unique = [...new Set(ids.map((id) => id.toLowerCase()))];
  if (unique.length === 0) return new Map();

  const resolved = await Promise.all(
    unique.map(async (id) => {
      try {
        const [recipient] = await invokeExoCmdlet<ExoRecipient>(
          session,
          "Get-Recipient",
          { Identity: id },
          { interactive: false },
        );
        // The address is what identifies a mailbox to an admin. `Name` is not a
        // fallback worth having — Exchange often sets it to a GUID of its own,
        // which is the problem this function exists to solve.
        const label = recipient?.PrimarySmtpAddress ?? recipient?.DisplayName;
        return label ? ([id, label] as const) : null;
      } catch {
        return null;
      }
    }),
  );
  return new Map(resolved.filter((r) => r !== null));
}

/** Map an Exchange app-RBAC read failure to an actionable, plain-language note. */
export function mapExchangeAppRbacError(err: unknown): string {
  if (err instanceof GraphApiError) {
    if (err.status === 403 || err.status === 401)
      return (
        "Exchange refused the read. Reading application RBAC assignments needs " +
        "the RoleManagement.Read.Exchange consent on the app registration, plus " +
        "an Exchange role that can view RBAC (Global Administrator, Exchange " +
        "Administrator or View-Only Organization Management) on the signed-in " +
        "account. This is a different permission from the one the user Exchange " +
        "plane uses — having one does not imply the other."
      );
    if (err.status === 400)
      return (
        "Exchange rejected the query shape. The provider requires a filter on " +
        "principalId and identifies applications by path " +
        "(/ServicePrincipals/{id}), so a change on Microsoft's side would show " +
        "up here first — treat the empty section as unknown, not as no access. " +
        "(A principal Exchange has simply never seen is handled separately and " +
        "reads as an empty section, so this is not that case.)"
      );
  }
  return `Couldn't load Exchange application RBAC: ${getErrorMessage(err)}`;
}

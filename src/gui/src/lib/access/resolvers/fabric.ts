/**
 * Microsoft Fabric / Power BI resolver for the Access Analyzer.
 *
 * IMPURE: takes an ActiveTenantSession (Power BI Service token audience). The
 * client lives in `lib/fabric/adminApi.ts`, the pure row rules in
 * `lib/access/fabricAccess.ts`.
 *
 * Unlike SharePoint, Fabric HAS a per-user reverse index, so one call answers
 * the whole question. A read that failed part-way still returns real rows: the
 * caller gets both, and the note says the list is short rather than replacing
 * a partial answer with a blank one.
 */

import type { ActiveTenantSession } from "@/contexts/TenantContext";
import { fetchArtifactAccess, FabricApiError } from "@/lib/fabric/adminApi";
import { buildFabricRows } from "@/lib/access/fabricAccess";
import { getErrorMessage } from "@/lib/errors";
import type { AccessAssignment } from "@/types/access";

/**
 * Resolve the Fabric workspaces, capacities, apps and semantic models a user
 * can reach. `truncatedBy` is set when paging stopped early — the rows before
 * it are still real and must be shown.
 */
export async function resolveFabricAccess(
  session: ActiveTenantSession,
  userId: string,
): Promise<{ rows: AccessAssignment[]; truncatedBy: unknown }> {
  const { entries, truncatedBy } = await fetchArtifactAccess(session, userId);
  return { rows: buildFabricRows(entries), truncatedBy };
}

/**
 * Map a Fabric resolution failure to an actionable, plain-language note.
 *
 * Four causes, three statuses — so branching on status alone would send admins
 * after the wrong fix. In particular:
 *   - 401 `UserNotLicensed` is about the SIGNED-IN account holding no Power BI
 *     license at all, which has nothing to do with consent. Dedicated admin
 *     accounts are usually unlicensed, so this is the likely first failure.
 *   - 403 is NOT a consent problem either: these admin endpoints have no
 *     read-only role alternative, so it means the account is not a Fabric
 *     Administrator.
 */
export function mapFabricError(err: unknown): string {
  if (err instanceof FabricApiError) {
    if (err.code === "UserNotLicensed")
      return (
        "The signed-in account holds no Power BI licence, which the Fabric " +
        "admin API requires of its CALLER — separate from the API permission " +
        "and from the Fabric Administrator role. Dedicated admin accounts are " +
        "usually unlicensed. Assigning the free tier (Fabric (Free)) is enough " +
        "to make the call; no paid licence is needed just to read assignments."
      );
    // Matched loosely on purpose: Power BI ships InvalidToken today and these
    // codes are undocumented, so a variant like TokenExpired must not silently
    // fall through to the consent message below.
    if (err.code && /token/i.test(err.code))
      return (
        `Fabric rejected the access token (${err.code}). This is not a ` +
        "permission problem: reload the page so a fresh token is issued and " +
        "run the analysis again. It typically appears part-way through a long " +
        "result, when the token expired while the pages were still being read."
      );
    if (err.status === 401)
      return (
        "Fabric refused the token. The usual cause is a missing one-time " +
        "consent for the Power BI Service API (Tenant.Read.All) on the app " +
        "registration — but the same status also appears when a freshly " +
        "assigned licence has not reached every regional backend yet, which " +
        "clears on a retry." +
        // Power BI's own reason is the only thing that separates those, so
        // never swallow it behind the guess above.
        (err.code ? ` Power BI reported: ${err.code}.` : "")
      );
    if (err.status === 403)
      return (
        "Fabric refused the read. These admin endpoints require the " +
        "Fabric Administrator role — Microsoft offers no read-only " +
        "equivalent, so a Reader-style role is not enough. If you do hold " +
        "Fabric Administrator, it is most likely PIM-eligible and not " +
        "currently activated: activate it and run the analysis again."
      );
    if (err.status === 429)
      return (
        "Fabric is rate-limiting this tenant (the admin API allows 200 requests per hour)." +
        (err.retryAfterSeconds
          ? ` Try again in about ${Math.ceil(err.retryAfterSeconds / 60)} minute(s).`
          : " Try again later.")
      );
    return err.message;
  }
  const msg = getErrorMessage(err);
  if (/consent|interaction|popup|cancel|window/i.test(msg))
    return "Fabric sign-in was cancelled or blocked. Click Analyze again to retry.";
  return `Couldn't load Fabric access: ${msg}`;
}

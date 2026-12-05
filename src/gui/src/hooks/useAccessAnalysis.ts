import { useState, useCallback } from "react";
import { useGraphFetch } from "@/hooks/useGraphFetch";
import { useTenantContext } from "@/contexts/TenantContext";
import { getErrorMessage } from "@/lib/errors";
import { suppressActivatedEligibles } from "@/lib/access/dedupe";
import { splitInheritedExchangeRoles } from "@/lib/access/exchangeInheritance";
import {
  visibleSections,
  canHoldEligibleRoles,
} from "@/lib/access/principal";
import type { RawOwnedObject } from "@/lib/access/ownedObjects";
import {
  fetchTransitiveGroups,
  resolvePrincipalRoles,
  resolveAuNames,
} from "@/lib/access/resolvers/entra";
import type { PrincipalRef } from "@/lib/access/resolvers/entra";
import {
  resolveAzureAccess,
  resolveKeyVaultAccess,
  mapAzureError,
} from "@/lib/access/resolvers/azure";
import {
  resolveExchangeAccess,
  mapExchangeError,
} from "@/lib/access/resolvers/exchange";
import {
  resolveExchangeAppRbac,
  mapExchangeAppRbacError,
} from "@/lib/access/resolvers/exchangeAppRbac";
import {
  resolveSharePointAccess,
  mapSharePointError,
} from "@/lib/access/resolvers/sharepoint";
import {
  resolveFabricAccess,
  mapFabricError,
} from "@/lib/access/resolvers/fabric";
import {
  resolveDefenderAccess,
  mapDefenderError,
} from "@/lib/access/resolvers/defender";
import {
  resolveBillingAccess,
  mapBillingError,
} from "@/lib/access/resolvers/billing";
import { resolveOwnedObjects } from "@/lib/access/resolvers/ownedObjects";
import {
  resolveAppPermissions,
  resolveDelegatedGrants,
  mapAppPermissionError,
} from "@/lib/access/resolvers/appPermissions";
import { resolveGroupMemberships } from "@/lib/access/resolvers/groupMemberships";
import {
  resolveCredentials,
  mapCredentialError,
} from "@/lib/access/resolvers/credentials";
import { fetchSignInActivityForApp } from "@/lib/graph/appSignInActivity";
import type {
  AppCredential,
  ActivitySourceDiagnostic,
} from "@/types/appRegistration";
import type { AppActivitySummary } from "@/types/enterpriseApp";
import type {
  AccessAssignment,
  AccessPrincipal,
  AccessResult,
  AppPermissionGrant,
  AccessSectionErrors,
  ExchangeInheritedSummary,
  GroupMembership,
  OwnedObject,
} from "@/types/access";

interface AccessAnalysisHook {
  /** Resolved access, or null before the first analysis. */
  result: AccessResult | null;
  /** Whether an analysis is in progress. */
  isLoading: boolean;
  /** Error message from the last failed analysis (fatal — Entra could not load). */
  error: string | null;
  /**
   * Non-fatal note per section, keyed by AccessSection — absent means the
   * section resolved cleanly. Every plane but Entra degrades on its own
   * (missing consent, no read access on that service), leaving the rest of the
   * result intact; only the Entra plane is fatal, and it reports via `error`.
   */
  sectionErrors: AccessSectionErrors;
  /**
   * Resolve everything this principal holds. Triggered manually.
   *
   * Takes the picked principal rather than a bare id: the caller already has
   * the display name and UPN from the picker, so passing them in saves a
   * profile read and lets the result carry what was analyzed.
   */
  analyze: (principal: AccessPrincipal) => Promise<void>;
  /** Clear the current result (e.g. when the picked user changes). */
  reset: () => void;
}

/**
 * Per-user Access Explorer resolver.
 *
 * Imperative and on demand: the admin
 * picks a user and clicks Analyze, and `analyze(principal)` walks the planes in
 * order. The per-plane I/O lives in `lib/access/resolvers/*`; this hook owns
 * only the ordering, the React state and the non-fatal error contract.
 *
 * Ordering is not arbitrary — three real dependencies:
 *   - the transitive group set (step 1) feeds role attribution on the Entra,
 *     Azure, Defender and Billing planes,
 *   - the Exchange split (step 5b) needs the resolved Entra plane to tell an
 *     inherited Organization Management row from a hand-set one,
 *   - SharePoint (step 7) needs both the Entra plane and the owned groups.
 * Everything else is sequential only because it has never needed not to be.
 */
export function useAccessAnalysis(): AccessAnalysisHook {
  const [result, setResult] = useState<AccessResult | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sectionErrors, setSectionErrors] = useState<AccessSectionErrors>({});
  const graphFetch = useGraphFetch();
  const { resolveActiveSession } = useTenantContext();

  const analyze = useCallback(
    async (principal: AccessPrincipal): Promise<void> => {
      const userId = principal.id;
      setIsLoading(true);
      setError(null);
      setSectionErrors({});
      // Collected as the planes resolve and flushed once beside setResult, so
      // the notes and the rows they annotate land in the same render. Nothing
      // between here and the flush reads them, and the only fatal path (the
      // Entra plane, below) throws before any section has run.
      const errs: AccessSectionErrors = {};
      // Which sections this principal kind can have at all. A section left out
      // here is never queried and never rendered — see visibleSections() for
      // why each exclusion is structural rather than a guess.
      const sections = visibleSections(principal.kind);
      try {
        // 1. Transitive (nested) group membership. Only role-assignable groups
        //    can hold Entra directory roles, so the indirect role resolution
        //    runs over that subset; the other planes use the full set.
        const groups = await fetchTransitiveGroups(graphFetch, principal);

        const principals: PrincipalRef[] = [
          { id: userId, via: { kind: "direct" } },
          ...groups
            .filter((g) => g.isAssignableToRole)
            .map((g): PrincipalRef => ({
              id: g.id,
              via: {
                kind: "group",
                groupId: g.id,
                groupName: g.displayName ?? g.id,
              },
            })),
        ];

        // 2. Resolve every principal in parallel, flatten, then collapse the
        //    redundant "eligible" row for any role that is already active on the
        //    same scope + path (an activated PIM role is, by definition, one the
        //    user is eligible for — showing both only confuses).
        //
        //    The eligibility read is skipped for principals that cannot hold an
        //    eligible assignment; note the gate is on the ANALYZED principal,
        //    since the role-assignable groups it belongs to are only ever a
        //    path to its own roles.
        const withEligible = canHoldEligibleRoles(
          principal.kind,
          principal.servicePrincipalType,
        );
        const perPrincipal = await Promise.all(
          principals.map((p) =>
            resolvePrincipalRoles(graphFetch, p, withEligible),
          ),
        );
        const entra = suppressActivatedEligibles(
          perPrincipal.flatMap((r) => r.assignments),
        );
        // PIM availability is a TENANT fact, so any principal's verdict speaks
        // for all of them. `unlicensed` wins: on a tenant without P2 the reads
        // fail for every principal, and "no PIM here" explains the empty data
        // better than "a read failed".
        const pimStatus = perPrincipal.some((r) => r.pimStatus === "unlicensed")
          ? "unlicensed"
          : perPrincipal.some((r) => r.pimStatus === "unreadable")
            ? "unreadable"
            : "ok";

        // 3. Fill in Administrative-Unit display names (UX rule 1: no bare GUIDs).
        await resolveAuNames(graphFetch, entra);

        const groupNameById = new Map(
          groups.map((g) => [g.id, g.displayName ?? g.id]),
        );
        const session = await resolveActiveSession();

        // 4. Azure RBAC plane — best-effort. A missing Azure consent or lack of
        //    Azure read access degrades to "no Azure rows + a note", and never
        //    sinks the Entra result above.
        let azure: AccessAssignment[] = [];
        try {
          azure = await resolveAzureAccess(session, userId, groupNameById);
        } catch (azErr) {
          errs.azure = mapAzureError(azErr);
        }

        // 4b. Key Vault LEGACY access policies — the per-vault permission model
        //     that predates Azure RBAC. It lives on the vault resource, not in
        //     Microsoft.Authorization, so step 4 can never see it: a principal
        //     can hold full secret access while the rows above are empty. Same
        //     ARM token, same plane — appended rather than given a section,
        //     since these are Azure resource grants with a real scope and a real
        //     via. Its own try/catch so a Key Vault read failure cannot blank
        //     the RBAC rows that already succeeded.
        try {
          azure = [
            ...azure,
            ...(await resolveKeyVaultAccess(session, userId, groupNameById)),
          ];
        } catch (kvErr) {
          // Reuses the azure note only when the plane has none of its own — the
          // RBAC failure is the more actionable message when both fail.
          errs.azure ??= mapAzureError(kvErr);
        }

        // 5. Exchange plane — best-effort, same contract as Azure, but TWO
        //    permission systems behind one section. A user's management roles
        //    come from Get-ManagementRoleAssignment by UPN through the
        //    admin-API relay; an application's come from Exchange APPLICATION
        //    RBAC, a documented Graph beta reverse index that the relay cannot
        //    answer at all (Get-ManagementRoleAssignment has no -App parameter).
        //    Which one runs follows the principal kind, and so does the error
        //    note — the two failures have completely different fixes.
        let exchange: AccessAssignment[] = [];
        try {
          if (sections.has("exchange")) {
            if (principal.kind !== "user")
              exchange = await resolveExchangeAppRbac(graphFetch, userId, session);
            else if (principal.userPrincipalName)
              exchange = await resolveExchangeAccess(
                session,
                principal.userPrincipalName,
              );
          }
        } catch (exErr) {
          errs.exchange =
            principal.kind === "user"
              ? mapExchangeError(exErr)
              : mapExchangeAppRbacError(exErr);
        }

        // Collapse the Exchange roles the user only holds because Global/Exchange
        // Admin auto-maps them into "Organization Management" — the Entra result
        // above is the only place that distinction lives. The table then shows
        // explicit assignments; the summary drives a banner (see setResult).
        let exchangeInherited: ExchangeInheritedSummary | null = null;
        {
          const split = splitInheritedExchangeRoles(exchange, entra);
          exchange = split.explicit;
          exchangeInherited = split.inherited;
        }

        // 6. Ownership plane — directory objects the user owns. Not a role,
        //    so these carry no scope, state or tier.
        let ownership: OwnedObject[] = [];
        let ownedGroups: RawOwnedObject[] = [];
        try {
          const ownedResult = await resolveOwnedObjects(graphFetch, principal);
          ownership = ownedResult.owned;
          ownedGroups = ownedResult.groups;
        } catch (ownErr) {
          errs.ownership = `Couldn't load owned objects: ${getErrorMessage(ownErr)}`;
        }

        // 7. SharePoint plane — builds on both the Entra result (the tenant-wide
        //    admin roles) and the owned groups from step 6. If step 6 failed,
        //    ownedGroups is empty and the plane reports membership-based sites
        //    only.
        let sharepoint: AccessAssignment[] = [];
        try {
          if (sections.has("sharepoint"))
            sharepoint = await resolveSharePointAccess(
              graphFetch,
              entra,
              groups,
              ownedGroups,
            );
        } catch (spErr) {
          errs.sharepoint = mapSharePointError(spErr);
        }

        // 8. Fabric plane — best-effort, same contract. One call, because
        //    Fabric (unlike SharePoint) offers a real per-user reverse index.
        let fabric: AccessAssignment[] = [];
        try {
          const { rows, truncatedBy } = sections.has("fabric")
            ? await resolveFabricAccess(session, userId)
            : { rows: [], truncatedBy: undefined };
          fabric = rows;
          // A page that failed part-way leaves REAL rows behind. Show them and
          // say the list is short, rather than replacing a partial answer with
          // a blank one — the opposite mistake would hide access that exists.
          if (truncatedBy)
            errs.fabric = `This list is incomplete — Fabric stopped answering part-way through. ${mapFabricError(truncatedBy)}`;
        } catch (fabErr) {
          errs.fabric = mapFabricError(fabErr);
        }

        // 9. Group memberships — the DIRECT groups the user is in, as a section
        //    of their own. Surfaces groups whose effect no plane above
        //    enumerates. Best-effort, same non-fatal contract.
        let groupMemberships: GroupMembership[] = [];
        try {
          groupMemberships = await resolveGroupMemberships(
            graphFetch,
            principal,
          );
        } catch (memErr) {
          errs.membership = `Couldn't load group memberships: ${getErrorMessage(memErr)}`;
        }

        // 10. Microsoft Defender XDR Unified RBAC plane — best-effort, same
        //     non-fatal contract. A tenant that has not activated Unified RBAC
        //     returns nothing: an empty section, not an error.
        let defender: AccessAssignment[] = [];
        try {
          if (sections.has("defender"))
            defender = await resolveDefenderAccess(
              graphFetch,
              userId,
              groupNameById,
            );
        } catch (defErr) {
          errs.defender = mapDefenderError(defErr);
        }

        // 11. Azure Billing plane — best-effort, same non-fatal contract. Rides
        //     the same ARM token as step 4, but its own RBAC system.
        let billing: AccessAssignment[] = [];
        try {
          billing = await resolveBillingAccess(session, userId, groupNameById);
        } catch (billErr) {
          errs.billing = mapBillingError(billErr);
        }

        // 12. Application permissions — the app-role assignments granted to a
        //     service principal. These apply with NO signed-in user, which is
        //     what makes them the most consequential thing on this page.
        let appPermissions: AppPermissionGrant[] = [];
        try {
          if (sections.has("appPermissions"))
            appPermissions = await resolveAppPermissions(graphFetch, userId);
        } catch (permErr) {
          errs.appPermissions = mapAppPermissionError(permErr);
        }

        // 13. Delegated permissions — only ever exercised on behalf of a
        //     signed-in user, so bounded by that user's own rights.
        let delegatedGrants: AppPermissionGrant[] = [];
        try {
          if (sections.has("delegatedGrants"))
            delegatedGrants = await resolveDelegatedGrants(graphFetch, userId);
        } catch (grantErr) {
          errs.delegatedGrants = mapAppPermissionError(grantErr);
        }

        // 14. Credentials — everything that can authenticate AS this
        //     principal. Read from BOTH the service principal and its
        //     application object: a secret added directly to the service
        //     principal is a common blind spot and authenticates just the same.
        let credentials: AppCredential[] = [];
        let applicationUnreadable = false;
        try {
          if (sections.has("credentials")) {
            const res = await resolveCredentials(graphFetch, principal);
            credentials = res.credentials;
            applicationUnreadable = res.applicationUnreadable;
          }
        } catch (credErr) {
          errs.credentials = mapCredentialError(credErr);
        }

        // 15. Sign-in activity — when this principal last authenticated. Never
        //     fatal and never an error slot: a refused read is reported as a
        //     DIAGNOSTIC instead, because the failure mode that matters is a
        //     blank cell being read as "unused" when it only means "not shown".
        let signInActivity: AppActivitySummary | null = null;
        const activityDiagnostics: ActivitySourceDiagnostic[] = [];
        if (sections.has("signInActivity") && principal.appId) {
          const res = await fetchSignInActivityForApp(
            graphFetch,
            principal.appId,
          );
          signInActivity = res.activity;
          activityDiagnostics.push(res.diagnostic);
        }

        setSectionErrors(errs);
        setResult({
          principal,
          entra,
          azure,
          exchange,
          exchangeInherited,
          sharepoint,
          fabric,
          defender,
          billing,
          appPermissions,
          delegatedGrants,
          credentials,
          applicationUnreadable,
          pimStatus,
          signInActivity,
          activityDiagnostics,
          ownership,
          groupMemberships,
        });
      } catch (err) {
        setError(getErrorMessage(err));
        setResult(null);
      } finally {
        setIsLoading(false);
      }
    },
    [graphFetch, resolveActiveSession],
  );

  const reset = useCallback(() => {
    setResult(null);
    setError(null);
    setSectionErrors({});
  }, []);

  return {
    result,
    isLoading,
    error,
    sectionErrors,
    analyze,
    reset,
  };
}

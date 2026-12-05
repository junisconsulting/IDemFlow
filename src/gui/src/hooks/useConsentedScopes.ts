import { useState, useCallback, useEffect } from "react";
import { useGraphFetch } from "@/hooks/useGraphFetch";
import { APP_READ_SCOPES } from "@/config/authConfig";
import { getAuthConfig } from "@/config/runtimeConfig";
import { getErrorMessage } from "@/lib/errors";

export interface ConsentedScopesResult {
  /**
   * Delegated scopes that are BOTH configured on the App Registration
   * AND granted via admin/user consent. Only these are actually usable.
   */
  scopes: string[];
  /** Whether the query is in progress */
  isLoading: boolean;
  /** Error message if the query failed */
  error: string | null;
  /** Re-fetch consented scopes (e.g. after granting consent in the portal) */
  refetch: () => Promise<void>;
}

/**
 * Determines which delegated API permissions are configured and consented,
 * across every resource the app registration declares — Microsoft Graph, Azure
 * Service Management and Office 365 Exchange Online.
 *
 * Two-source check (matches what the Microsoft Entra admin center "API Permissions" blade shows):
 *
 * 1. Application.requiredResourceAccess — what permissions are configured
 *    (maps permission GUIDs → scope names via the MS Graph service principal)
 * 2. oauth2PermissionGrants — what has actually been consented
 *
 * A permission is only reported as present if it appears in BOTH sources.
 * This prevents stale grants (removed from app reg but grant still exists)
 * from showing as "Consented".
 *
 * Pass `enabled: false` to hold the reads back until they are needed.
 */
export function useConsentedScopes(enabled: boolean = true): ConsentedScopesResult {
  const [scopes, setScopes] = useState<string[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const graphFetch = useGraphFetch();

  const fetchScopes = useCallback(async () => {
    setIsLoading(true);
    setError(null);
    try {
      const { clientId } = getAuthConfig();

      // ── Step 1: Get the App Registration's configured permissions ────
      const appResponse = await graphFetch(
        `/applications?$filter=appId eq '${clientId}'&$select=id,requiredResourceAccess`,
        { scopes: APP_READ_SCOPES }
      );
      const appData = await appResponse.json();
      const apps = appData.value ?? [];
      if (apps.length === 0) {
        setError("App Registration not found.");
        return;
      }

      // Extract configured delegated (type "Scope") permission GUIDs ACROSS
      // ALL resources — not just Microsoft Graph. The app also holds delegated
      // permissions on Azure Service Management (user_impersonation) and
      // Office 365 Exchange Online (Exchange.Manage); filtering to the Graph
      // resource here was the bug that reported those as permanently "Missing"
      // even when they were configured and consented.
      const requiredAccess: { resourceAppId: string; resourceAccess: { id: string; type: string }[] }[] =
        apps[0].requiredResourceAccess ?? [];

      /** resourceAppId → configured delegated permission GUIDs (lowercase) */
      const configuredByResource = new Map<string, Set<string>>();
      for (const entry of requiredAccess) {
        const scopeIds = (entry.resourceAccess ?? [])
          .filter((ra) => ra.type === "Scope")
          .map((ra) => ra.id.toLowerCase());
        if (scopeIds.length > 0) {
          configuredByResource.set(entry.resourceAppId, new Set(scopeIds));
        }
      }

      if (configuredByResource.size === 0) {
        setScopes([]);
        return;
      }

      // ── Step 2: Map permission GUIDs to names via EACH resource's SP ──
      // Permission GUIDs are only unique within a resource, so every resource
      // must be resolved against its own service principal.
      const resourceSps = await Promise.all(
        [...configuredByResource.keys()].map(async (resourceAppId) => {
          const res = await graphFetch(
            `/servicePrincipals?$filter=appId eq '${resourceAppId}'&$select=appId,oauth2PermissionScopes`,
            { scopes: APP_READ_SCOPES }
          );
          const data = await res.json();
          return { resourceAppId, sp: (data.value ?? [])[0] };
        })
      );

      const configuredScopeNames = new Set<string>();
      for (const { resourceAppId, sp } of resourceSps) {
        // A resource with no service principal in this tenant simply has
        // nothing consented — skip it rather than failing the whole check.
        if (!sp) continue;
        const guids = configuredByResource.get(resourceAppId);
        const published: { id: string; value: string }[] =
          sp.oauth2PermissionScopes ?? [];
        for (const ps of published) {
          if (guids?.has(ps.id.toLowerCase())) configuredScopeNames.add(ps.value);
        }
      }

      // ── Step 3: Check which configured permissions are consented ─────
      const spResponse = await graphFetch(
        `/servicePrincipals?$filter=appId eq '${clientId}'&$select=id`,
        { scopes: APP_READ_SCOPES }
      );
      const spData = await spResponse.json();
      const sps = spData.value ?? [];
      if (sps.length === 0) {
        // SP not found — permissions are configured but not consented
        setScopes([]);
        return;
      }
      const spId: string = sps[0].id;

      const grantsResponse = await graphFetch(
        `/oauth2PermissionGrants?$filter=clientId eq '${spId}'`,
        { scopes: APP_READ_SCOPES }
      );
      const grantsData = await grantsResponse.json();
      const grants: { scope: string }[] = grantsData.value ?? [];

      // Parse consented scopes from all grants
      const consentedNames = new Set<string>();
      for (const grant of grants) {
        if (grant.scope) {
          for (const s of grant.scope.split(" ")) {
            const trimmed = s.trim();
            if (trimmed) consentedNames.add(trimmed);
          }
        }
      }

      // ── Intersection: configured AND consented ──────────────────────
      const result: string[] = [];
      for (const name of configuredScopeNames) {
        if (consentedNames.has(name)) {
          result.push(name);
        }
      }

      setScopes(result);
    } catch (err) {
      // Surface the REAL error — a generic message hides whether this is
      // a permission/consent problem, an auth failure, or a tenant-
      // routing bug. Also log it so it is visible in the browser console.
      console.error("[useConsentedScopes] permission query failed:", err);
      setError(getErrorMessage(err));
    } finally {
      setIsLoading(false);
    }
  }, [graphFetch]);

  // `enabled` lets a caller that only needs the probe sometimes — a sheet that
  // is mounted on every page visit but opened rarely — keep these reads out of
  // the page load. Callers that always need it pass nothing.
  useEffect(() => {
    if (enabled) fetchScopes();
  }, [enabled, fetchScopes]);

  return { scopes, isLoading, error, refetch: fetchScopes };
}

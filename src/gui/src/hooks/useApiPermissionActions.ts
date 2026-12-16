/**
 * Executes API-permission changes against Microsoft Graph.
 *
 * Engine/wrapper split, like hooks/useBaselineApply.ts: `applyPermissionOperations`
 * is state-free and takes its GraphFetch explicitly, so it can be driven from a
 * test or another tenant's session; the hook is a thin React shell over it.
 *
 * THE RULE THIS MODULE EXISTS TO ENFORCE: every write re-reads the container it
 * is about to replace, in the same handler, immediately before writing. Two
 * Graph shapes make this non-negotiable —
 *
 *   - `PATCH /applications/{id}` replaces the whole `requiredResourceAccess`
 *     collection, so a body built from anything but live state deletes
 *     permissions nobody asked to remove;
 *   - `oauth2PermissionGrant.scope` is one space-separated string, so a stale
 *     rewrite silently revokes scopes another admin consented to.
 *
 * Operations run SEQUENTIALLY and never in parallel. They are not independent:
 * creating the service principal is a prerequisite for every grant, and two
 * concurrent writes to the same grant string would clobber each other — the
 * exact failure the live re-read exists to prevent.
 */

import { useCallback, useState } from "react";
import { useGraphFetch } from "@/hooks/useGraphFetch";
import {
  APP_ROLE_ASSIGNMENT_WRITE_SCOPES,
  APP_READ_SCOPES,
  APP_WRITE_SCOPES,
  DELEGATED_GRANT_WRITE_SCOPES,
} from "@/config/authConfig";
import {
  addScopes,
  buildRequiredResourceAccess,
  mapConsentError,
  removeScopes,
} from "@/lib/apps/apiPermissions";
import { GraphApiError, getErrorMessage } from "@/lib/errors";
import { fetchAllPages } from "@/lib/graphHelpers";
import type { GraphFetch } from "@/lib/graph/executeGraphFetch";
import type {
  GraphAppRoleAssignment,
  GraphOauth2PermissionGrant,
  GraphRequiredResourceAccess,
  PermissionOperation,
  PermissionOperationResult,
} from "@/types/apiPermission";

/** What the engine needs to know about the object being changed. */
export interface ApiPermissionContext {
  /** Application object id — null for a bare service principal target. */
  applicationObjectId: string | null;
  /** Client id, needed to create the enterprise application. */
  appId: string;
  /**
   * Service principal object id, or null when the app registration has none.
   * A `create-service-principal` operation fills it in for later operations in
   * the same run.
   */
  servicePrincipalId: string | null;
}

/** Message for a failed operation, preferring this feature's own explanation. */
function failureMessage(error: unknown): string {
  return mapConsentError(error) ?? getErrorMessage(error);
}

/** True when Graph says the object is not there. */
function isNotFound(error: unknown): boolean {
  return error instanceof GraphApiError && error.status === 404;
}

/**
 * Create the enterprise application an app registration needs before anything
 * can be consented to.
 *
 * A 409 means somebody (or the Entra portal) created it first — that is a
 * success for our purposes, so the id is re-read rather than treated as an
 * error.
 */
export async function createServicePrincipal(
  graphFetch: GraphFetch,
  appId: string,
): Promise<string> {
  try {
    const response = await graphFetch("/servicePrincipals", {
      method: "POST",
      scopes: APP_WRITE_SCOPES,
      body: JSON.stringify({ appId }),
    });
    const created: { id: string } = await response.json();
    return created.id;
  } catch (error) {
    if (!(error instanceof GraphApiError) || error.status !== 409) throw error;
    const response = await graphFetch(
      `/servicePrincipals?$filter=appId eq '${appId}'&$select=id&$top=1`,
      { scopes: APP_READ_SCOPES },
    );
    const data: { value: { id: string }[] } = await response.json();
    const existing = data.value[0]?.id;
    if (!existing) throw error;
    return existing;
  }
}

/**
 * Wait until a just-created service principal is readable.
 *
 * Entra replicates a new directory object asynchronously, so an assignment
 * POSTed immediately after the create can answer 404 for an object that does
 * exist. How long that takes is not documented and varies by tenant.
 *
 * shortcut: fixed 5 attempts with linear backoff (~7s total), not a real
 * convergence check. If DEV-tenant runs show this timing out, raise the budget
 * rather than adding a retry wrapper around every subsequent call — the
 * operations after this one are not idempotent.
 */
export async function awaitServicePrincipal(graphFetch: GraphFetch, id: string): Promise<void> {
  for (let attempt = 1; attempt <= 5; attempt++) {
    try {
      await graphFetch(`/servicePrincipals/${id}?$select=id`, { scopes: APP_READ_SCOPES });
      return;
    } catch (error) {
      if (!isNotFound(error) || attempt === 5) return;
      await new Promise((resolve) => setTimeout(resolve, attempt * 500));
    }
  }
}

/** Read an application's CURRENT declared permissions — never the cache. */
async function readLiveDeclaration(
  graphFetch: GraphFetch,
  applicationObjectId: string,
): Promise<GraphRequiredResourceAccess[]> {
  const response = await graphFetch(
    `/applications/${applicationObjectId}?$select=requiredResourceAccess`,
    { scopes: APP_READ_SCOPES },
  );
  const app: { requiredResourceAccess?: GraphRequiredResourceAccess[] } = await response.json();
  return app.requiredResourceAccess ?? [];
}

/**
 * Read the CURRENT app role assignments of a service principal.
 *
 * Paged, like every other collection read. A single page would make the
 * idempotency pre-check below answer "not granted yet" for a permission that
 * sits on page two, and the write would then duplicate it.
 */
async function readLiveAssignments(
  graphFetch: GraphFetch,
  servicePrincipalId: string,
): Promise<GraphAppRoleAssignment[]> {
  return fetchAllPages<GraphAppRoleAssignment>(
    graphFetch,
    `/servicePrincipals/${servicePrincipalId}/appRoleAssignments?$select=id,appRoleId,resourceId&$top=999`,
    APP_READ_SCOPES,
  );
}

/**
 * Read the CURRENT delegated grants of a service principal.
 *
 * Paged for a sharper reason than the assignments above: Graph emits one grant
 * object per (client, resource, user), so a widely user-consented app holds
 * hundreds. Miss the page carrying the single `AllPrincipals` grant and
 * `findTenantWideGrant` reports none — which turns a scope merge into a second
 * tenant-wide grant, and a revoke into a no-op that claims success.
 */
async function readLiveGrants(
  graphFetch: GraphFetch,
  servicePrincipalId: string,
): Promise<GraphOauth2PermissionGrant[]> {
  return fetchAllPages<GraphOauth2PermissionGrant>(
    graphFetch,
    `/oauth2PermissionGrants?$filter=clientId eq '${servicePrincipalId}'&$top=999`,
    APP_READ_SCOPES,
  );
}

/** Find the tenant-wide grant for one resource, if it exists. */
function findTenantWideGrant(
  grants: readonly GraphOauth2PermissionGrant[],
  resourceId: string,
): GraphOauth2PermissionGrant | undefined {
  return grants.find((g) => g.resourceId === resourceId && g.consentType === "AllPrincipals");
}

/** Run one operation. Throws; the caller turns that into a result row. */
async function runOperation(
  graphFetch: GraphFetch,
  context: ApiPermissionContext,
  operation: PermissionOperation,
): Promise<{ skipReason?: string }> {
  switch (operation.kind) {
    case "create-service-principal": {
      const id = await createServicePrincipal(graphFetch, operation.appId);
      await awaitServicePrincipal(graphFetch, id);
      // Later operations in this run need the id the create just produced.
      context.servicePrincipalId = id;
      return {};
    }

    case "update-declaration": {
      if (!context.applicationObjectId) {
        return { skipReason: "This object has no app registration to declare permissions on." };
      }
      const live = await readLiveDeclaration(graphFetch, context.applicationObjectId);
      const next = buildRequiredResourceAccess(live, operation.add, operation.remove);
      await graphFetch(`/applications/${context.applicationObjectId}`, {
        method: "PATCH",
        scopes: APP_WRITE_SCOPES,
        body: JSON.stringify({ requiredResourceAccess: next }),
      });
      return {};
    }

    case "grant-app-role": {
      const { permission } = operation;
      if (!context.servicePrincipalId) {
        return { skipReason: "No enterprise application exists to hold the grant." };
      }
      if (!permission.resourceId) {
        return { skipReason: `${permission.resourceDisplayName} has no service principal in this tenant.` };
      }
      // Idempotency by pre-check rather than by catching a duplicate error:
      // whether Graph 409s or silently creates a second assignment is not
      // something to bet a governance write on.
      const live = await readLiveAssignments(graphFetch, context.servicePrincipalId);
      const exists = live.some(
        (a) => a.appRoleId === permission.permissionId && a.resourceId === permission.resourceId,
      );
      if (exists) return { skipReason: "Already granted." };

      await graphFetch(`/servicePrincipals/${context.servicePrincipalId}/appRoleAssignments`, {
        method: "POST",
        scopes: APP_ROLE_ASSIGNMENT_WRITE_SCOPES,
        body: JSON.stringify({
          principalId: context.servicePrincipalId,
          resourceId: permission.resourceId,
          appRoleId: permission.permissionId,
        }),
      });
      return {};
    }

    case "revoke-app-role": {
      if (!context.servicePrincipalId) {
        return { skipReason: "No enterprise application holds this grant." };
      }
      try {
        await graphFetch(
          `/servicePrincipals/${context.servicePrincipalId}/appRoleAssignments/${operation.assignmentId}`,
          { method: "DELETE", scopes: APP_ROLE_ASSIGNMENT_WRITE_SCOPES },
        );
      } catch (error) {
        // Already gone is the outcome the admin asked for, not a failure.
        if (!isNotFound(error)) throw error;
        return { skipReason: "Was already revoked." };
      }
      return {};
    }

    case "grant-delegated": {
      if (!context.servicePrincipalId) {
        return { skipReason: "No enterprise application exists to hold the consent." };
      }
      const names = operation.permissions.map((p) => p.name);
      const live = await readLiveGrants(graphFetch, context.servicePrincipalId);
      const existing = findTenantWideGrant(live, operation.resourceId);

      if (existing) {
        // Merge onto the LIVE string. Entra allows exactly one tenant-wide
        // grant per (client, resource), so this must patch, never create.
        await graphFetch(`/oauth2PermissionGrants/${existing.id}`, {
          method: "PATCH",
          scopes: DELEGATED_GRANT_WRITE_SCOPES,
          body: JSON.stringify({ scope: addScopes(existing.scope, names) }),
        });
        return {};
      }

      await graphFetch("/oauth2PermissionGrants", {
        method: "POST",
        scopes: DELEGATED_GRANT_WRITE_SCOPES,
        body: JSON.stringify({
          clientId: context.servicePrincipalId,
          consentType: "AllPrincipals",
          principalId: null,
          resourceId: operation.resourceId,
          scope: addScopes("", names),
        }),
      });
      return {};
    }

    case "revoke-delegated": {
      if (!context.servicePrincipalId) {
        return { skipReason: "No enterprise application holds this consent." };
      }
      const names = operation.permissions.map((p) => p.name);
      const live = await readLiveGrants(graphFetch, context.servicePrincipalId);
      const existing = findTenantWideGrant(live, operation.resourceId);
      if (!existing) return { skipReason: "Was already revoked." };

      const next = removeScopes(existing.scope, names);
      if (next === "") {
        // A grant with no scopes authorises nothing; leaving one behind is
        // an orphan record that later reads have to explain away.
        await graphFetch(`/oauth2PermissionGrants/${existing.id}`, {
          method: "DELETE",
          scopes: DELEGATED_GRANT_WRITE_SCOPES,
        });
        return {};
      }
      await graphFetch(`/oauth2PermissionGrants/${existing.id}`, {
        method: "PATCH",
        scopes: DELEGATED_GRANT_WRITE_SCOPES,
        body: JSON.stringify({ scope: next }),
      });
      return {};
    }
  }
}

/**
 * Run a plan, in order, reporting per operation.
 *
 * Never throws: a failed operation is a result row, so a partially applied plan
 * is reported honestly rather than collapsing into one error that hides which
 * half landed. Execution STOPS after a failure — the operations are ordered by
 * dependency, and continuing past a failed prerequisite would produce a second,
 * more confusing error.
 */
export async function applyPermissionOperations(
  graphFetch: GraphFetch,
  context: ApiPermissionContext,
  operations: readonly PermissionOperation[],
  onProgress?: (index: number) => void,
): Promise<PermissionOperationResult[]> {
  // Local copy: the run mutates servicePrincipalId, and the caller's object
  // must not change under it if the run fails halfway.
  const runContext: ApiPermissionContext = { ...context };
  const results: PermissionOperationResult[] = [];

  for (let i = 0; i < operations.length; i++) {
    const operation = operations[i];
    onProgress?.(i);
    try {
      const { skipReason } = await runOperation(graphFetch, runContext, operation);
      results.push({
        operation,
        outcome: skipReason ? "skipped" : "applied",
        skipReason,
      });
    } catch (error) {
      results.push({ operation, outcome: "failed", errorMessage: failureMessage(error) });
      break;
    }
  }

  return results;
}

/** React shell over the engine: progress for the dialog, nothing else. */
export function useApiPermissionActions() {
  const graphFetch = useGraphFetch();
  const [isApplying, setIsApplying] = useState(false);
  const [progressIndex, setProgressIndex] = useState(-1);

  const apply = useCallback(
    async (context: ApiPermissionContext, operations: readonly PermissionOperation[]) => {
      setIsApplying(true);
      setProgressIndex(-1);
      try {
        return await applyPermissionOperations(graphFetch, context, operations, setProgressIndex);
      } finally {
        setIsApplying(false);
        setProgressIndex(-1);
      }
    },
    [graphFetch],
  );

  return { apply, isApplying, progressIndex };
}

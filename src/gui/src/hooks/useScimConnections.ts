import { useCallback, useMemo } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useGraphFetch } from "@/hooks/useGraphFetch";
import { useActiveTenantKey } from "@/contexts/TenantContext";
import {
  GraphApiError,
  getErrorMessage,
  isPermissionError,
  isRoleRestrictionError,
} from "@/lib/errors";
import { fetchAllPages, type GraphFetchFn } from "@/lib/graphHelpers";
import { SCIM_READ_SCOPES } from "@/config/authConfig";
import {
  classifyConnector,
  evaluateHealth,
  parseGraphDate,
} from "@/lib/scim/scimConnection";
import type { ActivitySourceDiagnostic } from "@/types/appRegistration";
import type {
  ScimConnection,
  ScimConnectionFetchResult,
} from "@/types/scimConnection";

// ── Raw Graph API shapes ────────────────────────────────────────────────

interface GraphServicePrincipal {
  id: string;
  appId: string;
  displayName: string;
  accountEnabled: boolean;
  publisherName: string | null;
}

interface GraphTaskExecution {
  timeEnded?: string | null;
  state?: string | null;
}

interface GraphSynchronizationJob {
  id: string;
  templateId?: string | null;
  schedule?: {
    state?: string | null;
    interval?: string | null;
  } | null;
  status?: {
    code?: string | null;
    countSuccessiveCompleteFailures?: number | null;
    quarantine?: { reason?: string | null } | null;
    troubleshootingUrl?: string | null;
    lastExecution?: GraphTaskExecution | null;
    lastSuccessfulExecution?: GraphTaskExecution | null;
    synchronizedEntryCountByType?: { key: string; value: number }[] | null;
  } | null;
}

/** How many service principals are probed concurrently (Graph batch limit). */
const CHUNK_SIZE = 20;

const DIAGNOSTIC_SOURCE = "Synchronization jobs (Synchronization.Read.All)";

/**
 * Map a probe failure to an admin-actionable hint.
 *
 * Mirrors `diagHint` in lib/graph/appSignInActivity.ts, but names the roles
 * that actually govern THIS endpoint (Application Administrator and friends,
 * not the Reports Reader family). The ordering rule is the shared part and
 * must not be reversed: a directory-role restriction also surfaces as a 403,
 * so checking isPermissionError first would blame the consent — which is
 * granted — and send the admin to the wrong screen.
 */
function scimDiagHint(err: unknown): string {
  if (isRoleRestrictionError(err)) {
    return "Synchronization.Read.All is consented — but your account is not in an allowed directory role for provisioning data. Assign or activate (PIM) Application Administrator, Cloud Application Administrator or Hybrid Identity Administrator, then reload.";
  }
  if (isPermissionError(err)) {
    return "Missing permission: Synchronization.Read.All. Grant admin consent in Entra ID. The signed-in account additionally needs Application Administrator or Cloud Application Administrator.";
  }
  return err instanceof Error ? err.message : "Unexpected error";
}

/** Run an async mapper over `items` in fixed-size concurrent waves. */
async function inChunks<TIn, TOut>(
  items: TIn[],
  mapper: (item: TIn) => Promise<TOut>
): Promise<TOut[]> {
  const results: TOut[] = [];
  for (let i = 0; i < items.length; i += CHUNK_SIZE) {
    results.push(...(await Promise.all(items.slice(i, i + CHUNK_SIZE).map(mapper))));
  }
  return results;
}

// ── Core fetch logic ────────────────────────────────────────────────────

/**
 * Graph offers no way to ask "which service principals have provisioning
 * configured" — there is no $filter and no documented $expand for the
 * synchronization navigation property. The only reliable answer is to probe
 * every application service principal, which is why this hook caches its
 * snapshot per tenant and refreshes only on demand.
 */
async function fetchScimConnections(
  graphFetch: GraphFetchFn
): Promise<ScimConnectionFetchResult> {
  const diagnostics: ActivitySourceDiagnostic[] = [];

  // 1. All application service principals, lean projection — everything else
  //    on the page comes from the job itself.
  const servicePrincipals = await fetchAllPages<GraphServicePrincipal>(
    graphFetch,
    "/servicePrincipals?$filter=servicePrincipalType eq 'Application'" +
      "&$select=id,appId,displayName,accountEnabled,publisherName&$top=999",
    SCIM_READ_SCOPES,
    { ConsistencyLevel: "eventual" }
  );

  // 2. Probe each one for synchronization jobs.
  //
  //    An SP without provisioning answers 404/400 — the overwhelmingly common
  //    case, and not an error. Anything else IS one, and must not be
  //    swallowed: a withheld (403) or throttled (429) probe would otherwise
  //    drop that app from the table, and a missing row reads as "this app has
  //    no SCIM connection" when it only means "we could not look".
  let deniedCount = 0;
  let failedCount = 0;
  let firstFailure: unknown = null;

  const probes = await inChunks(servicePrincipals, async (sp) => {
    try {
      const resp = await graphFetch(`/servicePrincipals/${sp.id}/synchronization/jobs`, {
        scopes: SCIM_READ_SCOPES,
      });
      const data: { value: GraphSynchronizationJob[] } = await resp.json();
      return { sp, jobs: data.value ?? [] };
    } catch (err) {
      const notFound = err instanceof GraphApiError && (err.status === 404 || err.status === 400);
      if (!notFound) {
        if (isPermissionError(err)) deniedCount++;
        else failedCount++;
        firstFailure ??= err;
      }
      return { sp, jobs: [] as GraphSynchronizationJob[] };
    }
  });

  const matched = probes.filter((p) => p.jobs.length > 0);
  const uncheckedCount = deniedCount + failedCount;

  if (uncheckedCount > 0) {
    diagnostics.push({
      source: DIAGNOSTIC_SOURCE,
      status: "error",
      errorMessage: `${uncheckedCount} of ${servicePrincipals.length} applications could not be checked${deniedCount > 0 ? ` (${deniedCount} access denied)` : ""}. The list below is incomplete.`,
      hint: scimDiagHint(firstFailure),
    });
  } else {
    diagnostics.push({
      source: DIAGNOSTIC_SOURCE,
      status: "ok",
      itemCount: matched.length,
    });
  }

  // 3. Assigned users and groups, for the matched apps only (typically a
  //    handful). This is the difference between "configured" and "actually
  //    provisioning somebody". fetchAllPages discards @odata.count, so this
  //    reads the count header off a $top=1 advanced query instead.
  const assignedCounts = new Map<string, number | null>();
  await inChunks(matched, async ({ sp }) => {
    try {
      const resp = await graphFetch(
        `/servicePrincipals/${sp.id}/appRoleAssignedTo?$count=true&$top=1`,
        { scopes: SCIM_READ_SCOPES, headers: { ConsistencyLevel: "eventual" } }
      );
      const data: { "@odata.count"?: number } = await resp.json();
      // A failed read must stay null, never 0 — 0 means "orphaned" downstream.
      assignedCounts.set(sp.id, data["@odata.count"] ?? null);
    } catch {
      assignedCounts.set(sp.id, null);
    }
  });

  // 4. Assemble one row per job.
  const now = new Date();
  const connections: ScimConnection[] = matched.flatMap(({ sp, jobs }) =>
    jobs.map((job) => {
      const status = job.status ?? {};
      const templateId = job.templateId ?? "";
      const connectorKind = classifyConnector(templateId);
      const assignedPrincipals = assignedCounts.get(sp.id) ?? null;
      const lastSuccessAt = parseGraphDate(status.lastSuccessfulExecution?.timeEnded);
      const statusCode = status.code ?? "NotConfigured";
      const scheduleState = job.schedule?.state ?? "Disabled";
      const successiveFailures = status.countSuccessiveCompleteFailures ?? 0;

      return {
        spId: sp.id,
        appId: sp.appId,
        displayName: sp.displayName,
        publisherName: sp.publisherName,
        appEnabled: sp.accountEnabled,

        jobId: job.id,
        templateId,
        connectorKind,
        health: evaluateHealth({
          statusCode,
          scheduleState,
          lastSuccessAt,
          successiveFailures,
          appEnabled: sp.accountEnabled,
          assignedPrincipals,
          connectorKind,
          now,
        }),

        statusCode,
        scheduleState,
        scheduleInterval: job.schedule?.interval ?? null,
        quarantineReason: status.quarantine?.reason ?? null,
        troubleshootingUrl: status.troubleshootingUrl ?? null,

        lastExecutionAt: parseGraphDate(status.lastExecution?.timeEnded),
        lastExecutionState: status.lastExecution?.state ?? null,
        lastSuccessAt,
        successiveFailures,

        synchronizedEntryCounts: (status.synchronizedEntryCountByType ?? []).map((e) => ({
          type: e.key,
          count: e.value,
        })),
        assignedPrincipals,
      };
    })
  );

  return { connections, diagnostics };
}

// ── React Query hook ────────────────────────────────────────────────────

/**
 * Lists every SCIM / provisioning connection in the tenant.
 *
 * Loads ONCE per tenant and session (staleTime: Infinity) — discovery costs
 * one Graph request per application service principal, which is expensive on
 * large tenants. Refresh is the manual button, same contract as the
 * Enterprise Apps page.
 */
export function useScimConnections() {
  const graphFetch = useGraphFetch();
  const queryClient = useQueryClient();
  const tenantKey = useActiveTenantKey();

  // Tenant-scoped key: each connected tenant keeps its own cached snapshot
  const queryKey = useMemo(() => ["scimConnections", tenantKey] as const, [tenantKey]);

  const { data, isLoading, isRefetching, error, dataUpdatedAt } = useQuery({
    queryKey,
    queryFn: () => fetchScimConnections(graphFetch),
    staleTime: Infinity,
    gcTime: Infinity,
    // No placeholderData: on a tenant switch it would show the OLD tenant's
    // connections as if they were current.
  });

  const refetch = useCallback(() => {
    queryClient.invalidateQueries({ queryKey });
  }, [queryClient, queryKey]);

  return {
    connections: data?.connections ?? [],
    diagnostics: data?.diagnostics ?? [],
    isLoading,
    isRefetching,
    error: error ? getErrorMessage(error) : null,
    dataUpdatedAt,
    refetch,
  };
}

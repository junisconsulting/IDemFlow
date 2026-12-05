import { useCallback, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useGraphFetch } from "@/hooks/useGraphFetch";
import { useActiveTenantKey, useTenantContext } from "@/contexts/TenantContext";
import { CLOUDS } from "@/config/clouds";
import { getErrorMessage } from "@/lib/errors";
import { fetchApiCatalog, fetchRoleOptions } from "@/lib/access/resolvers/permissionCheck";
import { readWatchedRights } from "@/lib/access/resolvers/permissionWatch";
import type { PermissionCheckRequest } from "@/types/permissionCheck";

/** Picker data changes rarely; five minutes keeps a tenant's catalogs warm. */
const CATALOG_STALE_MS = 5 * 60 * 1000;

/** The permissions one API publishes, read once an API is picked. */
export function useApiCatalog(appId: string | null) {
  const graphFetch = useGraphFetch();
  const tenantKey = useActiveTenantKey();
  return useQuery({
    queryKey: ["permissionCheckCatalog", tenantKey, appId],
    enabled: appId !== null,
    staleTime: CATALOG_STALE_MS,
    queryFn: () => fetchApiCatalog(graphFetch, appId!),
  });
}

/** Every directory role definition, read once the Entra roles category is open. */
export function useRoleOptions(enabled: boolean) {
  const graphFetch = useGraphFetch();
  const tenantKey = useActiveTenantKey();
  return useQuery({
    queryKey: ["permissionCheckRoles", tenantKey],
    enabled,
    staleTime: CATALOG_STALE_MS,
    queryFn: () => fetchRoleOptions(graphFetch),
  });
}

/**
 * One Permission Check run, over one or more requests: the picker's
 * selection, or every entry of a watch opened from its mail — merged into one
 * result the way the watch itself reads them.
 *
 * A run starts only through `run()`: the query stays disabled until the admin
 * presses the button, so changing the selection reads nothing. The submitted
 * requests are bound to the tenant they were started in — a tenant switch
 * clears them instead of silently re-running the old selection against
 * another tenant.
 */
export function usePermissionCheck() {
  const graphFetch = useGraphFetch();
  const queryClient = useQueryClient();
  const tenantKey = useActiveTenantKey();
  const { activeTenant } = useTenantContext();
  // Group members and owners are read from beta — resolve its host per cloud.
  const betaBase = CLOUDS[activeTenant?.cloud ?? "global"].graphBetaUrl;

  const [submitted, setSubmitted] = useState<{ tenantKey: string; requests: PermissionCheckRequest[] } | null>(null);
  // Every run() gets the next id: a read it replaced — the same selection run
  // again, another selection, or one left behind by a tenant switch — keeps
  // running in the background, and its messages must not reach the loading
  // line. A ref, read when the read starts: the refetch run() triggers starts
  // before the re-render, with the previous render's queryFn.
  const runId = useRef(0);
  const [progress, setProgress] = useState<string | null>(null);
  // A tenant switch drops the submitted run, so switching back never starts it
  // again without a click (React's adjust-state-during-render pattern).
  if (submitted && submitted.tenantKey !== tenantKey) setSubmitted(null);
  const requests = submitted?.tenantKey === tenantKey ? submitted.requests : null;
  const queryKey = useMemo(() => ["permissionCheck", tenantKey, requests] as const, [tenantKey, requests]);

  const query = useQuery({
    queryKey,
    enabled: requests !== null,
    // A result is the snapshot the admin asked for; running again refreshes it.
    staleTime: Infinity,
    queryFn: () => {
      const id = runId.current;
      return readWatchedRights(graphFetch, betaBase, requests!, {
        skipActivations: false,
        onProgress: (message) => {
          if (id === runId.current) setProgress(message);
        },
      });
    },
  });

  const run = useCallback(
    (next: PermissionCheckRequest[]) => {
      runId.current += 1;
      setProgress(null);
      setSubmitted({ tenantKey, requests: next });
      // The same selection again means a fresh read, not the cached snapshot.
      void queryClient.invalidateQueries({ queryKey: ["permissionCheck", tenantKey, next] });
    },
    [queryClient, tenantKey],
  );

  return {
    requests,
    result: query.data ?? null,
    isRunning: query.isFetching,
    error: query.error ? getErrorMessage(query.error) : null,
    progress,
    run,
  };
}

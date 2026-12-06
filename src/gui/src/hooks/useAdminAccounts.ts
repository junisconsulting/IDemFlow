import { useCallback, useMemo } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useGraphFetch } from "@/hooks/useGraphFetch";
import { useT0Protection } from "@/hooks/useT0Protection";
import { fetchRoleHolders } from "@/hooks/useCloudUsers";
import { useActiveTenantKey } from "@/contexts/TenantContext";
import { getErrorMessage } from "@/lib/errors";
import { adminRolesFrom } from "@/lib/users/adminRoles";
import type { AdminRoles, CloudUser } from "@/types/cloudUser";

/**
 * The admin accounts by their roles (ADR 0027) for the Users list and the
 * start page: T0 Protection's account rows, read from its cached directory
 * facts without the Azure part (no ARM read, no sign-in prompt), plus the
 * role holders `users` does not hold, read by id: the synced accounts the
 * cloud-only list leaves out. `users` is the loaded list, undefined while it
 * loads or failed. Stays "loading" until both reads are done, so a count never
 * jumps. Only synced holders become extra rows: a cloud-only holder the cached
 * list misses (created since) appears with the list's next Refresh.
 */
export function useAdminAccounts(users: readonly CloudUser[] | undefined): {
  roles: AdminRoles;
  /** Re-reads the role holders outside the list; the roles keep T0 Protection's cache (shared budget). */
  refetch: () => void;
} {
  const graphFetch = useGraphFetch();
  const tenantKey = useActiveTenantKey();
  const queryClient = useQueryClient();
  const t0 = useT0Protection({ skipAzure: true });

  const base: AdminRoles = useMemo(() => {
    if (t0.protection) return adminRolesFrom(t0.protection);
    if (t0.error && !t0.isFetching) return { state: "failed", reason: getErrorMessage(t0.error) };
    return { state: "loading" };
  }, [t0.protection, t0.error, t0.isFetching]);

  // Sorted and joined, so a patch of the users cache that misses no other
  // holder keeps the same value and nothing downstream rebuilds.
  const missingKey = useMemo(() => {
    if (!users || base.state !== "ok") return undefined;
    const listed = new Set(users.map((u) => u.id));
    return [...base.reasons.keys()].filter((id) => !listed.has(id)).sort().join(",");
  }, [users, base]);
  const missing = useMemo(() => (missingKey === undefined ? undefined : missingKey.split(",").filter(Boolean)), [missingKey]);

  const holders = useQuery({
    queryKey: ["adminRoleHolders", tenantKey, missing],
    queryFn: () => fetchRoleHolders(graphFetch, missing ?? []),
    enabled: missing !== undefined && missing.length > 0,
    staleTime: Infinity,
  });

  const roles: AdminRoles = useMemo(() => {
    if (base.state !== "ok" || missing === undefined) return base.state === "ok" ? { state: "loading" } : base;
    if (missing.length === 0) return base;
    if (holders.data) return { ...base, extraUsers: holders.data.filter((u) => u.synced) };
    if (holders.error)
      return {
        ...base,
        gaps: [...base.gaps, `Accounts with T0/T1 roles outside the cloud-only list: ${getErrorMessage(holders.error)}`],
      };
    return { state: "loading" };
  }, [base, missing, holders.data, holders.error]);

  const refetch = useCallback(
    () => void queryClient.invalidateQueries({ queryKey: ["adminRoleHolders", tenantKey] }),
    [queryClient, tenantKey]
  );

  return { roles, refetch };
}

import { useQuery } from "@tanstack/react-query";
import { useGraphFetch } from "@/hooks/useGraphFetch";
import { useActiveTenantKey } from "@/contexts/TenantContext";
import { readCustomRoleVerdicts } from "@/lib/tiering/customRoleReads";

/**
 * The one read of the tenant's custom roles and their consent policies
 * (ADR 0025), cached per tenant and shared by T0 Protection, Role Assignments
 * and Role Classification, so the three tiering pages never read it twice.
 * The read never throws: a failure is its `Read`'s reason.
 */
export function useCustomRoleVerdicts() {
  const tenantKey = useActiveTenantKey();
  const graphFetch = useGraphFetch();
  return useQuery({
    queryKey: ["customRoleVerdicts", tenantKey],
    queryFn: () => readCustomRoleVerdicts(graphFetch),
    staleTime: 5 * 60 * 1000,
  });
}

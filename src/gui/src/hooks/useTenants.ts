import { useCallback, useEffect, useState } from "react";
import { getAuthConfig } from "@/config/runtimeConfig";
import { adminFetch } from "@/lib/adminApi";
import type {
  ConnectedTenant,
  NewTenantInput,
  TenantUpdateInput,
} from "@/types/tenant";

/** Extract a user-facing message from a failed /api/tenants response. */
async function readApiError(res: Response, fallback: string): Promise<string> {
  try {
    const body = await res.json();
    if (body && typeof body.error === "string") return body.error;
  } catch {
    /* response had no JSON body — fall through to the generic message */
  }
  return fallback;
}

/**
 * Connected-tenant registry hook.
 *
 * Talks to the backend /api/tenants endpoints. On mount it bootstraps
 * the home tenant (POST /api/tenants/ensure-home) — in local dev the
 * backend cannot see the frontend's tenant id, so the frontend supplies
 * it from the resolved auth config. `ensure-home` is idempotent and
 * returns the full connected-tenant list, so a single call both
 * bootstraps the home record and loads the list.
 *
 * Manual state management (useState + useCallback + useEffect) per the
 * frontend data-fetching convention.
 */
export function useTenants() {
  const [tenants, setTenants] = useState<ConnectedTenant[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setIsLoading(true);
    setError(null);
    try {
      let homeId = "";
      let homeClientId = "";
      try {
        const cfg = getAuthConfig();
        homeId = cfg.tenantId;
        homeClientId = cfg.clientId;
      } catch {
        /* auth config not resolved yet — bootstrap is skipped, GET only */
      }

      const res = homeId
        ? await adminFetch("/api/tenants/ensure-home", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ id: homeId, clientId: homeClientId }),
          })
        : await adminFetch("/api/tenants");

      if (!res.ok) {
        setError(await readApiError(res, "Could not load connected tenants."));
        return;
      }
      const data = await res.json();
      setTenants(Array.isArray(data.tenants) ? data.tenants : []);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Could not load connected tenants.",
      );
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  /** Add a new connected tenant. Throws with a user-facing message on failure. */
  const addTenant = useCallback(
    async (input: NewTenantInput): Promise<ConnectedTenant> => {
      const res = await adminFetch("/api/tenants", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(input),
      });
      if (!res.ok) {
        throw new Error(await readApiError(res, "Could not add the tenant."));
      }
      const { tenant } = await res.json();
      setTenants((prev) => [...prev, tenant]);
      return tenant;
    },
    [],
  );

  /** Update an existing connected tenant. Throws on failure. */
  const updateTenant = useCallback(
    async (id: string, input: TenantUpdateInput): Promise<ConnectedTenant> => {
      const res = await adminFetch(`/api/tenants/${id}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(input),
      });
      if (!res.ok) {
        throw new Error(await readApiError(res, "Could not update the tenant."));
      }
      const { tenant } = await res.json();
      setTenants((prev) => prev.map((t) => (t.id === id ? tenant : t)));
      return tenant;
    },
    [],
  );

  /** Remove a connected tenant. Throws on failure (e.g. the home tenant). */
  const removeTenant = useCallback(async (id: string): Promise<void> => {
    const res = await adminFetch(`/api/tenants/${id}`, { method: "DELETE" });
    if (!res.ok) {
      throw new Error(await readApiError(res, "Could not remove the tenant."));
    }
    setTenants((prev) => prev.filter((t) => t.id !== id));
  }, []);

  return {
    tenants,
    isLoading,
    error,
    refetch: load,
    addTenant,
    updateTenant,
    removeTenant,
  };
}

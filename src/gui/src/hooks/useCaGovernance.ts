import { useCallback, useMemo } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { CaGovernanceEnvelope, CaTenantGovernance } from "@/types/caGovernance";
import { useCaNamingSchema } from "@/hooks/useNamingConvention";
import { adminFetch, refusalMessage } from "@/lib/adminApi";
import { caGovernanceHold } from "@/lib/baselines/caGovernanceInjector";

/**
 * useCaGovernance — the per-tenant Conditional Access desired state.
 *
 * Mirrors usePostureOverrides (backend-persisted, TanStack-cached, the
 * server's canonical response written back into the cache so every hook
 * instance in the tab stays in sync) with one structural difference: the
 * store is keyed by tenant id.
 *
 * That key is not optional. A snapshot is a set of real policy bodies
 * full of group, location and application GUIDs that exist in exactly
 * one directory, and break-glass account ids are just as tenant-bound.
 * Sharing either across tenants would report every policy as drifted.
 * The whole tree is fetched in one read and sliced by `forTenant`.
 */

const QUERY_KEY = ["ca-governance"] as const;

/** Stable empty result — see the memo in the hook. */
const EMPTY_TENANTS: Record<string, CaTenantGovernance> = {};

async function fetchCaGovernance(): Promise<CaGovernanceEnvelope> {
  const response = await adminFetch("/api/ca-governance");
  if (!response.ok) {
    // In the backend's own words: a missing role reads differently from a
    // broken store, and the checks repeat this sentence (caGovernanceHold).
    throw new Error(await refusalMessage(response));
  }
  return (await response.json()) as CaGovernanceEnvelope;
}

export function useCaGovernance() {
  const queryClient = useQueryClient();

  const query = useQuery({
    queryKey: QUERY_KEY,
    queryFn: fetchCaGovernance,
  });
  // Memoised against the query result, not rebuilt per render. `?? {}`
  // alone yields a fresh object every render, which makes `forTenant`
  // unstable — and `forTenant` sits in the dependency array of the
  // verify effect, so an unresolved or failing fetch would re-trigger
  // a verify after every completed verify: unbounded Graph reads.
  const namingSchema = useCaNamingSchema();

  const tenants = useMemo(
    () => query.data?.tenants ?? EMPTY_TENANTS,
    [query.data],
  );
  // Known = the last read answered. After a failed refetch TanStack keeps the
  // old data but leaves success, so that counts as unknown too.
  const known = query.isSuccess;
  const hold = caGovernanceHold({ known, isLoading: query.isPending, error: query.error });

  /**
   * Merge one tenant's config. Only the keys present in `patch` are
   * written — three independent writers (break-glass declaration,
   * naming schema, snapshot upload) share one tenant entry, and a full
   * replace would let each clobber the others. An explicit `null`
   * clears a key, which is how a snapshot or schema override is removed.
   */
  const mutation = useMutation({
    mutationFn: async (vars: {
      tenantId: string;
      patch: Partial<Record<keyof CaTenantGovernance, unknown>>;
    }) => {
      // Admin-gated: this is the desired state the CA checks verify against.
      const response = await adminFetch(
        `/api/ca-governance/${encodeURIComponent(vars.tenantId)}`,
        {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(vars.patch),
        },
      );
      if (!response.ok) throw new Error(await refusalMessage(response));
      return (await response.json()) as CaGovernanceEnvelope;
    },
    onSuccess: (saved) => {
      queryClient.setQueryData(QUERY_KEY, saved);
    },
  });
  const { mutateAsync } = mutation;

  /**
   * Refuses while the store is unknown: the break-glass toggle sends the whole
   * list it computed from what it read, so a list built from an unread store
   * would replace the declared accounts with one checkbox's worth.
   */
  const save = useCallback(
    async (
      tenantId: string,
      patch: Partial<Record<keyof CaTenantGovernance, unknown>>,
    ) => {
      if (hold) throw new Error(hold);
      await mutateAsync({ tenantId, patch });
    },
    [hold, mutateAsync],
  );

  /**
   * One tenant's stored config, plus the instance-wide naming schema.
   *
   * Mixing the schema in here rather than at the three call sites of
   * `applyCaGovernanceToPosture` keeps `useSettings()` out of the
   * state-free baselines engine, and means adding a fourth call site
   * cannot forget it. The same holds for the unread store: `unreadable`
   * replaces the stored keys, and every CA check reports it instead of
   * "not configured".
   */
  const forTenant = useCallback(
    (tenantId: string): CaTenantGovernance =>
      hold
        ? { namingSchema, unreadable: hold }
        : { ...(tenants[tenantId] ?? {}), namingSchema },
    [tenants, namingSchema, hold],
  );

  return {
    tenants,
    forTenant,
    save,
    /** The backend answered and `tenants` is its answer. */
    known,
    /** The first read has not finished yet. */
    isLoading: query.isPending,
    /** Why the store is not known (reading, or the refusal), or null. */
    hold,
    isSaving: mutation.isPending,
    error: query.error,
  };
}

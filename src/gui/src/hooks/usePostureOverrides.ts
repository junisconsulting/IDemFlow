import { useCallback } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { getErrorMessage } from "@/lib/errors";
import { adminFetch, refusalMessage } from "@/lib/adminApi";
import type {
  PostureOverrides,
  PostureOverridesMap,
  ResourceOverride,
} from "@/lib/baselines/postureOverrides";
import type { ActivePostureMap } from "@/lib/baselines/activePostures";

/**
 * usePostureOverrides — tenant-shared admin customisations on top of
 * the opinionated `desired` payloads.
 *
 * Storage lives behind the Express backend (`/api/posture-overrides`)
 * so all admins see the same effective state. TanStack Query holds the
 * map in its shared cache, which is also what keeps every hook instance
 * in the tab in sync: a save writes the server's canonical response
 * back into the cache via setQueryData, and the catalog card reflects
 * overrides saved in the customize sheet open above it without any
 * custom event plumbing.
 */

/** Shared with useActivePostures, which reads the same store. */
export const QUERY_KEY = ["posture-overrides"] as const;

/** Backend response shape — matches what server.cjs writes to disk */
export interface PostureOverridesEnvelope {
  version: number;
  overrides: PostureOverridesMap;
  /** The active posture per category; read by useActivePostures. */
  activePostures?: ActivePostureMap;
}

/** Strip empty branches so the persisted map stays clean */
function pruneEmptyBranches(map: PostureOverridesMap): PostureOverridesMap {
  const result: PostureOverridesMap = {};
  for (const [categoryId, postures] of Object.entries(map)) {
    const prunedPostures: Record<string, PostureOverrides> = {};
    for (const [postureId, resources] of Object.entries(postures)) {
      const prunedResources: PostureOverrides = {};
      for (const [endpoint, override] of Object.entries(resources)) {
        if (override && Object.keys(override).length > 0) {
          prunedResources[endpoint] = override;
        }
      }
      if (Object.keys(prunedResources).length > 0) {
        prunedPostures[postureId] = prunedResources;
      }
    }
    if (Object.keys(prunedPostures).length > 0) {
      result[categoryId] = prunedPostures;
    }
  }
  return result;
}

/**
 * Read the instance's overrides. Any non-OK answer throws in the backend's
 * own words (a refused sign-in reads differently from a broken store), so
 * the query ends in error and the map stays unknown rather than empty.
 */
export async function fetchPostureOverrides(): Promise<PostureOverridesEnvelope> {
  const response = await adminFetch("/api/posture-overrides");
  if (!response.ok) {
    throw new Error(await refusalMessage(response));
  }
  return (await response.json()) as PostureOverridesEnvelope;
}

/**
 * Stable stand-in while the map is unknown. A fresh `{}` per render would
 * give `map` and the lookups a new identity on every render, and the drift
 * hooks that depend on them would re-verify the tenant in a loop.
 */
const NO_OVERRIDES: PostureOverridesMap = {};

export function usePostureOverrides() {
  const queryClient = useQueryClient();

  const query = useQuery({
    queryKey: QUERY_KEY,
    queryFn: fetchPostureOverrides,
  });
  const map: PostureOverridesMap = query.data?.overrides ?? NO_OVERRIDES;
  // Known = the last read answered. After a failed refetch TanStack keeps
  // the old data but leaves success, so that counts as unknown too.
  const known = query.isSuccess;

  /** PUT the full map; the server's canonical response feeds the cache. */
  const mutation = useMutation({
    mutationFn: async (next: PostureOverridesMap) => {
      // Admin-gated: overrides change what every admin applies.
      const response = await adminFetch("/api/posture-overrides", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ version: 1, overrides: pruneEmptyBranches(next) }),
      });
      if (!response.ok) throw new Error(await refusalMessage(response));
      return (await response.json()) as PostureOverridesEnvelope;
    },
    onSuccess: (saved) => {
      queryClient.setQueryData(QUERY_KEY, saved);
    },
  });
  const { mutateAsync } = mutation;

  /**
   * Every setter routes through here. The PUT replaces the whole overrides
   * slice, so a map built from an unread store would wipe every other
   * category's customisations — refuse instead of saving.
   */
  const persist = useCallback(
    async (next: PostureOverridesMap) => {
      if (!known) {
        throw new Error(
          "This instance's customisations have not been read, and saving now would delete every other one. Reload the page and try again.",
        );
      }
      await mutateAsync(next);
    },
    [known, mutateAsync],
  );

  /** Lookup — returns the resource overrides for a posture, or `{}` */
  const getOverridesForPosture = useCallback(
    (categoryId: string, postureId: string): PostureOverrides => {
      return map[categoryId]?.[postureId] ?? {};
    },
    [map],
  );

  /** Lookup — single resource override, or `{}` */
  const getResourceOverride = useCallback(
    (
      categoryId: string,
      postureId: string,
      graphEndpoint: string,
    ): ResourceOverride => {
      return map[categoryId]?.[postureId]?.[graphEndpoint] ?? {};
    },
    [map],
  );

  /**
   * Replace (or clear) the override for a single resource. Pass an
   * empty object to clear.
   *
   * IMPORTANT: do NOT call this inside a loop to save multiple
   * resources of the same posture. Each call captures `map` from the
   * closure at definition time, so consecutive awaited calls would
   * race and the later writes would overwrite earlier ones with
   * stale state. Use `setPostureOverrides` for multi-resource saves.
   */
  const setResourceOverride = useCallback(
    async (
      categoryId: string,
      postureId: string,
      graphEndpoint: string,
      override: ResourceOverride,
    ) => {
      const next: PostureOverridesMap = {
        ...map,
        [categoryId]: {
          ...(map[categoryId] ?? {}),
          [postureId]: {
            ...(map[categoryId]?.[postureId] ?? {}),
            [graphEndpoint]: override,
          },
        },
      };
      await persist(next);
    },
    [map, persist],
  );

  /**
   * Atomic save for ALL resource overrides under one (category, posture)
   * pair. Used by the Customize sheet, which builds the complete set
   * of resource overrides from its editor state and persists them in
   * one shot.
   *
   * Why this exists: an earlier implementation looped over
   * `setResourceOverride`, which lost overrides because each iteration
   * captured the pre-save `map` snapshot in its closure. Persisting
   * the whole posture block in one PUT side-steps the closure race
   * entirely.
   *
   * Pass an empty `endpointOverrides` object to clear every override
   * on this (category, posture); pruning happens server-side.
   */
  const setPostureOverrides = useCallback(
    async (
      categoryId: string,
      postureId: string,
      endpointOverrides: PostureOverrides,
    ) => {
      const next: PostureOverridesMap = { ...map };
      const categoryBlock = { ...(next[categoryId] ?? {}) };
      // Replace the entire posture block in one shot — any endpoint
      // not present in `endpointOverrides` is treated as cleared.
      categoryBlock[postureId] = endpointOverrides;
      next[categoryId] = categoryBlock;
      await persist(next);
    },
    [map, persist],
  );

  /** Convenience: clear every override for one (category, posture) pair */
  const clearPostureOverrides = useCallback(
    async (categoryId: string, postureId: string) => {
      const next: PostureOverridesMap = { ...map };
      if (next[categoryId]) {
        next[categoryId] = { ...next[categoryId] };
        delete next[categoryId][postureId];
      }
      await persist(next);
    },
    [map, persist],
  );

  return {
    map,
    /** The map is the backend's answer; false while loading or after a failed read. */
    known,
    isLoading: query.isLoading,
    isSaving: mutation.isPending,
    error: query.error
      ? getErrorMessage(query.error)
      : mutation.error
        ? getErrorMessage(mutation.error)
        : null,
    getOverridesForPosture,
    getResourceOverride,
    setResourceOverride,
    setPostureOverrides,
    clearPostureOverrides,
  };
}

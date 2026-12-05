import { useCallback, useEffect, useMemo } from "react";
import { toast } from "sonner";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { adminFetch, refusalMessage } from "@/lib/adminApi";
import { getErrorMessage } from "@/lib/errors";
import { POSTURE_CATALOG } from "@/lib/baselines/postureCatalog";
import {
  resolveActivePostures,
  type ActivePostureMap,
} from "@/lib/baselines/activePostures";
import {
  QUERY_KEY,
  fetchPostureOverrides,
  type PostureOverridesEnvelope,
} from "@/hooks/usePostureOverrides";

/**
 * Push the active-posture map to the server store (posture-overrides.json).
 * The PUT is slice-merging: sending only `activePostures` leaves the
 * `overrides` slice untouched. The choice is instance-wide, so the backend
 * accepts it from IDemFlow administrators only. Null when the backend is
 * unreachable.
 */
async function pushToServer(map: ActivePostureMap): Promise<Response | null> {
  try {
    return await adminFetch("/api/posture-overrides", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ version: 1, activePostures: map }),
    });
  } catch {
    return null;
  }
}

/**
 * Stable stand-in while the map is unknown. A fresh `{}` per render would give
 * the effective map a new identity on every render, and the drift hooks that
 * depend on it would re-verify the tenant in a loop.
 */
const NO_CHOICES: ActivePostureMap = {};

/**
 * Per-category active-posture state, persisted server-side in
 * posture-overrides.json (shared across admins and portable with the
 * instance's JSON files). It reads the same TanStack query as
 * usePostureOverrides, so the store is read once and every component in the
 * tab shows the same map, including a change made in the card beside it.
 */
export function useActivePostures() {
  const queryClient = useQueryClient();
  const query = useQuery({ queryKey: QUERY_KEY, queryFn: fetchPostureOverrides });
  const stored = query.data?.activePostures ?? NO_CHOICES;
  // Known = the last read answered. After a failed refetch TanStack keeps the
  // old data but leaves success, so that counts as unknown too.
  const known = query.isSuccess;

  // A failed read is said out loud: the page then shows the default postures,
  // which no other admin and no drift report sees, and holds every fix. The
  // toast id keeps the several components using this hook to one toast.
  useEffect(() => {
    if (!query.error) return;
    toast.error("The active baseline postures could not be read.", {
      id: "active-postures-refused",
      description: `${getErrorMessage(query.error).replace(/\.?$/, ".")} Until then this page shows the default postures, and fixing drift is held.`,
      duration: 15_000,
    });
  }, [query.error]);

  // Memoise the effective map so its identity is stable across renders.
  // Without this, every render creates a fresh object, which propagates
  // into downstream useCallbacks (e.g. useUnifiedDriftStatus.refresh) and
  // triggers infinite re-render loops via their useEffect dependencies.
  const effectiveMap = useMemo(() => resolveActivePostures(stored), [stored]);

  /**
   * Show the new choice at once and store it on the server. When the save
   * fails — refused (not an IDemFlow administrator) or not persisted — the
   * server's state is read back and wins: otherwise this tab would verify
   * against a posture that every other admin and the drift report never see.
   * Re-reading rather than restoring the previous map keeps it right however
   * the answers to several quick clicks arrive. The PUT carries every
   * category's choice, so the map is read fresh first: a copy cached in this
   * tab would undo a choice another tab or admin made since, and one built
   * from the defaults would overwrite them all. No fresh read, no save.
   */
  const setActivePosture = useCallback(
    async (categoryId: string, postureId: string) => {
      // A read still in flight would otherwise land the older map over this choice.
      await queryClient.cancelQueries({ queryKey: QUERY_KEY });
      let current: ActivePostureMap;
      try {
        const fresh = await queryClient.fetchQuery({ queryKey: QUERY_KEY, queryFn: fetchPostureOverrides, staleTime: 0 });
        current = fresh.activePostures ?? {};
      } catch (err) {
        toast.error("The posture was not changed.", {
          id: "active-posture-not-saved",
          description: `This instance's posture choices could not be read (${getErrorMessage(err)}), and saving without them would overwrite every other category's choice. Try again.`,
        });
        return;
      }
      const next = { ...current, [categoryId]: postureId };
      queryClient.setQueryData<PostureOverridesEnvelope>(QUERY_KEY, (old) =>
        old ? { ...old, activePostures: next } : old,
      );
      const res = await pushToServer(next);
      if (res?.ok) {
        queryClient.setQueryData(QUERY_KEY, (await res.json()) as PostureOverridesEnvelope);
        return;
      }
      toast.error("The posture was not saved.", {
        id: "active-posture-not-saved",
        description: res ? await refusalMessage(res) : "IDemFlow's backend is not reachable.",
      });
      await queryClient.invalidateQueries({ queryKey: QUERY_KEY });
    },
    [queryClient],
  );

  /**
   * Resolve the effective active posture for a category id. Returns
   * null when the category id is unknown — defensive programming for
   * routing parameters.
   */
  const getActivePosture = useCallback(
    (categoryId: string) => {
      const category = POSTURE_CATALOG.find((c) => c.id === categoryId);
      if (!category) return null;
      const postureId = effectiveMap[category.id];
      const posture = category.postures.find((p) => p.id === postureId);
      return posture ? { category, posture } : null;
    },
    [effectiveMap],
  );

  return {
    /** Effective map: every category id → its current active posture id */
    activePostureIds: effectiveMap,
    /** `activePostureIds` is the server's answer, not the defaults. */
    known,
    isLoading: query.isLoading,
    setActivePosture,
    getActivePosture,
  };
}

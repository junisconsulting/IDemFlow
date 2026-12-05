import { useEffect, useRef, useState } from "react";
import { useQueryClient, type QueryKey } from "@tanstack/react-query";
import { notifyGraphRefusal } from "@/lib/graphErrorToast";

/** Progress of a background enrichment run */
export interface EnrichmentProgress {
  done: number;
  total: number;
  isRunning: boolean;
}

interface BackgroundEnrichmentOptions<TSnapshot, TPatch> {
  /** The list query whose cached rows get enriched. */
  queryKey: QueryKey;
  /** That query's dataUpdatedAt — a run starts only on a real fetch. */
  dataUpdatedAt: number;
  /** Ids of the rows in `snapshot` whose enrichment is still pending. */
  pendingIds: (snapshot: TSnapshot) => string[];
  /** Rows read per chunk. Each chunk lands as ONE cache patch, so this also
   *  bounds how often the list re-renders while the run progresses. */
  chunkSize: number;
  /** Rows past this many are not read; they get `unreadPatch` instead. */
  maxRows: number;
  /** The "unknown" patch: rows past the cap, and rows of a failed chunk. It
   *  must make `pendingIds` drop them, or the next run would retry forever. */
  unreadPatch: TPatch;
  /** Read one chunk; a patch per id. Unknown values must be expressed in the
   *  patch — never as "none". */
  enrichChunk: (ids: string[]) => Promise<Map<string, TPatch>>;
  /** Merge patches into the snapshot, immutably. */
  applyPatches: (snapshot: TSnapshot, patches: Map<string, TPatch>) => TSnapshot;
}

/**
 * Fill per-row fields of an already rendered list in the background: the
 * table shows the list at once and the enriched columns fill in, chunk by
 * chunk, as their reads land. Used where the relationships cannot ride along
 * on the list read — the Groups and Users lists must stay advanced queries,
 * which reject `$expand`.
 *
 * Invariants both callers rely on (they were learned the hard way in the
 * Groups page, where this loop started):
 * - Every patch preserves the list's `dataUpdatedAt`, so the effect re-runs
 *   only on a real fetch (initial, refetch, key change), never on its own
 *   patches — and callers' own targeted patches must preserve it too.
 * - One run per hook instance at a time; a key change cancels it.
 * - A failed chunk becomes `unreadPatch` (unknown) for the rest of the run,
 *   and a 401/403 reaches the refusal toast — it runs in an effect, outside
 *   the query boundary that would otherwise show it.
 * - The callbacks are read from a ref: passing inline functions does not
 *   restart (and so does not cancel) a run on every render.
 */
export function useBackgroundEnrichment<TSnapshot, TPatch>(
  options: BackgroundEnrichmentOptions<TSnapshot, TPatch>
): EnrichmentProgress {
  const queryClient = useQueryClient();
  const { queryKey, dataUpdatedAt } = options;
  const latest = useRef(options);
  latest.current = options;

  const [progress, setProgress] = useState<EnrichmentProgress>({
    done: 0,
    total: 0,
    isRunning: false,
  });
  const running = useRef(false);

  useEffect(() => {
    const snapshot = queryClient.getQueryData<TSnapshot>(queryKey);
    if (snapshot === undefined || dataUpdatedAt === 0) return;
    const { pendingIds, chunkSize, maxRows, unreadPatch } = latest.current;
    const pending = pendingIds(snapshot);
    if (pending.length === 0) {
      setProgress({ done: 0, total: 0, isRunning: false });
      return;
    }
    if (running.current) return;
    running.current = true;

    let cancelled = false;
    const capped = pending.slice(0, maxRows);
    setProgress({ done: 0, total: capped.length, isRunning: true });

    /** Patch the cached rows, keeping updatedAt so this effect does not re-fire. */
    const apply = (patches: Map<string, TPatch>) => {
      queryClient.setQueryData<TSnapshot>(
        queryKey,
        (prev) => (prev === undefined ? prev : latest.current.applyPatches(prev, patches)),
        { updatedAt: dataUpdatedAt }
      );
    };
    const markUnread = (ids: readonly string[]) =>
      apply(new Map(ids.map((id) => [id, unreadPatch])));

    (async () => {
      let done = 0;
      for (let i = 0; i < capped.length; i += chunkSize) {
        if (cancelled) return;
        const chunk = capped.slice(i, i + chunkSize);
        let patches: Map<string, TPatch>;
        try {
          patches = await latest.current.enrichChunk(chunk);
        } catch (err) {
          if (cancelled) return;
          notifyGraphRefusal(err);
          markUnread(capped.slice(i));
          break;
        }
        if (cancelled) return;
        apply(patches);
        done += chunk.length;
        setProgress({ done, total: capped.length, isRunning: done < capped.length });
      }
      // Rows past the cap (and after a failed chunk) are explicitly unknown,
      // so a later run does not treat them as pending again.
      if (!cancelled && pending.length > capped.length) markUnread(pending.slice(maxRows));
      if (!cancelled) setProgress((p) => ({ ...p, isRunning: false }));
      running.current = false;
    })();

    return () => {
      cancelled = true;
      running.current = false;
    };
  }, [queryClient, queryKey, dataUpdatedAt]);

  return progress;
}

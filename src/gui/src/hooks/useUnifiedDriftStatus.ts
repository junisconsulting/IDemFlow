import { useCallback, useEffect, useRef, useState } from "react";
import { useGraphFetch } from "@/hooks/useGraphFetch";
import { useActivePostures } from "@/hooks/useActivePostures";
import { usePostureOverrides } from "@/hooks/usePostureOverrides";
import {
  verifyAllCategories,
  type UnifiedCategoryDriftEntry,
} from "@/lib/baselines/verifyAllCategories";
import { postureChoicesSettled } from "@/lib/baselines/postureChoices";
import { useCaGovernance } from "@/hooks/useCaGovernance";
import { useActiveTenantId } from "@/contexts/TenantContext";
import { getErrorMessage } from "@/lib/errors";

export type { UnifiedCategoryDriftEntry };

/**
 * useUnifiedDriftStatus — drives the Drift Overview page.
 *
 * Verifies the currently-active posture for EVERY category in parallel,
 * giving the admin a single dashboard with sub-second freshness across
 * the entire tenant configuration surface. There is no background
 * polling cycle and no Microsoft-imposed cadence — every refresh is
 * one fan-out of direct Microsoft Graph reads using the admin's
 * delegated permissions.
 *
 * The fan-out itself is `verifyAllCategories` — shared with the backend's
 * scheduled drift report, so the mail and this page cannot disagree.
 * This hook adds the React state and the KPI totals.
 */

export interface UnifiedDriftStatus {
  entries: UnifiedCategoryDriftEntry[];
  /** Aggregate counts derived from `entries` for KPI cards */
  totals: {
    drifts: number;
    matches: number;
    missing: number;
    errors: number;
    /** Sum of all drifted properties across every entry */
    driftedProperties: number;
  };
  /** ISO-8601 of the most recent successful refresh */
  lastRefreshedAt: string | null;
  /**
   * Whether this result was verified on the instance's posture choices. False
   * when they were still unread or unreadable at refresh time: the drift is
   * then measured against the uncustomised postures and must not be applied.
   */
  verifiedOnKnownChoices: boolean;
}

export function useUnifiedDriftStatus() {
  const graphFetch = useGraphFetch();
  const postures = useActivePostures();
  const { activePostureIds } = postures;
  // Overrides participate in `refresh`'s identity so any save to the
  // override store automatically triggers a re-verify of the affected
  // category — the Drift Overview stays consistent with the persisted
  // desired state without admins having to hit Refresh.
  const overrides = usePostureOverrides();
  const { map: overridesMap, getOverridesForPosture } = overrides;
  // Same reasoning for the CA governance config: `forTenant` changes
  // identity whenever the store changes, so declaring a break-glass
  // account or uploading a snapshot re-verifies without a manual refresh.
  // The first verify also waits for that store: a run before it arrives
  // would report the CA checks as "reading" and be repeated moments later.
  const caGovernance = useCaGovernance();
  const { forTenant: caGovernanceForTenant } = caGovernance;
  const choicesSettled = postureChoicesSettled([postures, overrides, caGovernance]);
  const activeTenantId = useActiveTenantId();

  const [status, setStatus] = useState<UnifiedDriftStatus | null>(null);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Each run takes the next number; only the latest may write, so a verify
  // overtaken by a newer one (the choices or the CA config changed while it
  // ran) never replaces the newer answer.
  const runSeq = useRef(0);

  /**
   * Fan out verifies for every category's active posture against the
   * active tenant. Per-entry failures land in `errorMessage` so one
   * broken category doesn't poison the rest (see verifyAllCategories).
   *
   * Resolves to the status this run wrote, or null when a newer run
   * overtook it or the verify failed — the config export builds its file
   * from exactly the run the page then shows.
   */
  const refresh = useCallback(async (): Promise<UnifiedDriftStatus | null> => {
    const run = ++runSeq.current;
    setIsRefreshing(true);
    setError(null);
    try {
      const entries = await verifyAllCategories(graphFetch, {
        activePostureIds,
        overridesFor: getOverridesForPosture,
        caConfig: caGovernanceForTenant(activeTenantId),
      });
      if (run !== runSeq.current) return null;

      // Aggregate KPI counts. Resource-level statuses are summed across
      // every category so the dashboard math is consistent with the
      // per-category breakdown.
      const totals = entries.reduce(
        (acc, entry) => {
          // Category-level failure (e.g. unknown posture id, hook crash)
          // counts as one error and contributes nothing else to the totals.
          if (!entry.result) {
            acc.errors += 1;
            return acc;
          }
          for (const r of entry.result.resources) {
            if (r.status === "drifts") acc.drifts++;
            else if (r.status === "matches") acc.matches++;
            else if (r.status === "missing") acc.missing++;
            else if (r.status === "error" && !r.licenseRequired) acc.errors++;
          }
          acc.driftedProperties += entry.result.totalDriftedProperties;
          return acc;
        },
        { drifts: 0, matches: 0, missing: 0, errors: 0, driftedProperties: 0 },
      );

      const next: UnifiedDriftStatus = {
        entries,
        totals,
        lastRefreshedAt: new Date().toISOString(),
        verifiedOnKnownChoices: postures.known && overrides.known,
      };
      setStatus(next);
      return next;
    } catch (err) {
      if (run === runSeq.current) setError(getErrorMessage(err));
      return null;
    } finally {
      if (run === runSeq.current) setIsRefreshing(false);
    }
  }, [
    graphFetch,
    activePostureIds,
    overridesMap,
    getOverridesForPosture,
    postures.known,
    overrides.known,
    caGovernanceForTenant,
    activeTenantId,
  ]);

  /**
   * Run once the posture choices are settled (read, or definitively
   * unreadable) and again whenever they change (a posture picked on the
   * Baselines page → shared posture query → activePostureIds update →
   * re-verify). Never on "still reading": that run would measure the
   * uncustomised postures.
   */
  useEffect(() => {
    if (choicesSettled) void refresh();
  }, [refresh, choicesSettled]);

  // Waiting for the choices counts as refreshing, so the page shows its
  // skeleton and keeps Refresh disabled instead of a blank screen.
  return {
    status,
    isRefreshing: isRefreshing || !choicesSettled,
    error,
    refresh,
  };
}

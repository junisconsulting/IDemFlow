import { useState, useCallback, useEffect, useRef } from "react";
import { useGraphFetch } from "@/hooks/useGraphFetch";
import { PIM_READ_SCOPES } from "@/config/authConfig";
import { getErrorMessage } from "@/lib/errors";
import { adminFetch, refusalMessage } from "@/lib/adminApi";
import { useIsIdemflowAdmin } from "@/hooks/useIsIdemflowAdmin";
import { useActiveTenantId } from "@/contexts/TenantContext";
import type { PimActivationRecord } from "@/types/pim";

/**
 * Hook for the durable "last PIM activation" history.
 *
 * The problem this solves: Microsoft Graph only keeps
 * `roleAssignmentScheduleRequests` for ~30 days, so it cannot answer
 * "when did this admin last activate this role" once the activation is
 * older than a month. That makes the 90/180-day staleness signal on the
 * PIM Overview page impossible from Graph alone.
 *
 * The fix (option C): on every load this hook
 *   1. reads the durable history the backend has accumulated so far,
 *   2. pulls the last ~30 days of self-activations from Graph,
 *   3. POSTs those observations to the backend, which merges them in
 *      (keeping the most recent date per principal + role + scope) — for
 *      IDemFlow administrators only. Anyone else's page merges them into
 *      its own view in memory and writes nothing.
 *
 * Over time the backend store accumulates true long-term history that
 * outlives Graph's retention window. On day one the store is mostly
 * empty — that is expected, the column simply shows "—" until enough
 * history has been recorded.
 */

/** One activation record keyed by `principalId|roleDefinitionId|directoryScopeId`. */
type ActivationMap = Record<string, PimActivationRecord>;

/** Backend response shape — one tenant's slice of what server.cjs writes to disk. */
interface ActivationHistoryEnvelope {
  version: number;
  activations: ActivationMap;
}

/** A single observed self-activation, sent to the backend for merging. */
interface ActivationObservation {
  principalId: string;
  roleDefinitionId: string;
  directoryScopeId: string;
  lastActivationDateTime: string;
}

export interface PimActivationHistoryResult {
  /**
   * Look up the last recorded activation date for a principal + role +
   * scope. Returns an ISO string, or `null` when nothing is on record.
   */
  getLastActivation: (
    principalId: string,
    roleDefinitionId: string,
    directoryScopeId: string,
  ) => string | null;
  /** Whether the initial load / Graph sync is in progress */
  isLoading: boolean;
  /** Error message — non-fatal: the column degrades to "—" on failure */
  error: string | null;
  /** Re-run the Graph sync */
  refetch: () => Promise<void>;
}

/** Build the lookup key. Scope falls back to "/" (tenant-wide). */
function activationKey(
  principalId: string,
  roleDefinitionId: string,
  directoryScopeId: string,
): string {
  return `${principalId}|${roleDefinitionId}|${directoryScopeId || "/"}`;
}

/**
 * Merge freshly observed activations into the stored history with the
 * server's high-water rule: per key the later date wins, so a record never
 * moves backwards. Used for a visitor who is not an IDemFlow administrator:
 * the page does not sync and merges in memory what the backend would have stored.
 */
export function mergeActivationHistory(
  stored: ActivationMap,
  observations: ActivationObservation[],
  observedAt: string,
): ActivationMap {
  const merged: ActivationMap = { ...stored };
  for (const o of observations) {
    const key = activationKey(o.principalId, o.roleDefinitionId, o.directoryScopeId);
    const prev = merged[key];
    if (!prev || new Date(prev.lastActivationDateTime).getTime() < new Date(o.lastActivationDateTime).getTime()) {
      merged[key] = { ...o, observedAt };
    }
  }
  return merged;
}

export function usePimActivationHistory(): PimActivationHistoryResult {
  const [store, setStore] = useState<ActivationMap>({});
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const graphFetch = useGraphFetch();
  const isIdemflowAdmin = useIsIdemflowAdmin();
  // The backend keeps one history per tenant; the page shows the active one's.
  const tenantId = useActiveTenantId();
  const runSeq = useRef(0);

  const load = useCallback(async () => {
    // A tenant switch starts a new run while the old one may still page
    // Graph: only the latest run may write what the page shows.
    const run = ++runSeq.current;
    const latest = () => run === runSeq.current;
    const show = (next: ActivationMap) => { if (latest()) setStore(next); };
    const fail = (message: string | null) => { if (latest()) setError(message); };
    setIsLoading(true);
    setError(null);
    // Why the durable store could not be read, if it could not.
    let storeUnreadable: string | null = null;
    try {
      // 1. Load the durable store first. This is what the column renders
      //    from, so even if the Graph sync below fails (e.g. the admin
      //    has not consented to the PIM read scopes) the page still
      //    shows whatever history was recorded previously.
      //    A failed read (refused sign-in included) is kept and reported:
      //    without the store the column holds only Graph's ~30 days, and
      //    older activations must read as unknown, not as "none".
      let stored: ActivationMap = {};
      const storedResponse = await adminFetch(`/api/pim-activation-history/${tenantId}`);
      if (storedResponse.ok) {
        stored = ((await storedResponse.json()) as ActivationHistoryEnvelope).activations ?? {};
      } else {
        storeUnreadable = `the recorded history could not be read (${await refusalMessage(storedResponse)})`;
      }
      // Set even when unreadable, so a tenant switch never keeps the previous tenant's history.
      show(stored);

      // 2. Pull the self-activations Graph still remembers (~30 days).
      //    We fetch all roleAssignmentScheduleRequests and filter the
      //    `action` client-side: these PIM endpoints reject several
      //    documented query options with a generic InvalidFilter error,
      //    so a client-side filter is the robust choice. The volume is
      //    bounded — this endpoint only holds active-assignment requests
      //    (activations, admin assignments, deactivations), not the full
      //    audit log.
      const observed = new Map<string, string>(); // key -> max ISO date
      let url: string | null =
        "/roleManagement/directory/roleAssignmentScheduleRequests";
      while (url) {
        const response = await graphFetch(url, { scopes: PIM_READ_SCOPES });
        const data = await response.json();
        for (const req of data.value ?? []) {
          // Only successful self-activations count as "the admin used
          // this role". Admin-driven assignments, deactivations and
          // denied/pending requests are deliberately excluded.
          if (req.action !== "selfActivate") continue;
          if (req.status !== "Provisioned" && req.status !== "Completed") {
            continue;
          }
          const when: string | null =
            req.completedDateTime ?? req.createdDateTime ?? null;
          if (!when) continue;
          const scope: string = req.directoryScopeId || "/";
          const key = activationKey(req.principalId, req.roleDefinitionId, scope);
          const prev = observed.get(key);
          if (!prev || new Date(prev).getTime() < new Date(when).getTime()) {
            observed.set(key, when);
          }
        }
        url = data["@odata.nextLink"] ?? null;
      }

      // 3. Sync the observations to the backend. It merges them into the
      //    durable store (keeping the max date) and returns the full,
      //    merged history — which becomes our new in-memory state. Only
      //    IDemFlow administrators may feed that store (every admin trusts
      //    it and it only moves forward). useIsIdemflowAdmin judges the same
      //    account as the backend gate, but without its group pin — so
      //    anyone else does not POST, and sees what Graph just returned
      //    merged in memory with the server's high-water rule, with no error:
      //    nothing failed.
      const observations: ActivationObservation[] = [...observed.entries()].map(
        ([key, date]) => {
          const [principalId, roleDefinitionId, directoryScopeId] =
            key.split("|");
          return {
            principalId,
            roleDefinitionId,
            directoryScopeId,
            lastActivationDateTime: date,
          };
        },
      );
      if (!isIdemflowAdmin) {
        show(mergeActivationHistory(stored, observations, new Date().toISOString()));
        fail(storeUnreadable);
        return;
      }
      const syncResponse = await adminFetch(`/api/pim-activation-history/${tenantId}/sync`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ observations }),
      });
      // A refused sync (a 401, or a 403 for a role without its pinned
      // group) must not pass silently — told in the backend's words — but
      // keeps what Graph just returned, merged in memory as for a non-admin.
      if (!syncResponse.ok) {
        show(mergeActivationHistory(stored, observations, new Date().toISOString()));
        fail(await refusalMessage(syncResponse));
        return;
      }
      // The sync answers with the full merged store, so a failed first
      // read leaves no gap here.
      const synced = (await syncResponse.json()) as ActivationHistoryEnvelope;
      show(synced.activations ?? {});
    } catch (err) {
      fail(
        storeUnreadable
          ? `${storeUnreadable}; ${getErrorMessage(err)}`
          : getErrorMessage(err),
      );
    } finally {
      if (latest()) setIsLoading(false);
    }
  }, [graphFetch, isIdemflowAdmin, tenantId]);

  useEffect(() => {
    load();
  }, [load]);

  const getLastActivation = useCallback(
    (
      principalId: string,
      roleDefinitionId: string,
      directoryScopeId: string,
    ): string | null => {
      const record =
        store[activationKey(principalId, roleDefinitionId, directoryScopeId)];
      return record?.lastActivationDateTime ?? null;
    },
    [store],
  );

  return { getLastActivation, isLoading, error, refetch: load };
}

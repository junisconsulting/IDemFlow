import { useState, useCallback, useEffect, useMemo, useRef } from "react";
import { pollInterval } from "@/lib/automations/runProgress";
import type { Automation, AutomationRun, AutomationTemplateSummary } from "@/types/automation";
import { adminFetch, refusalMessage } from "@/lib/adminApi";
import { getErrorMessage } from "@/lib/errors";

/** Base URL for the automations API — served by the Express backend */
const API_BASE = "/api/automations";

/**
 * Hook for managing automations via the Express backend API.
 * All CRUD operations call the backend and persist to disk.
 * A refused or failed read sets `error` in the backend's own words (a
 * missing role names the role) — the lists stay empty, so pages show it.
 * `enabled: false` skips the initial load, for a page that needs the store
 * only sometimes. `poll` re-reads every 5 seconds while a job runs and every
 * minute otherwise (the jobs pages only; run progress spec 8) — judged by
 * `pollJob` alone when a page shows one job — and
 * `onRunFinished` hears of each run started here once it has ended (spec 9).
 */
export function useAutomations(
  enabled = true,
  {
    poll = false,
    pollJob,
    onRunFinished,
  }: { poll?: boolean; pollJob?: string; onRunFinished?: (automation: Automation) => void } = {},
) {
  const [automations, setAutomations] = useState<Automation[]>([]);
  const [runs, setRuns] = useState<Record<string, AutomationRun[]>>({});
  const [templates, setTemplates] = useState<AutomationTemplateSummary[]>([]);
  const [templatesLoaded, setTemplatesLoaded] = useState(false);
  // The backend's refusal of the catalog (e.g. "needs IDemFlow Operator"), so a
  // page can say why a template is missing instead of "not found".
  const [templatesError, setTemplatesError] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  // The backend's role gate refused the read (403, no IDemFlow Operator), as opposed to a failure.
  const [refused, setRefused] = useState(false);

  // Runs started here that have not ended yet, and the latest finish listener.
  const watched = useRef(new Set<string>());
  const finishedRef = useRef(onRunFinished);
  finishedRef.current = onRunFinished;
  // The newest read started, so an older answer arriving late is dropped; and the jobs running at the last read.
  const readSeq = useRef(0);
  const runningAtLastRead = useRef(new Set<string>());

  /**
   * Fetch the automations, with their run history unless `runs` is false.
   * `quiet` re-reads without the loading state (polling, run progress spec 8,
   * 14): a poll leaves the history out and reads it once a job stopped running.
   */
  const fetchAll = useCallback(async ({ quiet = false, runs: withRuns = true }: { quiet?: boolean; runs?: boolean } = {}) => {
    const seq = ++readSeq.current;
    if (!quiet) setIsLoading(true);
    setError(null);
    setRefused(false);
    try {
      const res = await adminFetch(withRuns ? API_BASE : `${API_BASE}?runs=none`);
      if (!res.ok) {
        // Only the role gate answers this route with 403; 401 and 503 are sign-in or setup failures.
        setRefused(res.status === 403);
        throw new Error(await refusalMessage(res));
      }
      const data = await res.json() as { automations: Automation[]; runs?: Record<string, AutomationRun[]> };
      // A newer read has started: this answer may predate a run started meanwhile.
      if (seq !== readSeq.current) return;
      const list = data.automations ?? [];
      setAutomations(list);
      if (withRuns) setRuns(data.runs ?? {});
      const running = new Set(list.filter((a) => a.status === "running").map((a) => a.id));
      const ended = [...runningAtLastRead.current].some((id) => !running.has(id));
      runningAtLastRead.current = running;
      for (const id of [...watched.current]) {
        const job = list.find((a) => a.id === id);
        if (job?.status === "running") continue;
        watched.current.delete(id);
        if (job) finishedRef.current?.(job);
      }
      // A run ended since the last read: its history row is new.
      if (!withRuns && ended) void fetchAll({ quiet: true });
    } catch (err) {
      setError(
        err instanceof Error
          ? `Could not load automations: ${err.message}`
          : "Could not load automations."
      );
    } finally {
      setIsLoading(false);
    }
  }, []);

  /** Fetch template metadata from the backend */
  const fetchTemplates = useCallback(async () => {
    try {
      const res = await adminFetch("/api/automation-templates");
      if (!res.ok) {
        setTemplatesError(await refusalMessage(res));
        return;
      }
      const data = await res.json() as AutomationTemplateSummary[];
      setTemplates(data);
      setTemplatesError(null);
    } catch (err) {
      // An unreachable backend too: with no error set, an empty list would read as "no templates".
      setTemplatesError(getErrorMessage(err));
    } finally {
      // Flag that the fetch has completed (success or failure) so UIs
      // that depend on "templates are known" can distinguish between
      // "still loading" and "genuinely absent from the catalog".
      setTemplatesLoaded(true);
    }
  }, []);

  /** Get the template summary for a given templateId */
  const getTemplate = useCallback(
    (templateId: string): AutomationTemplateSummary | undefined =>
      templates.find((t) => t.id === templateId),
    [templates]
  );

  // Load data on mount, or once a caller enables it
  useEffect(() => {
    if (!enabled) return;
    fetchAll();
    fetchTemplates();
  }, [enabled, fetchAll, fetchTemplates]);

  /** Retrieve a single automation by its id (from local state) */
  const getAutomation = useCallback(
    (id: string): Automation | undefined => automations.find((a) => a.id === id),
    [automations]
  );

  /** Retrieve the execution history for an automation (from local state) */
  const getRuns = useCallback(
    (automationId: string): AutomationRun[] => runs[automationId] ?? [],
    [runs]
  );

  /** Create a new automation via the backend API */
  const createAutomation = useCallback(
    async (automation: Omit<Automation, "id" | "createdAt" | "lastRunAt" | "lastRunStatus" | "nextRunAt">) => {
      const res = await adminFetch(API_BASE, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(automation),
      });
      if (!res.ok) throw new Error(await refusalMessage(res));
      const created = await res.json() as Automation;
      setAutomations((prev) => [...prev, created]);
      return created;
    },
    []
  );

  /** Update an existing automation's properties via the backend API */
  const updateAutomation = useCallback(
    async (id: string, updates: Partial<Automation>) => {
      const res = await adminFetch(`${API_BASE}/${id}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(updates),
      });
      if (!res.ok) throw new Error(await refusalMessage(res));
      const updated = await res.json() as Automation;
      setAutomations((prev) => prev.map((a) => (a.id === id ? updated : a)));
    },
    []
  );

  /** Remove an automation and its run history via the backend API */
  const deleteAutomation = useCallback(
    async (id: string) => {
      const res = await adminFetch(`${API_BASE}/${id}`, { method: "DELETE" });
      if (!res.ok) throw new Error(await refusalMessage(res));
      setAutomations((prev) => prev.filter((a) => a.id !== id));
      setRuns((prev) => {
        const next = { ...prev };
        delete next[id];
        return next;
      });
    },
    []
  );

  /**
   * Trigger an immediate execution via the backend API. The backend answers
   * once the run has started and records it when it ends; the row shows
   * "running" at once, and the page's polling reports the end through
   * `onRunFinished`.
   *
   * In delegated auth mode, the caller must pass `bearerToken` — the user's
   * Graph access token — so the backend can forward it to Microsoft Graph
   * as the signed-in admin. Without it, the server has no credentials.
   */
  const triggerRun = useCallback(
    async (id: string, bearerToken?: string) => {
      // Optimistic: show running status immediately
      setAutomations((prev) =>
        prev.map((a) => (a.id === id ? { ...a, status: "running" as const } : a))
      );

      const headers: Record<string, string> = {};
      if (bearerToken) headers.Authorization = `Bearer ${bearerToken}`;

      const res = await adminFetch(`${API_BASE}/${id}/run`, { method: "POST", headers });
      if (!res.ok) {
        // Revert optimistic update on failure
        await fetchAll();
        const errBody = await res.json().catch(() => ({}));
        throw new Error(errBody.error || `Failed to trigger run: ${res.status}`);
      }

      // The page's polling reports the end of the run (run progress spec 9).
      watched.current.add(id);
      void fetchAll({ quiet: true, runs: false });
    },
    [fetchAll]
  );

  // Re-read while the page is open: fast while a job runs, slowly otherwise (run progress spec 8).
  const interval = poll && enabled ? pollInterval(pollJob ? automations.filter((a) => a.id === pollJob) : automations) : null;
  useEffect(() => {
    if (interval === null) return;
    // A hidden browser tab reads nothing; the next tick after it shows again catches up.
    const timer = setInterval(() => {
      if (!document.hidden) void fetchAll({ quiet: true, runs: false });
    }, interval);
    return () => clearInterval(timer);
  }, [interval, fetchAll]);

  /**
   * Merged view: configured automations + not_configured placeholders
   * for every built-in template that hasn't been deployed yet.
   */
  const allAutomations = useMemo<Automation[]>(() => {
    const deployedTemplateIds = new Set(automations.map((a) => a.templateId));

    const placeholders: Automation[] = templates
      .filter((t) => !deployedTemplateIds.has(t.id))
      .map((t) => ({
        id: `template-${t.id}`,
        name: t.name,
        description: `Built-in template — click "Set Up" to configure.`,
        templateId: t.id,
        status: "not_configured" as const,
        tier: t.tier,
        parameters: {},
        lastRunAt: null,
        lastRunStatus: null,
        nextRunAt: null,
        createdAt: "",
        operationalCategory: t.operationalCategory,
      }));

    return [...automations, ...placeholders];
  }, [automations, templates]);

  return {
    /** Only configured automations (for triage counts, CSV export) */
    automations,
    /** All automations including not_configured template placeholders */
    allAutomations,
    templates,
    /** True once fetchTemplates has completed (success or failure) */
    templatesLoaded,
    templatesError,
    isLoading,
    error,
    refused,
    getAutomation,
    getTemplate,
    getRuns,
    createAutomation,
    updateAutomation,
    deleteAutomation,
    triggerRun,
    refetch: () => fetchAll(),
    /** Re-read the template catalog, e.g. after its read failed. */
    refetchTemplates: fetchTemplates,
  };
}

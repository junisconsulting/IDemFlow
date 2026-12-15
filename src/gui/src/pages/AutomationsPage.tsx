import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { toast } from "sonner";
import {
  Zap,
  FlaskConical,
  Download,
  ShieldCheck,
} from "lucide-react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { PageHeader } from "@/components/layout/PageHeader";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { RunNowDialog } from "@/components/automations/RunNowDialog";
import { EntraGovernanceTab } from "@/components/automations/EntraGovernanceTab";
import { AutomationTriageBanner } from "@/components/automations/AutomationTriageBanner";
import { SchedulerOffNotice } from "@/components/automations/SchedulerOffNotice";
import { AutomationTable } from "@/components/automations/AutomationTable";
import { formatEveryHours, QUARTER_HOURLY_LABEL } from "@/components/automations/ScheduleFields";
import { useAutomations } from "@/hooks/useAutomations";
import { useDelegatedToken } from "@/hooks/useDelegatedToken";
import { useSettings } from "@/contexts/SettingsContext";
import { MAIL_SEND_SCOPES } from "@/config/authConfig";
import { notifyRunFinished } from "@/components/automations/RunProgress";
import { formatDate } from "@/lib/dateUtils";
import { getErrorMessage } from "@/lib/errors";
import { toCsvString, downloadCsv, buildCsvFilename } from "@/lib/csv-export";
import type { CsvColumn } from "@/lib/csv-export";
import type { Automation } from "@/types/automation";

/** CSV column definitions for automations export (only configured automations) */
const csvColumns: CsvColumn<Automation>[] = [
  { header: "Name", accessor: (a) => a.name },
  { header: "Status", accessor: (a) => a.status },
  { header: "Tier", accessor: (a) => a.tier.toUpperCase() },
  { header: "Execution Mode", accessor: (a) => a.executionMode || "dry-run" },
  { header: "Template", accessor: (a) => a.templateId },
  { header: "Schedule", accessor: (a) => !a.schedule ? "—" : a.schedule.frequency === "manual" ? "Manual" : a.schedule.frequency === "quarterHourly" ? QUARTER_HOURLY_LABEL : a.schedule.frequency === "hourly" ? formatEveryHours(a.schedule.everyHours) : `${a.schedule.frequency} at ${String(a.schedule.timeUtc).padStart(2, "0")}:00 UTC` },
  { header: "Last Run", accessor: (a) => formatDate(a.lastRunAt) },
  { header: "Last Run Status", accessor: (a) => a.lastRunStatus },
  { header: "Next Run", accessor: (a) => formatDate(a.nextRunAt) },
  { header: "Created", accessor: (a) => formatDate(a.createdAt) },
];

/** Landing page listing all automations, split into IDemFlow Jobs and Entra Governance tabs */
export function AutomationsPage() {
  const navigate = useNavigate();
  const {
    automations,
    allAutomations,
    templates,
    error,
    updateAutomation,
    triggerRun,
  } = useAutomations(true, {
    poll: true,
    // The toast's link opens the job's history (run progress spec 9).
    onRunFinished: (a) => notifyRunFinished(a, () => navigate(`/automations/${a.id}?tab=history`)),
  });
  // configHold: the token path depends on backendAuthMode, unknown until the settings are read.
  const { settings, configHold } = useSettings();
  const acquireDelegatedToken = useDelegatedToken();

  /** The automation currently targeted by the "Run Now" dialog */
  const [runTarget, setRunTarget] = useState<Automation | null>(null);
  /** Whether a manual run is currently in progress */
  const [isRunning, setIsRunning] = useState(false);
  /** Currently active tab — drives contextual PageHeader actions */
  const [activeTab, setActiveTab] = useState("jobs");

  /** Count of configured (non-placeholder) automations for the tab badge */
  const configuredCount = automations.length;

  /** Toggle an automation between enabled and disabled */
  async function handleToggleStatus(automation: Automation) {
    const nextStatus = automation.status === "enabled" ? "disabled" : "enabled";
    try {
      await updateAutomation(automation.id, { status: nextStatus });
      toast.success(
        nextStatus === "disabled"
          ? `"${automation.name}" has been disabled`
          : `"${automation.name}" has been enabled`
      );
    } catch (err) {
      // The backend's sentence: a missing role names the role to ask for.
      toast.error("Failed to update automation status.", { description: getErrorMessage(err) });
    }
  }

  /** Trigger a manual run via the confirmation dialog */
  async function handleConfirmRun() {
    if (!runTarget) return;
    setIsRunning(true);
    try {
      // In delegated mode the backend has no token of its own: forward one covering the job's
      // scopes and Mail.Send, as the job's page does.
      if (configHold) throw new Error(configHold);
      let bearerToken: string | undefined;
      if (settings.backendAuthMode === "delegated") {
        const template = templates.find((t) => t.id === runTarget.templateId);
        // Without its template the token would lack the job's scopes, and the identity check below could not run.
        if (!template) throw new Error("The job templates are not loaded yet, so the run's permissions are unknown; try again in a moment.");
        // Like the job's page: a job that needs the backend's identity cannot run on a delegated token (B29).
        if (template?.requiresBackendIdentity) {
          throw new Error("This job needs the backend's own identity and cannot run in delegated mode. Switch Settings to Managed Identity or App Registration.");
        }
        bearerToken = await acquireDelegatedToken(Array.from(new Set([...(template?.requiredPermissions ?? []), ...MAIL_SEND_SCOPES])));
      }
      await triggerRun(runTarget.id, bearerToken);
      // The outcome follows when the run ends (run progress spec 9).
      setIsRunning(false);
      setRunTarget(null);
      toast.success("Run started");
    } catch (err) {
      setIsRunning(false);
      setRunTarget(null);
      toast.error("Failed to trigger manual run.", { description: getErrorMessage(err) });
    }
  }

  return (
    <div className="space-y-6">
      {/* Page header with tab-contextual actions */}
      <PageHeader
        title="Scheduled Jobs"
        actions={
          activeTab === "jobs" ? (
            <Button
              variant="outline"
              size="sm"
              onClick={() => {
                const csv = toCsvString(csvColumns, automations);
                downloadCsv(csv, buildCsvFilename("automations"));
                toast.success(`Exported ${automations.length} rows to CSV`);
              }}
              disabled={automations.length === 0}
            >
              <Download className="h-4 w-4" />
              Export CSV
            </Button>
          ) : undefined
        }
      />

      {/* Tab navigation: two clickable segment cards */}
      <div className="grid grid-cols-2 gap-3">
        <button
          type="button"
          onClick={() => setActiveTab("jobs")}
          className={`rounded-lg border-2 p-4 text-left transition-colors ${
            activeTab === "jobs"
              ? "border-amber-500 bg-amber-50 dark:border-amber-600 dark:bg-amber-900/10"
              : "border-transparent bg-muted/50 hover:bg-muted"
          }`}
        >
          <div className="flex items-center gap-2">
            <Zap className={`h-4 w-4 ${activeTab === "jobs" ? "text-amber-600" : "text-muted-foreground"}`} />
            <span className="text-sm font-medium">IDemFlow Jobs</span>
            {configuredCount > 0 && (
              <Badge variant="secondary" className="text-xs">
                {configuredCount}
              </Badge>
            )}
          </div>
          <p className="mt-1 text-xs text-muted-foreground">
            Ready-made jobs that run in IDemFlow
          </p>
        </button>
        <button
          type="button"
          onClick={() => setActiveTab("entra")}
          className={`rounded-lg border-2 p-4 text-left transition-colors ${
            activeTab === "entra"
              ? "border-indigo-500 bg-indigo-50 dark:border-indigo-600 dark:bg-indigo-900/10"
              : "border-transparent bg-muted/50 hover:bg-muted"
          }`}
        >
          <div className="flex items-center gap-2">
            <ShieldCheck className={`h-4 w-4 ${activeTab === "entra" ? "text-indigo-600" : "text-muted-foreground"}`} />
            <span className="text-sm font-medium">Entra Governance</span>
          </div>
          <p className="mt-1 text-xs text-muted-foreground">
            Native Microsoft platform features
          </p>
        </button>
      </div>

      {/* ── IDemFlow Jobs tab ───────────────────────────────────── */}
      {activeTab === "jobs" && (
        <div className="space-y-6">
          {/* A refused read leaves the table empty — it must not read as "no jobs". */}
          {error && (
            <div className="rounded-md border border-red-200 bg-red-50 p-4 text-sm text-red-800 dark:border-red-800 dark:bg-red-900/20 dark:text-red-300">
              {error}
            </div>
          )}
          <Alert className="border-amber-200 bg-amber-50 text-amber-800 dark:border-amber-800 dark:bg-amber-900/20 dark:text-amber-300">
            <FlaskConical className="h-4 w-4" />
            <AlertTitle>How Dry Run works</AlertTitle>
            <AlertDescription>
              Automations are persisted on the backend and executed by the template engine. In <span className="font-medium">Dry Run</span> mode, real data is queried but no write actions are performed. Switch to <span className="font-medium">Live</span> mode in the automation's detail page to enable real tenant changes.
            </AlertDescription>
          </Alert>

          <SchedulerOffNotice />

          {/* Triage banner — uses only configured automations so
              not_configured placeholders don't inflate the count. */}
          <AutomationTriageBanner automations={automations} />

          {/* Flat, filterable, sortable table showing all templates
              (configured + not_configured placeholders). Default sort
              puts failures first, not_configured last. */}
          <AutomationTable
            automations={allAutomations}
            templates={templates}
            onRunNow={setRunTarget}
            onToggleStatus={handleToggleStatus}
          />
        </div>
      )}

      {/* ── Entra Governance tab ───────────────────────────────── */}
      {activeTab === "entra" && (
        <EntraGovernanceTab />
      )}

      {/* Single RunNowDialog instance controlled by state */}
      {runTarget && (
        <RunNowDialog
          automation={runTarget}
          readOnly={templates.find((t) => t.id === runTarget.templateId)?.readOnly === true}
          liveEffect={templates.find((t) => t.id === runTarget.templateId)?.liveEffect}
          open={!!runTarget}
          onOpenChange={(open) => {
            if (!open) setRunTarget(null);
          }}
          onConfirm={handleConfirmRun}
          isRunning={isRunning}
        />
      )}
    </div>
  );
}

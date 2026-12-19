import { useEffect, useState } from "react";
import { useParams, useSearchParams, Link } from "react-router-dom";
import { toast } from "sonner";
import {
  ArrowLeft,
  Play,
  Pause,
  Trash2,
  MoreHorizontal,
  AlertTriangle,
  FlaskConical,
  ShieldCheck,
  ShieldAlert,
  Loader2,
} from "lucide-react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { PageHeader } from "@/components/layout/PageHeader";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { AutomationStatusBadge } from "@/components/automations/AutomationStatusBadge";
import { RunProgress, notifyRunFinished } from "@/components/automations/RunProgress";
import { ScheduleFields } from "@/components/automations/ScheduleFields";
import { AutomationScheduleDisplay } from "@/components/automations/AutomationScheduleDisplay";
import { AutomationHistoryList } from "@/components/automations/AutomationHistoryList";
import { SchedulerOffNotice } from "@/components/automations/SchedulerOffNotice";
import { RunNowDialog } from "@/components/automations/RunNowDialog";
import { DeleteAutomationDialog } from "@/components/automations/DeleteAutomationDialog";
import { ExcludedAppsPicker } from "@/components/automations/ExcludedAppsPicker";
import { RecipientsPicker } from "@/components/automations/RecipientsPicker";
import { AppAttestationCampaignTab } from "@/components/automations/AppAttestationCampaignTab";
import { WatchRightsField } from "@/components/permission-check/WatchRightsField";
import { parseWatchSelection } from "@/lib/access/permissionWatch";
import { HDP_ROLE_ASSIGNABLE_NOTE, HDP_TEMPLATE_ID, hdpFormHolds } from "@/lib/automations/hardDeletionJob";
import { isAzureDevOpsProjectWiki, isOtherProvidersParameter, repositoryTargetHint } from "@/lib/automations/tenantDocTarget";
import type { WatchState } from "@/lib/access/permissionWatch";
import { useAutomations } from "@/hooks/useAutomations";
import { useDelegatedToken } from "@/hooks/useDelegatedToken";
import { useSettings } from "@/contexts/SettingsContext";
import { DisabledReason } from "@/components/shared/DisabledReason";
import { MAIL_SEND_SCOPES } from "@/config/authConfig";
import { TIER_BADGE } from "@/lib/tiers";
import { formatDateTime } from "@/lib/dateUtils";
import { getErrorMessage } from "@/lib/errors";
import type { Automation, ScheduleFrequency, WeekDay, ExecutionMode } from "@/types/automation";
import {
  OPERATIONAL_CATEGORY_LABEL,
  OPERATIONAL_CATEGORY_ORDER,
  OPERATIONAL_CATEGORY_DESCRIPTION,
  resolveOperationalCategory,
} from "@/lib/operationalCategories";
import type { OperationalCategory } from "@/lib/operationalCategories";

/** Jobs whose parameter form is their template's own list: one source for the deploy and the detail page. */
const TEMPLATE_PARAMETER_JOBS: ReadonlySet<string> = new Set([
  "app-owner-attestation",
  "pending-guest-cleanup",
  "tenant-documentation",
  "app-credential-expiry",
  "orphaned-app-cleanup",
  "inactive-app-notifications",
  "t0-rights-watch",
  HDP_TEMPLATE_ID,
]);

/** Shape of a single parameter input definition used by renderParamList */
interface TemplateParamDef {
  key: string;
  label: string;
  description: string;
  type: "number" | "text" | "boolean" | "date" | "textarea" | "app-picker" | "user-picker" | "rights-picker" | "select";
  /** The values a "select" offers, each with its label */
  options?: { value: string; label: string }[];
  min?: number;
  max?: number;
  defaultValue: number | string | boolean;
}

/** Parameter input definitions for the "inactive-guest-cleanup" template */
const INACTIVE_GUEST_PARAMS: TemplateParamDef[] = [
  {
    key: "inactivityThresholdDays",
    label: "Inactivity threshold (days)",
    description: "Guest accounts inactive for this many days will be disabled, counted from the later of the last sign-in and the acceptance of the invitation, else from the invitation date. Recommendation: 90 days to align with quarterly Access Reviews.",
    type: "number",
    min: 7,
    max: 365,
    defaultValue: 90,
  },
  {
    key: "deletionGracePeriodDays",
    label: "Deletion grace period (days)",
    description: "Days after deactivation before permanent deletion. The sponsor is notified about this deadline. Set to 0 to disable automatic deletion.",
    type: "number",
    min: 0,
    max: 365,
    defaultValue: 90,
  },
  {
    key: "notifySponsor",
    label: "Notify sponsor on deactivation",
    description: "Send an email to the guest's manager (sponsor) when their guest account is disabled. Uses the 'Guest Deactivated' email template from Settings.",
    type: "boolean",
    defaultValue: true,
  },
  {
    key: "fallbackRecipient",
    label: "Fallback recipients",
    description: "Where to send notifications when a guest has no assigned manager. All listed recipients receive the notification. Leave empty to skip notification for unsponsored guests.",
    type: "user-picker",
    defaultValue: "",
  },
];

/** Parameter input definitions for the "baseline-drift-report" template */
const BASELINE_DRIFT_PARAMS: TemplateParamDef[] = [
  {
    key: "recipients",
    label: "Recipients",
    description:
      "Who receives the report when the baseline result changes. Use a team mailbox or the admins' office addresses — dedicated admin accounts have no mailbox. " +
      "The email content uses the 'Baseline Drift Report' template from Settings.",
    type: "user-picker",
    defaultValue: "",
  },
];

/** Parameter input definitions for the "permission-watch" template */
const PERMISSION_WATCH_PARAMS: TemplateParamDef[] = [
  {
    key: "rights",
    label: "Watched rights",
    description:
      "The API permissions and Entra roles this watch covers. The existing holders of a right you add count as already known and raise no alert; grants of the rights it already watched are still reported, including those made since its previous run.",
    type: "rights-picker",
    defaultValue: "[]",
  },
  {
    key: "recipients",
    label: "Recipients",
    description:
      "Who is told when a watched right gets a new holder. Use a team mailbox or the office addresses of the people responsible — dedicated admin accounts have no mailbox. " +
      "The email content uses the 'Permission Watch' template from Settings.",
    type: "user-picker",
    defaultValue: "",
  },
];

/**
 * Detail page for a single automation.
 * Uses URL param :automationId to look up the automation from the hook.
 * Provides two tabs: Configuration (status, parameters, schedule) and Execution History.
 */
export function AutomationDetailPage() {
  const { automationId } = useParams<{ automationId: string }>();
  // ?tab=history opens the run history — the watch mail links there when it
  // lists only some of the new grants. Read on open only.
  const [searchParams] = useSearchParams();
  // The tab the admin chose; null keeps the one the link asked for (run progress spec 9: the toast opens the history).
  const [tab, setTab] = useState<string | null>(null);
  const {
    getAutomation,
    getTemplate,
    getRuns,
    updateAutomation,
    deleteAutomation,
    triggerRun,
    isLoading,
    error,
  } = useAutomations(true, {
    poll: true,
    // Fast only while this page's own job runs (run progress spec 8).
    pollJob: automationId,
    // Its history is on this page: the toast's link opens that tab (run progress spec 9).
    onRunFinished: (a) => notifyRunFinished(a, () => setTab("history")),
  });
  // configHold: Run Now picks its token path from backendAuthMode, which is
  // the shipped "none" until the instance's settings are read.
  const { settings, configHold } = useSettings();
  const acquireDelegatedToken = useDelegatedToken();
  const isDelegatedMode = settings.backendAuthMode === "delegated";

  const automation = automationId ? getAutomation(automationId) : undefined;
  const runs = automationId ? getRuns(automationId) : [];
  const template = automation ? getTemplate(automation.templateId) : undefined;
  // A backend-identity template cannot run on the admin's delegated token:
  // Run Now would request its application permissions as delegated scopes
  // the SPA app registration does not carry, i.e. a consent prompt.
  const runNeedsBackendIdentity = isDelegatedMode && template?.requiresBackendIdentity === true;
  const isReadOnly = template?.readOnly === true;

  // ── Dialog state ──────────────────────────────────────────────────
  const [runDialogOpen, setRunDialogOpen] = useState(false);
  const [deleteDialogOpen, setDeleteDialogOpen] = useState(false);
  const [isRunning, setIsRunning] = useState(false);

  // ── Local form state for parameter editing ────────────────────────
  const [localParams, setLocalParams] = useState<Record<string, number | string | boolean>>(
    () => automation?.parameters ?? {}
  );

  // ── Local form state for schedule editing ─────────────────────────
  const [localFrequency, setLocalFrequency] = useState<ScheduleFrequency>(
    () => automation?.schedule?.frequency ?? "daily"
  );
  const [localTimeUtc, setLocalTimeUtc] = useState<number>(
    () => automation?.schedule?.timeUtc ?? 0
  );
  const [localDayOfWeek, setLocalDayOfWeek] = useState<WeekDay>(
    () => automation?.schedule?.dayOfWeek ?? "monday"
  );
  const [localDayOfMonth, setLocalDayOfMonth] = useState<number>(
    () => automation?.schedule?.dayOfMonth ?? 1
  );
  const [localEveryHours, setLocalEveryHours] = useState<number>(
    () => automation?.schedule?.everyHours ?? 4
  );

  /**
   * Sync local form state from the loaded automation. Required because
   * useAutomations() in this page is a separate hook instance from the
   * one on the Automations list page — its `fetchAll()` runs after this
   * component mounts, so on first render `automation` is still undefined
   * and the useState initializers fall back to empty defaults. Without
   * this effect, fields like `createdBeforeDate` and `fallbackRecipient`
   * appear blank even though they are persisted on the backend, and
   * clicking "Save Changes" would overwrite the stored config with the
   * empty local state.
   *
   * Re-syncs only when navigating to a different automation (id changes),
   * not on every refetch — that way an in-progress edit by the admin is
   * not silently clobbered by a background data update.
   */
  useEffect(() => {
    if (!automation) return;
    setLocalParams({ ...automation.parameters });
    if (automation.schedule) {
      setLocalFrequency(automation.schedule.frequency);
      setLocalTimeUtc(automation.schedule.timeUtc);
      if (automation.schedule.dayOfWeek) {
        setLocalDayOfWeek(automation.schedule.dayOfWeek);
      }
      if (automation.schedule.dayOfMonth) {
        setLocalDayOfMonth(automation.schedule.dayOfMonth);
      }
      if (automation.schedule.everyHours) {
        setLocalEveryHours(automation.schedule.everyHours);
      }
    }
  }, [automation?.id]);

  // ── Loading state: fetchAll still in flight ───────────────────────
  // Without this gate the first render (before fetchAll resolves) flashes
  // the "Automation not found" page for a few hundred ms after clicking a
  // row on the Automations list — jarring because the automation does exist.
  if (isLoading && !automation) {
    return (
      <div className="space-y-6">
        <Link
          to="/automations"
          className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
        >
          <ArrowLeft className="h-4 w-4" />
          Back to Scheduled Jobs
        </Link>
        <div className="flex items-center justify-center py-24 text-muted-foreground">
          <Loader2 className="mr-2 h-5 w-5 animate-spin" />
          <span className="text-sm">Loading automation…</span>
        </div>
      </div>
    );
  }

  // ── Not found state ───────────────────────────────────────────────
  if (!automation) {
    return (
      <div className="space-y-6">
        <Link
          to="/automations"
          className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
        >
          <ArrowLeft className="h-4 w-4" />
          Back to Scheduled Jobs
        </Link>
        <div className="flex flex-col items-center justify-center py-24 text-center">
          <AlertTriangle className="mb-4 h-12 w-12 text-muted-foreground" />
          {/* A refused read is not "not found" — say why the jobs are not shown. */}
          <h3 className="mb-2 text-lg font-semibold">
            {error ? "Automations could not be read" : "Automation not found"}
          </h3>
          <p className="max-w-md text-sm text-muted-foreground">
            {error ?? "The automation you are looking for does not exist or has been deleted."}
          </p>
        </div>
      </div>
    );
  }

  /** Toggle the automation between enabled and disabled */
  async function handleStatusChange(newStatus: string) {
    if (newStatus === "enabled" || newStatus === "disabled") {
      try {
        await updateAutomation(automation!.id, { status: newStatus });
        toast.success(
          newStatus === "disabled"
            ? `"${automation!.name}" has been disabled`
            : `"${automation!.name}" has been enabled`
        );
      } catch (err) {
        // Every write states the backend's sentence: a missing role names the role.
        toast.error("Failed to update status.", { description: getErrorMessage(err) });
      }
    }
  }

  /** Save parameter changes to the backend */
  async function handleSaveParameters() {
    // The form shows a template default for a parameter the job has not stored; saving stores what it shows.
    const shown =
      TEMPLATE_PARAMETER_JOBS.has(automation!.templateId) && template
        ? Object.fromEntries(template.parameters.map((p) => [p.key, p.defaultValue]))
        : {};
    try {
      await updateAutomation(automation!.id, { parameters: { ...shown, ...localParams } });
      toast.success("Parameters saved");
    } catch (err) {
      toast.error("Failed to save parameters.", { description: getErrorMessage(err) });
    }
  }

  /** Save schedule changes to the backend */
  async function handleSaveSchedule() {
    try {
      await updateAutomation(automation!.id, {
        schedule: {
          frequency: localFrequency,
          timeUtc: localTimeUtc,
          ...(localFrequency === "weekly" ? { dayOfWeek: localDayOfWeek } : {}),
          ...(localFrequency === "monthly" ? { dayOfMonth: localDayOfMonth } : {}),
          ...(localFrequency === "hourly" ? { everyHours: localEveryHours } : {}),
        },
      });
      toast.success("Schedule saved");
    } catch (err) {
      toast.error("Failed to save schedule.", { description: getErrorMessage(err) });
    }
  }

  /** Switch between dry-run and live execution mode */
  async function handleExecutionModeChange(mode: ExecutionMode) {
    try {
      await updateAutomation(automation!.id, { executionMode: mode });
      toast.success(
        mode === "live"
          ? "Switched to live mode — real changes will be applied"
          : "Switched to dry-run mode — no changes will be applied"
      );
    } catch (err) {
      toast.error("Failed to update execution mode.", { description: getErrorMessage(err) });
    }
  }

  /**
   * Toggle the per-automation "send preview mail on Dry Run" opt-in.
   * Persists the flag on the automation document so future scheduled
   * and manual runs honour the choice without needing another click.
   */
  async function handleSendDryRunPreviewChange(send: boolean) {
    try {
      await updateAutomation(automation!.id, { sendDryRunPreview: send });
      toast.success(
        send
          ? "Dry Run previews enabled"
          : "Dry Run previews disabled"
      );
    } catch (err) {
      toast.error("Failed to update preview setting.", { description: getErrorMessage(err) });
    }
  }

  /**
   * Persist a new operational category on the current automation.
   * Called from the Select dropdown — Select never fires with an
   * empty value, so no validation needed here.
   */
  async function handleCategoryChange(next: OperationalCategory) {
    try {
      await updateAutomation(automation!.id, { operationalCategory: next });
      toast.success("Category updated");
    } catch (err) {
      toast.error("Failed to update category.", { description: getErrorMessage(err) });
    }
  }

  /** Trigger a manual run via the confirmation dialog */
  async function handleConfirmRun() {
    setIsRunning(true);
    try {
      // In delegated mode the backend has no token of its own — the
      // frontend must forward a Graph access token covering every scope
      // the template uses (queries + mutations + Mail.Send for owner
      // notifications). MSAL deduplicates and merges silently if the
      // admin has already consented to all of them.
      let bearerToken: string | undefined;
      if (isDelegatedMode) {
        const scopes = Array.from(new Set([...(template?.requiredPermissions ?? []), ...MAIL_SEND_SCOPES]));
        bearerToken = await acquireDelegatedToken(scopes);
      }
      await triggerRun(automation!.id, bearerToken);
      // The outcome follows when the run ends (run progress spec 9).
      setIsRunning(false);
      setRunDialogOpen(false);
      toast.success("Run started");
    } catch (err) {
      setIsRunning(false);
      setRunDialogOpen(false);
      toast.error(err instanceof Error ? err.message : "Failed to trigger manual run.");
    }
  }

  /** Delete the automation and navigate back */
  async function handleConfirmDelete() {
    try {
      await deleteAutomation(automation!.id);
      setDeleteDialogOpen(false);
      toast.success(`"${automation!.name}" has been deleted`);
    } catch (err) {
      setDeleteDialogOpen(false);
      toast.error("Failed to delete automation.", { description: getErrorMessage(err) });
    }
    // Navigation will naturally show "not found" since the automation is removed
  }

  /**
   * Render a list of editable parameter inputs for a template that has a
   * known parameter schema. Covers number, text, and boolean types.
   */
  function renderParamList(params: TemplateParamDef[], templateId?: string) {
    const githubAppConfigured = Boolean(settings.githubAppId) && settings.hasGithubAppPrivateKey === true;
    /** The platform line under a Tenant Documentation job's repository URL (GitHub spec 6) */
    const targetHint = (param: TemplateParamDef) => {
      if (templateId !== "tenant-documentation" || param.key !== "repositoryUrl") return null;
      const hint = repositoryTargetHint(String(localParams[param.key] ?? param.defaultValue ?? ""), githubAppConfigured);
      return hint && <p className="text-xs text-muted-foreground">{hint}</p>;
    };
    // The start page switch: never offered for an Azure DevOps project wiki (start page spec 1).
    const isStartPage = (param: TemplateParamDef) => templateId === "tenant-documentation" && param.key === "startPage";
    const tenantDoc = templateId === "tenant-documentation";
    const holds = templateId === HDP_TEMPLATE_ID ? hdpHolds : null;
    const shown = params.filter(
      (param) =>
        !(isStartPage(param) && isAzureDevOpsProjectWiki(String(localParams.repositoryUrl ?? ""))) &&
        // Only the chosen illustration provider's fields; the others stay stored (Anthropic key spec 4).
        !(tenantDoc && isOtherProvidersParameter(param.key, localParams)),
    );
    return (
      <div className="space-y-4">
        {shown.map((param) => (
          <div
            key={param.key}
            className={`grid gap-2 ${
              param.type === "rights-picker"
                ? ""
                : param.type === "textarea" || param.type === "app-picker" || param.type === "user-picker"
                  ? "sm:max-w-lg"
                  : "sm:max-w-sm"
            }`}
          >
            {param.type === "boolean" ? (
              <div className="flex items-center gap-2">
                {/* A disabled box shows unchecked: the run protects no groups then, whatever is stored. */}
                <Checkbox
                  id={param.key}
                  disabled={param.key === "groups" && holds?.groups != null}
                  checked={!(param.key === "groups" && holds?.groups) && (localParams[param.key] as boolean ?? param.defaultValue)}
                  onCheckedChange={(checked) =>
                    setLocalParams((prev) => ({ ...prev, [param.key]: !!checked }))
                  }
                />
                <Label htmlFor={param.key}>{param.label}</Label>
              </div>
            ) : param.type === "select" ? (
              <>
                <Label htmlFor={param.key}>{param.label}</Label>
                <Select value={String(localParams[param.key] || param.defaultValue)} onValueChange={(v) => setLocalParams((prev) => ({ ...prev, [param.key]: v }))}>
                  <SelectTrigger id={param.key}>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {(param.options ?? []).map((o) => (
                      <SelectItem key={o.value} value={o.value}>
                        {o.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </>
            ) : param.type === "text" ? (
              <>
                <Label htmlFor={param.key}>{param.label}</Label>
                <Input
                  id={param.key}
                  type="text"
                  placeholder={String(param.defaultValue) || ""}
                  value={(localParams[param.key] as string) ?? param.defaultValue}
                  onChange={(e) =>
                    setLocalParams((prev) => ({ ...prev, [param.key]: e.target.value }))
                  }
                />
              </>
            ) : param.type === "date" ? (
              <>
                <Label htmlFor={param.key}>{param.label}</Label>
                <Input
                  id={param.key}
                  type="date"
                  // Stored as ISO calendar date "YYYY-MM-DD" — what the
                  // native HTML date input emits and reads natively.
                  value={(localParams[param.key] as string) ?? (param.defaultValue as string) ?? ""}
                  onChange={(e) =>
                    setLocalParams((prev) => ({ ...prev, [param.key]: e.target.value }))
                  }
                />
              </>
            ) : param.type === "textarea" ? (
              <>
                <Label htmlFor={param.key}>{param.label}</Label>
                <Textarea
                  id={param.key}
                  rows={5}
                  className="font-mono text-xs"
                  placeholder={"00000000-0000-0000-0000-000000000000\nMicrosoft Graph PowerShell\nMy Critical App"}
                  value={(localParams[param.key] as string) ?? (param.defaultValue as string) ?? ""}
                  onChange={(e) =>
                    setLocalParams((prev) => ({ ...prev, [param.key]: e.target.value }))
                  }
                />
              </>
            ) : param.type === "app-picker" ? (
              <>
                <Label>{param.label}</Label>
                <ExcludedAppsPicker
                  value={(localParams[param.key] as string) ?? (param.defaultValue as string) ?? ""}
                  onChange={(v) =>
                    setLocalParams((prev) => ({ ...prev, [param.key]: v }))
                  }
                />
              </>
            ) : param.type === "rights-picker" ? (
              <>
                <Label>{param.label}</Label>
                <WatchRightsField
                  value={(localParams[param.key] as string) ?? (param.defaultValue as string) ?? ""}
                  onChange={(v) =>
                    setLocalParams((prev) => ({ ...prev, [param.key]: v }))
                  }
                />
              </>
            ) : param.type === "user-picker" ? (
              <>
                <Label>{param.label}</Label>
                <RecipientsPicker
                  value={(localParams[param.key] as string) ?? (param.defaultValue as string) ?? ""}
                  onChange={(v) =>
                    setLocalParams((prev) => ({ ...prev, [param.key]: v }))
                  }
                  noun={param.key === "fallbackRecipient" ? "fallback recipient" : "recipient"}
                />
              </>
            ) : (
              <>
                <Label htmlFor={param.key}>{param.label}</Label>
                <Input
                  id={param.key}
                  type="number"
                  min={param.min}
                  max={param.max}
                  value={(localParams[param.key] as number) ?? param.defaultValue}
                  onChange={(e) => {
                    const v = parseInt(e.target.value, 10);
                    if (!isNaN(v)) {
                      setLocalParams((prev) => ({ ...prev, [param.key]: v }));
                    }
                  }}
                />
              </>
            )}
            {targetHint(param)}
            {holds && param.key === "groups" && (
              <>
                {holds.groups && <p className="text-xs text-muted-foreground">{holds.groups}</p>}
                <p className="text-xs text-muted-foreground">{HDP_ROLE_ASSIGNABLE_NOTE}</p>
              </>
            )}
            <p className="text-xs text-muted-foreground">{param.description}</p>
          </div>
        ))}
      </div>
    );
  }

  /** Render parameter inputs based on the template */
  function renderParameters(auto: Automation) {
    // Template-specific editable forms
    if (auto.templateId === "inactive-guest-cleanup" || auto.templateId === "orphaned-guests") {
      return renderParamList(INACTIVE_GUEST_PARAMS);
    }
    if (auto.templateId === "baseline-drift-report") {
      return renderParamList(BASELINE_DRIFT_PARAMS);
    }
    if (auto.templateId === "permission-watch") {
      return renderParamList(PERMISSION_WATCH_PARAMS);
    }
    // The template's own parameter list: one source for the deploy and the detail page.
    if (TEMPLATE_PARAMETER_JOBS.has(auto.templateId) && template) {
      return renderParamList(template.parameters, auto.templateId);
    }

    // Generic key-value display for other templates (read-only)
    const entries = Object.entries(auto.parameters);
    if (entries.length === 0) {
      return (
        <p className="text-sm text-muted-foreground">
          This automation has no configurable parameters.
        </p>
      );
    }

    return (
      <div className="space-y-3">
        {entries.map(([key, value]) => (
          <div key={key} className="flex items-center justify-between border-b pb-2">
            <span className="text-sm font-medium">{key}</span>
            <span className="text-sm text-muted-foreground">{String(value)}</span>
          </div>
        ))}
      </div>
    );
  }

  // A watch without rights would only fail on every run, mailing nobody.
  const missingWatchRights =
    automation.templateId === "permission-watch" &&
    parseWatchSelection(localParams.rights ?? automation.parameters.rights).length === 0;
  // Hard Deletion Protection: judged on what the form shows, template defaults included (decisions 3, 5).
  const hdpHolds =
    automation.templateId === HDP_TEMPLATE_ID && template
      ? hdpFormHolds({ ...Object.fromEntries(template.parameters.map((p) => [p.key, p.defaultValue])), ...localParams })
      : null;
  const saveHold = missingWatchRights ? "Add at least one right to watch before saving." : (hdpHolds?.save ?? null);
  // The snapshot a watch's next run compares against, in its current mode.
  // A failing first run leaves one without rights — that is no check yet.
  const watchSnapshot =
    automation.templateId === "permission-watch"
      ? (automation.driftState?.[automation.executionMode || "dry-run"] as WatchState | undefined)
      : undefined;
  // Only App Owner Attestation has a Campaign tab; its identity-team mail
  // links straight to it with ?tab=campaign.
  const hasCampaignTab = automation.templateId === "app-owner-attestation";
  const requestedTab = searchParams.get("tab");
  const initialTab =
    requestedTab === "history" || (requestedTab === "campaign" && hasCampaignTab)
      ? requestedTab
      : "configuration";

  return (
    <div className="space-y-6">
      {/* Back navigation link */}
      <Link
        to="/automations"
        className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
      >
        <ArrowLeft className="h-4 w-4" />
        Back to Scheduled Jobs
      </Link>

      <Alert className="border-amber-200 bg-amber-50 text-amber-800 dark:border-amber-800 dark:bg-amber-900/20 dark:text-amber-300">
        <FlaskConical className="h-4 w-4" />
        <AlertTitle>How Dry Run works</AlertTitle>
        <AlertDescription>
          {/* Single <p> wrapper — AlertDescription is a CSS grid container,
              so mixing inline elements with raw text nodes would otherwise
              put each text run on its own row. */}
          <p>
            Configuration is persisted on the backend. In <span className="font-medium">Dry Run</span> mode, real data is queried but no write actions are performed. Switch to <span className="font-medium">Live</span> mode to enable real changes.
          </p>
        </AlertDescription>
      </Alert>

      <SchedulerOffNotice />

      {/* Delegated auth banner — scheduled runs are skipped in this mode
          because the server has no token when nobody is signed in. Only
          manual Run Now triggers actually execute. */}
      {isDelegatedMode && (
        <Alert className="border-blue-200 bg-blue-50 text-blue-900 dark:border-blue-800 dark:bg-blue-900/20 dark:text-blue-200">
          <FlaskConical className="h-4 w-4" />
          <AlertTitle>Delegated auth mode active</AlertTitle>
          <AlertDescription>
            <p>
              Scheduled runs are <span className="font-medium">skipped</span> while the backend is in delegated mode — only manual <span className="font-medium">Run Now</span> works. Mails are sent via your own mailbox (<code>/me/sendMail</code>). Switch to Managed Identity or App Registration in Settings for headless production runs.
            </p>
            {runNeedsBackendIdentity && (
              <p className="mt-2">
                <span className="font-medium">This automation cannot run in delegated mode at all</span> — it needs the backend's own identity and its application permissions. Run Now is unavailable until Settings uses Managed Identity or App Registration.
              </p>
            )}
          </AlertDescription>
        </Alert>
      )}

      {/* Page header with status badge, tier badge, and action buttons */}
      <PageHeader
        title={automation.name}
        actions={
          <div className="flex items-center gap-2">
            <AutomationStatusBadge status={automation.status} />
            <Badge className={TIER_BADGE[automation.tier]}>
              {automation.tier.toUpperCase()}
            </Badge>

            <DisabledReason reason={configHold}>
              <Button
                onClick={() => setRunDialogOpen(true)}
                disabled={
                  automation.status === "running" || runNeedsBackendIdentity || configHold !== null
                }
                size="sm"
              >
                <Play className="h-4 w-4" />
                Run Now
              </Button>
            </DisabledReason>

            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="outline" size="icon">
                  <MoreHorizontal className="h-4 w-4" />
                  <span className="sr-only">More actions</span>
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuItem
                  onClick={() =>
                    handleStatusChange(
                      automation.status === "enabled" ? "disabled" : "enabled"
                    )
                  }
                  disabled={automation.status === "running"}
                >
                  {automation.status === "enabled" ? (
                    <>
                      <Pause className="h-4 w-4" />
                      Disable Automation
                    </>
                  ) : (
                    <>
                      <Play className="h-4 w-4" />
                      Enable Automation
                    </>
                  )}
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuItem
                  variant="destructive"
                  onClick={() => setDeleteDialogOpen(true)}
                >
                  <Trash2 className="h-4 w-4" />
                  Delete Automation
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        }
      />

      {/* Since when a running job runs, its step, and a stall (run progress spec 1, 5) */}
      <RunProgress automation={automation} />

      {/* Tabs: Configuration, Execution History, and Campaign where the template has one */}
      <Tabs value={tab ?? initialTab} onValueChange={setTab}>
        <TabsList>
          <TabsTrigger value="configuration">Configuration</TabsTrigger>
          <TabsTrigger value="history">Execution History</TabsTrigger>
          {hasCampaignTab && <TabsTrigger value="campaign">Campaign</TabsTrigger>}
        </TabsList>

        {/* ── Configuration Tab ──────────────────────────────────── */}
        <TabsContent value="configuration" className="space-y-6 mt-4">
          {/* Card 1: Description & Status */}
          <Card>
            <CardHeader>
              <CardTitle>Description & Status</CardTitle>
              <CardDescription>
                Overview of what this automation does and its current execution state.
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              <p className="text-sm">{automation.description}</p>

              <div className="grid gap-2 sm:max-w-xs">
                <Label htmlFor="status-select">Status</Label>
                <Select
                  value={automation.status === "running" ? "enabled" : automation.status}
                  onValueChange={handleStatusChange}
                  disabled={automation.status === "running"}
                >
                  <SelectTrigger id="status-select">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="enabled">Enabled</SelectItem>
                    <SelectItem value="disabled">Disabled</SelectItem>
                  </SelectContent>
                </Select>
              </div>

              <div className="flex flex-wrap gap-x-6 gap-y-2 text-sm text-muted-foreground">
                <span>
                  Last run:{" "}
                  <span className="font-medium text-foreground">
                    {formatDateTime(automation.lastRunAt)}
                  </span>
                </span>
                {automation.nextRunAt && (
                  <span>
                    Next run:{" "}
                    <span className="font-medium text-foreground">
                      {formatDateTime(automation.nextRunAt)}
                    </span>
                  </span>
                )}
              </div>

              {automation.templateId === "permission-watch" && (
                <p className="text-sm text-muted-foreground">
                  {watchSnapshot?.rights.length ? (
                    <>
                      Compared against: check on {formatDateTime(watchSnapshot.takenAt)} ·{" "}
                      <Link
                        to={`/permission-check?watch=${automation.id}`}
                        className="font-medium text-primary hover:underline"
                      >
                        Show holders
                      </Link>
                    </>
                  ) : (
                    "No check yet — the first run sets the starting point."
                  )}
                </p>
              )}
            </CardContent>
          </Card>

          {/* Card 2: Execution Mode */}
          <Card>
            <CardHeader>
              <CardTitle>Execution Mode</CardTitle>
              <CardDescription>
                {isReadOnly
                  ? "Controls whether this report reaches its real recipients. It never changes anything in your tenant."
                  : "Controls whether this automation makes real changes to your tenant."}
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="grid gap-2 sm:max-w-xs">
                <Label htmlFor="execution-mode-select">Mode</Label>
                <Select
                  value={automation.executionMode || "dry-run"}
                  onValueChange={(v) => handleExecutionModeChange(v as ExecutionMode)}
                >
                  <SelectTrigger id="execution-mode-select">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="dry-run">Dry Run</SelectItem>
                    <SelectItem value="live">Live</SelectItem>
                  </SelectContent>
                </Select>
                <p className="text-xs text-muted-foreground">
                  {isReadOnly
                    ? (automation.executionMode || "dry-run") === "dry-run"
                      ? "Checks the live tenant, but mails only the Dry-Run preview recipients (if enabled below). The run history shows who would have been notified."
                      : `Checks the live tenant and ${template?.liveEffect ?? "mails the configured recipients when the result changed"}. Nothing in the tenant is modified.`
                    : (automation.executionMode || "dry-run") === "dry-run"
                      ? "Queries real data from Microsoft Graph but does not execute write actions. Actions are logged as [DRY RUN]. Safe for testing."
                      : template?.liveEffect
                        ? `Queries real data and changes the tenant: ${template.liveEffect}`
                        : "Queries real data and executes write actions (disable accounts, remove credentials, revoke sessions) against the tenant."}
                </p>
              </div>

              {(automation.executionMode || "dry-run") === "live" && !isReadOnly && (
                <div className="flex items-start gap-2 rounded-md border border-amber-200 bg-amber-50 p-3 text-sm text-amber-800 dark:border-amber-800 dark:bg-amber-900/20 dark:text-amber-300">
                  <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" />
                  <span>
                    Live mode will make real changes to your tenant when this automation runs. Make sure you have verified the results in Dry Run mode first.
                  </span>
                </div>
              )}

              {/* Dry-Run preview mail toggle — shown only in Dry Run mode
                  because it has no effect in Live mode (Live always sends
                  to the real recipient). */}
              {(automation.executionMode || "dry-run") === "dry-run" && (
                <div className="grid gap-2 border-t pt-4">
                  <div className="flex items-center gap-2">
                    <Checkbox
                      id="send-dryrun-preview"
                      checked={automation.sendDryRunPreview ?? false}
                      onCheckedChange={(checked) =>
                        handleSendDryRunPreviewChange(!!checked)
                      }
                    />
                    <Label htmlFor="send-dryrun-preview">
                      Send preview mail on Dry Run
                    </Label>
                  </div>
                  <p className="text-xs text-muted-foreground">
                    When enabled, each Dry Run sends a preview copy of every notification
                    the automation would send in Live mode to the Dry-Run preview recipients
                    configured in <span className="font-medium">Settings → Notifications</span>{" "}
                    (and, in delegated auth, to your own UPN). Previews carry a{" "}
                    <code>[DRY RUN PREVIEW]</code> subject prefix and a red warning banner so
                    they cannot be mistaken for real notifications.
                  </p>
                </div>
              )}
            </CardContent>
          </Card>

          {/* Card: Category — single-select editor. Resolver pre-fills
              from the stored value, or "monitoring" when it is missing
              or unknown. */}
          <Card>
            <CardHeader>
              <CardTitle>Category</CardTitle>
              <CardDescription>
                The operational intent of this automation. Drives the Category column
                and filter on the Scheduled Jobs page and keeps your inventory scannable
                by intent (Hygiene, Monitoring, Lifecycle, Compliance, Provisioning).
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-2">
              {(() => {
                const current = resolveOperationalCategory(automation);
                return (
                  <>
                    <Select
                      value={current}
                      onValueChange={(v) =>
                        handleCategoryChange(v as OperationalCategory)
                      }
                    >
                      <SelectTrigger className="sm:max-w-xs">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {OPERATIONAL_CATEGORY_ORDER.map((key) => (
                          <SelectItem key={key} value={key}>
                            {OPERATIONAL_CATEGORY_LABEL[key]}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    <p className="text-xs text-muted-foreground">
                      {OPERATIONAL_CATEGORY_DESCRIPTION[current]}
                    </p>
                  </>
                );
              })()}
            </CardContent>
          </Card>

          {/* Card 3: Required Permissions */}
          {template && (
            <Card>
              <CardHeader>
                <CardTitle>Required Permissions</CardTitle>
                <CardDescription>
                  Microsoft Graph API permissions needed by this automation's backend Service Principal.
                </CardDescription>
              </CardHeader>
              <CardContent>
                <div className="space-y-2">
                  {template.requiredPermissions.map((perm) => (
                    <div key={perm} className="flex items-center gap-2">
                      <ShieldCheck className="h-4 w-4 text-muted-foreground" />
                      <code className="text-sm">{perm}</code>
                    </div>
                  ))}
                </div>
                <p className="mt-3 text-xs text-muted-foreground">
                  These permissions must be granted as <span className="font-medium">Application permissions</span> with admin consent on the Service Principal configured in Settings.
                </p>
              </CardContent>
            </Card>
          )}

          {/* Card 4: Parameters */}
          <Card>
            <CardHeader>
              <CardTitle>Parameters</CardTitle>
              <CardDescription>
                Configuration values that control how this automation processes resources.
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-6">
              {renderParameters(automation)}

              <div className="flex items-center gap-3">
                <Button onClick={handleSaveParameters} size="sm" disabled={saveHold !== null}>
                  Save Changes
                </Button>
                {saveHold && <span className="text-sm text-muted-foreground">{saveHold}</span>}
              </div>
            </CardContent>
          </Card>

          {/* Card 3: Schedule */}
          <Card>
            <CardHeader>
              <CardTitle>Schedule</CardTitle>
              <CardDescription>
                When this automation runs automatically. All times are in UTC.
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-6">
              <ScheduleFields
                idPrefix="detail"
                frequency={localFrequency}
                timeUtc={localTimeUtc}
                dayOfWeek={localDayOfWeek}
                dayOfMonth={localDayOfMonth}
                everyHours={localEveryHours}
                onFrequencyChange={setLocalFrequency}
                onTimeUtcChange={setLocalTimeUtc}
                onDayOfWeekChange={setLocalDayOfWeek}
                onDayOfMonthChange={setLocalDayOfMonth}
                onEveryHoursChange={setLocalEveryHours}
                allowQuarterHourly={template?.allowQuarterHourly === true}
              />

              {/* Current schedule display */}
              <div className="rounded-md border border-muted p-3">
                <p className="mb-1 text-xs font-medium text-muted-foreground">
                  Current schedule
                </p>
                <AutomationScheduleDisplay schedule={automation.schedule} />
                {automation.nextRunAt && (
                  <p className="mt-1 text-xs text-muted-foreground">
                    Next scheduled run: {formatDateTime(automation.nextRunAt)}
                  </p>
                )}
              </div>

              <Button onClick={handleSaveSchedule} size="sm">
                Save Changes
              </Button>
            </CardContent>
          </Card>
        </TabsContent>

        {/* ── Execution History Tab ──────────────────────────────── */}
        <TabsContent value="history" className="mt-4">
          <AutomationHistoryList runs={runs} isLoading={false} />
        </TabsContent>

        {/* ── Campaign Tab (App Owner Attestation) — mounted only while open ── */}
        {hasCampaignTab && (
          <TabsContent value="campaign" className="mt-4">
            <AppAttestationCampaignTab automationId={automation.id} lastRunAt={automation.lastRunAt} />
          </TabsContent>
        )}
      </Tabs>

      {/* Dialogs */}
      <RunNowDialog
        automation={automation}
        readOnly={isReadOnly}
        liveEffect={template?.liveEffect}
        open={runDialogOpen}
        onOpenChange={setRunDialogOpen}
        onConfirm={handleConfirmRun}
        isRunning={isRunning}
      />
      <DeleteAutomationDialog
        automation={automation}
        open={deleteDialogOpen}
        onOpenChange={setDeleteDialogOpen}
        onConfirm={handleConfirmDelete}
      />
    </div>
  );
}

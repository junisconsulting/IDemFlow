import { useState, useEffect, useRef } from "react";
import { useParams, useNavigate, useLocation, Link } from "react-router-dom";
import { toast } from "sonner";
import { ArrowLeft, Rocket, Loader2 } from "lucide-react";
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
import { Label } from "@/components/ui/label";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { ScheduleFields } from "@/components/automations/ScheduleFields";
import { RecipientsPicker } from "@/components/automations/RecipientsPicker";
import { ExcludedAppsPicker } from "@/components/automations/ExcludedAppsPicker";
import { WatchRightsField } from "@/components/permission-check/WatchRightsField";
import { parseWatchSelection, serializeWatchSelection } from "@/lib/access/permissionWatch";
import { useAutomations } from "@/hooks/useAutomations";
import { useSettings } from "@/contexts/SettingsContext";
import { HDP_ROLE_ASSIGNABLE_NOTE, HDP_TEMPLATE_ID, hdpFormHolds } from "@/lib/automations/hardDeletionJob";
import { isAzureDevOpsProjectWiki, isOtherProvidersParameter, repositoryTargetHint } from "@/lib/automations/tenantDocTarget";
import { TIER_BADGE, TIER_LABEL_SHORT } from "@/lib/tiers";
import {
  OPERATIONAL_CATEGORY_ORDER,
  OPERATIONAL_CATEGORY_LABEL,
  OPERATIONAL_CATEGORY_DESCRIPTION,
} from "@/lib/operationalCategories";
import type { OperationalCategory } from "@/lib/operationalCategories";
import type {
  ExecutionMode,
  ScheduleFrequency,
  WeekDay,
} from "@/types/automation";

/**
 * Generic deploy page for built-in automation templates. Reads the
 * templateId from the URL, loads the template's parameter definitions
 * from the backend, and renders a form that lets the admin configure
 * schedule, execution mode, and all template-specific parameters.
 *
 * On deploy, creates the automation and navigates to the detail page.
 */
export function TemplateDeployPage() {
  const { templateId } = useParams<{ templateId: string }>();
  const navigate = useNavigate();
  // Permission Check hands its selection over as `watchRights` ("Watch this
  // selection"); it pre-fills the template's rights parameter.
  const handover = (useLocation().state as { watchRights?: unknown[] } | null)?.watchRights;
  const { templates, templatesLoaded, templatesError, createAutomation } = useAutomations();
  const { settings } = useSettings();
  const githubAppConfigured = Boolean(settings.githubAppId) && settings.hasGithubAppPrivateKey === true;

  const template = templates.find((t) => t.id === templateId);

  // ── Form state ───────────────────────────────────────────────
  // Several instances of one template can exist (every watch is one), so
  // the name is the admin's; it starts as the template name.
  const [name, setName] = useState("");
  const [frequency, setFrequency] = useState<ScheduleFrequency>("daily");
  const [timeUtc, setTimeUtc] = useState<number>(3);
  const [dayOfWeek, setDayOfWeek] = useState<WeekDay>("monday");
  const [dayOfMonth, setDayOfMonth] = useState<number>(1);
  const [everyHours, setEveryHours] = useState<number>(4);
  const [executionMode, setExecutionMode] = useState<ExecutionMode>("dry-run");
  const [sendDryRunPreview, setSendDryRunPreview] = useState(true);
  const [operationalCategory, setOperationalCategory] =
    useState<OperationalCategory>(template?.operationalCategory ?? "hygiene");
  const [isSubmitting, setIsSubmitting] = useState(false);

  // Dynamic parameter values — initialized from template defaults
  const [params, setParams] = useState<Record<string, number | string | boolean>>(() => {
    if (!template) return {};
    const defaults: Record<string, number | string | boolean> = {};
    for (const p of template.parameters) {
      defaults[p.key] = p.defaultValue;
    }
    return defaults;
  });

  function updateParam(key: string, value: number | string | boolean) {
    setParams((prev) => ({ ...prev, [key]: value }));
  }

  // Tracks which template id the one-time seeding effect below has run for.
  const seededTemplateId = useRef<string | null>(null);

  // The template list loads asynchronously, so on the first render `template`
  // is undefined and the `params` initializer above returns {} — which would
  // leave every field blank/unchecked once the form appears and, worse, ship
  // a deploy with missing parameters that the engine then fills with its own
  // (broader) fallback defaults. Re-seed each parameter with its template
  // default once the template resolves, without clobbering anything the admin
  // has already set. Runs once, before the form becomes interactive.
  useEffect(() => {
    if (!template) return;
    // Seed exactly once per template id. The guard makes the "runs once"
    // invariant real: a later re-render or templates refetch that yields a new
    // `template` object identity must not re-run setOperationalCategory and
    // clobber the category the admin has since chosen. Navigating to a
    // different template (new id) does re-seed, which is intended.
    if (seededTemplateId.current === template.id) return;
    seededTemplateId.current = template.id;
    setParams((prev) => {
      const seeded = { ...prev };
      for (const p of template.parameters) {
        if (p.type === "rights-picker" && handover?.length && !(p.key in seeded)) {
          seeded[p.key] = serializeWatchSelection(parseWatchSelection(handover));
        }
        if (!(p.key in seeded)) seeded[p.key] = p.defaultValue;
      }
      return seeded;
    });
    setOperationalCategory(template.operationalCategory ?? "hygiene");
    setName((prev) => prev || template.name);
    // A template may bring its own cadence (Permission Watch: every 4 hours).
    const preset = template.defaultSchedule;
    if (preset) {
      setFrequency(preset.frequency);
      setTimeUtc(preset.timeUtc);
      if (preset.everyHours) setEveryHours(preset.everyHours);
    }
  }, [template, handover]);

  // ── Loading state: templates fetch still in flight ──────────
  // Without this gate, the first render (before fetchTemplates
  // resolves) would flash the "Template not found" fallback for a
  // few hundred ms — jarring for the admin, since the template
  // does exist in the catalog.
  if (!templatesLoaded) {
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
          <span className="text-sm">Loading template…</span>
        </div>
      </div>
    );
  }

  // ── Not-found state: fetch completed but no matching id ─────
  if (!template) {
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
          <h3 className="mb-2 text-lg font-semibold">
            {templatesError ? "Templates could not be read" : "Template not found"}
          </h3>
          <p className="mb-4 max-w-md text-sm text-muted-foreground">
            {templatesError ?? (
              <>
                The template &quot;{templateId}&quot; could not be found.
                It may have been removed or renamed.
              </>
            )}
          </p>
          <Button asChild>
            <Link to="/automations">Back to Scheduled Jobs</Link>
          </Button>
        </div>
      </div>
    );
  }

  // A watch without rights would only fail on its first run — say so now.
  const missingRights = template.parameters.some(
    (p) => p.type === "rights-picker" && parseWatchSelection(params[p.key]).length === 0,
  );
  // Hard Deletion Protection: a tier to save, T0 for groups (spec hard-deletion-protection-job, decisions 3, 5).
  const hdpHolds = template.id === HDP_TEMPLATE_ID ? hdpFormHolds(params) : null;
  const deployHold = missingRights ? "Add at least one right to watch before deploying." : (hdpHolds?.save ?? null);

  async function handleDeploy() {
    if (!template) return;
    setIsSubmitting(true);
    try {
      const schedule = {
        frequency,
        timeUtc,
        ...(frequency === "weekly" ? { dayOfWeek } : {}),
        ...(frequency === "monthly" ? { dayOfMonth } : {}),
        ...(frequency === "hourly" ? { everyHours } : {}),
      };

      const created = await createAutomation({
        name: name.trim() || template.name,
        description: `Deployed from built-in template "${template.name}".`,
        templateId: template.id,
        status: "enabled",
        tier: template.tier,
        executionMode,
        schedule,
        parameters: params,
        sendDryRunPreview,
        operationalCategory,
      });

      const deployedName = name.trim() || template.name;
      toast.success(
        executionMode === "live"
          ? `"${deployedName}" deployed in Live mode`
          : `"${deployedName}" deployed in Dry Run mode`
      );
      navigate(`/automations/${created.id}`);
    } catch (err) {
      const message = err instanceof Error ? err.message : "Unknown error";
      toast.error(`Failed to deploy: ${message}`);
    } finally {
      setIsSubmitting(false);
    }
  }

  return (
    <div className="space-y-6">
      <Link
        to="/automations"
        className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
      >
        <ArrowLeft className="h-4 w-4" />
        Back to Scheduled Jobs
      </Link>

      <PageHeader
        title={`Set Up: ${template.name}`}
        actions={
          <Badge className={TIER_BADGE[template.tier]}>
            {TIER_LABEL_SHORT[template.tier]}
          </Badge>
        }
      />

      {/* ── Parameters ─────────────────────────────────────────── */}
      <Card>
        <CardHeader>
          <CardTitle>Parameters</CardTitle>
          <CardDescription>
            Configure how this automation behaves. All values can be changed later on the detail page.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="grid gap-2 sm:max-w-md">
            <Label htmlFor="deploy-name">Name</Label>
            <Input id="deploy-name" value={name} onChange={(e) => setName(e.target.value)} />
            <p className="text-xs text-muted-foreground">
              Shown in the automation list and, for mail-sending automations, in every mail.
            </p>
          </div>
          {template.parameters.map((p) => {
            // An Azure DevOps project wiki gets no root README.md (start page spec 3).
            if (template.id === "tenant-documentation" && p.key === "startPage" && isAzureDevOpsProjectWiki(String(params.repositoryUrl ?? ""))) {
              return null;
            }
            // Only the chosen illustration provider's fields (Anthropic key spec 4).
            if (template.id === "tenant-documentation" && isOtherProvidersParameter(p.key, params)) return null;
            const isUserPicker = p.type === "user-picker";
            const groupsHold = p.key === "groups" ? (hdpHolds?.groups ?? null) : null;
            const targetHint =
              template.id === "tenant-documentation" && p.key === "repositoryUrl"
                ? repositoryTargetHint(String(params[p.key] ?? ""), githubAppConfigured)
                : null;
            return (
              <div key={p.key} className="grid gap-2">
                {p.type === "boolean" ? (
                  <div className="flex items-center gap-2">
                    {/* A disabled box shows unchecked: the run protects no groups then, whatever is stored. */}
                    <Checkbox
                      id={`param-${p.key}`}
                      checked={!groupsHold && params[p.key] === true}
                      disabled={groupsHold !== null}
                      onCheckedChange={(checked) =>
                        updateParam(p.key, checked === true)
                      }
                    />
                    <Label htmlFor={`param-${p.key}`}>{p.label}</Label>
                  </div>
                ) : isUserPicker ? (
                  <>
                    <Label>{p.label}</Label>
                    <RecipientsPicker
                      value={(params[p.key] as string) ?? ""}
                      onChange={(v) => updateParam(p.key, v)}
                      noun={p.key === "fallbackRecipient" ? "fallback recipient" : "recipient"}
                    />
                  </>
                ) : p.type === "select" ? (
                  <>
                    <Label htmlFor={`param-${p.key}`}>{p.label}</Label>
                    <Select value={String(params[p.key] ?? p.defaultValue)} onValueChange={(v) => updateParam(p.key, v)}>
                      <SelectTrigger id={`param-${p.key}`} className="sm:max-w-md">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {(p.options ?? []).map((o) => (
                          <SelectItem key={o.value} value={o.value}>
                            {o.label}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </>
                ) : p.type === "app-picker" ? (
                  <>
                    <Label>{p.label}</Label>
                    <ExcludedAppsPicker
                      value={(params[p.key] as string) ?? ""}
                      onChange={(v) => updateParam(p.key, v)}
                    />
                  </>
                ) : p.type === "rights-picker" ? (
                  <>
                    <Label>{p.label}</Label>
                    <WatchRightsField
                      value={(params[p.key] as string) ?? ""}
                      onChange={(v) => updateParam(p.key, v)}
                    />
                  </>
                ) : (
                  <>
                    <Label htmlFor={`param-${p.key}`}>{p.label}</Label>
                    <Input
                      id={`param-${p.key}`}
                      type={
                        p.type === "number"
                          ? "number"
                          : p.type === "date"
                            ? "date"
                            : "text"
                      }
                      min={p.min}
                      max={p.max}
                      value={(params[p.key] as string | number) ?? ""}
                      onChange={(e) =>
                        updateParam(
                          p.key,
                          p.type === "number"
                            ? Number(e.target.value)
                            : e.target.value
                        )
                      }
                    />
                  </>
                )}
                {targetHint && <p className="text-xs text-muted-foreground">{targetHint}</p>}
                {groupsHold && <p className="text-xs text-muted-foreground">{groupsHold}</p>}
                {hdpHolds && p.key === "groups" && <p className="text-xs text-muted-foreground">{HDP_ROLE_ASSIGNABLE_NOTE}</p>}
                <p className="text-xs text-muted-foreground">{p.description}</p>
              </div>
            );
          })}

          {template.parameters.length === 0 && (
            <p className="text-sm text-muted-foreground">
              This template has no configurable parameters.
            </p>
          )}
        </CardContent>
      </Card>

      {/* ── Schedule ───────────────────────────────────────────── */}
      <Card>
        <CardHeader>
          <CardTitle>Schedule</CardTitle>
          <CardDescription>
            How often should this automation run?
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <ScheduleFields
            idPrefix="deploy"
            frequency={frequency}
            timeUtc={timeUtc}
            dayOfWeek={dayOfWeek}
            dayOfMonth={dayOfMonth}
            everyHours={everyHours}
            onFrequencyChange={setFrequency}
            onTimeUtcChange={setTimeUtc}
            onDayOfWeekChange={setDayOfWeek}
            onDayOfMonthChange={setDayOfMonth}
            onEveryHoursChange={setEveryHours}
            allowQuarterHourly={template.allowQuarterHourly === true}
          />
        </CardContent>
      </Card>

      {/* ── Execution Mode & Category ──────────────────────────── */}
      <Card>
        <CardHeader>
          <CardTitle>Execution</CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="grid gap-2 sm:max-w-xs">
            <Label>Mode</Label>
            <Select
              value={executionMode}
              onValueChange={(v) => setExecutionMode(v as ExecutionMode)}
            >
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="dry-run">Dry Run — preview only, no changes</SelectItem>
                <SelectItem value="live">
                  {/* A read-only template's Live mode changes nothing — it only mails */}
                  {template?.readOnly
                    ? `Live — ${template.liveEffect ?? "mails the real recipients"}, no tenant changes`
                    : "Live — real tenant changes"}
                </SelectItem>
              </SelectContent>
            </Select>
            {/* A tenant-changing template that names its own effect says it, not the generic wording (decision 32). */}
            {!template.readOnly && template.liveEffect && (
              <p className="text-xs text-muted-foreground">In Live mode: {template.liveEffect}</p>
            )}
          </div>

          <div className="flex items-center gap-2">
            <Checkbox
              id="deploy-dry-run-preview"
              checked={sendDryRunPreview}
              onCheckedChange={(checked) =>
                setSendDryRunPreview(checked === true)
              }
            />
            <Label htmlFor="deploy-dry-run-preview">
              Send dry-run preview emails
            </Label>
          </div>
          <p className="text-xs text-muted-foreground">
            When enabled, dry-run executions will send preview copies of notification
            emails to the configured preview recipients in Settings.
          </p>

          <div className="grid gap-2 sm:max-w-xs">
            <Label>Operational Category</Label>
            <Select
              value={operationalCategory}
              onValueChange={(v) => setOperationalCategory(v as OperationalCategory)}
            >
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                {OPERATIONAL_CATEGORY_ORDER.map((cat) => (
                  <SelectItem key={cat} value={cat}>
                    <div>
                      <span>{OPERATIONAL_CATEGORY_LABEL[cat]}</span>
                      <span className="ml-2 text-xs text-muted-foreground">
                        {OPERATIONAL_CATEGORY_DESCRIPTION[cat]}
                      </span>
                    </div>
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        </CardContent>
      </Card>

      {/* ── Deploy Button ──────────────────────────────────────── */}
      <div className="flex items-center justify-end gap-3">
        {deployHold && <p className="text-sm text-muted-foreground">{deployHold}</p>}
        <Button variant="outline" asChild>
          <Link to="/automations">Cancel</Link>
        </Button>
        <Button onClick={handleDeploy} disabled={isSubmitting || deployHold !== null}>
          {isSubmitting ? (
            <Loader2 className="mr-1 h-4 w-4 animate-spin" />
          ) : (
            <Rocket className="mr-1 h-4 w-4" />
          )}
          Deploy
        </Button>
      </div>
    </div>
  );
}

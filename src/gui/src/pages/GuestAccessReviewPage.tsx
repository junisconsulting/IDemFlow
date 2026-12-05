import { useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { useHomeAccount } from "@/hooks/useHomeAccount";
import { toast } from "sonner";
import {
  ArrowLeft,
  Info,
  ShieldCheck,
  UserCheck,
  Users,
  Bell,
  Settings2,
  Calendar,
  AlertTriangle,
  Loader2,
  CheckCircle,
  XCircle,
  ExternalLink,
  RefreshCw,
} from "lucide-react";
import { PageHeader } from "@/components/layout/PageHeader";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Separator } from "@/components/ui/separator";
import { Switch } from "@/components/ui/switch";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { useAccessReviews } from "@/hooks/useAccessReviews";
import { useLicenseCheck } from "@/hooks/useLicenseCheck";
import { useConsentedScopes } from "@/hooks/useConsentedScopes";
import { getAuthConfig } from "@/config/runtimeConfig";

// ── Types for the form state ──────────────────────────────────

interface FormState {
  // Basic
  displayName: string;
  description: string;
  // Schedule
  frequency: "monthly" | "quarterly" | "semi-annual" | "annual";
  instanceDurationInDays: number;
  startDate: string;
  rangeType: "noEnd" | "endDate";
  endDate: string;
  // Reviewer behavior
  defaultDecision: "Deny" | "Approve" | "NoAction";
  defaultDecisionEnabled: boolean;
  autoApplyDecisionsEnabled: boolean;
  // Notifications
  emailNotificationsEnabled: boolean;
  reminderNotificationsEnabled: boolean;
  // Advanced
  recommendationsEnabled: boolean;
  justificationRequiredOnApproval: boolean;
  decisionHistoriesForReviewersEnabled: boolean;
}

const INITIAL_STATE: FormState = {
  displayName: "Guest Access Review — Group Owner Attestation",
  description:
    "Periodic review requiring each group's owners to confirm their guests' continued access. Non-responsive reviews apply the default decision.",
  frequency: "quarterly",
  instanceDurationInDays: 14,
  startDate: new Date().toISOString().split("T")[0],
  rangeType: "noEnd",
  endDate: "",
  defaultDecision: "Deny",
  defaultDecisionEnabled: true,
  autoApplyDecisionsEnabled: true,
  emailNotificationsEnabled: true,
  reminderNotificationsEnabled: true,
  recommendationsEnabled: true,
  justificationRequiredOnApproval: true,
  decisionHistoriesForReviewersEnabled: true,
};

/** Map user-facing frequency to Graph API recurrence pattern */
function frequencyToRecurrence(frequency: FormState["frequency"]) {
  switch (frequency) {
    case "monthly":
      return { type: "absoluteMonthly" as const, interval: 1 };
    case "quarterly":
      return { type: "absoluteMonthly" as const, interval: 3 };
    case "semi-annual":
      return { type: "absoluteMonthly" as const, interval: 6 };
    case "annual":
      return { type: "absoluteMonthly" as const, interval: 12 };
  }
}

/** Small helper: inline tooltip with info icon for form field descriptions */
function HelpTip({ text }: { text: string }) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Info className="inline h-3.5 w-3.5 text-muted-foreground cursor-help" />
      </TooltipTrigger>
      <TooltipContent side="right" className="max-w-xs text-xs">
        {text}
      </TooltipContent>
    </Tooltip>
  );
}

/**
 * Configuration page for creating a Guest Access Review in Entra ID.
 * The admin fills out the form and the page creates an accessReviewScheduleDefinition
 * via the Graph API targeting the guests of every Microsoft 365 group with the group's owners as reviewers.
 */
export function GuestAccessReviewPage() {
  const navigate = useNavigate();
  const account = useHomeAccount();
  const { createDefinition } = useAccessReviews();
  const licenseCheck = useLicenseCheck();
  const { scopes: consentedScopes, isLoading: isScopesLoading, refetch: refetchScopes } = useConsentedScopes();
  const authConfig = getAuthConfig();
  const [form, setForm] = useState<FormState>(INITIAL_STATE);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const isMissingLicense = !licenseCheck.isChecking && !licenseCheck.hasLicense;

  /** Required permissions for this feature */
  const requiredPermissions = ["AccessReview.ReadWrite.All"];
  const permissionStatus = requiredPermissions.map((perm) => ({
    scope: perm,
    consented: consentedScopes.some((s) => s.toLowerCase() === perm.toLowerCase()),
  }));
  const allPermissionsGranted = permissionStatus.every((p) => p.consented);

  /** Direct link to the App Registration's API Permissions blade in the Microsoft Entra admin center */
  const portalPermissionsUrl = `https://entra.microsoft.com/#view/Microsoft_AAD_RegisteredApps/ApplicationMenuBlade/~/CallAnAPI/appId/${authConfig.clientId}`;

  /** Type-safe form field updater */
  function update<K extends keyof FormState>(key: K, value: FormState[K]) {
    setForm((prev) => ({ ...prev, [key]: value }));
  }

  /** Build the Graph API request body from the form state */
  function buildRequestBody() {
    const recurrence = frequencyToRecurrence(form.frequency);

    // The signed-in admin is used as fallback reviewer
    // when a group has no assigned owners.
    const adminObjectId = account?.localAccountId ?? "";

    return {
      displayName: form.displayName,
      descriptionForAdmins: form.description,
      descriptionForReviewers: "Please review whether this guest account still needs access to our organization. If you are unsure, deny access — the guest can be re-invited.",
      scope: {
        "@odata.type": "#microsoft.graph.accessReviewQueryScope",
        query: "./members/microsoft.graph.user/?$count=true&$filter=(userType eq 'Guest')",
        queryType: "MicrosoftGraph",
      },
      instanceEnumerationScope: {
        "@odata.type": "#microsoft.graph.accessReviewQueryScope",
        query: "/v1.0/groups?$filter=(groupTypes/any(c:c+eq+'Unified'))&$count=true",
        queryType: "MicrosoftGraph",
        queryRoot: null,
      },
      reviewers: [
        {
          query: "./owners",
          queryType: "MicrosoftGraph",
          queryRoot: null,
        },
      ],
      fallbackReviewers: [
        {
          query: `/users/${adminObjectId}`,
          queryType: "MicrosoftGraph",
        },
      ],
      settings: {
        mailNotificationsEnabled: form.emailNotificationsEnabled,
        reminderNotificationsEnabled: form.reminderNotificationsEnabled,
        justificationRequiredOnApproval: form.justificationRequiredOnApproval,
        defaultDecisionEnabled: form.defaultDecisionEnabled,
        defaultDecision: form.defaultDecision,
        autoApplyDecisionsEnabled: form.autoApplyDecisionsEnabled,
        recommendationsEnabled: form.recommendationsEnabled,
        recommendationLookBackDuration: "P90D",
        decisionHistoriesForReviewersEnabled:
          form.decisionHistoriesForReviewersEnabled,
        instanceDurationInDays: form.instanceDurationInDays,
        recurrence: {
          pattern: {
            type: recurrence.type,
            interval: recurrence.interval,
          },
          range: {
            type: form.rangeType,
            startDate: form.startDate,
            ...(form.rangeType === "endDate" && form.endDate
              ? { endDate: form.endDate }
              : {}),
          },
        },
        applyActions: [
          {
            "@odata.type": "#microsoft.graph.removeAccessApplyAction",
          },
        ],
      },
    };
  }

  /** Submit the form to create the access review in Entra ID */
  async function handleSubmit() {
    if (!form.displayName.trim()) {
      toast.error("Please enter a display name for the access review.");
      return;
    }
    if (!form.startDate) {
      toast.error("Please select a start date.");
      return;
    }
    if (form.rangeType === "endDate" && !form.endDate) {
      toast.error("Please select an end date or choose 'No end date'.");
      return;
    }
    // The review's fallback reviewer is built from the signed-in admin's object
    // id. If MSAL hasn't resolved the account yet, that id is empty and the
    // fallback reviewer would be a degenerate "/users/" query — abort rather
    // than create a review whose auto-apply removals have no human backstop.
    if (!account?.localAccountId) {
      toast.error(
        "Could not resolve your account. Reload the page and sign in again before creating the review."
      );
      return;
    }

    setIsSubmitting(true);
    try {
      const body = buildRequestBody();
      await createDefinition(body);
      toast.success(
        `Access Review "${form.displayName}" created successfully.`
      );
      navigate("/automations");
    } catch {
      toast.error(
        "Failed to create the Access Review. Check permissions and try again."
      );
    } finally {
      setIsSubmitting(false);
    }
  }

  return (
    <div className="space-y-6">
      {/* Back navigation */}
      <Link
        to="/automations"
        className="inline-flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground"
      >
        <ArrowLeft className="h-4 w-4" />
        Back to Scheduled Jobs
      </Link>

      <PageHeader title="Guest Access Review Setup" />

      {/* Explainer banner */}
      <div className="flex gap-3 rounded-lg border border-indigo-200 bg-indigo-50 p-4 text-sm text-indigo-800 dark:border-indigo-800 dark:bg-indigo-900/20 dark:text-indigo-300">
        <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0" />
        <p>
          This creates an <span className="font-medium">Access Review</span> in Entra ID that reviews <span className="font-medium">Guest users</span> across all Microsoft 365 groups in your tenant. Each group&apos;s <span className="font-medium">owners</span> will be asked to confirm or deny continued guest membership at regular intervals. This is a native Entra ID governance feature — the review runs inside Microsoft&apos;s infrastructure, not in this tool.
        </p>
      </div>

      {/* License check banner */}
      {licenseCheck.isChecking && (
        <Alert className="border-zinc-200 bg-zinc-50 text-zinc-600 dark:border-zinc-700 dark:bg-zinc-900/20 dark:text-zinc-400">
          <Loader2 className="h-4 w-4 animate-spin" />
          <AlertDescription>Checking tenant licenses...</AlertDescription>
        </Alert>
      )}

      {isMissingLicense && (
        <Alert className="border-red-200 bg-red-50 text-red-800 dark:border-red-800 dark:bg-red-900/20 dark:text-red-300">
          <AlertTriangle className="h-4 w-4" />
          <AlertDescription>
            <span className="font-medium">Missing license.</span> Access Reviews require one of:
            <span className="font-medium"> Entra ID P2</span>,
            <span className="font-medium"> Microsoft 365 E5</span>,
            <span className="font-medium"> EMS E5</span>, or
            <span className="font-medium"> Entra ID Governance</span> add-on.
            None of these were found in your tenant. The form below is read-only until a qualifying license is available.
          </AlertDescription>
        </Alert>
      )}

      {licenseCheck.hasLicense && (
        <Alert className="border-emerald-200 bg-emerald-50 text-emerald-800 dark:border-emerald-800 dark:bg-emerald-900/20 dark:text-emerald-300">
          <ShieldCheck className="h-4 w-4" />
          <AlertDescription>
            License verified: <span className="font-medium">{licenseCheck.matchingLicenses.join(", ")}</span> — you can configure Access Reviews.
          </AlertDescription>
        </Alert>
      )}

      {/* ── Section 1: Basic Information ──────────────────────── */}
      <Card>
        <CardHeader>
          <div className="flex items-center gap-2">
            <Settings2 className="h-4 w-4 text-indigo-600" />
            <CardTitle className="text-base">Basic Information</CardTitle>
          </div>
          <CardDescription>
            Name and describe the access review. This is what reviewers see in
            their email notifications and the Entra portal.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="space-y-2">
            <Label htmlFor="displayName">
              Display Name <span className="text-destructive">*</span>
            </Label>
            <Input
              id="displayName"
              value={form.displayName}
              onChange={(e) => update("displayName", e.target.value)}
              placeholder="e.g. Guest Access Review — Quarterly"
            />
            <p className="text-xs text-muted-foreground">
              Shown to reviewers in emails and the My Access portal.
            </p>
          </div>
          <div className="space-y-2">
            <Label htmlFor="description">Description</Label>
            <Input
              id="description"
              value={form.description}
              onChange={(e) => update("description", e.target.value)}
              placeholder="Explain what this review covers and why it's important"
            />
            <p className="text-xs text-muted-foreground">
              Optional but recommended — helps reviewers understand what they
              are approving.
            </p>
          </div>
        </CardContent>
      </Card>

      {/* ── Section 2: Scope & Reviewers ─────────────────────── */}
      <Card>
        <CardHeader>
          <div className="flex items-center gap-2">
            <Users className="h-4 w-4 text-indigo-600" />
            <CardTitle className="text-base">Scope & Reviewers</CardTitle>
          </div>
          <CardDescription>
            Who is being reviewed and who performs the review.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          {/* Scope (fixed — all guests) */}
          <div className="rounded-md border p-4 space-y-2">
            <div className="flex items-center gap-2">
              <Label className="font-medium">Review Scope</Label>
              <Badge className="bg-indigo-100 text-indigo-800 dark:bg-indigo-900/30 dark:text-indigo-300">
                All Guests
              </Badge>
            </div>
            <p className="text-sm text-muted-foreground">
              All users with <code className="rounded bg-muted px-1 py-0.5 text-xs">userType = Guest</code> in
              the tenant will be included in each review cycle.
            </p>
          </div>

          {/* Reviewer (fixed — group owners) */}
          <div className="rounded-md border p-4 space-y-2">
            <div className="flex items-center gap-2">
              <UserCheck className="h-4 w-4 text-emerald-600" />
              <Label className="font-medium">Primary Reviewer</Label>
              <Badge variant="outline">Group Owners</Badge>
            </div>
            <p className="text-sm text-muted-foreground">
              Each group&apos;s <span className="font-medium">owners</span> are
              responsible for reviewing guest membership in their group.
              This is the standard reviewer type supported by the Access Reviews API
              for group-scoped reviews.
            </p>
          </div>

          {/* Fallback reviewer info */}
          <div className="rounded-md border border-amber-200 bg-amber-50 p-4 space-y-2 dark:border-amber-800 dark:bg-amber-900/20">
            <div className="flex items-center gap-2">
              <AlertTriangle className="h-4 w-4 text-amber-600" />
              <Label className="font-medium text-amber-800 dark:text-amber-300">
                Fallback Reviewer
              </Label>
            </div>
            <p className="text-sm text-amber-700 dark:text-amber-400">
              If a group has <span className="font-medium">no assigned owners</span>,
              the review falls back to you ({account?.name || account?.username || "the signed-in admin"}).
              We recommend ensuring all M365 groups have at least one owner before
              enabling this review.
            </p>
          </div>
        </CardContent>
      </Card>

      {/* ── Section 3: Schedule ──────────────────────────────── */}
      <Card>
        <CardHeader>
          <div className="flex items-center gap-2">
            <Calendar className="h-4 w-4 text-indigo-600" />
            <CardTitle className="text-base">Schedule</CardTitle>
          </div>
          <CardDescription>
            How often the review runs and how long reviewers have to respond.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="grid gap-4 sm:grid-cols-2">
            {/* Frequency */}
            <div className="space-y-2">
              <Label htmlFor="frequency">
                Review Frequency{" "}
                <HelpTip text="How often a new review cycle starts. Quarterly (every 3 months) is the most common choice for guest reviews." />
              </Label>
              <Select
                value={form.frequency}
                onValueChange={(v) =>
                  update("frequency", v as FormState["frequency"])
                }
              >
                <SelectTrigger id="frequency" className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="monthly">Monthly</SelectItem>
                  <SelectItem value="quarterly">Quarterly (every 3 months)</SelectItem>
                  <SelectItem value="semi-annual">Semi-annual (every 6 months)</SelectItem>
                  <SelectItem value="annual">Annual</SelectItem>
                </SelectContent>
              </Select>
            </div>

            {/* Duration */}
            <div className="space-y-2">
              <Label htmlFor="duration">
                Review Duration (days){" "}
                <HelpTip text="Number of days reviewers have to complete each review cycle. After this period, the default decision is applied to any unreviewed guests." />
              </Label>
              <Input
                id="duration"
                type="number"
                min={7}
                max={120}
                value={form.instanceDurationInDays}
                onChange={(e) =>
                  update(
                    "instanceDurationInDays",
                    Math.max(7, Math.min(120, Number(e.target.value)))
                  )
                }
              />
              <p className="text-xs text-muted-foreground">
                Between 7 and 120 days. Recommendation: 14 days for quarterly reviews.
              </p>
            </div>
          </div>

          <Separator />

          <div className="grid gap-4 sm:grid-cols-2">
            {/* Start date */}
            <div className="space-y-2">
              <Label htmlFor="startDate">
                Start Date <span className="text-destructive">*</span>
              </Label>
              <Input
                id="startDate"
                type="date"
                value={form.startDate}
                onChange={(e) => update("startDate", e.target.value)}
              />
              <p className="text-xs text-muted-foreground">
                First review cycle starts on this date.
              </p>
            </div>

            {/* End date / no end */}
            <div className="space-y-2">
              <Label htmlFor="rangeType">Review End</Label>
              <Select
                value={form.rangeType}
                onValueChange={(v) =>
                  update("rangeType", v as FormState["rangeType"])
                }
              >
                <SelectTrigger id="rangeType" className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="noEnd">No end date (recurring indefinitely)</SelectItem>
                  <SelectItem value="endDate">End on specific date</SelectItem>
                </SelectContent>
              </Select>
              {form.rangeType === "endDate" && (
                <Input
                  type="date"
                  value={form.endDate}
                  onChange={(e) => update("endDate", e.target.value)}
                  min={form.startDate}
                />
              )}
            </div>
          </div>
        </CardContent>
      </Card>

      {/* ── Section 4: Reviewer Behavior ─────────────────────── */}
      <Card>
        <CardHeader>
          <div className="flex items-center gap-2">
            <UserCheck className="h-4 w-4 text-indigo-600" />
            <CardTitle className="text-base">
              If the Reviewer Doesn&apos;t Respond
            </CardTitle>
          </div>
          <CardDescription>
            What happens when a group owner doesn&apos;t complete the review within
            the duration period.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          {/* Default decision */}
          <div className="space-y-2">
            <Label htmlFor="defaultDecision">
              Default Decision{" "}
              <HelpTip text="Applied automatically when a reviewer does not respond within the review duration. 'Deny' is the most secure option: access is revoked unless a group owner explicitly approves." />
            </Label>
            <Select
              value={form.defaultDecision}
              onValueChange={(v) =>
                update("defaultDecision", v as FormState["defaultDecision"])
              }
            >
              <SelectTrigger id="defaultDecision" className="w-full sm:w-[28rem]">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="Deny">
                  Deny — Revoke guest access (recommended)
                </SelectItem>
                <SelectItem value="Approve">
                  Approve — Keep guest access
                </SelectItem>
                <SelectItem value="NoAction">
                  No Action — Leave as is, escalate manually
                </SelectItem>
              </SelectContent>
            </Select>
          </div>

          {/* Apply default decision toggle */}
          <div className="flex items-center justify-between rounded-md border p-4">
            <div className="space-y-1">
              <Label htmlFor="defaultDecisionEnabled" className="font-medium">
                Apply default decision for non-responsive reviewers
              </Label>
              <p className="text-xs text-muted-foreground">
                When enabled, the selected default decision is automatically
                applied after the review period ends. Disable to leave decisions
                open indefinitely.
              </p>
            </div>
            <Switch
              id="defaultDecisionEnabled"
              checked={form.defaultDecisionEnabled}
              onCheckedChange={(v) => update("defaultDecisionEnabled", v)}
            />
          </div>

          {/* Auto-apply toggle */}
          <div className="flex items-center justify-between rounded-md border p-4">
            <div className="space-y-1">
              <Label htmlFor="autoApply" className="font-medium">
                Auto-apply decisions to guest accounts
              </Label>
              <p className="text-xs text-muted-foreground">
                When enabled, approved guests keep access and denied guests are
                automatically disabled/removed. When disabled, an admin must
                manually apply results after each review cycle.
              </p>
            </div>
            <Switch
              id="autoApply"
              checked={form.autoApplyDecisionsEnabled}
              onCheckedChange={(v) => update("autoApplyDecisionsEnabled", v)}
            />
          </div>

          {form.defaultDecision === "Deny" &&
            form.defaultDecisionEnabled &&
            form.autoApplyDecisionsEnabled && (
              <Alert className="border-amber-200 bg-amber-50 text-amber-800 dark:border-amber-800 dark:bg-amber-900/20 dark:text-amber-300">
                <AlertTriangle className="h-4 w-4" />
                <AlertDescription>
                  With this configuration, guests whose group owners don&apos;t respond
                  within{" "}
                  <span className="font-medium">
                    {form.instanceDurationInDays} days
                  </span>{" "}
                  will <span className="font-medium">automatically lose access</span>.
                  Make sure all M365 groups have assigned owners before
                  enabling this review.
                </AlertDescription>
              </Alert>
            )}
        </CardContent>
      </Card>

      {/* ── Section 5: Notifications ─────────────────────────── */}
      <Card>
        <CardHeader>
          <div className="flex items-center gap-2">
            <Bell className="h-4 w-4 text-indigo-600" />
            <CardTitle className="text-base">Notifications & Assistance</CardTitle>
          </div>
          <CardDescription>
            Configure how reviewers are notified and what decision aids are
            available.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          <div className="flex items-center justify-between rounded-md border p-4">
            <div className="space-y-1">
              <Label htmlFor="emailNotif" className="font-medium">
                Email notifications
              </Label>
              <p className="text-xs text-muted-foreground">
                Send an email to reviewers when a new review cycle starts.
              </p>
            </div>
            <Switch
              id="emailNotif"
              checked={form.emailNotificationsEnabled}
              onCheckedChange={(v) => update("emailNotificationsEnabled", v)}
            />
          </div>

          <div className="flex items-center justify-between rounded-md border p-4">
            <div className="space-y-1">
              <Label htmlFor="reminderNotif" className="font-medium">
                Reminder notifications
              </Label>
              <p className="text-xs text-muted-foreground">
                Send periodic reminders to reviewers who haven&apos;t completed
                their review.
              </p>
            </div>
            <Switch
              id="reminderNotif"
              checked={form.reminderNotificationsEnabled}
              onCheckedChange={(v) =>
                update("reminderNotificationsEnabled", v)
              }
            />
          </div>

          <Separator />

          <div className="flex items-center justify-between rounded-md border p-4">
            <div className="space-y-1">
              <Label htmlFor="recommendations" className="font-medium">
                AI-powered recommendations
              </Label>
              <p className="text-xs text-muted-foreground">
                Show reviewers an Approve/Deny recommendation based on the
                guest&apos;s sign-in activity. Guests who haven&apos;t signed in
                recently are recommended for denial.
              </p>
            </div>
            <Switch
              id="recommendations"
              checked={form.recommendationsEnabled}
              onCheckedChange={(v) => update("recommendationsEnabled", v)}
            />
          </div>

          <div className="flex items-center justify-between rounded-md border p-4">
            <div className="space-y-1">
              <Label htmlFor="justification" className="font-medium">
                Require justification on approval
              </Label>
              <p className="text-xs text-muted-foreground">
                Reviewers must provide a written reason when approving continued
                access. Creates an audit trail for compliance.
              </p>
            </div>
            <Switch
              id="justification"
              checked={form.justificationRequiredOnApproval}
              onCheckedChange={(v) =>
                update("justificationRequiredOnApproval", v)
              }
            />
          </div>

          <div className="flex items-center justify-between rounded-md border p-4">
            <div className="space-y-1">
              <Label htmlFor="decisionHistory" className="font-medium">
                Show decision history to reviewers
              </Label>
              <p className="text-xs text-muted-foreground">
                Let reviewers see their past decisions for the same guest across
                previous review cycles. Helps maintain consistency.
              </p>
            </div>
            <Switch
              id="decisionHistory"
              checked={form.decisionHistoriesForReviewersEnabled}
              onCheckedChange={(v) =>
                update("decisionHistoriesForReviewersEnabled", v)
              }
            />
          </div>
        </CardContent>
      </Card>

      {/* ── Section 6: Review Summary ────────────────────────── */}
      <Card className="border-indigo-200 dark:border-indigo-800">
        <CardHeader>
          <div className="flex items-center gap-2">
            <ShieldCheck className="h-4 w-4 text-indigo-600" />
            <CardTitle className="text-base">Summary</CardTitle>
          </div>
          <CardDescription>
            Review the configuration before creating the Access Review in Entra
            ID.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <div className="grid gap-3 text-sm sm:grid-cols-2">
            <div>
              <span className="text-muted-foreground">Scope:</span>{" "}
              <span className="font-medium">All Guest Users</span>
            </div>
            <div>
              <span className="text-muted-foreground">Reviewer:</span>{" "}
              <span className="font-medium">Group Owners</span>
            </div>
            <div>
              <span className="text-muted-foreground">Frequency:</span>{" "}
              <span className="font-medium capitalize">{form.frequency}</span>
            </div>
            <div>
              <span className="text-muted-foreground">Duration:</span>{" "}
              <span className="font-medium">
                {form.instanceDurationInDays} days per cycle
              </span>
            </div>
            <div>
              <span className="text-muted-foreground">Default decision:</span>{" "}
              <span className="font-medium">{form.defaultDecision}</span>
              {form.defaultDecisionEnabled && (
                <span className="text-muted-foreground"> (auto-applied)</span>
              )}
            </div>
            <div>
              <span className="text-muted-foreground">Auto-apply:</span>{" "}
              <span className="font-medium">
                {form.autoApplyDecisionsEnabled ? "Yes" : "No"}
              </span>
            </div>
            <div>
              <span className="text-muted-foreground">Start:</span>{" "}
              <span className="font-medium">{form.startDate || "—"}</span>
            </div>
            <div>
              <span className="text-muted-foreground">End:</span>{" "}
              <span className="font-medium">
                {form.rangeType === "noEnd"
                  ? "No end (recurring)"
                  : form.endDate || "—"}
              </span>
            </div>
          </div>

          <Separator className="my-4" />

          <div className="flex items-center gap-4">
            <Badge className="bg-indigo-100 text-indigo-800 dark:bg-indigo-900/30 dark:text-indigo-300">
              Entra Native
            </Badge>
            <p className="text-xs text-muted-foreground">
              This creates a real Access Review in Entra ID. The review engine
              runs entirely within Microsoft&apos;s platform — this tool only
              creates the definition.
            </p>
          </div>
        </CardContent>
      </Card>

      {/* ── Required Permissions ──────────────────────────────── */}
      <Card>
        <CardHeader>
          <CardTitle className="text-base">Required Permissions</CardTitle>
          <CardDescription>
            These delegated Graph API permissions must be granted with admin consent on the App Registration.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          {/* Permission rows with live status */}
          <div className="space-y-2">
            {permissionStatus.map((perm) => (
              <div
                key={perm.scope}
                className="flex items-center justify-between rounded-md border p-3"
              >
                <span className="font-mono text-sm">{perm.scope}</span>
                {isScopesLoading ? (
                  <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" />
                ) : perm.consented ? (
                  <Badge className="bg-emerald-100 text-emerald-800 dark:bg-emerald-900/30 dark:text-emerald-300">
                    <CheckCircle className="h-3 w-3" />
                    Consented
                  </Badge>
                ) : (
                  <Badge className="bg-red-100 text-red-800 dark:bg-red-900/30 dark:text-red-300">
                    <XCircle className="h-3 w-3" />
                    Missing
                  </Badge>
                )}
              </div>
            ))}
          </div>

          {/* Warning if permissions are missing */}
          {!isScopesLoading && !allPermissionsGranted && (
            <div className="flex items-start gap-2 rounded-md border border-red-200 bg-red-50 p-3 text-sm text-red-800 dark:border-red-800 dark:bg-red-900/20 dark:text-red-300">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
              <p>
                Missing permissions will prevent the Access Review from being created.
                Grant admin consent in the Entra Portal, then return here.
              </p>
            </div>
          )}

          {/* Direct link to Microsoft Entra admin center + Refresh */}
          <div className="flex flex-wrap items-center gap-3">
            <a
              href={portalPermissionsUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1.5 text-sm text-primary underline-offset-4 hover:underline"
            >
              <ExternalLink className="h-3.5 w-3.5" />
              Open API Permissions in Entra Portal
            </a>
            <Button
              variant="outline"
              size="sm"
              onClick={() => refetchScopes()}
              disabled={isScopesLoading}
            >
              <RefreshCw className={`h-3.5 w-3.5 ${isScopesLoading ? "animate-spin" : ""}`} />
              Re-check permissions
            </Button>
          </div>
        </CardContent>
      </Card>

      {/* ── Action buttons ────────────────────────────────────── */}
      <div className="flex items-center justify-end gap-3 pb-8">
        <Button variant="outline" asChild>
          <Link to="/automations">Cancel</Link>
        </Button>
        <Button
          onClick={handleSubmit}
          disabled={isSubmitting || !form.displayName.trim() || !form.startDate || isMissingLicense || licenseCheck.isChecking}
        >
          {isSubmitting && <Loader2 className="h-4 w-4 animate-spin" />}
          Create Access Review
        </Button>
      </div>
    </div>
  );
}

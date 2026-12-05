import {
  CheckCircle,
  Circle,
  AlertTriangle,
  XCircle,
  ShieldAlert,
  Ban,
  Loader2,
  KeyRound,
} from "lucide-react";
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Separator } from "@/components/ui/separator";
import type { GovernanceFeatureDefinition, GovernanceFeatureStatus, AccessReviewFeatureState } from "@/types/entraGovernance";
import type { LicenseCheckResult } from "@/hooks/useLicenseCheck";

/** Visual configuration for each governance feature status */
const STATUS_CONFIG: Record<GovernanceFeatureStatus, {
  label: string;
  icon: typeof CheckCircle;
  className: string;
}> = {
  "active": {
    label: "Active",
    icon: CheckCircle,
    className: "bg-emerald-100 text-emerald-800 dark:bg-emerald-900/30 dark:text-emerald-300",
  },
  "not-set-up": {
    label: "Not Set Up",
    icon: Circle,
    className: "bg-zinc-100 text-zinc-600 dark:bg-zinc-800 dark:text-zinc-400",
  },
  "needs-action": {
    label: "Needs Action",
    icon: AlertTriangle,
    className: "bg-amber-100 text-amber-800 dark:bg-amber-900/30 dark:text-amber-300",
  },
  "error": {
    label: "Error",
    icon: XCircle,
    className: "bg-red-100 text-red-800 dark:bg-red-900/30 dark:text-red-300",
  },
};

interface EntraGovernanceCardProps {
  /** Feature definition from the catalog */
  feature: GovernanceFeatureDefinition;
  /** Real runtime state from Graph API (null if feature unavailable or not loaded) */
  state: AccessReviewFeatureState | null;
  /** License check result — determines if the feature can be configured */
  license: LicenseCheckResult | null;
  /** Called when the admin clicks the action button */
  onConfigure: (featureId: string) => void;
}

/** Determines the appropriate button label based on state */
function getButtonLabel(status: GovernanceFeatureStatus): string {
  switch (status) {
    case "not-set-up":
      return "Set Up";
    case "active":
    case "needs-action":
    case "error":
      return "Manage";
  }
}

/** Card displaying a single Entra-native governance feature with its real configuration status */
export function EntraGovernanceCard({ feature, state, license, onConfigure }: EntraGovernanceCardProps) {
  const status = state?.status ?? "not-set-up";
  const statusConfig = STATUS_CONFIG[status];
  const StatusIcon = statusConfig.icon;
  const isComingSoon = !feature.available;
  const isMissingLicense = license != null && !license.isChecking && !license.hasLicense;

  return (
    <Card className={`border-l-4 border-l-indigo-500 ${isComingSoon ? "opacity-60" : ""}`}>
      <CardHeader className="pb-3">
        <div className="flex items-start justify-between gap-4">
          <div className="space-y-1.5">
            <div className="flex items-center gap-2">
              <feature.icon className="h-4 w-4 text-indigo-600 dark:text-indigo-400" />
              <CardTitle className="text-base">{feature.name}</CardTitle>
              {isComingSoon ? (
                <Badge variant="outline" className="text-muted-foreground">
                  Coming Soon
                </Badge>
              ) : isMissingLicense ? (
                <Badge className="bg-red-100 text-red-800 dark:bg-red-900/30 dark:text-red-300">
                  <Ban className="h-3 w-3" />
                  License Required
                </Badge>
              ) : license?.isChecking ? (
                <Badge variant="outline" className="text-muted-foreground">
                  <Loader2 className="h-3 w-3 animate-spin" />
                  Checking license...
                </Badge>
              ) : (
                <Badge className={statusConfig.className}>
                  <StatusIcon className="h-3 w-3" />
                  <span aria-label={`Status: ${statusConfig.label}`}>{statusConfig.label}</span>
                </Badge>
              )}
            </div>
            <p className="text-sm text-muted-foreground">{feature.description}</p>
          </div>

          {!isComingSoon && !isMissingLicense && (
            <Button
              variant={status === "not-set-up" ? "default" : "outline"}
              size="sm"
              onClick={() => onConfigure(feature.id)}
              disabled={license?.isChecking}
              aria-label={`${getButtonLabel(status)} ${feature.name}`}
            >
              {getButtonLabel(status)}
            </Button>
          )}
        </div>
      </CardHeader>

      {/* License missing — explain what is needed */}
      {!isComingSoon && isMissingLicense && (
        <CardContent className="space-y-3">
          <div className="flex items-start gap-2 rounded-md border border-red-200 bg-red-50 p-3 text-sm text-red-800 dark:border-red-800 dark:bg-red-900/20 dark:text-red-300">
            <KeyRound className="mt-0.5 h-4 w-4 shrink-0" />
            <div className="space-y-2">
              <p>
                This feature requires one of the following licenses assigned to your tenant:
              </p>
              <ul className="ml-4 list-disc space-y-0.5">
                <li><span className="font-medium">Microsoft Entra ID P2</span> (standalone or via Microsoft 365 E5)</li>
                <li><span className="font-medium">Enterprise Mobility + Security E5</span></li>
                <li><span className="font-medium">Microsoft Entra ID Governance</span> (add-on to P1)</li>
                <li><span className="font-medium">Microsoft Entra Suite</span></li>
              </ul>
              <p className="text-xs text-red-700 dark:text-red-400">
                None of these licenses were found in your tenant. Purchase or trial one of these licenses in the Microsoft 365 Admin Center, then return here.
              </p>
            </div>
          </div>
        </CardContent>
      )}

      {/* License found — show which license covers this feature */}
      {!isComingSoon && !isMissingLicense && license?.hasLicense && license.matchingLicenses.length > 0 && status === "not-set-up" && (
        <CardContent className="space-y-3">
          <div className="flex items-start gap-2 rounded-md border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-800 dark:border-emerald-800 dark:bg-emerald-900/20 dark:text-emerald-300">
            <CheckCircle className="mt-0.5 h-4 w-4 shrink-0" />
            <div>
              <p>
                License available: <span className="font-medium">{license.matchingLicenses.join(", ")}</span>
              </p>
              <p className="mt-1 text-xs text-emerald-700 dark:text-emerald-400">
                Your tenant has the required license. Click <span className="font-medium">Set Up</span> to create an Access Review for guest accounts.
              </p>
            </div>
          </div>
        </CardContent>
      )}

      {/* Real metrics when the feature has definitions */}
      {state && status !== "not-set-up" && !isMissingLicense && (
        <CardContent className="space-y-3">
          {/* Key settings at a glance */}
          <div className="flex flex-wrap items-center gap-x-6 gap-y-2 text-sm">
            <span className="text-muted-foreground">
              Schedules:{" "}
              <span className="font-medium text-foreground">{state.definitionCount}</span>
            </span>
            {state.recurrenceLabel && (
              <span className="text-muted-foreground">
                Frequency:{" "}
                <span className="font-medium text-foreground">{state.recurrenceLabel}</span>
              </span>
            )}
            {state.instanceDurationInDays != null && (
              <span className="text-muted-foreground">
                Review window:{" "}
                <span className="font-medium text-foreground">{state.instanceDurationInDays} days</span>
              </span>
            )}
          </div>

          {/* Safety-critical settings */}
          <div className="flex flex-wrap items-center gap-x-6 gap-y-2 text-sm">
            {state.defaultDecision != null && (
              <span className="text-muted-foreground">
                If no response:{" "}
                <span className={`font-medium ${state.defaultDecision === "Deny" ? "text-red-600 dark:text-red-400" : state.defaultDecision === "Approve" ? "text-amber-600 dark:text-amber-400" : "text-foreground"}`}>
                  {state.defaultDecision === "Deny" && "Revoke access"}
                  {state.defaultDecision === "Approve" && "Keep access"}
                  {state.defaultDecision === "NoAction" && "No action"}
                </span>
              </span>
            )}
            {state.autoApplyEnabled != null && (
              <span className="text-muted-foreground">
                Auto-apply:{" "}
                <span className="font-medium text-foreground">
                  {state.autoApplyEnabled ? "On" : "Off"}
                </span>
              </span>
            )}
          </div>

          {/* Warning for insecure configuration */}
          {state.defaultDecision === "Approve" && (
            <div className="flex items-start gap-2 rounded-md border border-amber-200 bg-amber-50 p-3 text-sm text-amber-800 dark:border-amber-800 dark:bg-amber-900/20 dark:text-amber-300">
              <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" />
              <p>
                Default decision is <span className="font-medium">Approve</span> — guests keep access even if the group owners don&apos;t respond.
                Consider changing to <span className="font-medium">Deny</span> for stronger governance.
              </p>
            </div>
          )}

          {/* Qualifying license info */}
          {license?.hasLicense && license.matchingLicenses.length > 0 && (
            <p className="text-xs text-muted-foreground">
              Licensed via: {license.matchingLicenses.join(", ")}
            </p>
          )}

          {/* List of existing definitions */}
          {state.definitionNames.length > 0 && (
            <>
              <Separator />
              <div className="space-y-1">
                <p className="text-xs font-medium text-muted-foreground">Active review schedules</p>
                {state.definitionNames.map((name) => (
                  <p key={name} className="text-sm text-foreground">{name}</p>
                ))}
              </div>
            </>
          )}
        </CardContent>
      )}

      {/* Prompt when not set up and no license issues */}
      {!isComingSoon && status === "not-set-up" && !isMissingLicense && !license?.hasLicense && !license?.isChecking && (
        <CardContent>
          <p className="text-sm text-muted-foreground">
            No access review schedules exist for guest accounts. Click{" "}
            <span className="font-medium">Set Up</span> to create one.
          </p>
        </CardContent>
      )}
    </Card>
  );
}

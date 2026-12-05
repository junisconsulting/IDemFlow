import { useNavigate } from "react-router-dom";
import {
  UserCheck,
  UserX,
  Package,
  Loader2,
  ShieldAlert,
} from "lucide-react";
import { toast } from "sonner";
import { Alert, AlertDescription } from "@/components/ui/alert";
import {
  Card,
  CardContent,
} from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { EntraGovernanceCard } from "@/components/automations/EntraGovernanceCard";
import { useAccessReviews } from "@/hooks/useAccessReviews";
import { useLicenseCheck } from "@/hooks/useLicenseCheck";
import type { GovernanceFeatureDefinition, AccessReviewFeatureState } from "@/types/entraGovernance";
import type { AccessReviewDefinition } from "@/types/accessReview";

/**
 * Catalog of Entra-native governance features.
 * This is a fixed list — features appear whether or not the admin has configured them.
 */
const GOVERNANCE_FEATURES: GovernanceFeatureDefinition[] = [
  {
    id: "guest-access-reviews",
    name: "Entra ID | Access Reviews | Guest Access",
    description:
      "Require group owners to review guest account access at regular intervals. Non-responsive reviews can auto-revoke access.",
    icon: UserCheck,
    requiredPermissions: ["AccessReview.ReadWrite.All"],
    available: true,
  },
  {
    id: "inactive-account-lifecycle",
    name: "Lifecycle Workflows",
    description:
      "Automate joiner/mover/leaver workflows based on HR events (employeeHireDate, employeeLeaveDateTime). Note: inactivity-based guest cleanup is handled by IDemFlow Jobs, not Lifecycle Workflows.",
    icon: UserX,
    requiredPermissions: ["LifecycleWorkflows.ReadWrite.All"],
    available: false,
  },
  {
    id: "entitlement-management",
    name: "Entitlement Management — Access Packages",
    description:
      "Bundle permissions into self-service access packages with approval workflows and automatic expiration.",
    icon: Package,
    requiredPermissions: ["EntitlementManagement.ReadWrite.All"],
    available: false,
  },
];

/** Routes for governance features that have dedicated configuration pages */
const FEATURE_ROUTES: Record<string, string> = {
  "guest-access-reviews": "/automations/access-reviews",
};

/**
 * Derive a human-readable recurrence label from an AccessReviewDefinition's recurrence settings.
 * Maps the Graph API's absoluteMonthly interval to the frequency name the admin selected.
 */
function getRecurrenceLabel(def: AccessReviewDefinition): string {
  const pattern = def.settings?.recurrence?.pattern;
  if (!pattern) return "Unknown";
  if (pattern.type === "absoluteMonthly") {
    switch (pattern.interval) {
      case 1: return "Monthly";
      case 3: return "Quarterly";
      case 6: return "Semi-annual";
      case 12: return "Annual";
      default: return `Every ${pattern.interval} months`;
    }
  }
  if (pattern.type === "weekly") return "Weekly";
  if (pattern.type === "daily") return "Daily";
  return "Custom";
}

/**
 * Derive the AccessReviewFeatureState from real Graph API definitions.
 * Examines the definitions array to determine status, metrics, and safety-critical settings.
 */
function deriveAccessReviewState(definitions: AccessReviewDefinition[]): AccessReviewFeatureState {
  if (definitions.length === 0) {
    return {
      status: "not-set-up",
      definitionCount: 0,
      recurrenceLabel: null,
      instanceDurationInDays: null,
      defaultDecision: null,
      autoApplyEnabled: null,
      definitionNames: [],
    };
  }

  // Use the first definition for settings display (most tenants have one guest review)
  const primary = definitions[0];
  const settings = primary.settings;

  // Determine status from the definition's status field
  const hasError = definitions.some(
    (d) => d.status === "Failed" || d.status === "Error"
  );
  const needsAction = definitions.some(
    (d) => d.status === "Completed" // completed but not yet applied
  );

  let status: AccessReviewFeatureState["status"] = "active";
  if (hasError) status = "error";
  else if (needsAction) status = "needs-action";

  return {
    status,
    definitionCount: definitions.length,
    recurrenceLabel: getRecurrenceLabel(primary),
    instanceDurationInDays: settings?.instanceDurationInDays ?? null,
    defaultDecision: settings?.defaultDecision ?? null,
    autoApplyEnabled: settings?.autoApplyDecisionsEnabled ?? null,
    definitionNames: definitions.map((d) => d.displayName),
  };
}

/** Container for the Entra Governance tab: summary strip + feature catalog cards */
export function EntraGovernanceTab() {
  const navigate = useNavigate();
  const { definitions, isLoading, error } = useAccessReviews();
  const licenseCheck = useLicenseCheck();

  // Derive real state for Guest Access Reviews from Graph API data
  const accessReviewState = isLoading ? null : deriveAccessReviewState(definitions);

  /** Navigate to the feature's configuration page or show a placeholder toast */
  function handleConfigure(featureId: string) {
    const route = FEATURE_ROUTES[featureId];
    if (route) {
      navigate(route);
      return;
    }
    const feature = GOVERNANCE_FEATURES.find((f) => f.id === featureId);
    toast.info(
      `Configuration for "${feature?.name}" will be available in a future update.`
    );
  }

  // ── Summary metrics ─────────────────────────────────────────
  const activeCount = accessReviewState?.status === "active" || accessReviewState?.status === "needs-action" ? 1 : 0;
  const needsActionCount = accessReviewState?.status === "needs-action" || accessReviewState?.status === "error" ? 1 : 0;
  const notSetUpCount = GOVERNANCE_FEATURES.filter((f) => f.available).length - activeCount;

  return (
    <div className="space-y-6">
      {/* Error state — show when Graph API call fails (e.g. missing permissions) */}
      {error && (
        <Alert className="border-red-200 bg-red-50 text-red-800 dark:border-red-800 dark:bg-red-900/20 dark:text-red-300">
          <ShieldAlert className="h-4 w-4" />
          <AlertDescription>
            Could not load governance data: {error}
            {error.includes("permission") || error.includes("Permission") || error.includes("403") ? (
              <span className="block mt-1">
                You may need to activate your <span className="font-medium">Identity Governance Administrator</span> role via PIM, or ensure <span className="font-medium">AccessReview.ReadWrite.All</span> is granted with admin consent.
              </span>
            ) : null}
          </AlertDescription>
        </Alert>
      )}

      {/* Summary strip — operational health, not catalog counts */}
      <div className="grid grid-cols-2 gap-4 sm:grid-cols-3">
        <Card>
          <CardContent className="p-4">
            {isLoading ? (
              <Skeleton className="h-8 w-8" />
            ) : (
              <p className="text-2xl font-bold text-emerald-600">{activeCount}</p>
            )}
            <p className="text-xs text-muted-foreground">Active</p>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="p-4">
            {isLoading ? (
              <Skeleton className="h-8 w-8" />
            ) : (
              <p className="text-2xl font-bold text-amber-600">{needsActionCount}</p>
            )}
            <p className="text-xs text-muted-foreground">Needs Action</p>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="p-4">
            {isLoading ? (
              <Skeleton className="h-8 w-8" />
            ) : (
              <p className="text-2xl font-bold text-zinc-500">{notSetUpCount}</p>
            )}
            <p className="text-xs text-muted-foreground">Not Set Up</p>
          </CardContent>
        </Card>
      </div>

      {/* Loading state for feature cards */}
      {isLoading ? (
        <div className="space-y-4">
          {GOVERNANCE_FEATURES.map((feature) => (
            <Card key={feature.id} className="border-l-4 border-l-indigo-500">
              <CardContent className="flex items-center gap-3 p-6">
                <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" />
                <span className="text-sm text-muted-foreground">Loading {feature.name}...</span>
              </CardContent>
            </Card>
          ))}
        </div>
      ) : (
        /* Feature catalog — always visible, real data from Graph API */
        <div className="space-y-4">
          {GOVERNANCE_FEATURES.map((feature) => (
            <EntraGovernanceCard
              key={feature.id}
              feature={feature}
              state={feature.id === "guest-access-reviews" ? accessReviewState : null}
              license={feature.available ? licenseCheck : null}
              onConfigure={handleConfigure}
            />
          ))}
        </div>
      )}
    </div>
  );
}

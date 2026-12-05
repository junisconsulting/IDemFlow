import type { LucideIcon } from "lucide-react";
import {
  CheckCircle2,
  AlertTriangle,
  ShieldAlert,
  Info,
} from "lucide-react";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";

export type DomainDriftSeverity = "ok" | "info" | "warning" | "critical";

/**
 * Aggregated drift counts for a single domain page. Every field is
 * optional so a page can omit dimensions that don't apply (e.g. PIM has
 * no concept of "missing" because policies always exist for every role).
 */
export interface DomainDriftBannerCounts {
  /** Items at desired state */
  matches?: number;
  /** Items present but with values that differ from the baseline */
  drift?: number;
  /** Items declared by the baseline but absent from the tenant */
  missing?: number;
  /** Items the engine could not check (read failures, missing scopes, etc.) */
  errors?: number;
}

/**
 * Banner action — clicking primary/secondary either fires `onClick` or,
 * when `disabledReason` is set, shows a tooltip explaining why this path
 * is not available yet (used while the posture catalogue is incomplete).
 */
export interface DomainDriftBannerAction {
  label: string;
  onClick?: () => void;
  icon?: LucideIcon;
  /** When set, button is rendered disabled and the reason appears on hover */
  disabledReason?: string;
}

export interface DomainDriftBannerProps {
  title: string;
  /** Optional one-liner explaining what the baseline covers */
  description?: string;
  counts: DomainDriftBannerCounts;
  severity: DomainDriftSeverity;
  primaryAction?: DomainDriftBannerAction;
  secondaryAction?: DomainDriftBannerAction;
}

/**
 * Visual theme per severity. Colours match the existing palette used by
 * KpiCard so the banner blends with the rest of
 * the page rather than competing with it.
 */
const SEVERITY_THEME: Record<
  DomainDriftSeverity,
  {
    card: string;
    icon: LucideIcon;
    iconClass: string;
    titleClass: string;
  }
> = {
  ok: {
    card:
      "border-green-200 bg-green-50 dark:border-green-800 dark:bg-green-900/20",
    icon: CheckCircle2,
    iconClass: "text-green-700 dark:text-green-300",
    titleClass: "text-green-900 dark:text-green-200",
  },
  info: {
    card:
      "border-blue-200 bg-blue-50 dark:border-blue-800 dark:bg-blue-900/20",
    icon: Info,
    iconClass: "text-blue-700 dark:text-blue-300",
    titleClass: "text-blue-900 dark:text-blue-200",
  },
  warning: {
    card:
      "border-amber-200 bg-amber-50 dark:border-amber-800 dark:bg-amber-900/20",
    icon: AlertTriangle,
    iconClass: "text-amber-700 dark:text-amber-300",
    titleClass: "text-amber-900 dark:text-amber-200",
  },
  critical: {
    card: "border-red-200 bg-red-50 dark:border-red-800 dark:bg-red-900/20",
    icon: ShieldAlert,
    iconClass: "text-red-700 dark:text-red-300",
    titleClass: "text-red-900 dark:text-red-200",
  },
};

/** Pill rendering one count dimension (matches / drift / missing / errors) */
function CountPill({
  label,
  value,
  tone,
}: {
  label: string;
  value: number;
  tone: "ok" | "drift" | "missing" | "error";
}) {
  // Tone-specific border + background. Kept inline so the banner stays
  // self-contained — these pills are not reused elsewhere.
  const toneClass =
    tone === "ok"
      ? "border-green-300 bg-white/60 text-green-800 dark:border-green-800 dark:bg-green-950/30 dark:text-green-300"
      : tone === "drift"
        ? "border-red-300 bg-white/60 text-red-800 dark:border-red-800 dark:bg-red-950/30 dark:text-red-300"
        : tone === "missing"
          ? "border-amber-300 bg-white/60 text-amber-900 dark:border-amber-800 dark:bg-amber-950/30 dark:text-amber-300"
          : "border-amber-300 bg-white/60 text-amber-900 dark:border-amber-800 dark:bg-amber-950/30 dark:text-amber-300";
  return (
    <span
      className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-xs font-medium ${toneClass}`}
    >
      <span className="tabular-nums">{value}</span>
      <span className="font-normal opacity-80">{label}</span>
    </span>
  );
}

/** Renders a single primary/secondary action, wrapping in a tooltip when disabled */
function ActionButton({
  action,
  variant,
}: {
  action: DomainDriftBannerAction;
  variant: "default" | "outline";
}) {
  const Icon = action.icon;
  const isDisabled = Boolean(action.disabledReason);

  const button = (
    <Button
      variant={variant}
      size="sm"
      onClick={action.onClick}
      disabled={isDisabled}
      // aria-disabled keeps the button focusable so the tooltip stays
      // reachable for keyboard users even when the click is blocked.
      aria-disabled={isDisabled || undefined}
    >
      {Icon && <Icon className="mr-1.5 h-4 w-4" />}
      {action.label}
    </Button>
  );

  if (!isDisabled) {
    return button;
  }

  // Wrap disabled button in a span so the tooltip has a hover target —
  // browsers do not dispatch hover events to truly disabled elements.
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span tabIndex={0} className="inline-flex">
          {button}
        </span>
      </TooltipTrigger>
      <TooltipContent>{action.disabledReason}</TooltipContent>
    </Tooltip>
  );
}

/**
 * Standardised drift summary banner shown at the top of every EAM
 * domain page (between PageHeader and the KPI strip). Answers the
 * admin's first question — "Is this domain aligned with the baseline?"
 * — with a single severity-coloured row plus a remediation CTA.
 *
 * The CTA is intentionally allowed to be `disabledReason`-gated:
 * domains where the posture catalogue does not yet cover the resource
 * type (Conditional Access, PIM today) still show the banner so admins
 * see the diagnostic, with a hover hint that apply-from-baseline is on
 * the roadmap rather than missing.
 */
export function DomainDriftBanner({
  title,
  description,
  counts,
  severity,
  primaryAction,
  secondaryAction,
}: DomainDriftBannerProps) {
  const theme = SEVERITY_THEME[severity];
  const Icon = theme.icon;

  return (
    <Card className={theme.card}>
      <CardContent className="flex flex-wrap items-start justify-between gap-4 p-4">
        <div className="flex min-w-0 flex-1 items-start gap-3">
          <Icon className={`h-5 w-5 shrink-0 ${theme.iconClass}`} />
          <div className="min-w-0 flex-1 space-y-1.5">
            <div className={`text-sm font-semibold ${theme.titleClass}`}>
              {title}
            </div>
            {description && (
              <p className="text-xs text-muted-foreground">{description}</p>
            )}
            <div className="flex flex-wrap items-center gap-1.5">
              {typeof counts.matches === "number" && counts.matches > 0 && (
                <CountPill label="match" value={counts.matches} tone="ok" />
              )}
              {typeof counts.drift === "number" && counts.drift > 0 && (
                <CountPill label="drift" value={counts.drift} tone="drift" />
              )}
              {typeof counts.missing === "number" && counts.missing > 0 && (
                <CountPill
                  label="missing"
                  value={counts.missing}
                  tone="missing"
                />
              )}
              {typeof counts.errors === "number" && counts.errors > 0 && (
                <CountPill label="error" value={counts.errors} tone="error" />
              )}
            </div>
          </div>
        </div>

        {(primaryAction || secondaryAction) && (
          <div className="flex shrink-0 items-center gap-2">
            {secondaryAction && (
              <ActionButton action={secondaryAction} variant="outline" />
            )}
            {primaryAction && (
              <ActionButton action={primaryAction} variant="default" />
            )}
          </div>
        )}
      </CardContent>
    </Card>
  );
}

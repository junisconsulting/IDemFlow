import { Badge } from "@/components/ui/badge";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import type { DriftSeverity, TierImpact } from "@/types/baselines";

interface DriftSeverityBadgeProps {
  severity: DriftSeverity;
  tier: TierImpact;
  /** Optional rationale shown as a tooltip — taken from classifyDrift */
  rationale?: string;
}

/**
 * Tailwind classes mapped per severity. Colors follow the existing tier
 * visual hierarchy from src/gui/CLAUDE.md (T0=red, T1=amber, T2=neutral)
 * but use the severity colour primarily — admins should react to severity,
 * tier is secondary context.
 */
const TONE_BY_SEVERITY: Record<DriftSeverity, string> = {
  critical:
    "border-red-300 bg-red-100 text-red-800 dark:border-red-900 dark:bg-red-950/40 dark:text-red-300",
  high:
    "border-orange-300 bg-orange-100 text-orange-800 dark:border-orange-900 dark:bg-orange-950/40 dark:text-orange-300",
  medium:
    "border-amber-300 bg-amber-100 text-amber-800 dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-300",
  low: "border-zinc-300 bg-zinc-100 text-zinc-700 dark:border-zinc-800 dark:bg-zinc-900/60 dark:text-zinc-300",
};

const LABEL_BY_SEVERITY: Record<DriftSeverity, string> = {
  critical: "Critical",
  high: "High",
  medium: "Medium",
  low: "Low",
};

/**
 * Compact severity pill shown on every drift card. The tier is folded
 * into the label as `T0 critical` so admins read severity + tier in one
 * glance. The rationale tooltip explains *why* the drift earned its
 * classification — tooltips make our opinionated rules transparent and
 * challengeable.
 */
export function DriftSeverityBadge({
  severity,
  tier,
  rationale,
}: DriftSeverityBadgeProps) {
  const tierPrefix = tier === "unscored" ? "" : `${tier} · `;
  const label = `${tierPrefix}${LABEL_BY_SEVERITY[severity]}`;

  const badge = (
    <Badge
      variant="outline"
      className={`text-xs ${TONE_BY_SEVERITY[severity]}`}
    >
      {label}
    </Badge>
  );

  if (!rationale) return badge;
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span>{badge}</span>
      </TooltipTrigger>
      <TooltipContent className="max-w-xs">
        <p className="text-xs">{rationale}</p>
      </TooltipContent>
    </Tooltip>
  );
}

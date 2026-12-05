/**
 * Governance signal badges for one group row.
 *
 * Thin render layer over the pure classification in lib/groups/groupSignals:
 * shows the first `max` signals as tone-colored badges (tooltip = detail
 * sentence) and collapses the rest into a "+N" badge listing them.
 */

import { Badge } from "@/components/ui/badge";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import {
  computeGroupSignals,
  SIGNAL_TONE_BADGE,
} from "@/lib/groups/groupSignals";
import type { GroupSignal } from "@/lib/groups/groupSignals";
import type { EnrichedGroup } from "@/hooks/useGroups";

/**
 * Adapter from the hook's row shape to the pure classification input.
 * Owners arrive as an array (or undefined/null while pending/failed) —
 * the classifier only needs the count, with unknown preserved as unknown.
 */
export function groupSignalsFor(group: EnrichedGroup): GroupSignal[] {
  return computeGroupSignals({
    description: group.description,
    createdDateTime: group.createdDateTime,
    groupTypes: group.groupTypes,
    visibility: group.visibility,
    membershipRuleProcessingState: group.membershipRuleProcessingState,
    expirationDateTime: group.expirationDateTime,
    onPremisesSyncEnabled: group.onPremisesSyncEnabled,
    memberCount: group.memberCount,
    ownerCount:
      group.owners === undefined
        ? undefined
        : group.owners === null
          ? null
          : group.owners.length,
    hasLicenseErrors: group.hasLicenseErrors,
  });
}

interface GroupSignalBadgesProps {
  group: EnrichedGroup;
  /** How many badges to show before collapsing into "+N" */
  max?: number;
}

/** Badge row for a group's governance signals */
export function GroupSignalBadges({ group, max = 3 }: GroupSignalBadgesProps) {
  const signals = groupSignalsFor(group);
  if (signals.length === 0) {
    return <span className="text-xs text-muted-foreground">—</span>;
  }
  const shown = signals.slice(0, max);
  const rest = signals.slice(max);

  return (
    <div className="flex flex-wrap items-center gap-1">
      {shown.map((s) => (
        <Tooltip key={s.id}>
          <TooltipTrigger asChild>
            <Badge className={`${SIGNAL_TONE_BADGE[s.tone]} text-xs`}>
              {s.label}
            </Badge>
          </TooltipTrigger>
          <TooltipContent className="max-w-72">{s.detail}</TooltipContent>
        </Tooltip>
      ))}
      {rest.length > 0 && (
        <Tooltip>
          <TooltipTrigger asChild>
            <Badge variant="outline" className="text-xs">
              +{rest.length}
            </Badge>
          </TooltipTrigger>
          <TooltipContent className="max-w-72">
            <div className="space-y-1">
              {rest.map((s) => (
                <p key={s.id} className="text-xs">
                  <span className="font-medium">{s.label}</span> — {s.detail}
                </p>
              ))}
            </div>
          </TooltipContent>
        </Tooltip>
      )}
    </div>
  );
}

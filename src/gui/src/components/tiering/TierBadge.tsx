import { Badge } from "@/components/ui/badge";
import {
  AZURE_LEVEL_BADGE,
  AZURE_LEVEL_DESCRIPTION,
  TIER_BADGE,
  TIER_DESCRIPTION,
  azureLevelText,
  tierText,
  type Tier,
} from "@/lib/tiers";
import type { AzureLevel } from "@/lib/tiering/roleTiering";

const UNKNOWN_HINT = "The tier is unknown: a read it depends on failed.";
const UNCLASSIFIED_HINT = "IDemFlow's tier data does not classify this role or permission: no rule could judge it, or it is a custom role or a delegated permission.";

/**
 * One tier scale's badge, so the three states live in one place: a tier gets its colour and
 * description; Unclassified (null) and Unknown (undefined) are a plain outline with their hint,
 * never a tier colour.
 */
function ScaleBadge<T extends string>({
  tier,
  text,
  colour,
  description,
  className = "",
}: {
  tier: T | null | undefined;
  text: string;
  colour: Record<T, string>;
  description: Record<T, string>;
  className?: string;
}) {
  if (tier === undefined || tier === null) {
    return (
      <Badge variant="outline" className={`text-xs ${className}`} title={tier === undefined ? UNKNOWN_HINT : UNCLASSIFIED_HINT}>
        {text}
      </Badge>
    );
  }
  return (
    <Badge className={`${colour[tier]} text-xs ${className}`} title={description[tier]}>
      {text}
    </Badge>
  );
}

/**
 * Tier badge for an Entra role or a Microsoft Graph application permission.
 * Three states, never conflated: a tier, Unclassified (null) and Unknown (undefined:
 * the read the tier depends on failed).
 */
export function TierBadge({ tier, className }: { tier: Tier | null | undefined; className?: string }) {
  return <ScaleBadge tier={tier} text={tierText(tier)} colour={TIER_BADGE} description={TIER_DESCRIPTION} className={className} />;
}

/**
 * Level badge for an Azure role, on IDemFlow's own three levels (ADR 0018). The level is
 * relative to the scope of the assignment, so the badge sits next to the scope. Null is a
 * role the data does not know (a custom role): Unclassified.
 */
export function AzureLevelBadge({ level }: { level: AzureLevel | null }) {
  return <ScaleBadge tier={level} text={azureLevelText(level)} colour={AZURE_LEVEL_BADGE} description={AZURE_LEVEL_DESCRIPTION} />;
}

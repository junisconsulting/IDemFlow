import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import type { Tier } from "@/lib/tiers";
import { TIER_LABEL, TIER_BADGE, TIER_BORDER, TIER_DESCRIPTION } from "@/lib/tiers";
import { getCaPoliciesForTier } from "@/config/tieringConfig";

interface TierSummaryCardProps {
  tier: Tier;
  /** Entra roles the tier data puts in this tier. */
  roleCount: number;
}

/**
 * Summary card for a single tier, showing role count, CA policy count,
 * and a short description. Uses the tier-specific left border stripe.
 */
export function TierSummaryCard({ tier, roleCount }: TierSummaryCardProps) {
  const caPolicies = getCaPoliciesForTier(tier);

  return (
    <Card className={`border-l-4 ${TIER_BORDER[tier]}`}>
      <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
        <CardTitle className="text-sm font-medium">{TIER_LABEL[tier]}</CardTitle>
        <Badge className={TIER_BADGE[tier]}>{roleCount} roles</Badge>
      </CardHeader>
      <CardContent className="space-y-2">
        <p className="text-xs text-muted-foreground">{TIER_DESCRIPTION[tier]}</p>
        <p className="text-xs text-muted-foreground">{caPolicies.length} CA policies expected</p>
      </CardContent>
    </Card>
  );
}

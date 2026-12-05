import { CheckCircle2, XCircle } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { TIER_BADGE, TIER_LABEL } from "@/lib/tiers";
import type { Tier } from "@/lib/tiers";
import type { TierPimConfig } from "@/types/tierClassification";
import type { PimRolePolicy } from "@/types/pim";
import { evaluatePimTierCompliance } from "@/lib/eam/pimCompliance";
import type { EntraRoleEntry } from "@/lib/tiering/roleTiering";

interface PimPolicyComplianceCardProps {
  tier: Tier;
  /** The Entra roles the tier data puts into this tier (rolesForTier) */
  rolesInTier: readonly EntraRoleEntry[];
  /** PIM target configuration for this tier */
  targetConfig: TierPimConfig;
  /** Actual PIM policies from the tenant */
  policies: PimRolePolicy[];
  /** Authentication contexts an enabled CA policy enforces; null while not read */
  enforcedContexts: ReadonlySet<string> | null;
}

/**
 * Card showing the Soll/Ist comparison of PIM policy settings for a specific tier.
 * Compares the tier's PIM targets against actual role management policies; which
 * roles a tier holds comes from the tier data.
 *
 * Compliance evaluation lives in lib/eam/pimCompliance.ts and is shared
 * with the aggregate-tier-compliance verifier in the baseline engine.
 */
export function PimPolicyComplianceCard({
  tier,
  rolesInTier,
  targetConfig,
  policies,
  enforcedContexts,
}: PimPolicyComplianceCardProps) {
  const { tierPolicies, checks, failCount } =
    evaluatePimTierCompliance(tier, rolesInTier, policies, targetConfig, enforcedContexts);

  return (
    <Card className={`border-l-4 ${tier === "t0" ? "border-l-red-500" : tier === "t1" ? "border-l-amber-500" : "border-l-blue-500"}`}>
      <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
        <CardTitle className="text-sm font-medium">{TIER_LABEL[tier]} — PIM Settings</CardTitle>
        <div className="flex items-center gap-1.5">
          <Badge className={TIER_BADGE[tier]}>{rolesInTier.length} roles</Badge>
          {tierPolicies.length === 0 ? (
            <Badge variant="outline" className="text-xs">No policies found</Badge>
          ) : failCount > 0 ? (
            <Badge className="bg-red-100 text-red-800 dark:bg-red-900/30 dark:text-red-300 text-xs">
              {failCount} deviation{failCount > 1 ? "s" : ""}
            </Badge>
          ) : (
            <Badge className="bg-green-100 text-green-800 dark:bg-green-900/30 dark:text-green-300 text-xs">
              All compliant
            </Badge>
          )}
        </div>
      </CardHeader>
      <CardContent>
        {tierPolicies.length === 0 ? (
          <p className="text-xs text-muted-foreground">
            No PIM role management policies found for {TIER_LABEL[tier]} roles.
            This may indicate that PIM is not configured for these roles.
          </p>
        ) : (
          <div className="space-y-1.5">
            {checks.map((check) => (
              <div
                key={check.parameter}
                className="flex items-center justify-between gap-2 text-xs"
              >
                <div className="flex items-center gap-1.5 min-w-0">
                  {check.pass ? (
                    <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-green-600" />
                  ) : (
                    <XCircle className="h-3.5 w-3.5 shrink-0 text-red-500" />
                  )}
                  <span className="font-medium">{check.parameter}</span>
                </div>
                <div className="flex items-center gap-2 text-right">
                  <span className="text-muted-foreground">{check.actual}</span>
                  {!check.pass && (
                    <span className="text-red-600 dark:text-red-400">
                      (expected: {check.expected})
                    </span>
                  )}
                </div>
              </div>
            ))}
            <p className="pt-1 text-xs text-muted-foreground">
              Checked {tierPolicies.length} of {rolesInTier.length} role policies.
              Method: {targetConfig.method} | Expiration: {targetConfig.eligibleExpirationMonths}mo
            </p>
          </div>
        )}
      </CardContent>
    </Card>
  );
}

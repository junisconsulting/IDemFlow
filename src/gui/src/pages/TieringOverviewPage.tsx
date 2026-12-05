import { Link } from "react-router-dom";
import { RefreshCw } from "lucide-react";
import { PageHeader } from "@/components/layout/PageHeader";
import { TierSummaryCard } from "@/components/eam/TierSummaryCard";
import { ProtectionKpiStrip } from "@/components/tiering/protection/ProtectionKpiStrip";
import { Button } from "@/components/ui/button";
import { useT0Protection } from "@/hooks/useT0Protection";
import { rolesForTier } from "@/lib/eam/pimCompliance";
import type { Tier } from "@/lib/tiers";

const TIERS: Tier[] = ["t0", "t1", "t2"];

/**
 * Tiering overview (/tiering, decisions 36, 100): the T0 Protection KPIs and the tier data's
 * state, then how many Entra roles the tier data puts in each tier.
 */
export function TieringOverviewPage() {
  const { protection, isFetching, refetch } = useT0Protection();
  const roleCount = (tier: Tier) => rolesForTier(tier).length;

  return (
    <div className="space-y-6">
      <PageHeader
        title="Tiering"
        actions={
          <>
            <Button variant="outline" size="sm" asChild>
              <Link to="/tiering/roles">Role Classification</Link>
            </Button>
            <Button variant="outline" size="sm" asChild>
              <Link to="/tiering/protection">T0 Protection</Link>
            </Button>
            <Button variant="outline" size="sm" onClick={refetch} disabled={isFetching}>
              <RefreshCw className={`mr-1.5 h-4 w-4 ${isFetching ? "animate-spin" : ""}`} />
              {isFetching ? "Loading…" : "Refresh"}
            </Button>
          </>
        }
      />

      <ProtectionKpiStrip protection={protection} />

      <div className="grid gap-4 sm:grid-cols-3">
        {TIERS.map((tier) => (
          <TierSummaryCard key={tier} tier={tier} roleCount={roleCount(tier)} />
        ))}
      </div>
    </div>
  );
}

import { ArchiveRestore, Route, ShieldAlert, UserX } from "lucide-react";
import { KpiCard } from "@/components/dashboard/KpiCard";
import { protectionKpis, type KpiCount, type T0Protection } from "@/lib/tiering/t0Protection";
import { preconditionKpi } from "@/lib/tiering/takeoverPreconditions";

/** A count, or "≥ N" while some of it is unknown: never a plain number that might be too low. */
export function kpiValue(k: KpiCount | undefined): string | number {
  if (!k) return "…";
  return k.complete && k.unknown === 0 ? k.count : `≥ ${k.count}`;
}

/** What is still open behind a count. */
function subtitle(k: KpiCount | undefined, known: string): string {
  if (!k) return "Reading the tenant…";
  if (k.unknown > 0) return `${k.unknown} more unknown`;
  return k.complete ? known : "Some reads failed or are still running";
}

/**
 * T0 Protection decision 36: the three T0 Protection values, and beside them the takeover preconditions as a
 * number of their own (they are no T0 objects, ADR 0014), on the Tiering overview. T0
 * Protection shows a task list in their place. `protection` is undefined while the first read runs.
 */
export function ProtectionKpiStrip({ protection }: { protection: T0Protection | undefined }) {
  const kpis = protection && protectionKpis(protection);
  const preconditions = protection && preconditionKpi(protection.preconditions);
  return (
    <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
      <KpiCard
        title="T0 objects without role protection"
        value={kpiValue(kpis?.t0WithoutRoleAssignment)}
        subtitle={subtitle(kpis?.t0WithoutRoleAssignment, "Not role-assignable, or an account outside every role-assignable group")}
        icon={ShieldAlert}
      />
      <KpiCard
        title="T0 objects without Hard Deletion Protection"
        value={kpiValue(kpis?.t0WithoutHardDeletion)}
        subtitle={subtitle(kpis?.t0WithoutHardDeletion, "Can be deleted for good right after a soft delete")}
        icon={ArchiveRestore}
      />
      <KpiCard
        title="Unprotected admin accounts"
        value={kpiValue(kpis?.unprotectedAccounts)}
        subtitle={subtitle(kpis?.unprotectedAccounts, "T0 and T1 accounts")}
        icon={UserX}
      />
      <KpiCard
        title="Takeover preconditions"
        value={kpiValue(preconditions)}
        subtitle={subtitle(preconditions, "Gaps that turn a T1 role into a takeover path")}
        icon={Route}
      />
    </div>
  );
}

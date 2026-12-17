import { useCallback, useEffect, useMemo, useState } from "react";
import { useBaselineVerify } from "@/hooks/useBaselineVerify";
import { useCaGovernance } from "@/hooks/useCaGovernance";
import { useActiveTenantId } from "@/contexts/TenantContext";
import { CATEGORY_BY_ID } from "@/lib/baselines/postureCatalog";
import { applyCaGovernanceToPosture } from "@/lib/baselines/caGovernanceInjector";
import { getErrorMessage } from "@/lib/errors";
import type { DomainDriftSeverity } from "@/components/baselines/DomainDriftBanner";
import type { BaselineVerifyResult } from "@/types/baselines";

/**
 * Run the Conditional Access governance checks for the CA page.
 *
 * One verify feeds both the page banner and the detail cards, so the
 * headline and the detail cannot contradict each other. It is also the
 * SAME engine Configuration Management runs, which is the point: every
 * other domain page re-derives its own verdict from its own hook, and
 * that is how two screens end up disagreeing about whether the tenant
 * is compliant.
 *
 * Re-runs whenever the stored configuration changes, so declaring a
 * break-glass account or uploading a snapshot shows its effect without
 * a manual refresh.
 */

export interface CaGovernanceStatus {
  result: BaselineVerifyResult | null;
  isVerifying: boolean;
  error: string | null;
  severity: DomainDriftSeverity;
  counts: { matches: number; drift: number; missing: number; errors: number };
}

/**
 * Severity follows the worst finding, not the count.
 *
 * A break-glass gap can lock every admin out of the tenant, so it is
 * critical on its own; snapshot drift means an unreviewed change to
 * the primary T0 enforcement layer; a naming deviation misleads
 * whoever reads the policy list but enforces nothing. An unconfigured
 * check is not a failure — it is an invitation, so it stays "info". A
 * verify that failed as a whole is a warning: an unknown read is not "none".
 */
export function caGovernanceSeverity(
  result: BaselineVerifyResult | null,
  counts: CaGovernanceStatus["counts"],
  error: string | null,
): DomainDriftSeverity {
  if (!result) return error ? "warning" : "info";
  const drifted = result.resources.filter((r) => r.status === "drifts");
  // Before the failed checks: a check that could not be read must not tone down a lock-out finding.
  const worst = drifted.some(
    (r) => r.resource.resourceType === "microsoft.entra.caBreakGlass",
  );
  if (worst) return "critical";
  if (error || counts.errors > 0 || drifted.length > 0) return "warning";
  return counts.missing > 0 ? "info" : "ok";
}

export function useCaGovernanceVerify(): CaGovernanceStatus {
  const category = CATEGORY_BY_ID["conditional-access"];
  const posture = category?.postures[0];
  const { verify, isVerifying } = useBaselineVerify();
  const { forTenant, isLoading: readingStore } = useCaGovernance();
  const activeTenantId = useActiveTenantId();
  const [result, setResult] = useState<BaselineVerifyResult | null>(null);
  const [error, setError] = useState<string | null>(null);

  const run = useCallback(async () => {
    // Not while the CA governance store is still being read: that run would
    // report "reading" as every check's result, then be replaced moments later.
    if (!category || !posture || readingStore) return;
    try {
      setError(null);
      setResult(
        await verify(
          category,
          applyCaGovernanceToPosture(posture, forTenant(activeTenantId)),
        ),
      );
    } catch (err) {
      setError(getErrorMessage(err));
    }
  }, [category, posture, verify, forTenant, activeTenantId, readingStore]);

  useEffect(() => {
    void run();
  }, [run]);

  const counts = useMemo(() => {
    const tally = { matches: 0, drift: 0, missing: 0, errors: 0 };
    for (const resource of result?.resources ?? []) {
      if (resource.status === "matches") tally.matches += 1;
      else if (resource.status === "drifts") tally.drift += 1;
      else if (resource.status === "missing") tally.missing += 1;
      else if (!resource.licenseRequired) tally.errors += 1;
    }
    return tally;
  }, [result]);

  const severity = useMemo(
    () => caGovernanceSeverity(result, counts, error),
    [result, counts, error],
  );

  return { result, isVerifying: isVerifying || readingStore, error, severity, counts };
}

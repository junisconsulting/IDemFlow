/**
 * Entra ID premium-license detection for integration tests.
 *
 * Some Graph capabilities (e.g. `signInActivity`, Conditional Access
 * management, PIM) require an Entra ID P1/P2 license ON THE TENANT —
 * without it Graph rejects the call with
 * `Authentication_RequestFromNonPremiumTenantOrB2CTenant`, regardless of
 * consented scopes. Suites that depend on premium features call
 * `tenantHasEntraPremium()` and SKIP (with a visible warning) instead of
 * failing, so a non-premium DEV tenant still gets a green, honest run.
 */
import type { GraphFetch } from "@/lib/graph/executeGraphFetch";

let cached: boolean | null = null;

/**
 * True when the tenant has an enabled Entra ID P1/P2 service plan.
 * Detected via /organization assignedPlans (service "AADPremiumService"
 * covers both P1 and P2). Cached per process — license state doesn't
 * change mid-run.
 */
export async function tenantHasEntraPremium(
  graphFetch: GraphFetch,
): Promise<boolean> {
  if (cached !== null) return cached;

  const res = await graphFetch("/organization?$select=assignedPlans");
  const org = (await res.json()).value?.[0];
  const plans: Array<{ service?: string; capabilityStatus?: string }> =
    org?.assignedPlans ?? [];

  cached = plans.some(
    (p) => p.service === "AADPremiumService" && p.capabilityStatus === "Enabled",
  );
  return cached;
}

/**
 * One loud, uniform warning line for skipped premium tests — greppable in
 * CI logs and unmissable in a local run. Written straight to stderr:
 * Vitest's console interception swallows console.warn from beforeAll
 * hooks whose tests all end up skipped.
 */
export function warnPremiumSkip(what: string): void {
  process.stderr.write(
    `\n[premium-skip] ${what} requires an Entra ID P1/P2 license on the tenant — ` +
      `skipping. Activate an Entra ID P2 trial in the DEV tenant for full coverage.\n`,
  );
}

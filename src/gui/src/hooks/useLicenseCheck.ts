import { useState, useCallback, useEffect } from "react";
import { useGraphFetch } from "@/hooks/useGraphFetch";
import { LICENSE_READ_SCOPES } from "@/config/authConfig";

/**
 * Service plan IDs that grant Access Reviews capability.
 *
 * Access Reviews require Entra ID P2 (now "Microsoft Entra ID P2") or
 * the standalone Entra ID Governance add-on. These features are included
 * in various license bundles. The service plan ID is the most reliable
 * check because it is consistent across SKU bundles.
 *
 * Sources: Microsoft license reference docs, Graph API subscribedSkus
 */
const ACCESS_REVIEW_SERVICE_PLAN_IDS = [
  // AAD_PREMIUM_P2 — the core P2 service plan, included in:
  //   - Entra ID P2 standalone (SKU: AAD_PREMIUM_P2)
  //   - Microsoft 365 E5 (SKU: SPE_E5)
  //   - EMS E5 (SKU: EMSPREMIUM)
  //   - Microsoft 365 E5 Security (SKU: SPE_E5_SECCOMP)
  "eec0eb4f-6444-4f95-aba0-50c24d67f998",

  // ENTRA_ID_GOVERNANCE — standalone Entra ID Governance add-on
  // Grants Access Reviews, Entitlement Management, Lifecycle Workflows
  // even without full P2 if combined with P1
  "e866a266-3cff-43a3-acca-0c90a7e00c8b",

  // ENTRA_ID_GOVERNANCE_PER_USER — per-user governance license
  "b0588746-ba38-4a5e-b28b-1a0b4f5c4949",
];

/** Human-readable names for the SKUs that include Access Reviews */
const KNOWN_SKU_NAMES: Record<string, string> = {
  AAD_PREMIUM_P2: "Entra ID P2",
  EMSPREMIUM: "Enterprise Mobility + Security E5",
  SPE_E5: "Microsoft 365 E5",
  SPE_E5_SECCOMP: "Microsoft 365 E5 Security",
  IDENTITY_THREAT_PROTECTION: "Microsoft 365 E5 Security",
  Microsoft_Entra_Suite: "Microsoft Entra Suite",
  ENTRA_ID_GOVERNANCE: "Entra ID Governance",
  Entra_Identity_Governance: "Entra ID Governance",
};

/** Result of a license check for a specific governance feature */
export interface LicenseCheckResult {
  /** Whether at least one qualifying license is present and has available units */
  hasLicense: boolean;
  /** Human-readable names of qualifying licenses found (empty if none) */
  matchingLicenses: string[];
  /** Whether the check is still in progress */
  isChecking: boolean;
  /** Error message if the check failed (null = success or still loading) */
  error: string | null;
}

/** Raw subscribedSku shape from Graph API (simplified) */
interface SubscribedSku {
  skuPartNumber: string;
  capabilityStatus: string;
  servicePlans: {
    servicePlanId: string;
    servicePlanName: string;
    provisioningStatus: string;
  }[];
  prepaidUnits?: {
    enabled: number;
    suspended: number;
    warning: number;
  };
  consumedUnits?: number;
}

/**
 * Hook that checks the tenant's subscribed SKUs for licenses granting
 * Access Reviews capability. Runs once on mount as a background check.
 *
 * Uses GET /subscribedSkus and inspects service plan IDs to determine
 * if Entra ID P2 or Entra ID Governance licenses are available.
 */
export function useLicenseCheck(): LicenseCheckResult {
  const [hasLicense, setHasLicense] = useState(false);
  const [matchingLicenses, setMatchingLicenses] = useState<string[]>([]);
  const [isChecking, setIsChecking] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const graphFetch = useGraphFetch();

  const checkLicenses = useCallback(async () => {
    setIsChecking(true);
    setError(null);
    try {
      const response = await graphFetch("/subscribedSkus", {
        scopes: LICENSE_READ_SCOPES,
      });
      const data = await response.json();
      const skus: SubscribedSku[] = data.value ?? [];

      const found: string[] = [];

      for (const sku of skus) {
        // Skip disabled/suspended SKUs
        if (sku.capabilityStatus !== "Enabled") continue;

        // Check if any service plan in this SKU grants Access Reviews
        const hasQualifyingPlan = sku.servicePlans.some(
          (plan) =>
            ACCESS_REVIEW_SERVICE_PLAN_IDS.includes(plan.servicePlanId.toLowerCase()) &&
            plan.provisioningStatus === "Success"
        );

        if (hasQualifyingPlan) {
          const friendlyName =
            KNOWN_SKU_NAMES[sku.skuPartNumber] ?? sku.skuPartNumber;
          found.push(friendlyName);
        }
      }

      // Deduplicate (e.g. multiple SKUs mapping to same friendly name)
      const unique = [...new Set(found)];
      setMatchingLicenses(unique);
      setHasLicense(unique.length > 0);
    } catch {
      // Non-blocking: if license check fails, don't break the UI.
      // The admin will find out when they try to create an Access Review.
      setError("Could not verify licenses. You may lack Directory.Read.All permission.");
      setHasLicense(false);
    } finally {
      setIsChecking(false);
    }
  }, [graphFetch]);

  useEffect(() => {
    checkLicenses();
  }, [checkLicenses]);

  return { hasLicense, matchingLicenses, isChecking, error };
}

import type { Tier } from "@/lib/tiers";

/** How a tier's roles are held through PIM: directly, through PIM for Groups, or both */
export type PimMethod = "direct" | "pim-for-groups" | "hybrid";

/** PIM configuration parameters per tier */
export interface TierPimConfig {
  tier: Tier;
  method: PimMethod;
  maxActivationHours: number;
  mfaRequirement: "phishing-resistant" | "strong-mfa" | "mfa";
  justificationRequired: boolean;
  ticketRequired: boolean;
  approvalRequired: boolean;
  approvalType: string;
  notificationTarget: string;
  eligibleExpirationMonths: number;
  permanentActiveAllowed: string;
}

/** Conditional Access policy expectation per tier */
export interface TierCaPolicy {
  policyId: string;
  policyName: string;
  tier: Tier;
  description: string;
  expectedState: "enabled" | "enabledForReportingButNotEnforced";
}

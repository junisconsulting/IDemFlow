/**
 * Tiering — PIM targets and Conditional Access expectations per tier.
 *
 * These are IDemFlow's own best-practice targets (docs/eam/README.md). Which
 * roles a tier holds is not decided here: that comes from IDemFlow's tier
 * data (lib/tiering/roleTiering.ts).
 */

import type { TierPimConfig, TierCaPolicy } from "@/types/tierClassification";

// ---------------------------------------------------------------------------
// PIM Configuration per Tier
// ---------------------------------------------------------------------------

export const TIER_PIM_CONFIG: readonly TierPimConfig[] = [
  {
    tier: "t0",
    method: "direct",
    maxActivationHours: 2,
    mfaRequirement: "phishing-resistant",
    justificationRequired: true,
    ticketRequired: true,
    approvalRequired: true,
    approvalType: "Dual-Approval (2 of 3 designated approvers)",
    notificationTarget: "Security Operations + all active T0 admins",
    eligibleExpirationMonths: 6,
    permanentActiveAllowed: "Only Break Glass accounts",
  },
  {
    tier: "t1",
    method: "hybrid",
    maxActivationHours: 8,
    mfaRequirement: "phishing-resistant",
    justificationRequired: true,
    ticketRequired: false,
    approvalRequired: true,
    approvalType: "Manager or dedicated approver (Self-Approval for Azure RBAC Contributor)",
    notificationTarget: "Role Owner",
    eligibleExpirationMonths: 12,
    permanentActiveAllowed: "Not allowed",
  },
  {
    tier: "t2",
    method: "pim-for-groups",
    maxActivationHours: 12,
    mfaRequirement: "mfa",
    justificationRequired: true,
    ticketRequired: false,
    approvalRequired: false,
    approvalType: "Self-Approval for Reader, Manager-Approval for Contributor/Owner",
    notificationTarget: "Team Lead",
    eligibleExpirationMonths: 12,
    permanentActiveAllowed: "Only DEV-Reader access on Team Lead request",
  },
] as const;

// ---------------------------------------------------------------------------
// Expected Conditional Access Policies per Tier
// ---------------------------------------------------------------------------

const TIER_CA_POLICIES: readonly TierCaPolicy[] = [
  // T0 — Control Plane
  {
    policyId: "CA-T0-001",
    policyName: "Control Plane — PAW + Phishing-resistant MFA",
    tier: "t0",
    description: "Require Phishing-resistant MFA AND compliant device (PAW) for all T0 directory roles",
    expectedState: "enabled",
  },
  {
    policyId: "CA-T0-002",
    policyName: "Control Plane — Geo-Location Protection",
    tier: "t0",
    description: "Block access from untrusted locations for all T0 directory roles",
    expectedState: "enabled",
  },
  {
    policyId: "CA-T0-003",
    policyName: "Control Plane — Risk-based Blocking",
    tier: "t0",
    description: "Block access at medium or high user/sign-in risk for all T0 directory roles",
    expectedState: "enabled",
  },
  {
    policyId: "CA-T0-004",
    policyName: "Control Plane — Authentication Context for PIM",
    tier: "t0",
    description: "Require Phishing-resistant MFA AND compliant device for Authentication Context c1 (PIM activation)",
    expectedState: "enabled",
  },
  // T1 — Management Plane
  {
    policyId: "CA-T1-001",
    policyName: "Management Plane — Standard Protection",
    tier: "t1",
    description: "Require Phishing-resistant MFA AND compliant device for all T1 directory roles",
    expectedState: "enabled",
  },
  {
    policyId: "CA-T1-002",
    policyName: "Management Plane — Risk-based Controls",
    tier: "t1",
    description: "Block at high user risk, step-up MFA at medium/high sign-in risk",
    expectedState: "enabled",
  },
  {
    policyId: "CA-T1-003",
    policyName: "Management Plane — Geo-Location",
    tier: "t1",
    description: "Block access from untrusted locations for all T1 directory roles",
    expectedState: "enabled",
  },
  {
    policyId: "CA-T1-004",
    policyName: "Management Plane — Authentication Context",
    tier: "t1",
    description: "Require MFA AND compliant device for Authentication Context c2 (PIM activation)",
    expectedState: "enabled",
  },
  // T2 — Data/Workload Plane
  {
    policyId: "CA-T2-001",
    policyName: "Workload Plane — Standard Access",
    tier: "t2",
    description: "Require MFA AND compliant/hybrid-joined device for T2 group members",
    expectedState: "enabled",
  },
  {
    policyId: "CA-T2-002",
    policyName: "Workload Plane — PROD vs. DEV Differentiation",
    tier: "t2",
    description: "PROD: PIM + justification for write access. DEV: Reader permanent, Contributor via PIM self-approval.",
    expectedState: "enabled",
  },
] as const;

/** Get the expected CA policies for a specific tier */
export function getCaPoliciesForTier(tier: string): readonly TierCaPolicy[] {
  return TIER_CA_POLICIES.filter((p) => p.tier === tier);
}

/** Get the PIM configuration for a specific tier */
export function getPimConfigForTier(tier: string): TierPimConfig | undefined {
  return TIER_PIM_CONFIG.find((p) => p.tier === tier);
}

import type { LucideIcon } from "lucide-react";

/**
 * Status of an Entra-native governance feature, derived from real Graph API state.
 *
 * - not-set-up:     No definitions exist in the tenant
 * - active:         At least one definition exists and a review cycle is in progress or scheduled
 * - needs-action:   A review completed but decisions have not been applied yet
 * - error:          A definition exists but is in an error state
 */
export type GovernanceFeatureStatus =
  | "not-set-up"
  | "active"
  | "needs-action"
  | "error";

/** Definition of an Entra-native governance feature in the catalog */
export interface GovernanceFeatureDefinition {
  /** Unique identifier for this feature */
  id: string;
  /** Human-readable feature name */
  name: string;
  /** Short description explaining what this feature does */
  description: string;
  /** Lucide icon for the card */
  icon: LucideIcon;
  /** Graph API permissions needed to read/configure this feature */
  requiredPermissions: string[];
  /** Whether this feature is available for configuration (false = "Coming Soon") */
  available: boolean;
}

/** Runtime state for the Guest Access Reviews feature, derived from real AccessReviewDefinition data */
export interface AccessReviewFeatureState {
  status: GovernanceFeatureStatus;
  /** Number of access review schedule definitions */
  definitionCount: number;
  /** Recurrence label derived from the first definition (e.g. "Quarterly") */
  recurrenceLabel: string | null;
  /** Review window duration in days */
  instanceDurationInDays: number | null;
  /** Default decision when reviewer doesn't respond */
  defaultDecision: string | null;
  /** Whether decisions are auto-applied to guest accounts */
  autoApplyEnabled: boolean | null;
  /** Display names of existing definitions */
  definitionNames: string[];
}

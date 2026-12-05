/**
 * Types for the Microsoft Graph Access Reviews API.
 * Represents the accessReviewScheduleDefinition resource and its nested objects.
 *
 * Reference: POST /identityGovernance/accessReviews/definitions
 */

/** An access review schedule definition as returned by Graph API */
export interface AccessReviewDefinition {
  id: string;
  displayName: string;
  description?: string;
  status?: string;
  createdDateTime?: string;
  scope: AccessReviewScope;
  reviewers: AccessReviewReviewer[];
  fallbackReviewers?: AccessReviewReviewer[];
  settings: AccessReviewSettings;
}

/** Scope defining which resources are reviewed */
export interface AccessReviewScope {
  "@odata.type": string;
  query: string;
  queryType: string;
  queryRoot?: string;
}

/** A reviewer assignment (user, group, or role-based) */
export interface AccessReviewReviewer {
  "@odata.type": string;
  query: string;
  queryType: string;
  queryRoot?: string;
}

/** Settings controlling review behavior, notifications, and recurrence */
export interface AccessReviewSettings {
  autoApplyDecisionsEnabled: boolean;
  defaultDecision: "Deny" | "Approve" | "NoAction";
  defaultDecisionEnabled: boolean;
  recommendationsEnabled: boolean;
  reminderNotificationsEnabled: boolean;
  justificationRequiredOnApproval: boolean;
  emailNotificationsEnabled: boolean;
  decisionHistoriesForReviewersEnabled: boolean;
  instanceDurationInDays: number;
  recurrence: AccessReviewRecurrence;
}

/** Recurrence pattern for the review schedule */
export interface AccessReviewRecurrence {
  pattern: {
    type: "absoluteMonthly" | "weekly" | "daily";
    interval: number;
    dayOfMonth?: number;
  };
  range: {
    type: "noEnd" | "endDate" | "numbered";
    startDate: string;
    endDate?: string;
    numberOfOccurrences?: number;
  };
}

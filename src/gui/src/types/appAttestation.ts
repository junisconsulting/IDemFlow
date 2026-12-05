/**
 * App Owner Attestation — what GET /api/automations/:id/campaign returns for
 * the job's Campaign tab (built by `summarizeCampaign` in app-attestation.cjs)
 * and, at the end, what the owner page reads. Campaign dates are UTC calendar
 * days ("YYYY-MM-DD").
 */

/** Why an owner cannot be asked; null for a reachable owner. */
export type AttestationOwnerReason = "service principal" | "disabled" | "no address" | "unreadable";

/**
 * Where an app stands in its campaign. `kept` and `deactivated-by-owner` come
 * from an owner's answer on the owner page; `deactivated-no-answer` means the
 * job deactivated it after the deadline because nobody answered. An
 * owner's later answer replaces it.
 */
export type AttestationAppStatus =
  | "pending"
  | "no-reachable-owner"
  | "kept"
  | "deactivated-by-owner"
  | "deactivated-no-answer";

/** An owner's answer: "Still needed" or "Not needed". */
export type AttestationAnswerValue = "kept" | "not-needed";

/** The last answer given for an app — any owner's; the last one wins. */
export interface AttestationAnswer {
  value: AttestationAnswerValue;
  byName: string;
  /** ISO timestamp the backend recorded it. */
  at: string;
}

export interface AttestationOwner {
  id: string;
  displayName: string;
  reachable: boolean;
  reason: AttestationOwnerReason | null;
  /** When Graph accepted this owner's campaign mail; null = not sent yet. */
  mailedAt: string | null;
}

export interface AttestationApp {
  /** Application object id. */
  id: string;
  appId: string;
  displayName: string;
  multiTenant: boolean;
  status: AttestationAppStatus;
  answer: AttestationAnswer | null;
  owners: AttestationOwner[];
}

export interface AppAttestationCampaign {
  startedOn: string;
  deadlineOn: string;
  /** null when "Deactivate when nobody answers" was off at campaign start, or while paused. */
  deactivationOn: string | null;
  /** No scheduled Live run (switched off, Manual only, Dry Run, scheduler off or no backend identity): answers still count, but no app is deactivated on a schedule. */
  paused: boolean;
  nextCampaignOn: string;
  counts: {
    apps: number;
    /** Apps still waiting for an answer. */
    pending: number;
    kept: number;
    deactivatedByOwner: number;
    /** Apps the job deactivated because nobody answered by the deadline. */
    deactivatedNoAnswer: number;
    noReachableOwner: number;
    ownersMailed: number;
    ownersPending: number;
  };
  apps: AttestationApp[];
}

export interface AppAttestationCampaignResponse {
  /** null until the first Live run starts a campaign. */
  campaign: AppAttestationCampaign | null;
}

/**
 * The owner page (GET /api/me/app-attestation): per running campaign, the
 * apps whose stored owners include the signed-in user. Built by `ownerApps`
 * in app-attestation.cjs; the owners themselves are not part of it.
 */
export type OwnerAttestationApp = Omit<AttestationApp, "owners">;

export interface OwnerAttestationCampaign {
  automationId: string;
  deadlineOn: string;
  /** null when "Deactivate when nobody answers" was off at campaign start, or while paused. */
  deactivationOn: string | null;
  /** No scheduled Live run (switched off, Manual only, Dry Run, scheduler off or no backend identity): answers still count, but no app is deactivated on a schedule. */
  paused: boolean;
  apps: OwnerAttestationApp[];
}

export interface MyAttestationsResponse {
  campaigns: OwnerAttestationCampaign[];
}

// TypeScript interfaces for Admin Account user data structures.
// Admin accounts are dedicated cloud-only privileged identities, linked
// to their corresponding Office user via the Manager attribute.

/** Represents an admin account with its linked manager (Office user) */
export interface AdminAccountUser {
  id: string;
  displayName: string;
  userPrincipalName: string;
  givenName: string | null;
  surname: string | null;
  accountEnabled: boolean;
  manager: ManagerInfo | null;
}

/** Manager (Office user) linked to an admin account via the Manager attribute */
export interface ManagerInfo {
  id: string;
  displayName: string;
  userPrincipalName: string;
  accountEnabled: boolean;
  /** Mailbox address — the onboarding mail target. Falls back to the UPN. */
  mail?: string | null;
  /** Directory name attributes — used to pre-fill the admin account's name
   *  fields. Optional: not every Entra user has them set. */
  givenName?: string | null;
  surname?: string | null;
}

/** A security group the new admin account is added to (selected via search) */
export interface AdminAccountGroup {
  id: string;
  displayName: string;
}

/** Payload for creating a new admin account */
export interface CreateAdminAccountPayload {
  givenName: string;
  surname: string;
  managerId: string;
  managerDisplayName: string;
  /** Security groups the account is added to (e.g. to scope it into admin
   *  Conditional Access policies). Empty = no group membership is set. */
  groups: AdminAccountGroup[];
  /** Mailbox the TAP onboarding mail is sent to (the owning Office user or
   *  the notification override). Also written to the account's otherMails —
   *  the address Microsoft bills to and PIM falls back to, and the one that
   *  survives a mail gateway in front of Exchange Online. */
  recipientEmail: string;
  /** True when the account belongs to an external employee — the configured
   *  external prefix is then prepended to the UPN local part. */
  isExternal: boolean;
}

/** Payload for re-sending the onboarding mail of an EXISTING admin account,
 *  with a freshly issued Temporary Access Pass. */
export interface ResendOnboardingPayload {
  /** Local part of the sign-in name (before the @). The re-send looks the
   *  account up on every verified domain and acts on the one found, so it
   *  needs no account domain. */
  upnLocal: string;
  /** The Office user the operator selected. Checked against the account's
   *  actual manager before anything is issued — a matching UPN alone does not
   *  prove ownership. */
  managerId: string;
  managerDisplayName: string;
  /** Mailbox the onboarding mail is sent to — same rule as on creation: the
   *  notification override, else the owning Office user. */
  recipientEmail: string;
}

/** Result of a successful onboarding re-send */
export interface ResendOnboardingResult {
  adminUpn: string;
  recipientEmail: string;
  /** True when a previous pass was revoked to make room for the new one. */
  revokedExistingTap: boolean;
}

/** Result returned after successfully creating an admin account */
export interface CreateAdminAccountResult {
  user: AdminAccountUser;
  temporaryPassword: string;
  /** Issued Temporary Access Pass value, or null if issuance failed. */
  tapValue: string | null;
  /** TAP lifetime in minutes (for the onboarding mail / display). */
  tapLifetimeMinutes: number;
  tapIssued: boolean;
  mailSent: boolean;
  /** Non-fatal step failures surfaced to the operator as warning toasts. */
  warnings: string[];
}

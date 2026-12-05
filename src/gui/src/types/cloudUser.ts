// TypeScript interfaces for cloud-only user data structures

import type { ManagerInfo } from "@/types/adminAccountUser";

/** A guest's sponsor: a user or a group. A group has no sign-in name and no
 *  account state, so those two fields are known for user sponsors only. */
export type SponsorInfo = Pick<ManagerInfo, "id" | "displayName"> &
  Partial<Pick<ManagerInfo, "userPrincipalName" | "accountEnabled">>;

/**
 * Lifecycle status of a cloud user.
 * - "enabled":  active account, sign-in allowed (accountEnabled === true)
 * - "disabled": active account, sign-in blocked (accountEnabled === false)
 * - "deleted":  soft-deleted, currently in the recycle bin. Recoverable for
 *               30 days from `deletedDateTime`, after which Entra ID purges
 *               the account permanently. Surfaced via the
 *               /directory/deletedItems/microsoft.graph.user endpoint so
 *               admins can see what was removed without leaving the tool.
 */
export type UserStatus = "enabled" | "disabled" | "deleted";

/** Represents a cloud-only user account (not synced from on-premises AD) */
export interface CloudUser {
  id: string;
  displayName: string;
  userPrincipalName: string;
  givenName: string | null;
  surname: string | null;
  accountEnabled: boolean;
  userType: "Member" | "Guest";
  createdDateTime: string;
  /**
   * Sign-in activity — null: read, and none recorded (Graph omits it for a
   * user who never signed in). Undefined: not known — the read was refused
   * (it needs AuditLog.Read.All, a Microsoft Entra ID P1/P2 license and a role
   * that may read sign-in logs), the row is a deleted user, or a targeted
   * refresh added it. Never treat undefined as "never signed in".
   */
  signInActivity?: {
    lastSignInDateTime: string | null;
    lastNonInteractiveSignInDateTime: string | null;
  } | null;
  /** Guest invitation state: "PendingAcceptance", "Accepted", or null for members */
  externalUserState: string | null;
  companyName: string | null;
  jobTitle: string | null;
  department: string | null;
  mail: string | null;
  /**
   * Manager — null: none set. Undefined: not known — still loading while
   * `relationsSettled` is unset, unreadable once it is. Never treat
   * undefined as "no manager".
   */
  manager?: ManagerInfo | null;
  /** Sponsors of a guest user (the internal users or groups responsible for
   *  them). Undefined: not known, as for `manager`; []: none. IDemFlow keeps
   *  one sponsor per guest, but Entra allows several (portal, invitation API),
   *  so all of them are read and shown. Always [] for non-guests, whose
   *  sponsors are not read. */
  sponsors?: SponsorInfo[];
  /** True once the background manager/sponsor read is done with this row
   *  (or skipped it, as for deleted users). */
  relationsSettled?: boolean;
  /**
   * Lifecycle status of the user. For active users this mirrors
   * `accountEnabled`; for deleted users it is "deleted" regardless of the
   * accountEnabled flag at the time of deletion.
   */
  userStatus: UserStatus;
  /**
   * When the user was soft-deleted (ISO timestamp). Only populated for
   * deleted users — null for active enabled/disabled accounts.
   */
  deletedDateTime: string | null;
}

/**
 * Derived account category based on UPN pattern and userType.
 * - Admin Account: UPN ends with any of the configured admin-account
 *   suffixes (privileged cloud-only identities)
 * - Guest: userType is "Guest" (external collaborators)
 * - Cloud Member: regular cloud-only member accounts
 * - Unknown: a member while the instance's admin-account suffixes are unread
 */
export type AccountCategory = "Admin Account" | "Guest" | "Cloud Member" | "Unknown";

/**
 * Determines the account category from a CloudUser's properties.
 * `adminAccountSuffixes` comes from `useAdminAccountSuffixes()` so the
 * classification adapts to the tenant's configured convention; null means
 * those suffixes are not read yet. A guest stays "Guest" then: its UPN carries
 * "#EXT#" right before the "@", where an admin-account suffix would have to sit.
 */
export function getAccountCategory(
  user: CloudUser,
  adminAccountSuffixes: readonly string[] | null,
): AccountCategory {
  if (adminAccountSuffixes === null) return user.userType === "Guest" ? "Guest" : "Unknown";
  const upn = user.userPrincipalName.toLowerCase();
  for (const suffix of adminAccountSuffixes) {
    if (upn.includes(`${suffix.toLowerCase()}@`)) return "Admin Account";
  }
  if (user.userType === "Guest") return "Guest";
  return "Cloud Member";
}

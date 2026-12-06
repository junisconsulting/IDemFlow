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
  /**
   * True for an account synced from on-premises. The list reads cloud-only
   * accounts; a synced one is in it only as an admin account by its roles
   * (ADR 0027), read on its own and never written to from IDemFlow.
   */
  synced?: boolean;
}

/**
 * Derived account category (ADR 0027).
 * - Admin Account: holds a T0 or T1 Entra role (as T0 Protection lists it),
 *   or its UPN carries one of the configured admin-account suffixes
 * - Guest: userType is "Guest" (external collaborators)
 * - Cloud Member: regular cloud-only member accounts
 * - Unknown: a member while the instance's admin-account suffixes are unread,
 *   or any account without the suffix while the role holders are being read
 */
export type AccountCategory = "Admin Account" | "Guest" | "Cloud Member" | "Unknown";

/**
 * The admin accounts by their roles (ADR 0027): every account T0 Protection
 * lists, with why it lists it. "failed": the role read listed no account;
 * "ok" with `gaps`: some holders may be missing. `extraUsers` are the holders
 * the cloud-only users list does not hold (synced accounts), read by id.
 */
export type AdminRoles =
  | { state: "loading" }
  | { state: "failed"; reason: string }
  | {
      state: "ok";
      reasons: ReadonlyMap<string, readonly string[]>;
      gaps: readonly string[];
      /** No Entra ID P2: eligible assignments were not read. */
      activeOnly: boolean;
      extraUsers: readonly CloudUser[];
    };

/** True when the UPN carries one of the admin-account suffixes before the "@". */
function hasAdminSuffix(user: CloudUser, suffixes: readonly string[]): boolean {
  const upn = user.userPrincipalName.toLowerCase();
  return suffixes.some((suffix) => upn.includes(`${suffix.toLowerCase()}@`));
}

/**
 * Determines the account category from a CloudUser's properties.
 * A T0/T1 role holder is an admin account whatever its name or type (ADR 0027).
 * While the roles load, an account without the suffix is "Unknown", never a
 * member or guest; once they failed, only the suffix tells (decision 11).
 * `adminAccountSuffixes` comes from `useAdminAccountSuffixes()`; null means
 * those suffixes are not read yet. A guest stays "Guest" then: its UPN carries
 * "#EXT#" right before the "@", where an admin-account suffix would have to sit.
 */
export function getAccountCategory(
  user: CloudUser,
  adminAccountSuffixes: readonly string[] | null,
  roles: AdminRoles,
): AccountCategory {
  if (roles.state === "ok" && roles.reasons.has(user.id)) return "Admin Account";
  if (adminAccountSuffixes && hasAdminSuffix(user, adminAccountSuffixes)) return "Admin Account";
  if (roles.state === "loading") return "Unknown";
  if (adminAccountSuffixes === null) return user.userType === "Guest" ? "Guest" : "Unknown";
  if (user.userType === "Guest") return "Guest";
  return "Cloud Member";
}

/**
 * Why an account is an admin account, for the "Admin because" column: its
 * roles as T0 Protection names them, else "Name suffix"; none for any other.
 */
export function adminReasons(
  user: CloudUser,
  adminAccountSuffixes: readonly string[] | null,
  roles: AdminRoles,
): readonly string[] {
  const held = roles.state === "ok" ? roles.reasons.get(user.id) : undefined;
  if (held) return held;
  return adminAccountSuffixes && hasAdminSuffix(user, adminAccountSuffixes) ? ["Name suffix"] : [];
}

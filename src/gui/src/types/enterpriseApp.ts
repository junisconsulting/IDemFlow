import type { AppOwner, AppPermission } from "./appRegistration";
import type { AppType } from "@/lib/apps/appType";

/** Aggregated sign-in activity for a service principal */
export interface AppActivitySummary {
  /** Most recent activity date across all types */
  lastActivityDateTime: string;
  /** Breakdown by activity type (only types with data are present) */
  breakdown: {
    type:
      | "App-only auth"
      | "Delegated"
      | "App-only resource"
      | "Delegated resource"
      | "Provisioning"
      | "Unspecified";
    lastDateTime: string;
    /** Set when this value lies in a window the report stamped on many service principals at once */
    sharedWindow?: SharedSignInWindow;
  }[];
}

/**
 * A burst in the sign-in report: at least 100 values of one sign-in type
 * within 30 minutes, with almost nothing in the 2 hours before. Microsoft
 * documents that the report may book partial sign-ins as app-only client, and
 * such bursts were seen live with no sign-in behind them — so a value inside
 * one may not be real use. Admins see the fact, never a verdict.
 */
export interface SharedSignInWindow {
  /** Values of that sign-in type in the window */
  count: number;
  /** First and last value in the window (ISO) */
  start: string;
  end: string;
}

/** Represents an Enterprise Application (service principal) in the tenant */
export interface EnterpriseApp {
  id: string;
  appId: string;
  displayName: string;
  /**
   * "Application" or "ManagedIdentity".
   *
   * Managed identities are listed alongside ordinary enterprise applications
   * because application permissions are assigned to them exactly the same way
   * (`appRoleAssignments`) — and unlike an app registration, a managed identity
   * has no other surface in the Entra portal where that can be done at all.
   * Several columns do not apply to them (owners, credentials, publisher), so
   * the type is shown as its own column rather than left for the admin to
   * infer from empty cells.
   */
  servicePrincipalType: string;
  /** Third-party, My org, Microsoft managed or Managed identity (lib/apps/appType.ts). */
  appType: AppType;
  createdDateTime: string | null;
  accountEnabled: boolean;
  /** servicePrincipal.appRoleAssignmentRequired — "Assignment required?" in the portal */
  assignmentRequired: boolean;
  appOwnerOrganizationId: string | null;
  publisherName: string | null;
  signInAudience: string | null;
  /** The service principal's tags; `HideApp` hides the app from users (My Apps). */
  tags: string[];
  /**
   * Whether this tenant's own app registration carries `HideApp` — then the
   * service principal shows it too and cannot drop it on its own.
   * `undefined` = not known (third-party apps, managed identities, or a
   * registration this read did not return).
   */
  applicationHasHideTag?: boolean;
  notes: string | null;
  homepage: string | null;
  earliestCredentialExpiry: string | null;
  hasExpiredCredentials: boolean;
  owners: AppOwner[];
  permissions: AppPermission[];
  /**
   * Sign-in activity, loaded after the list (its sources are slow sweeps).
   * `undefined` = not loaded yet — never render or count it as "Never";
   * `null` = loaded, no activity found.
   */
  lastActivity?: AppActivitySummary | null;
}

/** One list read cached by useEnterpriseApps (sign-in activity is separate) */
export interface EnterpriseAppFetchResult {
  apps: EnterpriseApp[];
}

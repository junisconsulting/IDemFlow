import type { GraphErrorResponse } from "@/types/graph";

// Maps Graph API error codes to actionable, plain-language messages.
// Never show raw Graph API error JSON to the user.
const ERROR_MAP: Record<string, string> = {
  Authorization_RequestDenied:
    "You don't have permission for this action. Check that the required API permissions are granted with admin consent.",
  Request_ResourceNotFound:
    "This resource was not found. It may have been deleted.",
  Request_BadRequest:
    "The request was invalid. Please check your input and try again.",
  ObjectConflict:
    "A user with this UPN already exists. Check if the admin account was already created.",
  Authentication_ExpiredToken:
    "Your session has expired. Please sign in again.",
  Authentication_RequestFromUnsupportedUserRole:
    "Your account is not in a directory role that is allowed to run this request. This is NOT a missing API permission — the consent is fine. Assign or activate (PIM) a role such as Reports Reader, Security Reader, or Global Reader.",
  ServiceNotAvailable:
    "Microsoft Graph is temporarily unavailable. Please try again in a few minutes.",
  Directory_RestrictedAdminUnit:
    "This object is protected by a Restricted Management Administrative Unit. You need a scoped role assignment in the RMAU to manage it.",
  Directory_QuotaExceeded:
    "A directory quota has been exceeded. This may be the limit of 500 role-assignable groups per tenant.",
  Directory_ImmutableProperty:
    "This property cannot be changed after creation (e.g., isAssignableToRole on groups).",
  Authentication_RequestFromNonPremiumTenantOrB2CTenant:
    "This tenant has no Microsoft Entra ID P1 or P2 license, so Microsoft Graph does not return its sign-in data. The Microsoft Entra admin center still shows the sign-in logs of the last 7 days.",
  AadPremiumLicenseRequired:
    "This tenant has no Microsoft Entra ID P2 or Entra ID Governance license, so Privileged Identity Management is not available. Standing role assignments are still readable; eligible (just-in-time) assignments do not exist without PIM.",
};

/**
 * Custom error class that carries the HTTP status and parsed Graph API error body,
 * allowing mapGraphError to provide the best possible user-facing message.
 */
export class GraphApiError extends Error {
  constructor(
    public readonly status: number,
    public readonly body: GraphErrorResponse | null
  ) {
    const code = body?.error?.code ?? "Unknown";
    super(`Graph API error ${status}: ${code}`);
    this.name = "GraphApiError";
  }
}

/** Converts a Graph API error (status + body) into a user-friendly string */
export function mapGraphError(
  status: number,
  errorBody: GraphErrorResponse | null
): string {
  // Try exact code match first
  const code = errorBody?.error?.code;
  if (code && ERROR_MAP[code]) {
    return ERROR_MAP[code];
  }

  // A licence refusal under a generic code (e.g. 400 badRequest on a P1/P2 policy property).
  if (namesPremiumLicense(errorBody)) {
    return licenseOfBody(errorBody) === "P1"
      ? "This tenant has no Microsoft Entra ID P1 or P2 license, which this action needs."
      : "This tenant has no Microsoft Entra ID P2 license, which this action needs.";
  }

  // Fall back to HTTP status-based mapping
  if (status === 401) return ERROR_MAP.Authentication_ExpiredToken;
  if (status === 403) return ERROR_MAP.Authorization_RequestDenied;
  if (status === 404) return ERROR_MAP.Request_ResourceNotFound;
  if (status === 409) return ERROR_MAP.ObjectConflict;
  if (status === 429)
    return "Too many requests. Please wait a moment and try again.";
  if (status >= 500) return ERROR_MAP.ServiceNotAvailable;

  return "An unexpected error occurred. Please try again or contact the IAM team.";
}

/** Whether a Graph error body says the tenant lacks a premium (P1/P2) license. */
function namesPremiumLicense(body: GraphErrorResponse | null): boolean {
  const code = body?.error?.code ?? "";
  const msg = (body?.error?.message ?? "").toLowerCase();
  return (
    code === "AadPremiumLicenseRequired" ||
    code === "Authentication_RequestFromNonPremiumTenantOrB2CTenant" ||
    (msg.includes("premium") && msg.includes("license")) ||
    (msg.includes("b2c tenant") && msg.includes("premium")) ||
    // "requires an active Microsoft Entra ID P1 or P2 license" (password policy PATCH, 2026-12-16)
    (/\bp[12]\b/.test(msg) && msg.includes("license"))
  );
}

/**
 * Which licence a premium-licence body names: P1 when P1 is enough (the
 * non-premium-tenant code, a B2C or non-premium tenant, or "P1" in the
 * message), else P2.
 */
function licenseOfBody(body: GraphErrorResponse | null): "P1" | "P2" {
  const msg = (body?.error?.message ?? "").toLowerCase();
  const p1 =
    body?.error?.code === "Authentication_RequestFromNonPremiumTenantOrB2CTenant" ||
    msg.includes("b2c") ||
    /\bp1\b/.test(msg) ||
    /non-?premium|doesn't have premium|does not have premium/.test(msg);
  return p1 ? "P1" : "P2";
}

/** Checks if a Graph API error indicates a missing premium (P1/P2) license */
export function isPremiumLicenseError(error: unknown): boolean {
  return error instanceof GraphApiError && namesPremiumLicense(error.body);
}

/**
 * The `licenseRequired` field of a baseline verify error: which licence a
 * premium-licence error names (P1 for the non-premium-tenant code or a
 * message naming P1, a non-premium or a B2C tenant, P2 for every other match), so
 * the tenant documentation can record the resource as "not available".
 * Empty for any other error, a missing scope included.
 */
export function licenseRequiredOf(error: unknown): { licenseRequired?: "P1" | "P2" } {
  if (!(error instanceof GraphApiError) || !namesPremiumLicense(error.body)) return {};
  return { licenseRequired: licenseOfBody(error.body) };
}

/**
 * Checks whether a 403 means the signed-in USER lacks a required directory
 * role — as opposed to the app lacking a consented API permission.
 *
 * Graph reports this as `Authentication_RequestFromUnsupportedUserRole`
 * ("User is not in the allowed roles"), typically on the reporting endpoints
 * (sign-in reports, provisioning logs). It looks identical to a consent
 * problem from the outside, so without this distinction admins go hunting in
 * API permissions when the actual fix is a role assignment or a PIM
 * activation. Must be checked BEFORE isPermissionError, which matches any 403.
 */
export function isRoleRestrictionError(error: unknown): boolean {
  if (error instanceof GraphApiError) {
    const code = error.body?.error?.code ?? "";
    const msg = (error.body?.error?.message ?? "").toLowerCase();
    return (
      code === "Authentication_RequestFromUnsupportedUserRole" ||
      msg.includes("not in the allowed roles")
    );
  }
  return false;
}

/** Checks if a Graph API error is a permission / authorization issue */
export function isPermissionError(error: unknown): boolean {
  if (error instanceof GraphApiError) {
    const code = error.body?.error?.code ?? "";
    return (
      error.status === 403 ||
      code === "Authorization_RequestDenied" ||
      code === "Forbidden"
    );
  }
  return false;
}

/** Extracts a user-friendly message from a caught error */
export function getErrorMessage(error: unknown): string {
  if (error instanceof GraphApiError) {
    return mapGraphError(error.status, error.body);
  }
  if (error instanceof Error) {
    return error.message;
  }
  return "An unexpected error occurred.";
}

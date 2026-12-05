/**
 * Since when an object is disabled or deleted — the status badge's tooltip on
 * Users, Devices, App Registrations and Enterprise Apps.
 *
 * Deleted comes from `deletedDateTime`, which the lists already read. Disabled
 * has no such property in Graph: the only record is the directory audit log,
 * kept 30 days with Entra ID P1/P2 and 7 without. So the time is read per
 * object, only when the admin opens the tooltip, from the newest audit event
 * that switched the object off. A read that cannot answer says why, and never
 * throws: a tooltip is no place for an error toast.
 */
import { InteractionRequiredAuthError } from "@azure/msal-browser";
import type { QueryClient } from "@tanstack/react-query";
import { GraphApiError, isPermissionError, isPremiumLicenseError } from "@/lib/errors";
import type { RawDirectoryAudit as AuditEvent } from "@/lib/access/permissionWatch";
import type { GraphFetchFn } from "@/lib/graphHelpers";
import type { GraphPagedResponse } from "@/types/graph";

/** The directory object type whose audit events are searched. */
export type AuditTargetKind = "user" | "device" | "servicePrincipal" | "application";

/** A disabling event found in the audit log. */
export interface DisabledSince {
  /** When the object was switched off (ISO timestamp). */
  at: string;
  /** Who did it, as the audit log names them; null when it names nobody. */
  by: string | null;
  /** The object was created disabled: the event is its creation. */
  atCreation: boolean;
}

/** Either the disabling event, or why it cannot be told. */
export type DisabledSinceResult = DisabledSince | { reason: string };

export type { AuditEvent };

const AUDIT_SCOPES = ["AuditLog.Read.All"];
/** Pages of 50 events read per object before giving up (spec decision 8). */
const MAX_PAGES = 3;
/** Days a soft-deleted object stays in the recycle bin. */
const RECYCLE_BIN_DAYS = 30;

/** Session cache key of one object's disabled-since read. */
export const DISABLED_SINCE_KEY = "disabledSince";

export const REASON_NOT_FOUND =
  "No disabling change in the audit log: it is older than the audit retention " +
  "(30 days with Entra ID P1/P2) or was not logged. New entries appear after a few minutes.";
export const REASON_TOO_MANY = "Too many changes to search.";
export const REASON_NO_SESSION = "Audit log access is not granted for your session.";
export const REASON_LICENCE = "Reading audit logs through Graph needs Entra ID P1 or P2.";
export const REASON_ROLE =
  "You need a role that can read reports, such as Reports Reader or Security Reader.";
export const REASON_THROTTLED = "Microsoft Graph is throttling audit log reads. Try again in a minute.";
export const REASON_FAILED = "The audit log could not be read.";

/**
 * The property and value that mean "switched off" per object type: an app
 * registration is deactivated with `isDisabled` true, everything else signs
 * in no more with `AccountEnabled` false.
 */
function disablingChange(kind: AuditTargetKind): { property: string; value: string } {
  return kind === "application"
    ? { property: "isdisabled", value: "true" }
    : { property: "accountenabled", value: "false" };
}

/** The bare value of an audit `newValue`, which Graph wraps as `[false]` or `"false"`. */
function bareValue(value: string | null | undefined): string {
  return (value ?? "").replace(/[[\]"\s]/g, "").toLowerCase();
}

/**
 * The newest change of the object's on/off property in `events` (newest
 * first, as requested from Graph), or null when there is none. If it switched
 * the object off, that is the answer; a creation event ("Add user") that set
 * it disabled counts too. If it switched the object on, the disable that
 * followed is not logged yet, so the answer is "not found" rather than an
 * older disable. Failed events are skipped.
 */
export function findDisablingEvent(
  events: AuditEvent[],
  objectId: string,
  kind: AuditTargetKind,
): DisabledSinceResult | null {
  const { property, value } = disablingChange(kind);
  for (const event of events) {
    if (event.result && event.result !== "success") continue;
    const at = event.activityDateTime;
    if (!at) continue;
    const change = (event.targetResources ?? [])
      .filter((target) => target.id === objectId)
      .flatMap((target) => target.modifiedProperties ?? [])
      .find((p) => (p.displayName ?? "").toLowerCase() === property);
    if (!change) continue;
    if (bareValue(change.newValue) !== value) return { reason: REASON_NOT_FOUND };
    const by = event.initiatedBy;
    return {
      at,
      by: by?.user?.userPrincipalName || by?.user?.displayName || by?.app?.displayName || null,
      atCreation: (event.activityDisplayName ?? "").startsWith("Add "),
    };
  }
  return null;
}

/** Why a failed audit read cannot tell the time, in words an admin can act on. */
export function unknownReason(error: unknown): string {
  if (error instanceof InteractionRequiredAuthError) return REASON_NO_SESSION;
  if (isPremiumLicenseError(error)) return REASON_LICENCE;
  // A role restriction and a refused consent are both 403; past the licence
  // check, a 403 on the audit log is nearly always the missing reader role.
  if (isPermissionError(error)) return REASON_ROLE;
  if (error instanceof GraphApiError && error.status === 429) return REASON_THROTTLED;
  return REASON_FAILED;
}

/**
 * Read since when one object is disabled: its audit events newest first, up
 * to three pages, stopping at the first page that holds the disabling event.
 * The token is acquired silently only, so a hover never redirects.
 */
export async function readDisabledSince(
  graphFetch: GraphFetchFn,
  objectId: string,
  kind: AuditTargetKind,
): Promise<DisabledSinceResult> {
  const filter = encodeURIComponent(`targetResources/any(t: t/id eq '${objectId}')`);
  let url: string | null =
    `/auditLogs/directoryAudits?$filter=${filter}&$orderby=activityDateTime desc&$top=50`;
  try {
    for (let page = 0; url; page++) {
      if (page === MAX_PAGES) return { reason: REASON_TOO_MANY };
      const response = await graphFetch(url, { scopes: AUDIT_SCOPES, interactive: false });
      const data = (await response.json()) as GraphPagedResponse<AuditEvent>;
      const found = findDisablingEvent(data.value, objectId, kind);
      if (found) return found;
      url = data["@odata.nextLink"] ?? null;
    }
    return { reason: REASON_NOT_FOUND };
  } catch (error) {
    return { reason: unknownReason(error) };
  }
}

/** When a soft-deleted object leaves the recycle bin for good (ISO timestamp). */
export function purgeDate(deletedDateTime: string): string {
  return new Date(Date.parse(deletedDateTime) + RECYCLE_BIN_DAYS * 86_400_000).toISOString();
}

/**
 * Drop one object's cached disabled-since read, or the whole tenant's without
 * `objectId`. Called wherever IDemFlow changes an object's status, and when a
 * list is read again, so the next tooltip reads the audit log afresh.
 */
export function forgetDisabledSince(queryClient: QueryClient, tenantKey: string, objectId?: string): void {
  queryClient.removeQueries({
    queryKey: objectId ? [DISABLED_SINCE_KEY, tenantKey, objectId] : [DISABLED_SINCE_KEY, tenantKey],
  });
}

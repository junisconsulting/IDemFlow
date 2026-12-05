/**
 * Mapping for the Access Analyzer's ownership plane.
 *
 * Graph answers "what does this user own?" from two navigations, not one:
 *   - `/users/{id}/ownedObjects` with a per-type cast for applications,
 *     service principals and groups,
 *   - `/users/{id}/ownedDevices` for devices — the microsoft.graph.device cast
 *     on ownedObjects is rejected with 400 Request_UnsupportedQuery, and an
 *     uncast read returns applications, service principals and
 *     tokenLifetimePolicy but never devices (pinned in the integration suite).
 *
 * This module turns those raw lists into the ordered view the table renders.
 * Kept pure so the ordering and the human labels are testable without Graph.
 */

import type {
  OwnedObject,
  OwnedObjectKind,
  OwnedObjectStatus,
} from "@/types/access";

/** The union of fields this plane reads across all four object types. */
export interface RawOwnedObject {
  id: string;
  displayName?: string | null;
  appId?: string | null;
  servicePrincipalType?: string | null;
  securityEnabled?: boolean | null;
  groupTypes?: string[] | null;
  isAssignableToRole?: boolean | null;
  operatingSystem?: string | null;
  trustType?: string | null;
  accountEnabled?: boolean | null;
  /** Applications only, and beta-only on Graph. */
  isDisabled?: boolean | null;
  /** Applications and service principals: the free-text internal notes field. */
  notes?: string | null;
}

/** All four raw lists, keyed by the kind they map to. */
export type RawOwnedObjects = Record<OwnedObjectKind, RawOwnedObject[]>;

/**
 * Entra's trustType values are storage names, not admin language (UX rule 3).
 * Anything unrecognised is passed through rather than dropped.
 */
const TRUST_TYPE_LABEL: Record<string, string> = {
  AzureAd: "Entra joined",
  ServerAd: "Hybrid joined",
  Workplace: "Registered",
};

/**
 * Merge every raw list into one display list, ordered by name.
 *
 * No kind ranking: the page renders one section per kind, so grouping is the
 * layout's job and each table sorts independently from here.
 */
export function mapOwnedObjects(raw: RawOwnedObjects): OwnedObject[] {
  const rows = (
    Object.entries(raw) as [OwnedObjectKind, RawOwnedObject[]][]
  ).flatMap(([kind, list]) => list.map((r) => toOwned(r, kind)));

  return rows.sort((a, b) => a.displayName.localeCompare(b.displayName));
}

/** One raw row → one display row. */
function toOwned(raw: RawOwnedObject, kind: OwnedObjectKind): OwnedObject {
  return {
    // Directory object ids are already unique across all four lists; the prefix
    // is only there to keep the key readable in React devtools.
    key: `${kind}:${raw.id}`,
    kind,
    objectId: raw.id,
    // Never render a bare GUID as the primary label (UX rule 1) — but a
    // nameless object still has to be visible, so fall back rather than drop.
    displayName: raw.displayName?.trim() || raw.appId || raw.id,
    appId: raw.appId ?? undefined,
    detail: detailFor(raw, kind),
    notes: raw.notes?.trim() || undefined,
    status: statusFor(raw, kind),
    isAssignableToRole:
      kind === "group" ? (raw.isAssignableToRole ?? false) : undefined,
  };
}

/**
 * Lifecycle state, unified so one column renders every kind.
 *
 * An app registration and its service principal have TWO INDEPENDENT switches:
 * `Application.isDisabled` disables the registration itself, and the
 * principal's `accountEnabled` blocks sign-in to the enterprise app. Each
 * section reads the one belonging to its own object — reading the principal's
 * flag for a registration would report the wrong thing. `isDisabled` exists
 * only on beta. Groups have no lifecycle state to show.
 */
function statusFor(
  raw: RawOwnedObject,
  kind: OwnedObjectKind,
): OwnedObjectStatus | undefined {
  if (kind === "appRegistration") return raw.isDisabled ? "disabled" : "enabled";
  if (kind === "servicePrincipal" || kind === "device")
    return raw.accountEnabled == null
      ? undefined
      : raw.accountEnabled
        ? "enabled"
        : "disabled";
  return undefined;
}

/** The kind-specific qualifier shown next to the type badge. */
function detailFor(
  raw: RawOwnedObject,
  kind: OwnedObjectKind,
): string | undefined {
  if (kind === "servicePrincipal") {
    // "Application" is the overwhelming default and says nothing; anything else
    // (a managed identity, a legacy principal) is worth calling out.
    const type = raw.servicePrincipalType;
    return type && type !== "Application" ? type : undefined;
  }
  if (kind === "group") {
    return raw.groupTypes?.includes("Unified")
      ? "Microsoft 365"
      : raw.securityEnabled
        ? "Security"
        : "Distribution";
  }
  if (kind === "device") {
    const trust = raw.trustType
      ? (TRUST_TYPE_LABEL[raw.trustType] ?? raw.trustType)
      : null;
    return [raw.operatingSystem, trust].filter(Boolean).join(" · ") || undefined;
  }
  return undefined;
}

/**
 * Types for the Permission Check page — the reverse of the Access Analyzer.
 *
 * The analyzer answers "what does this identity hold"; the Permission Check
 * answers "who holds this right": every user, group and service principal that
 * holds a chosen Entra role or API permission, and the path it holds it by.
 */

import type { Tier } from "@/lib/tiers";
import type { PimReadStatus } from "@/types/access";

/** The two questions the page can ask. */
export type PermissionCheckCategory = "apiPermissions" | "entraRoles";

/**
 * Kind of the principal in the holder column. `unknown` is a principal whose
 * directory object could not be read — it keeps its row (unknown is never "none").
 */
export type HolderKind = "user" | "group" | "servicePrincipal" | "managedIdentity" | "unknown";

/** The principal a row is about. */
export interface Holder {
  id: string;
  displayName: string;
  kind: HolderKind;
  /** A user's UPN or a service principal's client id — muted under the name (UX rule 1). */
  subtitle?: string;
  /** A service principal published by Microsoft. */
  isMicrosoft: boolean;
  /** A service principal whose sign-in is disabled — it keeps every right it holds. */
  isDisabled: boolean;
}

/**
 * What kind of right a row is about.
 *
 * `appRole` is an app role of an own application held by a user or a group.
 * It is kept apart from `application` because an application permission works
 * with no signed-in user at all, while a user's app role only ever travels in
 * that user's own token.
 */
export type RightType = "application" | "appRole" | "delegated" | "role";

/** How the holder comes to the right. */
export type PathRelation = "direct" | "member" | "owner" | "adminConsent" | "userConsent";

/** The group, application or service principal a path runs through. */
export interface PathObject {
  /** Object id — for an application: its client id, the key the owners read uses. */
  id: string;
  displayName: string;
  kind: "group" | "application" | "servicePrincipal";
}

/** Where a directory role applies. */
export interface RoleScope {
  level: "tenant" | "administrativeUnit" | "other";
  id: string;
  /** Resolved name of the AU or scoped object, when it could be read. */
  name?: string;
}

/** Who a delegated grant lets the client application act for. */
export type OnBehalfOf =
  | { kind: "allUsers" }
  | { kind: "user"; id: string; displayName?: string; userPrincipalName?: string };

/** One holder × right × path. */
export interface PermissionCheckRow {
  key: string;
  holder: Holder;
  right: string;
  rightType: RightType;
  relation: PathRelation;
  via?: PathObject;
  /** The holder's own link needs a PIM activation first. */
  eligible: boolean;
  /** `via` holds the right only eligibly — a group that is eligible for the role. */
  viaEligible: boolean;
  onBehalfOf?: OnBehalfOf;
  scope?: RoleScope;
  /** Resolved when the run reads it; null = Unclassified. */
  tier: Tier | null;
}

/** The API a run is about — a resource service principal. */
export interface ResourceApi {
  id: string;
  appId: string;
  displayName: string;
}

/**
 * One permission name of an API, merged across its two kinds, as a run and a
 * watch carry it. No tier: a watch stores its rights, and a stored tier would
 * go stale (decision 78); runs resolve tiers when they read the holdings.
 */
export interface ApiPermissionRight {
  name: string;
  /** Ids of the app roles with this name (application permissions and own-app roles). */
  appRoleIds: string[];
  /** Whether a delegated permission of this name exists. */
  hasDelegated: boolean;
}

/** A permission as the picker offers it: the right plus its tier, for the badge and the presets. */
export interface ApiPermissionOption extends ApiPermissionRight {
  /** Tier of the application permission of this name, null when unclassified or absent. */
  tier: Tier | null;
}

/** One directory role definition, built-in or custom, as a run and a watch carry it (no stored tier, like `ApiPermissionRight`). */
export interface RoleRight {
  id: string;
  displayName: string;
  isBuiltIn: boolean;
  /**
   * Set only by the T0 Rights Watch, for a custom role it judged T0 in this run (ADR 0025): the
   * tier data cannot answer for a custom role. Never stored (`serializeWatchSelection` drops it).
   */
  judgedTier?: Tier;
}

/** A role as the picker offers it, with its tier like `ApiPermissionOption`. */
export interface RoleOption extends RoleRight {
  tier: Tier | null;
}

/** What the admin started a run with, and what a watch stores — the selected rights only. */
export type PermissionCheckRequest =
  | { category: "apiPermissions"; resource: ResourceApi; permissions: ApiPermissionRight[] }
  | { category: "entraRoles"; roles: RoleRight[] };

export interface PermissionCheckResult {
  rows: PermissionCheckRow[];
  /** Entra roles only — what the PIM reads could tell. */
  pimStatus: PimReadStatus | null;
  /** Objects whose members, owners or PIM for Groups eligibility could not be read. */
  unreadable: PathObject[];
}

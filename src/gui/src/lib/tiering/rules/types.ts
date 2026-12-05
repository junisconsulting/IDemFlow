/**
 * Types of the tier rules (ADR 0017): Microsoft's facts going in, the curated lists and the
 * exceptions junis maintains, and the tier data coming out.
 *
 * The data types at the bottom are what `src/data/tiering/*.json` holds and what the product
 * reads through `lib/tiering/roleTiering.ts`. Pure module: no React, no I/O.
 */

/** Microsoft Graph's application id; the only API whose permissions 1.0.0 tiers (spec decision 9). */
export const MICROSOFT_GRAPH_APP_ID = "00000003-0000-0000-c000-000000000000";

/** Tier of an Entra role or an application permission (ADR 0012). */
export type Tier = "t0" | "t1" | "t2";

/** Azure role level, relative to the scope of the assignment (ADR 0018). Never mapped onto T0–T2. */
export type AzureLevel = "0" | "1" | "2";

/**
 * What a tenant must hold before a T1 role or permission has a path to Global Administrator
 * (ADR 0012): a group that is not role-assignable with Azure rights that control access or take
 * over an identity, an unprotected account that owns an application with T0 rights, an access
 * package that grants a T0 role, an Azure DevOps pipeline with privileged Azure rights, a
 * privileged grant revoked within the last seven days. T0 Protection reads the first two live.
 */
export const TAKEOVER_PRECONDITIONS = ["azureGroup", "ownedApp", "accessPackage", "devOpsPipeline", "recentRevocation"] as const;
export type TakeoverPrecondition = (typeof TAKEOVER_PRECONDITIONS)[number];

/** The T0 categories of ADR 0012: the ways a role or permission reaches Global Administrator on its own. */
export const T0_CATEGORIES = [
  "grantsRoles",
  "takesOverAccounts",
  "impersonatesWorkloads",
  "federatesSignIn",
  "controlsSignIn",
] as const;
export type T0Category = (typeof T0_CATEGORIES)[number];

/** Why an Azure role can take over an identity (ADR 0018). */
export const IDENTITY_TAKEOVER_KINDS = ["runsCode", "assignsIdentity", "readsSecrets"] as const;
export type IdentityTakeoverKind = (typeof IDENTITY_TAKEOVER_KINDS)[number];

// ── Facts (read from Microsoft) ─────────────────────────────────────────────

/** One Entra built-in role, its inherited actions already resolved. */
export interface EntraRoleFact {
  /** Role template id, lower case. */
  id: string;
  name: string;
  description: string;
  /** One block per role permission; `ownObjectsOnly` when Microsoft limits it to the holder's own objects. */
  permissions: { actions: string[]; ownObjectsOnly: boolean }[];
}

/** One action from Microsoft's catalog of Entra resource actions. */
export interface EntraActionFact {
  name: string;
  /** HTTP verb Microsoft gives the action; null for `allTasks` and similar. */
  verb: string | null;
  /** Microsoft's own label (beta, preview): never an input to a tier, only to a warning. */
  isPrivileged: boolean;
}

/** One path a Graph permission grants, from the devx permissions file. */
export interface PermissionPathFact {
  methods: string[];
  path: string;
  /** True where Microsoft marks the permission least privileged for this path. */
  least: boolean;
}

/** One application permission (app role) of a first-party API. */
export interface ApplicationPermissionFact {
  resourceAppId: string;
  /** App role id, lower case. */
  id: string;
  name: string;
  description: string;
  paths: PermissionPathFact[];
  /** Where `paths` came from: the Application scheme, the delegated one as a fallback, or nowhere. */
  pathsFrom: "application" | "delegated" | null;
}

/** One Azure built-in role definition. */
export interface AzureRoleFact {
  /** Role definition id (GUID), lower case. */
  id: string;
  name: string;
  description: string;
  permissions: {
    actions: string[];
    notActions: string[];
    dataActions: string[];
    notDataActions: string[];
    condition: string | null;
  }[];
}

// ── Curated lists (junis, a reason per entry) ───────────────────────────────

export interface EntraActionLists {
  t0: { category: T0Category; action: string; reason: string }[];
  preconditions: { precondition: TakeoverPrecondition; action: string; reason: string }[];
  sensitive: { action: string; reason: string }[];
  /** Writes to a narrow feature that stay T2. */
  narrow: { action: string; reason: string }[];
  /** Actions that count as neither a write nor a read (support tickets, service health …). */
  ignored: { action: string; reason: string }[];
}

/** A Graph list entry names either a path (with a method or `*`) or a whole permission. */
export type GraphMatcher = { method: string; path: string } | { permission: string };

export interface GraphPathLists {
  t0: (GraphMatcher & { category: T0Category; reason: string })[];
  preconditions: (GraphMatcher & { precondition: TakeoverPrecondition; reason: string })[];
  sensitive: (GraphMatcher & { reason: string })[];
  narrow: (GraphMatcher & { reason: string })[];
  /** POST operations that only read (`checkMemberGroups`, `getByIds` …). */
  readOnlyPost: { path: string; reason: string }[];
}

export interface AzureOperationLists {
  /** Operations that count for no level (`Microsoft.Support/*` …). */
  ignored: { operation: string; reason: string }[];
  /** Explicit operations through which a role takes over an identity. */
  takesOverIdentity: { operation: string; dataAction: boolean; kind: IdentityTakeoverKind; reason: string }[];
}

// ── Exceptions (junis, a reason per entry) ──────────────────────────────────

interface ExceptionBase {
  /** A label for readers; the rules ignore it. */
  name?: string;
  reason: string;
}

export interface EntraRoleException extends ExceptionBase {
  id: string;
  tier?: Tier | null;
  takeoverPreconditions?: TakeoverPrecondition[];
  sensitiveDataAccess?: boolean;
}

export interface ApplicationPermissionException extends ExceptionBase {
  resourceAppId: string;
  id: string;
  tier?: Tier | null;
  takeoverPreconditions?: TakeoverPrecondition[];
  sensitiveDataAccess?: boolean;
}

export interface AzureRoleException extends ExceptionBase {
  id: string;
  level?: AzureLevel;
  canTakeOverIdentity?: boolean;
}

// ── Tier data (what the product reads) ──────────────────────────────────────

/**
 * One fact behind an entry's tier: the rule that matched with up to five of the actions or paths
 * it matched on and their total count, or an exception with its reason.
 */
export interface ExplanationFact {
  rule: string;
  matched?: string[];
  matchedCount?: number;
  reason?: string;
}

interface TierEntryBase {
  id: string;
  name: string;
  /** Microsoft's own description, quoted unchanged. */
  description: string;
  /** Microsoft Learn page of the role or permission. */
  documentationUri: string;
  explanation: ExplanationFact[];
}

/** One Entra built-in role. `tier: null` = Unclassified, with the reason in `explanation`. */
export interface EntraRoleEntry extends TierEntryBase {
  tier: Tier | null;
  sensitiveDataAccess?: boolean;
  /** T1 only: what a tenant must hold before the role reaches Global Administrator. */
  takeoverPreconditions?: TakeoverPrecondition[];
}

/** One application permission of a first-party API. `tier: null` = Unclassified. */
export interface ApplicationPermissionEntry extends TierEntryBase {
  resourceAppId: string;
  tier: Tier | null;
  sensitiveDataAccess?: boolean;
  takeoverPreconditions?: TakeoverPrecondition[];
}

/** One Azure built-in role. */
export interface AzureRoleEntry extends TierEntryBase {
  level: AzureLevel;
  /** Runs code, assigns a managed identity or reads Key Vault secrets, keys or certificates (ADR 0018). */
  canTakeOverIdentity: boolean;
}

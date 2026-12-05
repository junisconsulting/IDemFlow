/**
 * The one tier IDemFlow judges in the tenant (ADR 0025, spec custom-role-consent-tier):
 * a custom role is T0 when it can grant tenant-wide consent, under an app
 * consent policy, to a Microsoft Graph application permission the tier data
 * rates T0. Every other custom role stays Unclassified; a role whose policy
 * could not be read is Unknown. Pure, Node-safe: the backend's T0 Rights
 * Watch runs it too. The reads are in `customRoleReads.ts`.
 */
import { APPLICATION_PERMISSIONS, MICROSOFT_GRAPH_APP_ID, entraRoleEntry } from "@/lib/tiering/roleTiering";
import type { Tier } from "@/lib/tiering/rules/types";
import type { Read } from "@/lib/tiering/t0Protection";

/** One condition set of an app consent policy, as Graph returns it. */
export interface ConsentConditionSet {
  permissionType?: string;
  resourceApplication?: string;
  permissions?: string[];
  clientApplicationIds?: string[];
  clientApplicationTenantIds?: string[];
  clientApplicationPublisherIds?: string[];
  clientApplicationsFromVerifiedPublisherOnly?: boolean;
  certifiedClientApplicationsOnly?: boolean;
  permissionClassification?: string;
}

/** An app consent policy as `GET /policies/permissionGrantPolicies/{id}` returns it (includes and excludes come with it). */
export interface ConsentPolicy {
  id: string;
  displayName?: string;
  includes?: ConsentConditionSet[];
  excludes?: ConsentConditionSet[];
}

/** What reading one policy gave: the policy, gone (404), or unreadable (any other failure). */
export type PolicyRead = { policy: ConsentPolicy } | { gone: true } | { unreadable: string };

/** A custom role definition with what the judgement needs. */
export interface CustomRoleDefinition {
  id: string;
  displayName: string;
  rolePermissions?: Array<{ allowedResourceActions?: string[] }>;
}

/** The verdict on one custom role: T0, Unclassified (null) or Unknown (undefined), always with its reason. */
export interface CustomRoleVerdict {
  roleId: string;
  displayName: string;
  tier: Tier | null | undefined;
  reason: string;
  /** T0 only: the name of the consent policy that makes it T0. */
  policy?: string;
}

/** Microsoft Graph application permissions the tier data rates T0, by app role id (lower case). */
const T0_GRAPH_APP_PERMISSIONS = new Map(
  APPLICATION_PERMISSIONS.filter((p) => p.resourceAppId === MICROSOFT_GRAPH_APP_ID && p.tier === "t0").map((p) => [p.id.toLowerCase(), p.name]),
);

/** Tenant-wide consent action: the policy id follows the prefix. Any case, as Microsoft's role ids are. */
const CONSENT_FOR_ALL = "microsoft.directory/serviceprincipals/managepermissiongrantsforall.";

/** The consent policy ids a role's actions name for tenant-wide consent. */
export function consentPolicyIds(role: CustomRoleDefinition): string[] {
  const ids = (role.rolePermissions ?? [])
    .flatMap((p) => p.allowedResourceActions ?? [])
    .filter((a) => a.toLowerCase().startsWith(CONSENT_FOR_ALL))
    .map((a) => a.slice(CONSENT_FOR_ALL.length));
  return [...new Set(ids)];
}

/** Does one condition set cover a Graph application permission (app role id, or every one when "all")? */
function covers(set: ConsentConditionSet, permissionId: string | "all"): boolean {
  if (set.permissionType?.toLowerCase() !== "application") return false;
  const resource = set.resourceApplication?.toLowerCase();
  if (resource !== "any" && resource !== MICROSOFT_GRAPH_APP_ID) return false;
  const perms = (set.permissions ?? ["all"]).map((p) => p.toLowerCase());
  return perms.includes("all") || (permissionId !== "all" && perms.includes(permissionId));
}

/** Does a condition set apply to every client app? An exclude narrowed to some clients leaves the permission admitted for the rest (decision 27). */
function everyClient(set: ConsentConditionSet): boolean {
  const all = (ids?: string[]) => !ids || ids.some((i) => i.toLowerCase() === "all");
  return (
    all(set.clientApplicationIds) &&
    all(set.clientApplicationTenantIds) &&
    all(set.clientApplicationPublisherIds) &&
    set.clientApplicationsFromVerifiedPublisherOnly !== true &&
    set.certifiedClientApplicationsOnly !== true &&
    (set.permissionClassification ?? "all").toLowerCase() === "all"
  );
}

/**
 * The T0 Graph application permissions a policy admits: an include must
 * cover the permission and no exclude for every client may remove it.
 * Client conditions on includes are ignored, which errs towards T0
 * (ADR 0025). `"all"` when an include admits every Graph application
 * permission and no exclude removes any T0 one.
 */
export function admittedT0Permissions(policy: ConsentPolicy): string[] | "all" {
  const includes = policy.includes ?? [];
  const excludes = (policy.excludes ?? []).filter(everyClient);
  const admitted = [...T0_GRAPH_APP_PERMISSIONS.keys()].filter(
    (id) => includes.some((s) => covers(s, id)) && !excludes.some((s) => covers(s, id)),
  );
  if (includes.some((s) => covers(s, "all")) && admitted.length === T0_GRAPH_APP_PERMISSIONS.size) return "all";
  return admitted.map((id) => T0_GRAPH_APP_PERMISSIONS.get(id)!);
}

/** "A, B, C, D, E and 3 more" — the tier data's explanations keep five items too. */
function listed(names: string[]): string {
  const shown = names.slice(0, 5).join(", ");
  return names.length > 5 ? `${shown} and ${names.length - 5} more` : shown;
}

/**
 * Judge one custom role from what reading its consent policies gave
 * (`reads` keyed by policy id, as named in the role's actions).
 */
export function judgeCustomRole(role: CustomRoleDefinition, reads: ReadonlyMap<string, PolicyRead>): CustomRoleVerdict {
  const base = { roleId: role.id, displayName: role.displayName };
  const ids = consentPolicyIds(role);
  if (ids.length === 0) return { ...base, tier: null, reason: "No tenant-wide consent action." };

  const gone: string[] = [];
  const unreadable: string[] = [];
  let why = "it was not read";
  for (const id of ids) {
    const read = reads.get(id);
    if (!read || "unreadable" in read) {
      unreadable.push(id);
      if (read) why = read.unreadable;
      continue;
    }
    if ("gone" in read) {
      gone.push(id);
      continue;
    }
    const admitted = admittedT0Permissions(read.policy);
    if (admitted === "all" || admitted.length > 0) {
      const what = admitted === "all" ? "any Microsoft Graph application permission" : listed(admitted);
      const name = read.policy.displayName ?? read.policy.id;
      return {
        ...base,
        tier: "t0",
        policy: name,
        reason: `Can grant tenant-wide consent to ${what} through the app consent policy '${name}'. Microsoft documents no narrower effect when the role is assigned below directory scope.`,
      };
    }
  }
  // Not T0 by any readable policy: a policy that could not be read may still make it T0.
  if (unreadable.length > 0) {
    return { ...base, tier: undefined, reason: `The app consent policy ${unreadable.join(", ")} could not be read: ${why}` };
  }
  if (gone.length === ids.length) {
    return { ...base, tier: null, reason: `The consent policy ${gone.join(", ")} no longer exists.` };
  }
  return { ...base, tier: null, reason: "Its consent policy admits no T0 Microsoft Graph application permission." };
}

/**
 * The tier of the role an assignment names: the tier data's for a built-in
 * role, else this tenant's verdict on the custom role. Unknown (undefined)
 * for a custom role while the custom roles could not be read.
 */
export function roleTierLookup(customRoles: Read<CustomRoleVerdict[]>): (roleDefinitionId: string) => Tier | null | undefined {
  const byId = new Map(customRoles.ok ? customRoles.value.map((v) => [v.roleId.toLowerCase(), v.tier]) : []);
  return (id) => {
    const builtIn = entraRoleEntry(id);
    if (builtIn) return builtIn.tier;
    if (!customRoles.ok) return undefined;
    // A verdict's own Unknown (an unreadable consent policy) stays Unknown; only a role without a verdict is Unclassified.
    const key = id.toLowerCase();
    return byId.has(key) ? byId.get(key) : null;
  };
}

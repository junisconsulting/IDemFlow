/**
 * Tenant documentation: what the LLM may see to draw a page's picture.
 *
 * An allowlist per category (spec 20): design settings of the LIVE state
 * (spec 21) plus the posture's rationale, and nothing else. Never names,
 * object ids, app ids, tenant ids, UPNs or free text from verify (its
 * finding texts carry UPNs). A setting not named here is not sent; only
 * strings Graph uses as enums, booleans and numbers pass `pick`.
 *
 * Keys are sorted, and the arrays of live values too (spec 45), so the
 * backend's hash of an input changes when, and only when, what the picture
 * shows changed (spec 22).
 */

import { getPimConfigForTier } from "@/config/tieringConfig";

import { describePropertyValue } from "@/lib/baselines/knownPropertyValues";
import { CATEGORY_BY_ID } from "@/lib/baselines/postureCatalog";
import { evaluatePimTierCompliance, rolesForTier } from "@/lib/eam/pimCompliance";
import { buildPimRolePolicy } from "@/lib/eam/pimPolicyParser";
import type { UnifiedCategoryDriftEntry } from "@/lib/baselines/verifyAllCategories";
import type { PictureInput } from "@/lib/baselines/tenantDocumentation/model";
import type { BaselineResourceVerifyResult, BaselineVerifyResult } from "@/types/baselines";
import type { CaPolicy } from "@/types/conditionalAccess";

/** Any GUID inside a text, e.g. a built-in id the rationale quotes. */
const GUID_IN_TEXT = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;

/** The built-in authentication strengths by id; a custom one is only "custom". */
const BUILT_IN_STRENGTHS: Record<string, string> = {
  "00000000-0000-0000-0000-000000000002": "Multifactor authentication",
  "00000000-0000-0000-0000-000000000003": "Passwordless MFA",
  "00000000-0000-0000-0000-000000000004": "Phishing-resistant MFA",
};

/** Keywords Graph mixes into CA user and application lists; anything else is an id and only counted. */
const CA_KEYWORDS = new Set(["All", "None", "GuestsOrExternalUsers", "Office365", "MicrosoftAdminPortals"]);

/** Copy of a JSON value with object keys sorted at every level, so equal values print equally. */
function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (value !== null && typeof value === "object") {
    const obj = value as Record<string, unknown>;
    return Object.fromEntries(Object.keys(obj).sort().map((k) => [k, sortKeys(obj[k])]));
  }
  return value;
}

/**
 * Copy of a live or desired value with keys AND arrays sorted (arrays by each
 * element's canonical JSON), so a reordered Graph answer prints and hashes
 * the same (spec 13a, 45). Not for lists whose order means something.
 */
export function canonical(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value
      .map((v) => [JSON.stringify(canonical(v)), canonical(v)] as const)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([, v]) => v);
  }
  if (value !== null && typeof value === "object") {
    const obj = value as Record<string, unknown>;
    return Object.fromEntries(Object.keys(obj).sort().map((k) => [k, canonical(obj[k])]));
  }
  return value;
}

/** Value at a dotted path of a Graph body; undefined when a step is missing. */
export function valueAt(body: unknown, path: string): unknown {
  return path.split(".").reduce<unknown>(
    (v, key) => (v !== null && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>)[key] : undefined),
    body,
  );
}

/** The listed paths of a Graph body whose value is a boolean, number, enum-like string or array of those. */
function pick(body: unknown, paths: string[]): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const path of paths) {
    const value = valueAt(body, path);
    if (isPlain(value)) out[path] = value;
  }
  return out;
}

/** A value safe to send: no object, and no string that could be an id or free text. */
function isPlain(value: unknown): boolean {
  if (Array.isArray(value)) return value.every(isPlain);
  if (typeof value === "boolean" || typeof value === "number") return true;
  // No "-", so no GUID; no space, so no name or sentence.
  return typeof value === "string" && /^[A-Za-z0-9_,]{1,60}$/.test(value);
}

/** The posture's rationale lines, ids removed. */
function rationaleLines(result: BaselineVerifyResult): string[] {
  return result.posture.rationale
    .split("\n")
    .map((line) => line.replace(/^\s*•\s*/, "").replace(GUID_IN_TEXT, "(id)").trim())
    .filter(Boolean);
}

/** The live body of a resource that was read, else undefined. */
function liveOf(r: BaselineResourceVerifyResult): unknown {
  return r.status === "error" || r.status === "missing" ? undefined : r.actual;
}

/** Tenant authorization: who may create and invite, and how far guests see. */
function tenantAuthz(result: BaselineVerifyResult): unknown {
  const live = liveOf(result.resources[0]);
  if (live === undefined) return null;
  const guestRole = describePropertyValue("guestUserRoleId", valueAt(live, "guestUserRoleId"));
  return {
    ...pick(live, [
      "blockMsolPowerShell",
      "allowInvitesFrom",
      "allowEmailVerifiedUsersToJoinOrganization",
      "allowedToUseSSPR",
      "allowUserConsentForRiskyApps",
      "allowedToSignUpEmailBasedSubscriptions",
      "defaultUserRolePermissions.allowedToCreateApps",
      "defaultUserRolePermissions.allowedToCreateTenants",
      "defaultUserRolePermissions.allowedToCreateSecurityGroups",
    ]),
    guestAccess: guestRole?.label ?? "unknown",
  };
}

/** Authentication methods: which are on, and how FIDO2, Authenticator, TAP and SMS are set. */
function authMethods(result: BaselineVerifyResult): unknown {
  const methods: Record<string, unknown> = {};
  for (const r of result.resources) {
    const live = liveOf(r);
    if (live === undefined) continue;
    const settings = pick(live, [
      "state",
      "isAttestationEnforced",
      "isSelfServiceRegistrationAllowed",
      "keyRestrictions.isEnforced",
      "keyRestrictions.enforcementType",
      "isSoftwareOathEnabled",
      "isUsableOnce",
      "minimumLifetimeInMinutes",
      "maximumLifetimeInMinutes",
      "defaultLifetimeInMinutes",
      "reportSuspiciousActivitySettings.state",
      "LockoutThreshold",
      "LockoutDurationInSeconds",
    ]);
    const features = valueAt(live, "featureSettings");
    if (features && typeof features === "object") {
      for (const key of Object.keys(features)) Object.assign(settings, pick(live, [`featureSettings.${key}.state`]));
    }
    const targets = valueAt(live, "includeTargets");
    if (Array.isArray(targets) && targets.some((t) => t && typeof t === "object" && "isUsableForSignIn" in t)) {
      settings.usableForSignIn = targets.some((t) => (t as { isUsableForSignIn?: unknown }).isUsableForSignIn === true);
    }
    methods[r.resource.displayName] = settings;
  }
  return methods;
}

/** Authentication strength: the allowed method combinations. */
function authStrength(result: BaselineVerifyResult): unknown {
  const live = liveOf(result.resources[0]);
  return live === undefined ? null : pick(live, ["allowedCombinations"]);
}

/** How a CA list is targeted: its keywords, and only a count of the ids beside them. */
function targeting(list: string[] | undefined): Record<string, unknown> {
  const items = list ?? [];
  return { keywords: items.filter((i) => CA_KEYWORDS.has(i)).sort(), count: items.filter((i) => !CA_KEYWORDS.has(i)).length };
}

/**
 * One CA policy reduced to its design: state, coarse targeting, conditions,
 * controls. The CA page's "Conditions and session" column reads it too, so
 * the table and the picture name the same fields.
 */
export function caPolicyDesign(policy: CaPolicy): Record<string, unknown> {
  const raw = policy as unknown as Record<string, unknown>;
  const users = policy.conditions?.users;
  const strength = policy.grantControls?.authenticationStrength;
  const session = (raw.sessionControls ?? {}) as Record<string, unknown>;
  return {
    state: policy.state,
    users: {
      include: targeting(users?.includeUsers),
      exclude: targeting(users?.excludeUsers),
      includeGroups: users?.includeGroups?.length ?? 0,
      excludeGroups: users?.excludeGroups?.length ?? 0,
      includeRoles: users?.includeRoles?.length ?? 0,
      excludeRoles: users?.excludeRoles?.length ?? 0,
      ...pick(raw, ["conditions.users.includeGuestsOrExternalUsers.guestOrExternalUserTypes"]),
    },
    applications: {
      include: targeting(policy.conditions?.applications?.includeApplications),
      exclude: targeting(policy.conditions?.applications?.excludeApplications),
      authenticationContexts: policy.conditions?.applications?.includeAuthenticationContextClassReferences?.length ?? 0,
    },
    conditions: pick(raw, [
      "conditions.clientAppTypes",
      "conditions.userRiskLevels",
      "conditions.signInRiskLevels",
      "conditions.platforms.includePlatforms",
      "conditions.platforms.excludePlatforms",
    ]),
    locations: (policy.conditions?.locations?.includeLocations?.length ?? 0) > 0,
    grant: {
      ...pick(raw, ["grantControls.operator", "grantControls.builtInControls"]),
      ...(strength ? { authenticationStrength: BUILT_IN_STRENGTHS[strength.id] ?? "custom" } : {}),
    },
    session: {
      ...pick(raw, [
        "sessionControls.signInFrequency.type",
        "sessionControls.signInFrequency.value",
        "sessionControls.signInFrequency.frequencyInterval",
        "sessionControls.persistentBrowser.mode",
      ]),
      controls: Object.keys(session).filter((k) => session[k] !== null && session[k] !== undefined).sort(),
    },
  };
}

/** Conditional Access: every policy's design, sorted by its own content (names are never sent). */
function conditionalAccess(result: BaselineVerifyResult): unknown {
  const policies = result.resources.find((r) => Array.isArray(r.actual))?.actual as CaPolicy[] | undefined;
  // buildPictureInputs sorts the list canonically.
  return policies ? policies.map(caPolicyDesign) : null;
}

/** One PIM check of a tier as the page shows it: target, live value, drift. */
export interface PimCheckRow {
  parameter: string;
  expected: string;
  live: string;
  drifted: boolean;
}

/**
 * Every check of one PIM tier with its live value. Verify keeps only the
 * failed checks, so the checks are evaluated again from the raw policies for
 * their live values; drift is taken from verify. Undefined for a resource
 * that is no PIM tier check.
 */
export function pimCheckRows(r: BaselineResourceVerifyResult): PimCheckRow[] | undefined {
  const check = r.resource.aggregateCheck;
  const target = check?.type === "pim-tier" ? getPimConfigForTier(check.tier) : undefined;
  if (check?.type !== "pim-tier" || !target) return undefined;
  const policies = ((r.actual as Record<string, unknown>[] | undefined) ?? []).map(buildPimRolePolicy);
  const { checks } = evaluatePimTierCompliance(check.tier, rolesForTier(check.tier), policies, target, null);
  const drifts = new Map(r.driftedProperties.map((d) => [d.propertyName, d]));
  return checks.map((c) => {
    const drift = drifts.get(`${check.tier}.${c.id}`);
    // Without the CA read, the re-evaluation cannot judge contexts; verify did.
    const live = drift ? String(drift.currentValue) : c.id === "mfa-on-activation" ? "Required" : c.actual;
    return { parameter: c.parameter, expected: c.expected, live, drifted: drift !== undefined };
  });
}

/** PIM: per tier, each check's live value (spec 21: live state, no pass or fail). */
function pim(result: BaselineVerifyResult): unknown {
  const tiers: Record<string, unknown> = {};
  for (const r of result.resources) {
    const check = r.resource.aggregateCheck;
    if (check?.type !== "pim-tier") continue;
    if (r.status === "error" || r.status === "missing") {
      tiers[check.tier] = r.status === "missing" ? "PIM not configured" : "not read";
      continue;
    }
    tiers[check.tier] = Object.fromEntries((pimCheckRows(r) ?? []).map((row) => [row.parameter, row.live]));
  }
  return tiers;
}

/** External collaboration: access per direction, whether targets are specific, trust and consent settings, guests as group owners. */
function externalCollab(result: BaselineVerifyResult): unknown {
  const live = liveOf(result.resources[0]);
  if (live === undefined) return null;
  const out: Record<string, unknown> = pick(live, [
    "inboundTrust.isMfaAccepted",
    "inboundTrust.isCompliantDeviceAccepted",
    "inboundTrust.isHybridAzureADJoinedDeviceAccepted",
    "automaticUserConsentSettings.inboundAllowed",
    "automaticUserConsentSettings.outboundAllowed",
    "tenantRestrictions.usersAndGroups.accessType",
    "tenantRestrictions.applications.accessType",
  ]);
  for (const direction of ["b2bCollaborationInbound", "b2bCollaborationOutbound", "b2bDirectConnectInbound", "b2bDirectConnectOutbound"]) {
    for (const scope of ["usersAndGroups", "applications"]) {
      const path = `${direction}.${scope}`;
      Object.assign(out, pick(live, [`${path}.accessType`]));
      const targets = valueAt(live, `${path}.targets`);
      if (Array.isArray(targets)) {
        out[`${path}.specificTargets`] = targets.some((t) => !["AllUsers", "AllApplications"].includes(String((t as { target?: unknown }).target)));
      }
    }
  }
  const groups = result.resources.find((r) => r.resource.comparison === "group-settings");
  return { ...out, ...(groups && pick(liveOf(groups), ["AllowGuestsToBeGroupOwner"])) };
}

/** The live design builder per category id. */
const LIVE_DESIGN: Record<string, (result: BaselineVerifyResult) => unknown> = {
  "tenant-authz": tenantAuthz,
  "auth-methods": authMethods,
  "auth-strength": authStrength,
  "conditional-access": conditionalAccess,
  "pim-tier-compliance": pim,
  "external-collab": externalCollab,
};

/**
 * One input per page: the home page's overview (categories and postures,
 * no status: a picture does not mark drift) first, then each category read.
 */
export function buildPictureInputs(entries: UnifiedCategoryDriftEntry[]): PictureInput[] {
  const home: PictureInput = {
    pageId: "home",
    title: "Tenant Documentation",
    input: sortKeys({
      categories: entries.map((e) => ({
        category: CATEGORY_BY_ID[e.categoryId]?.displayName ?? e.categoryId,
        posture: e.result?.posture.displayName ?? e.postureId,
        tier: CATEGORY_BY_ID[e.categoryId]?.tier ?? null,
      })),
    }),
  };
  const pages = entries.flatMap((e): PictureInput[] => {
    if (!e.result) return [];
    const title = CATEGORY_BY_ID[e.categoryId]?.displayName ?? e.categoryId;
    return [
      {
        pageId: e.categoryId,
        title,
        input: sortKeys({
          category: title,
          posture: e.result.posture.displayName,
          rationale: rationaleLines(e.result),
          live: canonical(LIVE_DESIGN[e.categoryId]?.(e.result) ?? null),
        }),
      },
    ];
  });
  return [home, ...pages];
}

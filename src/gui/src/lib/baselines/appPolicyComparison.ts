/**
 * Comparison rules of the Application Policies category (ADR 0023,
 * spec application-policies): how a posture's `desired` is compared with
 * the tenant default app management policy and with the user consent
 * setting, where the generic diff (whole values, arrays by position) would
 * report the wrong thing.
 *
 * - Restrictions are matched per `restrictionType` or per named
 *   sub-object, never as whole arrays.
 * - A stricter tenant value is compliant: a blocked addition satisfies a
 *   lifetime cap or the custom-password block of the same kind, and a
 *   shorter lifetime a longer one.
 * - A restriction counts only when `enabled` and in force for every app:
 *   no enforcement date, or the one the admin center writes for "All
 *   applications" (0001-01-01). The date limits a restriction to apps
 *   created after it, so a later one leaves existing apps unprotected.
 * - User consent is an allowlist: every live `ManagePermissionGrantsForSelf.*`
 *   policy must be on it; other entries of the array are not consent.
 *
 * Each drift carries only its own restriction's compared fields as its live
 * value, so a change to something not watched never changes the drift
 * report's fingerprint. Pure and Node-safe: the backend bundle runs it.
 */
import { compareGroupSettings } from "@/lib/baselines/groupSettings";
import type { BaselineComparison, DriftedProperty } from "@/types/baselines";

type Json = Record<string, unknown>;

/** True for a plain JSON object (not an array, not null). */
function isPlain(value: unknown): value is Json {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Route a resource's `comparison` rule to its comparator. */
export function compareByRule(
  rule: BaselineComparison,
  desired: Json,
  live: Json,
): DriftedProperty[] {
  if (rule === "group-settings") return compareGroupSettings(desired, live);
  return rule === "app-management-policy"
    ? compareAppManagementPolicy(desired, live)
    : compareUserConsent(desired, live);
}

// ── Tenant default app management policy ──────────────────────

/** The two restriction sets of the default policy, in the order they are reported. */
const SIDES = ["applicationRestrictions", "servicePrincipalRestrictions"] as const;

/** Arrays of restrictions keyed by `restrictionType`; every other object key is a group of named restrictions. */
const COLLECTIONS = ["passwordCredentials", "keyCredentials"] as const;

/**
 * Restrictions that make another one unnecessary: a blocked password
 * addition blocks custom passwords and long-lived passwords alike.
 */
const STAND_INS: Record<string, string[]> = {
  customPasswordAddition: ["passwordAddition"],
  passwordLifetime: ["passwordAddition"],
  symmetricKeyLifetime: ["symmetricKeyAddition"],
};

/** Enforcement-date fields; apps and service principals name theirs differently. */
const DATE_FIELDS = [
  "restrictForAppsCreatedAfterDateTime",
  "restrictForServicePrincipalsCreatedAfterDateTime",
];

/** What the admin center writes, and Microsoft sets, for "applies to all". */
const ALL_OBJECTS_DATE = Date.parse("0001-01-01T00:00:00Z");

/** Fields a drift's live value keeps; everything else of an entry is not compared. */
const COMPARED_FIELDS = [
  "restrictionType",
  "state",
  "maxLifetime",
  ...DATE_FIELDS,
  "excludePasswordCredentials",
  "excludeKeyCredentials",
];

/** The live entry reduced to what is compared, or undefined when there is none. */
function project(entry: unknown): Json | undefined {
  if (!isPlain(entry)) return undefined;
  const out: Json = {};
  for (const key of COMPARED_FIELDS) if (key in entry) out[key] = entry[key];
  return out;
}

/**
 * ISO 8601 duration in seconds, for day, hour, minute and second parts.
 * Years, months and weeks have no fixed length, so they are not evaluated.
 */
export function durationSeconds(value: unknown): number | null {
  if (typeof value !== "string") return null;
  const m = /^P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+(?:\.\d+)?)S)?)?$/.exec(value);
  if (!m || value === "P" || value.endsWith("T")) return null;
  const [, d = "0", h = "0", min = "0", s = "0"] = m;
  return Number(d) * 86400 + Number(h) * 3600 + Number(min) * 60 + Number(s);
}

/** The enforcement date of an entry when it leaves older objects out, else null. */
function limitingDate(entry: Json): string | null {
  for (const field of DATE_FIELDS) {
    const value = entry[field];
    if (value === undefined || value === null) continue;
    const time = typeof value === "string" ? Date.parse(value) : NaN;
    if (!(time <= ALL_OBJECTS_DATE)) return String(value);
  }
  return null;
}

/** Why a live entry fails a desired restriction, or null when it is compliant. */
type Verdict = { ok: true } | { ok: false; note?: string };

/** Judge one live entry against one desired restriction. */
function judge(desired: Json, live: unknown, objects: string): Verdict {
  // An override that lowers a restriction to another state stops watching it.
  if (desired.state !== undefined && desired.state !== "enabled") return { ok: true };
  if (!isPlain(live) || live.state !== "enabled") return { ok: false };
  const date = limitingDate(live);
  if (date) return { ok: false, note: `Applies only to ${objects} created after ${date}.` };
  if (desired.maxLifetime !== undefined) {
    const want = durationSeconds(desired.maxLifetime);
    const have = durationSeconds(live.maxLifetime);
    if (want === null || have === null) return { ok: false, note: "Value cannot be evaluated." };
    if (have > want) return { ok: false };
  }
  // Remaining desired fields (e.g. excludePasswordCredentials: false) must match exactly.
  for (const [key, value] of Object.entries(desired)) {
    if (key === "state" || key === "maxLifetime" || key === "restrictionType") continue;
    if (live[key] !== value) return { ok: false };
  }
  return { ok: true };
}

/** Find the entry of one restriction type in a live collection. */
function entryOf(collection: unknown, type: unknown): Json | undefined {
  if (!Array.isArray(collection)) return undefined;
  return collection.find((e): e is Json => isPlain(e) && e.restrictionType === type);
}

/**
 * Compare the tenant default app management policy. A switched-off policy
 * is one drift of its own; its restrictions are still compared, so their
 * findings neither vanish from the drift report nor read as matching.
 */
export function compareAppManagementPolicy(desired: Json, live: unknown): DriftedProperty[] {
  const body = isPlain(live) ? live : {};
  const drifts: DriftedProperty[] = [];
  if (desired.isEnabled === true && body.isEnabled === false) {
    drifts.push({ propertyName: "isEnabled", desiredValue: true, currentValue: false });
  }
  for (const side of SIDES) {
    const want = desired[side];
    if (!isPlain(want)) continue;
    const have = isPlain(body[side]) ? body[side] : {};
    const objects = side === "applicationRestrictions" ? "apps" : "service principals";

    for (const [key, group] of Object.entries(want)) {
      if ((COLLECTIONS as readonly string[]).includes(key)) {
        if (!Array.isArray(group)) continue;
        for (const restriction of group) {
          if (!isPlain(restriction)) continue;
          const type = restriction.restrictionType;
          const liveEntry = entryOf(have[key], type);
          let verdict = judge(restriction, liveEntry, objects);
          if (!verdict.ok) {
            for (const standIn of STAND_INS[String(type)] ?? []) {
              if (judge({ state: "enabled" }, entryOf(have[key], standIn), objects).ok) verdict = { ok: true };
            }
          }
          if (!verdict.ok) {
            drifts.push({
              propertyName: `${side}.${key}[${String(type)}]`,
              desiredValue: restriction,
              currentValue: project(liveEntry),
              ...(verdict.note ? { note: verdict.note } : {}),
            });
          }
        }
        continue;
      }
      // A group of named restrictions: audiences, identifierUris, credentials.
      if (!isPlain(group)) continue;
      const liveGroup = isPlain(have[key]) ? have[key] : {};
      for (const [name, restriction] of Object.entries(group)) {
        if (!isPlain(restriction)) continue; // null or absent: not watched
        const liveEntry = liveGroup[name];
        const verdict = judge(restriction, liveEntry, objects);
        if (!verdict.ok) {
          drifts.push({
            propertyName: `${side}.${key}.${name}`,
            desiredValue: restriction,
            currentValue: project(liveEntry),
            ...(verdict.note ? { note: verdict.note } : {}),
          });
        }
      }
    }
  }
  return drifts;
}

// ── User consent ───────────────────────────────────────────────

/** Prefix of the entries that govern a user's consent for themselves; Graph capitalises it on GET. */
const FOR_SELF = "managepermissiongrantsforself.";

/** A consent entry reduced to its lower-case policy id; Graph's full form and a bare id give the same. */
const policyId = (entry: string): string => entry.toLowerCase().replace(/^managepermissiongrantsforself\./, "");

/**
 * Compare user consent: every live ForSelf policy must be on the desired
 * allowlist (Graph's full form or bare ids; none at all is compliant, as
 * stricter). OwnedResource entries share the array but are not user consent.
 */
export function compareUserConsent(desired: Json, live: unknown): DriftedProperty[] {
  const want = isPlain(desired.defaultUserRolePermissions)
    ? desired.defaultUserRolePermissions.permissionGrantPoliciesAssigned
    : undefined;
  if (!Array.isArray(want)) return [];
  const allowed = new Set(want.filter((e): e is string => typeof e === "string").map(policyId));
  const body = isPlain(live) ? live : {};
  const perms = isPlain(body.defaultUserRolePermissions) ? body.defaultUserRolePermissions : {};
  const liveList: unknown[] = Array.isArray(perms.permissionGrantPoliciesAssigned) ? perms.permissionGrantPoliciesAssigned : [];

  return liveList
    .filter((e): e is string => typeof e === "string" && e.toLowerCase().startsWith(FOR_SELF) && !allowed.has(policyId(e)))
    .map((e) => ({
      propertyName: `defaultUserRolePermissions.permissionGrantPoliciesAssigned[${policyId(e)}]`,
      desiredValue: want,
      currentValue: e,
    }));
}

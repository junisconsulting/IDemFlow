/**
 * Naming convention parser and validator for Entra ID security groups.
 * Implements docs/naming-convention/groups.md (v2.0).
 *
 * Schema: grp-{family}-{scope…}[-{rolename}][-{suffix}]
 *
 * The convention is data, not hardcoded sets — the same "recommendation in
 * code, override in storage" split `lib/eam/caNaming.ts` uses for the CA
 * schema. Every exported function therefore takes the convention as a
 * defaulted parameter rather than reading a module constant.
 *
 * Two things stay product-fixed and are deliberately not configurable:
 * the `grp-` prefix, because it carries the Graph `$filter` T0 Protection
 * finds T0 groups by name with, and the tier values, because they are the
 * T0–T2 scale rather than a naming choice.
 *
 * The prefix and separator are constants here rather than convention fields —
 * each has exactly one legal value, and making them configurable only opened
 * a way to render every group name unparseable.
 *
 * What this module does NOT check: reserved scope tokens (`mg`, `st`, `ts`,
 * `all`, `tenantroot`). A subscription named `mg` produces a name that is
 * genuinely ambiguous rather than detectably wrong — `grp-az-mg-owner` reads
 * equally as "management group, no name" and "subscription mg". That is why
 * the tokens are reserved at subscription vending instead, and a parser check
 * would only give false confidence. See groups.md section 7.2.
 */

import type {
  GroupNameViolation,
  GroupNamingConvention,
  GroupRole,
  ParsedGroupName,
} from "@/types/group";

/**
 * The shipped convention (groups.md v2.0).
 *
 * Area A is absent on purpose: directory and tenant-admin roles get no groups
 * at all, so there is no `entra`/`exo` family to name them with.
 */
/**
 * Prefix and separator are constants, not convention fields: each has exactly
 * one legal value. Every family token is composed with the separator
 * (`ca-exclude`, `int-st`, `fabric-ts`) and the longest-token match splits on
 * it, and the prefix is the literal T0 Protection's naming check queries
 * Graph with. Exported so callers build that filter from here instead of a
 * literal of their own.
 */
export const GROUP_NAME_PREFIX = "grp";
export const GROUP_NAME_SEPARATOR = "-";

/** `grp-` — what every managed group name starts with. */
export const GROUP_NAME_PREFIX_FULL = `${GROUP_NAME_PREFIX}${GROUP_NAME_SEPARATOR}`;

export const DEFAULT_GROUP_NAMING_CONVENTION: GroupNamingConvention = {
  families: [
    // Area B — workload access. These carry a role.
    { token: "az", label: "Azure RBAC", hasRole: true, minScopeSegments: 1 },
    { token: "fabric", label: "Fabric workspace", hasRole: true, minScopeSegments: 1 },
    { token: "spo", label: "SharePoint site", hasRole: true, minScopeSegments: 1 },
    // `int-st` rather than `int`: the scope tag level token is part of the
    // schema (grp-int-st-<scopeTag>-<role>), so folding it into the family
    // makes a plain `grp-int-…` the error it should be.
    { token: "int-st", label: "Intune scope tag", hasRole: true, minScopeSegments: 1 },

    // Purpose families. Matched before their shorter prefixes by length.
    { token: "fabric-ts", label: "Fabric tenant setting", hasRole: false, minScopeSegments: 1 },
    { token: "persona", label: "Policy population", hasRole: false, minScopeSegments: 1 },
    { token: "ca-exclude", label: "CA exclusion", hasRole: false, minScopeSegments: 1 },
    // A role-assignable group that holds no role: its members and owners become
    // protected users (ADR 0008), e.g. grp-protect-adminaccounts.
    { token: "protect", label: "Credential protection", hasRole: false, minScopeSegments: 1 },
    { token: "scim", label: "SCIM provisioning", hasRole: true, minScopeSegments: 1 },
    { token: "lic", label: "License assignment", hasRole: false, minScopeSegments: 1 },
    { token: "lcw", label: "Lifecycle workflow", hasRole: false, minScopeSegments: 2 },
    // Role-less until the application-assignment convention exists: the
    // convention writes `grp-app-<appName>[-<role>]`, and an optional
    // trailing role is not decidable — in `grp-app-salesforce`, `salesforce`
    // could be either. The whole remainder is read as the application name.
    { token: "app", label: "Application assignment", hasRole: false, minScopeSegments: 1 },
  ],
  suffixes: ["readonly", "external"],
  roles: [
    // Azure RBAC
    { name: "owner", family: "az", tier: "t0" },
    { name: "useraccessadmin", family: "az", tier: "t0" },
    { name: "contributor", family: "az", tier: "t1" },
    { name: "netcontributor", family: "az", tier: "t1" },
    { name: "vmcontributor", family: "az", tier: "t1" },
    // Example custom role (a "Landing Zone Engineer" Azure role); add your
    // own under Settings → Governance → Naming Conventions.
    { name: "lzengineer", family: "az", tier: "t1" },
    { name: "mgcontributor", family: "az", tier: "t1" },
    { name: "reader", family: "az", tier: "t2" },
    { name: "monreader", family: "az", tier: "t2" },
    // Fabric workspace
    { name: "admin", family: "fabric", tier: "t1" },
    { name: "member", family: "fabric", tier: "t1" },
    { name: "contributor", family: "fabric", tier: "t1" },
    { name: "viewer", family: "fabric", tier: "t2" },
    // SharePoint site — note `owner` is T1 here and T0 under `az`.
    { name: "owner", family: "spo", tier: "t1" },
    { name: "member", family: "spo", tier: "t1" },
    { name: "visitor", family: "spo", tier: "t2" },
    // Intune scope tag — both are example custom Intune roles; add your own
    // under Settings → Governance → Naming Conventions.
    { name: "devicemanager", family: "int-st", tier: "t1" },
    { name: "devicereader", family: "int-st", tier: "t2" },
  ],
};

/** A convention that lost its families or roles cannot classify anything. */
function usable(convention: GroupNamingConvention): GroupNamingConvention {
  const ok = convention?.families?.length > 0 && convention.roles?.length > 0;
  return ok ? convention : DEFAULT_GROUP_NAMING_CONVENTION;
}

/** Families longest-token-first, so `fabric-ts` wins over `fabric`. */
function familiesBySpecificity(convention: GroupNamingConvention) {
  return [...convention.families].sort(
    (a, b) =>
      b.token.split(GROUP_NAME_SEPARATOR).length -
      a.token.split(GROUP_NAME_SEPARATOR).length,
  );
}

/** The role entry for a (family, name) pair, or null when unknown. */
function findRole(
  convention: GroupNamingConvention,
  family: string,
  name: string,
): GroupRole | null {
  return (
    convention.roles.find((r) => r.family === family && r.name === name) ?? null
  );
}

/** The roles selectable for one family — drives the create dialog dropdown. */
export function rolesForFamily(
  family: string,
  convention: GroupNamingConvention = DEFAULT_GROUP_NAMING_CONVENTION,
): GroupRole[] {
  return usable(convention).roles.filter((r) => r.family === family);
}

/**
 * Parse a group displayName into its naming convention segments.
 *
 * Every problem found is reported rather than the first one, so an admin
 * fixing a name sees the whole list instead of one rename at a time.
 */
export function parseGroupName(
  displayName: string,
  rawConvention: GroupNamingConvention = DEFAULT_GROUP_NAMING_CONVENTION,
): ParsedGroupName {
  const convention = usable(rawConvention);
  const separator = GROUP_NAME_SEPARATOR;
  const violations: GroupNameViolation[] = [];
  const result: ParsedGroupName = {
    valid: false,
    family: null,
    scope: null,
    roleName: null,
    suffix: null,
    tier: null,
    violations,
  };

  const finish = (): ParsedGroupName => {
    result.valid = !violations.some((v) => v.severity === "error");
    return result;
  };

  if (displayName !== displayName.toLowerCase()) {
    violations.push({
      segment: null,
      message: "Group names must be lowercase.",
      severity: "error",
    });
  }

  if (!displayName.toLowerCase().startsWith(GROUP_NAME_PREFIX_FULL)) {
    violations.push({
      segment: "prefix",
      message: `Group names must start with "${GROUP_NAME_PREFIX_FULL}".`,
      severity: "error",
    });
    return finish();
  }

  const rest = displayName.toLowerCase().slice(GROUP_NAME_PREFIX_FULL.length);
  const segments = rest.split(separator);

  // A doubled or trailing separator produced an empty segment that used to be
  // filtered away, so `grp-az-sub1--owner` and `grp-az-sub1-owner-` both
  // parsed as valid. This parser is the only enforcement point there is, so a
  // name it waves through never surfaces anywhere else.
  if (segments.some((s) => s.length === 0)) {
    violations.push({
      segment: null,
      message: `"${displayName}" has an empty segment — check for a doubled or trailing "${separator}".`,
      severity: "error",
    });
  }

  const family = familiesBySpecificity(convention).find((f) => {
    const tokenParts = f.token.split(separator);
    return segments.slice(0, tokenParts.length).join(separator) === f.token;
  });

  if (!family) {
    violations.push({
      segment: "family",
      message: `"${segments[0] ?? ""}" is not a known group family. Expected one of: ${convention.families
        .map((f) => f.token)
        .join(", ")}.`,
      severity: "error",
    });
    return finish();
  }
  result.family = family.token;

  const remaining = segments.slice(family.token.split(separator).length);
  if (remaining.length === 0) {
    violations.push({
      segment: "scope",
      message: `A "${family.token}" group needs at least ${family.minScopeSegments} more segment(s) after the family.`,
      severity: "error",
    });
    return finish();
  }

  // --- Families without a role: everything left is the scope. ---
  if (!family.hasRole) {
    result.scope = remaining.join(separator);
    if (remaining.length < family.minScopeSegments) {
      violations.push({
        segment: "scope",
        message: `A "${family.token}" group needs at least ${family.minScopeSegments} segment(s) after the family, found ${remaining.length}.`,
        severity: "error",
      });
    }
    return finish();
  }

  // --- Families with a role: role is last, suffix optional behind it. ---
  const last = remaining[remaining.length - 1];
  const secondToLast = remaining.length > 1 ? remaining[remaining.length - 2] : null;
  const isSuffix = convention.suffixes.includes(last);

  let scopeParts: string[];
  if (isSuffix && secondToLast !== null) {
    result.suffix = last;
    result.roleName = secondToLast;
    scopeParts = remaining.slice(0, -2);
  } else {
    result.roleName = last;
    scopeParts = remaining.slice(0, -1);

    // A trailing segment that is not an allowlisted suffix used
    // to be absorbed as the role name, pushing the real role into the scope
    // and still reporting valid. When the segment before it IS a known role,
    // the intent was plainly a suffix — say so instead of reinterpreting the
    // name. Without this the whole suffix allowlist only drove extraction.
    if (secondToLast !== null && findRole(convention, family.token, secondToLast)) {
      violations.push({
        segment: "suffix",
        message: `"${last}" is not an allowed suffix. Expected one of: ${convention.suffixes.join(", ")}.`,
        severity: "error",
      });
    }
  }

  result.scope = scopeParts.join(separator) || null;

  if (scopeParts.length < family.minScopeSegments) {
    violations.push({
      segment: "scope",
      message: `A "${family.token}" group needs at least ${family.minScopeSegments} scope segment(s) before the role name.`,
      severity: "error",
    });
  }

  const role = result.roleName
    ? findRole(convention, family.token, result.roleName)
    : null;
  if (role) {
    result.tier = role.tier;
  } else if (result.roleName) {
    // Custom roles are explicitly permitted by the convention, so an unknown
    // name warns rather than invalidates. It does leave the tier null, which
    // is why the create dialog asks for confirmation on this one.
    violations.push({
      segment: "role",
      message: `"${result.roleName}" is not in the role reference table for "${family.token}". It may be a custom role — the tier cannot be derived.`,
      severity: "advisory",
    });
  }

  return finish();
}

/**
 * Build a group displayName from structured segments.
 * Used by the group creation wizard to construct valid names.
 */
export function buildGroupName(parts: {
  family: string;
  scope?: string;
  roleName?: string;
  suffix?: string;
}): string {
  const segments = [GROUP_NAME_PREFIX, parts.family];
  if (parts.scope) segments.push(parts.scope);
  if (parts.roleName) segments.push(parts.roleName);
  if (parts.suffix) segments.push(parts.suffix);
  return segments.join(GROUP_NAME_SEPARATOR);
}

/** Check whether a group name follows the managed naming convention */
export function isManagedGroup(displayName: string): boolean {
  return displayName.toLowerCase().startsWith(GROUP_NAME_PREFIX_FULL);
}

/**
 * Conditional Access governance verifier.
 *
 * Used by the engine when a baseline resource declares
 * `kind: "aggregate-tier-compliance"` with
 * `aggregateCheck.type === "ca-governance"`. Sibling of
 * `pimAggregateVerifier.ts` and follows the same contract: do the
 * multi-fetch, produce synthetic DriftedProperty entries, never write.
 *
 * These resources deliberately declare no `writeScopes`, so the apply
 * pipeline skips them structurally (see useBaselineApply). That is not
 * a policy decision that could be reversed by a flag — a wrong PATCH on
 * a CA policy can lock every admin out of the tenant, so there is no
 * apply path to get wrong. Remediation happens on /tiering/ca and in the
 * Entra portal.
 *
 * ONE finding per policy, not per changed property. The Drift Overview
 * renders every diff inline with no collapse or virtualisation, and the
 * tenant-wide KPI sums `totalDriftedProperties` across all categories —
 * per-property findings from a few dozen policies would both flood the
 * DOM and drown out every other category's numbers. The property paths
 * live inside the value instead; the per-property drilldown is on
 * /tiering/ca.
 */

import { CA_READ_SCOPES, CA_GOVERNANCE_READ_SCOPES } from "@/config/authConfig";
import { GraphApiError, getErrorMessage, licenseRequiredOf } from "@/lib/errors";
import { fetchAllPages } from "@/lib/graphHelpers";
import {
  DEFAULT_CA_NAMING_SCHEMA,
  checkCaPolicyNaming,
} from "@/lib/eam/caNaming";
import {
  findBreakGlassGaps,
  type BreakGlassAccount,
} from "@/lib/eam/caBreakGlass";
import {
  diffCaSnapshot,
  normalizeCaPolicy,
  type CaSnapshotFinding,
  type SnapshotEntry,
} from "@/lib/eam/caSnapshot";
import type { GraphFetch } from "@/lib/graph/executeGraphFetch";
import type { CaNamingSchema, CaPolicySnapshot } from "@/types/caGovernance";
import type {
  BaselineResource,
  BaselineResourceVerifyResult,
  CaGovernanceCheck,
  DriftedProperty,
} from "@/types/baselines";
import type { CaPolicy } from "@/types/conditionalAccess";

/**
 * Read every CA policy in full.
 *
 * No `$select`: the checks compare whole policy bodies, and Graph
 * returns the complete object by default. Deliberately NOT sharing the
 * `["caPoliciesRaw", tenantKey]` TanStack cache used by
 * useGroupWhereUsed — that key is bound to the ACTIVE tenant, while this
 * evaluator is state-free and also runs headless in the backend drift
 * report, which has no TanStack cache at all.
 */
async function fetchCaPolicies(graphFetch: GraphFetch): Promise<CaPolicy[]> {
  return fetchAllPages<CaPolicy>(
    graphFetch,
    "/identity/conditionalAccess/policies?$top=999",
    CA_READ_SCOPES,
  );
}

/**
 * Wrap a check's findings in the engine's result shape. Every check
 * ends the same way: no findings means the tenant matches.
 */
function driftResult(
  resource: BaselineResource,
  drifts: DriftedProperty[],
): BaselineResourceVerifyResult {
  return drifts.length === 0
    ? { resource, status: "matches", driftedProperties: [] }
    : { resource, status: "drifts", driftedProperties: drifts };
}

/**
 * Render the schema as the name shape it expects
 * (`<Number>-<Audience>-…`). Shown as the desired value so the diff
 * states the target format instead of repeating the broken name.
 */
function describeSchema(schema: CaNamingSchema): string {
  return schema.segments.map((s) => `<${s.name}>`).join(schema.separator);
}

/**
 * Check every policy name against the tenant's schema.
 *
 * The schema arrives through `desired` like any other baseline
 * configuration; the shipped recommendation applies until a tenant
 * overrides it.
 */
function verifyNaming(
  resource: BaselineResource,
  policies: CaPolicy[],
): BaselineResourceVerifyResult {
  const schema =
    (resource.desired?.namingSchema as CaNamingSchema | undefined) ??
    DEFAULT_CA_NAMING_SCHEMA;

  const drifts: DriftedProperty[] = [];
  for (const policy of policies) {
    const parsed = checkCaPolicyNaming(policy, schema);
    if (parsed.valid) continue;
    drifts.push({
      propertyName: policy.displayName,
      currentValue: parsed.violations.map((v) => v.message).join("\n"),
      desiredValue: describeSchema(schema),
    });
  }

  return driftResult(resource, drifts);
}

/**
 * Resolve one declared break-glass account: its display name (findings
 * must never make an admin look up a GUID) and its transitive group
 * memberships (exclusion through a group counts).
 *
 * Returns null when the id does not resolve to a user. That is not an
 * error to swallow: a break-glass account deleted while still declared
 * is exactly what this check exists to catch. The other way to get here
 * is declaring a GROUP id — the picker offers exclusion groups as
 * context and they look selectable — so the finding names both causes
 * rather than asserting a deletion it cannot prove.
 */
async function resolveBreakGlassAccount(
  graphFetch: GraphFetch,
  userId: string,
): Promise<BreakGlassAccount | null> {
  let displayName: string;
  try {
    const response = await graphFetch(
      `/users/${userId}?$select=id,displayName,userPrincipalName`,
      { scopes: CA_GOVERNANCE_READ_SCOPES },
    );
    const user = (await response.json()) as {
      displayName?: string;
      userPrincipalName?: string;
    };
    displayName = user.userPrincipalName ?? user.displayName ?? userId;
  } catch (err) {
    if (err instanceof GraphApiError && err.status === 404) return null;
    throw err;
  }

  const groups = await fetchAllPages<{ id: string }>(
    graphFetch,
    `/users/${userId}/transitiveMemberOf?$select=id`,
    CA_GOVERNANCE_READ_SCOPES,
  );
  return { id: userId, displayName, groupIds: groups.map((g) => g.id) };
}

/**
 * Check that every declared break-glass account is excluded from every
 * policy that could lock it out.
 */
async function verifyBreakGlass(
  graphFetch: GraphFetch,
  resource: BaselineResource,
  policies: CaPolicy[],
): Promise<BaselineResourceVerifyResult> {
  const declared = (resource.desired?.breakGlassUserIds as string[] | undefined) ?? [];
  if (declared.length === 0) {
    return {
      resource,
      status: "missing",
      driftedProperties: [],
      errorMessage:
        "No break-glass accounts are declared yet, so exclusion coverage cannot be checked. Declare them on /tiering/ca.",
    };
  }

  const drifts: DriftedProperty[] = [];
  const accounts: BreakGlassAccount[] = [];
  for (const userId of declared) {
    const account = await resolveBreakGlassAccount(graphFetch, userId);
    if (account) {
      accounts.push(account);
      continue;
    }
    drifts.push({
      propertyName: `Declared break-glass account ${userId}`,
      currentValue:
        "No user account with this id exists. It was either deleted, or a group id was declared — break-glass accounts are declared individually, not through their exclusion group.",
      desiredValue:
        "A declared break-glass account exists and is excluded from every policy.",
    });
  }

  for (const gap of findBreakGlassGaps(policies, accounts)) {
    const names = gap.missing.map((a) => a.displayName).join(", ");
    drifts.push({
      propertyName: gap.policyDisplayName,
      currentValue: `Does not exclude: ${names}\nExclusion via excludeRoles is not evaluated.`,
      desiredValue: `Excludes every break-glass account, directly or through an excluded group.`,
    });
  }

  return driftResult(resource, drifts);
}

/** Plain-language line describing one snapshot finding. */
const SNAPSHOT_DESIRED: Record<CaSnapshotFinding["kind"], string> = {
  changed: "Matches the approved snapshot.",
  renamed: "Keeps the name it had when the snapshot was approved.",
  missing: "Exists in the tenant.",
  unmanaged: "Is part of the approved snapshot.",
};

/** Compare the live policies against the uploaded snapshot. */
function verifySnapshot(
  resource: BaselineResource,
  policies: CaPolicy[],
): BaselineResourceVerifyResult {
  const snapshot = resource.desired?.snapshot as CaPolicySnapshot | undefined;
  if (!snapshot || snapshot.policies.length === 0) {
    return {
      resource,
      status: "missing",
      driftedProperties: [],
      errorMessage:
        "No approved policy snapshot has been uploaded yet, so there is nothing to compare against. Upload your policy export on /tiering/ca.",
    };
  }

  const findings = diffCaSnapshot(
    snapshot.policies as unknown as SnapshotEntry[],
    policies,
    (p) => normalizeCaPolicy(p as Record<string, unknown>),
  );
  const captured = snapshot.capturedAt.slice(0, 10);
  const drifts: DriftedProperty[] = findings.map((finding) => {
    const detail: string[] = [];
    if (finding.kind === "renamed") {
      detail.push(`Renamed from "${finding.previousDisplayName}".`);
    }
    if (finding.kind === "missing") {
      detail.push("In the snapshot but no longer in the tenant.");
    }
    if (finding.kind === "unmanaged") {
      detail.push(
        `In the tenant but not in the snapshot approved on ${captured}.`,
      );
    }
    if (finding.changedPaths.length > 0) {
      detail.push(`Differs at: ${finding.changedPaths.join(", ")}`);
    }
    return {
      propertyName: finding.displayName,
      currentValue: detail.join("\n"),
      desiredValue: SNAPSHOT_DESIRED[finding.kind],
    };
  });

  return driftResult(resource, drifts);
}

/** Run the declared check against the policies already read. */
async function checkPolicies(
  graphFetch: GraphFetch,
  resource: BaselineResource,
  check: CaGovernanceCheck,
  policies: CaPolicy[],
): Promise<BaselineResourceVerifyResult> {
  // No policies at all is a legitimate tenant state, but reporting it
  // as "matches" would paint an unprotected tenant green.
  if (policies.length === 0) {
    return {
      resource,
      status: "missing",
      driftedProperties: [],
      errorMessage:
        "This tenant has no Conditional Access policies, so there is nothing to check.",
    };
  }

  switch (check) {
    case "naming":
      return verifyNaming(resource, policies);
    case "break-glass":
      return verifyBreakGlass(graphFetch, resource, policies);
    case "snapshot":
      return verifySnapshot(resource, policies);
    default:
      return {
        resource,
        status: "missing",
        driftedProperties: [],
        errorMessage: `The "${check}" check is not available yet.`,
      };
  }
}

/**
 * Run one Conditional Access governance check.
 *
 * Returns the same result shape as the singleton and collection paths
 * so the rest of the engine treats it uniformly, with the policy list it
 * compared as `actual`.
 */
export async function verifyCaGovernance(
  graphFetch: GraphFetch,
  resource: BaselineResource,
): Promise<BaselineResourceVerifyResult> {
  if (
    resource.kind !== "aggregate-tier-compliance" ||
    resource.aggregateCheck?.type !== "ca-governance"
  ) {
    return {
      resource,
      status: "error",
      driftedProperties: [],
      errorMessage:
        "verifyCaGovernance called for a resource without aggregateCheck.type=ca-governance — fix the catalog entry.",
    };
  }

  // The instance's CA governance store is not read: with no snapshot and no
  // break-glass accounts to compare against, every check would report "not
  // configured" — a guess. Say why instead, without a Graph read.
  const unreadable = resource.desired?.unreadable;
  if (typeof unreadable === "string") {
    return { resource, status: "error", driftedProperties: [], errorMessage: unreadable };
  }

  const check = resource.aggregateCheck.check;
  try {
    const policies = await fetchCaPolicies(graphFetch);
    // `await` keeps a failed break-glass account lookup inside this try:
    // returning the bare promise would reject past the catch and take the
    // whole Conditional Access category down with it.
    const result = await checkPolicies(graphFetch, resource, check, policies);
    return { ...result, actual: policies };
  } catch (err) {
    return {
      resource,
      status: "error",
      driftedProperties: [],
      errorMessage: getErrorMessage(err),
      ...licenseRequiredOf(err),
    };
  }
}

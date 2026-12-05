/**
 * Plain-language text for the rules behind a tier (ADR 0017, spec decisions 5 and 53): Role
 * Classification shows why each role or permission has its tier with these. Pure.
 */

import type { ExplanationFact, TakeoverPrecondition } from "@/lib/tiering/rules/types";

const RULE_TEXT: Record<string, string> = {
  "t0:grantsRoles": "T0: grants roles",
  "t0:takesOverAccounts": "T0: takes over privileged accounts",
  "t0:impersonatesWorkloads": "T0: impersonates privileged workload identities",
  "t0:federatesSignIn": "T0: federates sign-in",
  "t0:controlsSignIn": "T0: locks out or bypasses sign-in for the whole tenant",
  "t1:writes": "T1: writes",
  "t1:sensitiveData": "Reads sensitive data",
  "t2:narrowFeature": "T2: writes only to a narrow feature",
  "t2:readsOnly": "T2: only reads",
  "t2:ownObjectsOnly": "T2: acts only on the holder's own objects",
  "unclassified:noActions": "Unclassified: Microsoft lists no Entra actions for this role",
  "unclassified:onlyIgnoredActions": "Unclassified: every action of this role counts as neither a write nor a read",
  "unclassified:noPaths": "Unclassified: Microsoft documents no paths for this permission",
  fromDelegatedPaths: "Judged from its delegated paths: Microsoft documents no application paths for it",
  "level0:controlsAccess": "Level 0: grants or changes rights",
  "level1:conditionedAccess": "Level 1: assigns roles only as a condition in the role allows",
  "level1:writes": "Level 1: changes resources",
  "level1:dataActions": "Level 1: reads or changes data",
  "level2:readsMetadata": "Level 2: reads metadata only",
  "identity:runsCode": "Can take over an identity: runs code on a compute resource",
  "identity:assignsIdentity": "Can take over an identity: assigns a managed identity",
  "identity:readsSecrets": "Can take over an identity: reads Key Vault secrets, keys or certificates",
  exception: "Set by junis",
};

const PRECONDITION_SHORT: Record<TakeoverPrecondition, string> = {
  azureGroup: "a group that is not role-assignable",
  ownedApp: "an application owned by an unprotected account",
  accessPackage: "an access package",
  devOpsPipeline: "an Azure DevOps pipeline",
  recentRevocation: "a recent revocation",
};

/** One fact's heading, e.g. "T0: grants roles"; an unknown rule id shows as it is. */
export function ruleText(fact: ExplanationFact): string {
  if (fact.rule.startsWith("precondition:")) {
    const p = fact.rule.slice("precondition:".length) as TakeoverPrecondition;
    return `Path to Global Administrator needs ${PRECONDITION_SHORT[p] ?? p}`;
  }
  return RULE_TEXT[fact.rule] ?? fact.rule;
}

/** The facts' matched items as one line: "a, b, c and 12 more". */
export function matchedText(fact: ExplanationFact): string | null {
  if (!fact.matched?.length) return null;
  const rest = (fact.matchedCount ?? fact.matched.length) - fact.matched.length;
  return rest > 0 ? `${fact.matched.join(", ")} and ${rest} more` : fact.matched.join(", ");
}

/** The headline rule of an entry for its table row: the first fact, an exception where it set the tier. */
export function basisText(explanation: readonly ExplanationFact[]): string {
  return explanation[0] ? ruleText(explanation[0]) : "—";
}

/**
 * The rules for Azure built-in roles (ADR 0018): three levels relative to the scope of an
 * assignment, plus whether the role can take over an identity. Pure.
 */

import { azureMatch, fact } from "./match";
import type { AzureLevel, AzureOperationLists, AzureRoleFact, ExplanationFact } from "./types";

type Block = AzureRoleFact["permissions"][number];

/** Whether a permission block grants one explicit operation (spec decision 52). */
function blockGrants(block: Block, operation: string, dataAction: boolean): boolean {
  const allow = dataAction ? block.dataActions : block.actions;
  const deny = dataAction ? block.notDataActions : block.notActions;
  return allow.some((p) => azureMatch(p, operation)) && !deny.some((p) => azureMatch(p, operation));
}

/** The operations ADR 0018 names for level 0. */
const CONTROLS_ACCESS = ["Microsoft.Authorization/roleAssignments/write", "Microsoft.Authorization/roleDefinitions/write"];

/** Whether an explicit operation writes: its last segment is write, delete or action. */
function operationWrites(operation: string): boolean {
  const verb = operation.split("/").pop()?.toLowerCase();
  return verb === "write" || verb === "delete" || verb === "action";
}

/**
 * The write operations a pattern grants in its block. An explicit operation is tested as it is;
 * a wildcard by probing a write, a delete and an action operation under it (spec decision 52).
 */
function grantedWrites(block: Block, pattern: string): boolean {
  if (!pattern.includes("*")) return operationWrites(pattern) && blockGrants(block, pattern, false);
  return ["write", "delete", "action"].some((verb) => {
    const probe = pattern.replace(/\*/g, `x/${verb}`);
    return operationWrites(probe) && blockGrants(block, probe, false);
  });
}

/** Whether a data-action pattern still grants anything after `notDataActions`. */
function grantedData(block: Block, pattern: string): boolean {
  return blockGrants(block, pattern.replace(/\*/g, "x"), true);
}

export interface AzureRuleResult {
  level: AzureLevel;
  canTakeOverIdentity: boolean;
  explanation: ExplanationFact[];
  /** Level 0 rights a role definition `condition` limits: level 1, listed in the pull request. */
  conditionedAssignments: boolean;
}

/** Classify one Azure role by its permission blocks. */
export function classifyAzureRole(role: AzureRoleFact, lists: AzureOperationLists): AzureRuleResult {
  const ignored = (pattern: string) => lists.ignored.some((e) => azureMatch(e.operation, pattern));
  const blocks = role.permissions;

  // Level 0: an unconditioned grant of a right that controls access.
  const access = CONTROLS_ACCESS.map((op) => ({
    op,
    free: blocks.some((b) => blockGrants(b, op, false) && !conditionLimits(b.condition)),
    limited: blocks.some((b) => blockGrants(b, op, false) && conditionLimits(b.condition)),
  }));
  const freeAccess = access.filter((a) => a.free).map((a) => a.op);
  const conditionedAssignments = freeAccess.length === 0 && access.some((a) => a.limited);

  const takeover = new Map<string, string[]>();
  for (const entry of lists.takesOverIdentity) {
    if (blocks.some((b) => blockGrants(b, entry.operation, entry.dataAction))) {
      takeover.set(entry.kind, [...(takeover.get(entry.kind) ?? []), entry.operation]);
    }
  }
  const takeoverFacts = [...takeover].map(([kind, ops]) => fact(`identity:${kind}`, ops));

  if (freeAccess.length > 0) {
    return { level: "0", canTakeOverIdentity: takeover.size > 0, explanation: [fact("level0:controlsAccess", freeAccess), ...takeoverFacts], conditionedAssignments };
  }

  const writes = blocks.flatMap((b) => b.actions.filter((p) => !ignored(p) && grantedWrites(b, p)));
  const data = blocks.flatMap((b) => b.dataActions.filter((p) => !ignored(p) && grantedData(b, p)));
  const explanation: ExplanationFact[] = [];
  if (conditionedAssignments) explanation.push(fact("level1:conditionedAccess", access.filter((a) => a.limited).map((a) => a.op)));
  if (writes.length > 0) explanation.push(fact("level1:writes", writes));
  if (data.length > 0) explanation.push(fact("level1:dataActions", data));
  const level1 = explanation.length > 0;
  if (!level1) explanation.push(fact("level2:readsMetadata", blocks.flatMap((b) => b.actions.filter((p) => !ignored(p)))));
  return { level: level1 ? "1" : "2", canTakeOverIdentity: takeover.size > 0, explanation: [...explanation, ...takeoverFacts], conditionedAssignments };
}

/** Whether a role definition `condition` limits the role-assignment rights (spec decision 28). */
function conditionLimits(condition: string | null): boolean {
  return condition !== null && /Microsoft\.Authorization\/role(Assignments|Definitions)/i.test(condition);
}

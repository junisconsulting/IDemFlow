/**
 * The rules for application permissions (ADR 0012, 0017): a permission's tier follows from the
 * Graph paths it grants, judged by junis's curated path lists. Pure.
 */

import type { RuleResult } from "./entraRules";
import { fact, globMatch } from "./match";
import type { ApplicationPermissionFact, ExplanationFact, GraphMatcher, GraphPathLists, PermissionPathFact } from "./types";

/** One method on one path, as the explanation names it: "POST /users/{id}/authentication/…". */
function operations(paths: readonly PermissionPathFact[]): { method: string; path: string; least: boolean }[] {
  return paths.flatMap((p) => p.methods.map((method) => ({ method: method.toUpperCase(), path: p.path, least: p.least })));
}

const label = (op: { method: string; path: string }) => `${op.method} ${op.path}`;

/**
 * Items a list matches for one permission: a path entry matches only where Microsoft marks the
 * permission least privileged (spec decision 15), a permission entry matches by name.
 */
function listMatches<E extends GraphMatcher>(
  permission: ApplicationPermissionFact,
  ops: readonly { method: string; path: string; least: boolean }[],
  entries: readonly E[],
): { entry: E; matched: string }[] {
  const out: { entry: E; matched: string }[] = [];
  for (const entry of entries) {
    if ("permission" in entry) {
      if (entry.permission === permission.name) out.push({ entry, matched: `permission ${permission.name}` });
      continue;
    }
    for (const op of ops) {
      if (!op.least) continue;
      if ((entry.method === "*" || entry.method.toUpperCase() === op.method) && globMatch(entry.path, op.path)) {
        out.push({ entry, matched: label(op) });
      }
    }
  }
  return out;
}

/** Whether one operation writes (spec decision 51). */
export function graphOperationWrites(method: string, path: string, lists: GraphPathLists): boolean {
  if (method === "GET") return false;
  if (method === "POST") return !lists.readOnlyPost.some((e) => globMatch(e.path, path));
  return true;
}

/** Classify one application permission by its paths. */
export function classifyApplicationPermission(permission: ApplicationPermissionFact, lists: GraphPathLists): RuleResult {
  const ops = operations(permission.paths);
  const source: ExplanationFact[] = permission.pathsFrom === "delegated" ? [fact("fromDelegatedPaths")] : [];

  // A T0 entry may name the permission itself, so it judges a permission without paths too.
  const t0 = listMatches(permission, ops, lists.t0);
  if (t0.length > 0) {
    const byCategory = new Map<string, string[]>();
    for (const { entry, matched } of t0) byCategory.set(entry.category, [...(byCategory.get(entry.category) ?? []), matched]);
    return { tier: "t0", explanation: [...[...byCategory].map(([c, m]) => fact(`t0:${c}`, m)), ...source] };
  }
  if (permission.paths.length === 0) return { tier: null, explanation: [fact("unclassified:noPaths")] };

  const preconditions = new Map<string, string[]>();
  for (const { entry, matched } of listMatches(permission, ops, lists.preconditions)) {
    preconditions.set(entry.precondition, [...(preconditions.get(entry.precondition) ?? []), matched]);
  }
  const sensitive = listMatches(permission, ops, lists.sensitive).map((m) => m.matched);
  // Whether it writes counts every path it grants, least privileged or not (spec decision 15).
  const writes = ops.filter((op) => graphOperationWrites(op.method, op.path, lists));
  const narrow = (op: { method: string; path: string }) =>
    lists.narrow.some((e) =>
      "permission" in e
        ? e.permission === permission.name
        : (e.method === "*" || e.method.toUpperCase() === op.method) && globMatch(e.path, op.path),
    );
  const broadWrites = writes.filter((op) => !narrow(op));

  const explanation: ExplanationFact[] = [];
  if (broadWrites.length > 0) explanation.push(fact("t1:writes", broadWrites.map(label)));
  if (sensitive.length > 0) explanation.push(fact("t1:sensitiveData", sensitive));
  for (const [precondition, matched] of preconditions) explanation.push(fact(`precondition:${precondition}`, matched));
  const t1 = broadWrites.length > 0 || sensitive.length > 0 || preconditions.size > 0;
  if (!t1) explanation.push(writes.length > 0 ? fact("t2:narrowFeature", writes.map(label)) : fact("t2:readsOnly", ops.map(label)));

  const takeoverPreconditions = [...preconditions.keys()].sort() as RuleResult["takeoverPreconditions"];
  return {
    tier: t1 ? "t1" : "t2",
    sensitiveDataAccess: sensitive.length > 0,
    ...(takeoverPreconditions && takeoverPreconditions.length > 0 ? { takeoverPreconditions } : {}),
    explanation: [...explanation, ...source],
  };
}

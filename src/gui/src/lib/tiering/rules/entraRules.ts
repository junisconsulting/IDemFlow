/**
 * The rules for Entra built-in roles (ADR 0012, 0017): a role's tier follows from the actions
 * Microsoft lists for it, judged by junis's curated action lists. Pure.
 */

import { fact, globMatch } from "./match";
import type {
  EntraActionFact,
  EntraActionLists,
  EntraRoleFact,
  ExplanationFact,
  T0Category,
  TakeoverPrecondition,
  Tier,
} from "./types";

/** What the rules decide for one role or permission, before exceptions. */
export interface RuleResult {
  tier: Tier | null;
  sensitiveDataAccess?: boolean;
  takeoverPreconditions?: TakeoverPrecondition[];
  explanation: ExplanationFact[];
  /** Matched items Microsoft labels privileged (`isPrivileged`), for the T2 warning only. */
  privileged?: string[];
}

/**
 * Whether an Entra action writes: a read is an action Microsoft gives the verb GET, or no verb
 * and a name ending in `/read` (spec decision 48).
 */
export function entraActionWrites(action: string, catalog: ReadonlyMap<string, EntraActionFact>): boolean {
  const verb = catalog.get(action.toLowerCase())?.verb;
  if (verb) return verb.toUpperCase() !== "GET";
  return !/\/read$/i.test(action);
}

/** Groups matched items by a key, e.g. T0 category or precondition. */
function groupMatches<K extends string>(
  actions: readonly string[],
  entries: readonly { action: string }[],
  key: (entry: { action: string }) => K,
): Map<K, string[]> {
  const out = new Map<K, string[]>();
  for (const action of actions) {
    for (const entry of entries) {
      if (!globMatch(entry.action, action)) continue;
      const k = key(entry);
      out.set(k, [...(out.get(k) ?? []), action]);
    }
  }
  return out;
}

/** Classify one Entra role by its actions. */
export function classifyEntraRole(
  role: EntraRoleFact,
  catalog: ReadonlyMap<string, EntraActionFact>,
  lists: EntraActionLists,
): RuleResult {
  // One record per action; an action granted tenant-wide anywhere counts as tenant-wide.
  // Keyed by Microsoft's spelling of the action; the catalog lookup is case-insensitive.
  const ownOnly = new Map<string, boolean>();
  for (const block of role.permissions) {
    for (const action of block.actions) {
      const seen = [...ownOnly.keys()].find((k) => k.toLowerCase() === action.toLowerCase()) ?? action;
      ownOnly.set(seen, (ownOnly.get(seen) ?? true) && block.ownObjectsOnly);
    }
  }
  if (ownOnly.size === 0) return { tier: null, explanation: [fact("unclassified:noActions")] };
  const active = [...ownOnly.keys()].filter((a) => !lists.ignored.some((e) => globMatch(e.action, a)));
  if (active.length === 0) return { tier: null, explanation: [fact("unclassified:onlyIgnoredActions", ownOnly.keys())] };

  // Spec decision 49: actions on the holder's own objects count for no rule; a role holding only those is T2.
  const tenantWide = active.filter((a) => !ownOnly.get(a));
  const privileged = active.filter((a) => catalog.get(a.toLowerCase())?.isPrivileged);

  const t0 = groupMatches(tenantWide, lists.t0, (e) => (e as EntraActionLists["t0"][number]).category);
  if (t0.size > 0) {
    return {
      tier: "t0",
      explanation: [...t0].map(([category, matched]) => fact(`t0:${category satisfies T0Category}`, matched)),
      privileged,
    };
  }

  const preconditions = groupMatches(
    tenantWide,
    lists.preconditions,
    (e) => (e as EntraActionLists["preconditions"][number]).precondition,
  );
  // Sensitive data is content of others (ADR 0012): reads of the holder's own objects never count.
  const sensitive = tenantWide.filter((a) => lists.sensitive.some((e) => globMatch(e.action, a)));
  const writes = tenantWide.filter((a) => entraActionWrites(a, catalog));
  const broadWrites = writes.filter((a) => !lists.narrow.some((e) => globMatch(e.action, a)));

  const explanation: ExplanationFact[] = [];
  if (broadWrites.length > 0) explanation.push(fact("t1:writes", broadWrites));
  if (sensitive.length > 0) explanation.push(fact("t1:sensitiveData", sensitive));
  for (const [precondition, matched] of preconditions) explanation.push(fact(`precondition:${precondition}`, matched));

  const t1 = broadWrites.length > 0 || sensitive.length > 0 || preconditions.size > 0;
  if (!t1) {
    explanation.push(
      writes.length > 0
        ? fact("t2:narrowFeature", writes)
        : tenantWide.length > 0
          ? fact("t2:readsOnly", tenantWide)
          : fact("t2:ownObjectsOnly", active),
    );
  }
  const takeoverPreconditions = [...preconditions.keys()].sort();
  return {
    tier: t1 ? "t1" : "t2",
    sensitiveDataAccess: sensitive.length > 0,
    ...(takeoverPreconditions.length > 0 ? { takeoverPreconditions } : {}),
    explanation,
    privileged,
  };
}

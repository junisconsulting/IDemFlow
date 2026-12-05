/**
 * Matching helpers shared by the tier rules. Pure.
 */

import type { ExplanationFact } from "./types";

const compiled = new Map<string, RegExp>();

/**
 * Case-insensitive glob test: `*` matches any run of characters, slashes included. Entra actions,
 * Graph paths and Azure operations all compare case-insensitively at Microsoft.
 */
export function globMatch(glob: string, value: string): boolean {
  return compile(glob, false).test(value);
}

// Azure's matching of role definition patterns: like `globMatch`, and a "/*/" segment also
// matches a single "/". Managed Identity Operator's "userAssignedIdentities/*/assign/action"
// grants "userAssignedIdentities/assign/action" (spec decision 52).
export function azureMatch(pattern: string, operation: string): boolean {
  return compile(pattern, true).test(operation);
}

// The cached regular expression of a glob; Azure patterns also let "/*/" match a single slash.
function compile(glob: string, azure: boolean): RegExp {
  const key = `${azure ? "a" : "g"}:${glob}`;
  let re = compiled.get(key);
  if (!re) {
    const escape = (part: string) =>
      part
        .split("*")
        .map((p) => p.replace(/[.+?^${}()|[\]\\]/g, "\\$&"))
        .join(".*");
    const body = azure ? glob.split("/*/").map(escape).join("/(?:.*/)?") : escape(glob);
    re = new RegExp(`^${body}$`, "i");
    compiled.set(key, re);
  }
  return re;
}

/** How many matched items an explanation keeps; the total count always stays. */
const MATCHED_SHOWN = 5;

/** One explanation fact from a rule and everything it matched, deduplicated and sorted. */
export function fact(rule: string, matched: Iterable<string> = []): ExplanationFact {
  const all = [...new Set(matched)].sort();
  return all.length === 0 ? { rule } : { rule, matched: all.slice(0, MATCHED_SHOWN), matchedCount: all.length };
}

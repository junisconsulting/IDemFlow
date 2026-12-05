/**
 * Exceptions to the tier rules (ADR 0017, spec decisions 6–8): validation before any read,
 * applying them over a rule's result, and finding redundant and stale ones. Pure.
 */

import { TAKEOVER_PRECONDITIONS, type ExplanationFact, type TakeoverPrecondition } from "./types";

/** Fields an exception may set, per kind; `reason` is mandatory everywhere, `name` a label. */
const ALLOWED = {
  entra: { key: ["id"], fields: ["tier", "takeoverPreconditions", "sensitiveDataAccess"] },
  application: { key: ["resourceAppId", "id"], fields: ["tier", "takeoverPreconditions", "sensitiveDataAccess"] },
  azure: { key: ["id"], fields: ["level", "canTakeOverIdentity"] },
} as const;
export type ExceptionKind = keyof typeof ALLOWED;

const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** The key an exception and an entry share: lower-case ids, joined. */
export function exceptionKey(kind: ExceptionKind, record: Record<string, unknown>): string {
  return ALLOWED[kind].key.map((k) => String(record[k]).toLowerCase()).join("/");
}

/**
 * Validate one exceptions file. Throws on the first problem, naming the file and the entry, so
 * the run fails before it reads anything (spec decision 8).
 */
export function validateExceptions(kind: ExceptionKind, file: string, value: unknown): void {
  const fail = (index: number, problem: string) => {
    throw new Error(`${file}: entry ${index + 1}: ${problem}`);
  };
  if (!Array.isArray(value)) throw new Error(`${file}: must be a JSON array`);
  const { key, fields } = ALLOWED[kind];
  const seen = new Set<string>();
  value.forEach((entry: unknown, i) => {
    if (typeof entry !== "object" || entry === null || Array.isArray(entry)) return fail(i, "must be an object");
    const e = entry as Record<string, unknown>;
    for (const k of Object.keys(e)) {
      if (![...key, ...fields, "name", "reason"].includes(k)) fail(i, `unknown field "${k}"`);
    }
    for (const k of key) if (typeof e[k] !== "string" || !GUID.test(e[k] as string)) fail(i, `"${k}" must be a lower-case GUID`);
    if (typeof e.reason !== "string" || e.reason.trim() === "") fail(i, `"reason" is mandatory`);
    if (e.name !== undefined && typeof e.name !== "string") fail(i, `"name" must be a string`);
    if (!fields.some((f) => f in e)) fail(i, `sets none of ${fields.join(", ")}`);
    if ("tier" in e && e.tier !== null && !["t0", "t1", "t2"].includes(e.tier as string)) fail(i, `"tier" must be t0, t1, t2 or null`);
    if ("level" in e && !["0", "1", "2"].includes(e.level as string)) fail(i, `"level" must be "0", "1" or "2"`);
    for (const flag of ["sensitiveDataAccess", "canTakeOverIdentity"]) {
      if (flag in e && typeof e[flag] !== "boolean") fail(i, `"${flag}" must be true or false`);
    }
    if ("takeoverPreconditions" in e) {
      const p = e.takeoverPreconditions;
      if (!Array.isArray(p) || p.length === 0 || p.some((x) => !TAKEOVER_PRECONDITIONS.includes(x as TakeoverPrecondition))) {
        fail(i, `"takeoverPreconditions" must list one or more of ${TAKEOVER_PRECONDITIONS.join(", ")}`);
      }
    }
    const k = exceptionKey(kind, e);
    if (seen.has(k)) fail(i, `duplicate key ${k}`);
    seen.add(k);
  });
}

/** The fields an exception can carry, as they appear on a result. */
interface Overridable {
  tier?: string | null;
  level?: string;
  sensitiveDataAccess?: boolean;
  canTakeOverIdentity?: boolean;
  takeoverPreconditions?: TakeoverPrecondition[];
  explanation: ExplanationFact[];
}

/**
 * Apply one exception over a rule's result. A field it sets wins, except preconditions, which
 * are added and never removed (spec decision 6). Returns whether it changed nothing, which makes
 * it redundant (decision 7).
 */
export function applyException<R extends Overridable>(
  result: R,
  exception: Partial<Overridable> & { reason: string },
): { result: R; redundant: boolean } {
  // An exception that sets the tier or level is the reason for it, so it leads the explanation.
  const own = { rule: "exception", reason: exception.reason };
  const leads = "tier" in exception || "level" in exception;
  const next: R = { ...result, explanation: leads ? [own, ...result.explanation] : [...result.explanation, own] };
  let redundant = true;
  for (const field of ["tier", "level", "sensitiveDataAccess", "canTakeOverIdentity"] as const) {
    if (!(field in exception)) continue;
    const value = exception[field];
    // An unset flag on a result means false.
    const current = typeof value === "boolean" ? (result[field] ?? false) : result[field];
    // `tier: null` records that junis reviewed an entry and leaves it Unclassified on purpose (decision 17).
    if (current !== value || (field === "tier" && value === null)) redundant = false;
    (next as Record<string, unknown>)[field] = value;
  }
  if (exception.takeoverPreconditions) {
    const merged = new Set([...(result.takeoverPreconditions ?? []), ...exception.takeoverPreconditions]);
    if (merged.size !== (result.takeoverPreconditions ?? []).length) redundant = false;
    next.takeoverPreconditions = [...merged].sort();
  }
  return { result: next, redundant };
}

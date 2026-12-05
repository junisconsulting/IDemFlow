/**
 * Characterization tests for evaluateCondition (automation-engine.cjs).
 *
 * evaluateCondition is the pure filter-condition evaluator of the automation
 * engine: it decides whether a Graph resource MATCHES a template filter
 * condition (matched resources go on to receive actions — potentially
 * destructive ones). These tests pin down the current behavior of every
 * operator, including the deliberate fail-closed safety semantics of the
 * date-based operators.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
// CommonJS import — Vitest handles the CJS interop; tests/ is outside tsc -b.
import { evaluateCondition } from "../automation-engine.cjs";

/** Build an ISO timestamp `days` days in the past relative to now. */
function isoDaysAgo(days: number): string {
  return new Date(Date.now() - days * 864e5).toISOString();
}

describe("evaluateCondition", () => {
  // The unknown-operator branch logs via console.warn — silence it so the
  // test output stays clean, and so we can assert the warning fires.
  let warnSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
  });

  afterEach(() => {
    warnSpy.mockRestore();
  });

  // ── equals: strict (===) comparison against a literal ──
  describe("equals", () => {
    it("matches when the field strictly equals the literal value", () => {
      const resource = { accountEnabled: true };
      const condition = { field: "accountEnabled", operator: "equals", value: true };
      expect(evaluateCondition(resource, condition, {})).toBe(true);
    });

    it("does not match when the field differs", () => {
      const resource = { accountEnabled: false };
      const condition = { field: "accountEnabled", operator: "equals", value: true };
      expect(evaluateCondition(resource, condition, {})).toBe(false);
    });

    it("uses strict equality — no type coercion (1 !== '1')", () => {
      const resource = { count: 1 };
      const condition = { field: "count", operator: "equals", value: "1" };
      expect(evaluateCondition(resource, condition, {})).toBe(false);
    });

    it("a missing field only equals undefined", () => {
      const resource = {};
      const condition = { field: "missing", operator: "equals", value: undefined };
      expect(evaluateCondition(resource, condition, {})).toBe(true);
    });
  });

  // ── olderThanDays: date threshold, FAIL CLOSED on unknowns ──
  // Fail-closed is a deliberate safety property: for destructive automations,
  // "we don't know how old this is" (missing or unparseable date) must NOT
  // count as a match — otherwise e.g. a guest invited hours ago that has
  // never signed in would be swept up by a stale-account cleanup.
  describe("olderThanDays", () => {
    it("matches when the date is older than the threshold", () => {
      const resource = { signInActivity: { lastSignInDateTime: isoDaysAgo(100) } };
      const condition = {
        field: "signInActivity.lastSignInDateTime",
        operator: "olderThanDays",
        value: 30,
      };
      expect(evaluateCondition(resource, condition, {})).toBe(true);
    });

    it("does not match when the date is newer than the threshold", () => {
      const resource = { signInActivity: { lastSignInDateTime: isoDaysAgo(10) } };
      const condition = {
        field: "signInActivity.lastSignInDateTime",
        operator: "olderThanDays",
        value: 30,
      };
      expect(evaluateCondition(resource, condition, {})).toBe(false);
    });

    it("fails closed (false) when the field is missing entirely", () => {
      const resource = { displayName: "never signed in" };
      const condition = {
        field: "signInActivity.lastSignInDateTime",
        operator: "olderThanDays",
        value: 30,
      };
      expect(evaluateCondition(resource, condition, {})).toBe(false);
    });

    it("fails closed (false) when the field is null", () => {
      const resource = { lastSignIn: null };
      const condition = { field: "lastSignIn", operator: "olderThanDays", value: 30 };
      expect(evaluateCondition(resource, condition, {})).toBe(false);
    });

    it("fails closed (false) when the date string is unparseable", () => {
      const resource = { lastSignIn: "not-a-date" };
      const condition = { field: "lastSignIn", operator: "olderThanDays", value: 30 };
      expect(evaluateCondition(resource, condition, {})).toBe(false);
    });

    it("accepts a string threshold (coerced via Number)", () => {
      const resource = { lastSignIn: isoDaysAgo(100) };
      const condition = { field: "lastSignIn", operator: "olderThanDays", value: "30" };
      expect(evaluateCondition(resource, condition, {})).toBe(true);
    });
  });

  // ── unknown operator: fail closed and warn ──
  describe("unknown operator", () => {
    it("returns false and logs a warning", () => {
      const resource = { displayName: "x" };
      const condition = { field: "displayName", operator: "contains", value: "x" };
      expect(evaluateCondition(resource, condition, {})).toBe(false);
      expect(warnSpy).toHaveBeenCalledWith("[Engine] Unknown filter operator: contains");
    });
  });

  // ── nested field paths: resolved via getNestedField ("a.b.c") ──
  describe("nested field paths", () => {
    it("resolves a dotted path into nested objects", () => {
      const resource = { a: { b: { c: "deep" } } };
      const condition = { field: "a.b.c", operator: "equals", value: "deep" };
      expect(evaluateCondition(resource, condition, {})).toBe(true);
    });

    it("returns undefined (no crash) when an intermediate segment is null", () => {
      const resource = { a: null };
      const condition = { field: "a.b.c", operator: "equals", value: undefined };
      // Traversal short-circuits on null → undefined → equals undefined matches.
      expect(evaluateCondition(resource, condition, {})).toBe(true);
    });
  });

  // ── paramRef: comparison value resolved from the parameters bag ──
  describe("paramRef resolution", () => {
    it("resolves the comparison value from parameters instead of condition.value", () => {
      const resource = { lastSignIn: isoDaysAgo(100) };
      const condition = { field: "lastSignIn", operator: "olderThanDays", paramRef: "inactiveDays" };
      expect(evaluateCondition(resource, condition, { inactiveDays: 90 })).toBe(true);
      expect(evaluateCondition(resource, condition, { inactiveDays: 180 })).toBe(false);
    });

    it("paramRef takes precedence over a literal value when both are present", () => {
      const resource = { userType: "Guest" };
      const condition = {
        field: "userType",
        operator: "equals",
        value: "Member",
        paramRef: "wantedType",
      };
      expect(evaluateCondition(resource, condition, { wantedType: "Guest" })).toBe(true);
    });

    it("a paramRef pointing at a missing parameter fails closed for date operators", () => {
      // compareValue becomes undefined → Number(undefined) is NaN → daysAgo > NaN is false.
      const resource = { lastSignIn: isoDaysAgo(100) };
      const condition = { field: "lastSignIn", operator: "olderThanDays", paramRef: "missing" };
      expect(evaluateCondition(resource, condition, {})).toBe(false);
    });
  });
});

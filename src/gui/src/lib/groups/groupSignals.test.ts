import { describe, expect, it } from "vitest";
import {
  computeGroupSignals,
  EXPIRY_WARNING_DAYS,
  STALE_EMPTY_AGE_DAYS,
} from "@/lib/groups/groupSignals";
import type { GroupSignalInput } from "@/lib/groups/groupSignals";

/** Fixed clock so every threshold test is deterministic */
const NOW = new Date("2026-08-14T12:00:00Z");

const MS_PER_DAY = 86_400_000;

/** An ISO timestamp `days` days before NOW */
function daysAgo(days: number): string {
  return new Date(NOW.getTime() - days * MS_PER_DAY).toISOString();
}

/** An ISO timestamp `days` days after NOW */
function daysAhead(days: number): string {
  return new Date(NOW.getTime() + days * MS_PER_DAY).toISOString();
}

/** A group with no findings; tests override only what they exercise.
 *  Created recently so "empty" tests don't accidentally trip "stale". */
function healthy(partial: Partial<GroupSignalInput> = {}): GroupSignalInput {
  return {
    description: "IT operations team",
    createdDateTime: daysAgo(10),
    memberCount: 5,
    ownerCount: 2,
    ...partial,
  };
}

/** Shorthand: signal ids for an input, evaluated at the fixed clock */
function ids(input: GroupSignalInput): string[] {
  return computeGroupSignals(input, NOW).map((s) => s.id);
}

describe("computeGroupSignals", () => {
  it("yields no signals for a healthy group", () => {
    expect(ids(healthy())).toEqual([]);
  });

  // --- unknown data must never produce a verdict ---

  it("gives no empty/ownerless/stale verdict while the counts are unknown", () => {
    expect(ids(healthy({ memberCount: undefined, ownerCount: undefined }))).toEqual([]);
    expect(ids(healthy({ memberCount: null, ownerCount: null }))).toEqual([]);
  });

  // --- per-signal rules ---

  it("flags an empty group only when the member count is known to be zero", () => {
    expect(ids(healthy({ memberCount: 0 }))).toEqual(["empty"]);
    expect(ids(healthy({ memberCount: 1 }))).toEqual([]);
  });

  it("flags a group without owners", () => {
    expect(ids(healthy({ ownerCount: 0 }))).toEqual(["ownerless"]);
  });

  it("treats a whitespace-only or absent description as missing", () => {
    expect(ids(healthy({ description: "   " }))).toEqual(["no-description"]);
    expect(ids(healthy({ description: null }))).toEqual(["no-description"]);
  });

  it("flags a paused dynamic membership rule as critical, a running one not", () => {
    const paused = computeGroupSignals(
      healthy({ membershipRuleProcessingState: "Paused" }),
      NOW
    );
    expect(paused.map((s) => [s.id, s.tone])).toEqual([
      ["dynamic-rule-paused", "critical"],
    ]);
    expect(ids(healthy({ membershipRuleProcessingState: "On" }))).toEqual([]);
  });

  it("flags public Microsoft 365 groups, but not Public visibility alone", () => {
    expect(
      ids(healthy({ visibility: "Public", groupTypes: ["Unified"] }))
    ).toEqual(["public-m365"]);
    expect(ids(healthy({ visibility: "Public", groupTypes: [] }))).toEqual([]);
    expect(
      ids(healthy({ visibility: "Private", groupTypes: ["Unified"] }))
    ).toEqual([]);
  });

  it("flags license errors as critical", () => {
    const result = computeGroupSignals(healthy({ hasLicenseErrors: true }), NOW);
    expect(result.map((s) => [s.id, s.tone])).toEqual([
      ["license-errors", "critical"],
    ]);
  });

  it("marks synced groups as info", () => {
    const result = computeGroupSignals(
      healthy({ onPremisesSyncEnabled: true }),
      NOW
    );
    expect(result.map((s) => [s.id, s.tone])).toEqual([["synced", "info"]]);
  });

  // --- expiration window ---

  it("warns inside the expiry window and stays quiet outside it", () => {
    expect(ids(healthy({ expirationDateTime: daysAhead(EXPIRY_WARNING_DAYS) }))).toEqual([
      "expiring-soon",
    ]);
    expect(
      ids(healthy({ expirationDateTime: daysAhead(EXPIRY_WARNING_DAYS + 1) }))
    ).toEqual([]);
  });

  it("keeps warning after the expiration date has passed, labeled as expired", () => {
    const result = computeGroupSignals(
      healthy({ expirationDateTime: daysAgo(3) }),
      NOW
    );
    expect(result.map((s) => [s.id, s.label])).toEqual([
      ["expiring-soon", "Expired"],
    ]);
  });

  it("ignores unparseable expiration dates rather than guessing", () => {
    expect(ids(healthy({ expirationDateTime: "not-a-date" }))).toEqual([]);
  });

  // --- staleness ---

  it("marks an old empty group stale, a fresh empty group only empty", () => {
    expect(
      ids(healthy({ memberCount: 0, createdDateTime: daysAgo(STALE_EMPTY_AGE_DAYS + 1) }))
    ).toEqual(["empty", "stale"]);
    expect(
      ids(healthy({ memberCount: 0, createdDateTime: daysAgo(STALE_EMPTY_AGE_DAYS - 1) }))
    ).toEqual(["empty"]);
  });

  it("never marks a populated or unknown-count group stale, however old", () => {
    expect(ids(healthy({ memberCount: 3, createdDateTime: daysAgo(500) }))).toEqual([]);
    expect(
      ids(healthy({ memberCount: undefined, createdDateTime: daysAgo(500) }))
    ).toEqual([]);
  });

  // --- ordering ---

  it("orders signals critical, then warning, then info", () => {
    const result = computeGroupSignals(
      healthy({
        membershipRuleProcessingState: "Paused",
        memberCount: 0,
        onPremisesSyncEnabled: true,
      }),
      NOW
    );
    expect(result.map((s) => s.tone)).toEqual(["critical", "warning", "info"]);
    expect(result.map((s) => s.id)).toEqual([
      "dynamic-rule-paused",
      "empty",
      "synced",
    ]);
  });
});

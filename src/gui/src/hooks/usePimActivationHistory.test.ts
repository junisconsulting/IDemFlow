import { describe, it, expect } from "vitest";
import { mergeActivationHistory } from "@/hooks/usePimActivationHistory";

// The in-memory merge a visitor who is not an IDemFlow administrator gets
// instead of a sync must follow the server's high-water rule: per key the
// later date wins.
describe("mergeActivationHistory", () => {
  const record = (roleDefinitionId: string, lastActivationDateTime: string, observedAt = "2026-01-01T00:00:00.000Z") => ({
    principalId: "user-1",
    roleDefinitionId,
    directoryScopeId: "/",
    lastActivationDateTime,
    observedAt,
  });
  const observation = (roleDefinitionId: string, lastActivationDateTime: string) => ({
    principalId: "user-1",
    roleDefinitionId,
    directoryScopeId: "/",
    lastActivationDateTime,
  });
  const NOW = "2026-10-17T12:00:00.000Z";

  it("keeps the later date per key and never moves a record backwards", () => {
    const stored = {
      "user-1|role-old|/": record("role-old", "2026-03-01T00:00:00.000Z"),
      "user-1|role-new|/": record("role-new", "2026-10-01T00:00:00.000Z"),
    };
    const merged = mergeActivationHistory(
      stored,
      [observation("role-old", "2026-10-10T00:00:00.000Z"), observation("role-new", "2026-09-01T00:00:00.000Z")],
      NOW,
    );
    expect(merged["user-1|role-old|/"]).toEqual({ ...observation("role-old", "2026-10-10T00:00:00.000Z"), observedAt: NOW });
    expect(merged["user-1|role-new|/"]).toBe(stored["user-1|role-new|/"]);
  });

  it("adds keys only Graph knows, keeps keys only the store knows, and leaves the stored map untouched", () => {
    const stored = { "user-1|role-a|/": record("role-a", "2026-01-15T00:00:00.000Z") };
    const merged = mergeActivationHistory(stored, [observation("role-b", "2026-10-10T00:00:00.000Z")], NOW);
    expect(Object.keys(merged).sort()).toEqual(["user-1|role-a|/", "user-1|role-b|/"]);
    expect(Object.keys(stored)).toEqual(["user-1|role-a|/"]);
  });
});

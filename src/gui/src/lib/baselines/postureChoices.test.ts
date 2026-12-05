import { describe, it, expect } from "vitest";
import {
  POSTURE_CHOICES_UNREADABLE,
  postureChoicesHold,
  postureChoicesSettled,
  postureChoicesUnreadable,
} from "@/lib/baselines/postureChoices";

// Fixing drift must hold whenever the posture choices it was computed from
// are not known: a refused read would otherwise write the shipped defaults
// over the tenant's customised configuration.
describe("postureChoicesHold", () => {
  const known = { known: true, isLoading: false };
  const loading = { known: false, isLoading: true };
  const failed = { known: false, isLoading: false };

  it("lets an apply run only when every read is known and the result was verified on them", () => {
    expect(postureChoicesHold([known, known])).toBeNull();
    expect(postureChoicesHold([known, known], true)).toBeNull();
  });

  it("holds while a read is pending, without claiming it failed", () => {
    expect(postureChoicesHold([known, loading])).toMatch(/^Reading/);
    expect(postureChoicesUnreadable([known, loading])).toBe(false);
  });

  it("holds on a failed read, and names the failure even while another read is pending", () => {
    expect(postureChoicesHold([failed, known])).toBe(POSTURE_CHOICES_UNREADABLE);
    expect(postureChoicesHold([loading, failed])).toBe(POSTURE_CHOICES_UNREADABLE);
    expect(postureChoicesUnreadable([loading, failed])).toBe(true);
  });

  it("holds a result verified before the choices were known, even once they are", () => {
    expect(postureChoicesHold([known, known], false)).toMatch(/Check again first/);
  });
});

// Drift views start verifying only once the choices are settled, so a run on
// "still reading" never shows (or fixes) drift against the shipped defaults.
describe("postureChoicesSettled", () => {
  const known = { known: true, isLoading: false };
  const loading = { known: false, isLoading: true };
  const failed = { known: false, isLoading: false };

  it("waits while any read is still pending", () => {
    expect(postureChoicesSettled([known, loading])).toBe(false);
    expect(postureChoicesSettled([loading, failed])).toBe(false);
  });

  it("is settled when every read is known or has definitively failed", () => {
    expect(postureChoicesSettled([known, known])).toBe(true);
    expect(postureChoicesSettled([known, failed])).toBe(true);
  });
});

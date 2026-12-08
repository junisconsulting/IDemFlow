/**
 * The pause banner's text (ADR 0029, spec decisions 18, 19 and 32): the pause
 * sentence, since when, that lists can be incomplete, and after 5 minutes the
 * hint to scale the plan back to one instance.
 */
import { describe, it, expect } from "vitest";
import { createRequire } from "node:module";
import { PAUSE_SENTENCE, SAVE_PAUSED_SENTENCE, SCALE_BACK_HINT, pauseBannerLines } from "@/lib/instancePause";

/** A local moment, so the test holds in every time zone. */
const since = new Date(2026, 11, 8, 14, 30);
const after = (ms: number) => new Date(since.getTime() + ms);

describe("pauseBannerLines", () => {
  it("says what is paused, since when, and that lists can be incomplete", () => {
    expect(pauseBannerLines(since.toISOString(), after(60_000))).toEqual([
      PAUSE_SENTENCE,
      "Paused since Dec 8, 2026, 14:30. Lists can be incomplete meanwhile.",
    ]);
  });

  it("adds the scale-back hint from exactly 5 minutes on, not before", () => {
    expect(pauseBannerLines(since.toISOString(), after(5 * 60_000 - 1))).not.toContain(SCALE_BACK_HINT);
    expect(pauseBannerLines(since.toISOString(), after(5 * 60_000))).toContain(SCALE_BACK_HINT);
    expect(pauseBannerLines(since.toISOString(), after(60 * 60_000)).at(-1)).toBe(SCALE_BACK_HINT);
  });

  it("holds the answer buttons with the backend's own refusal sentence", () => {
    const backend = createRequire(import.meta.url)("../instance-guard.cjs");
    expect(SAVE_PAUSED_SENTENCE).toBe(backend.PAUSE_SENTENCE);
  });

  it("gives no hint when the server time read is before the pause began", () => {
    expect(pauseBannerLines(since.toISOString(), after(-10 * 60_000))).toHaveLength(2);
  });
});

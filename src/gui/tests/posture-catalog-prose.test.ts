/**
 * The catalog's prose follows the writing rules of ASD-STE100 (Simplified
 * Technical English): admins and auditors who read English as a second
 * language read it on the Baselines pages and in the Tenant Documentation.
 * The one rule a test can hold without false alarms is the sentence length:
 * at most 25 words in a descriptive sentence.
 */
import { describe, expect, it } from "vitest";
import { POSTURE_CATALOG } from "@/lib/baselines/postureCatalog";

/** STE's limit for a descriptive sentence. */
const MAX_WORDS = 25;

/** Every summary and rationale text, named by where it comes from. */
function catalogTexts(): Array<{ source: string; text: string }> {
  return POSTURE_CATALOG.flatMap((category) => [
    { source: `${category.id} summary`, text: category.summary },
    ...category.postures.flatMap((posture) => [
      { source: `${category.id}/${posture.id} summary`, text: posture.summary },
      { source: `${category.id}/${posture.id} rationale`, text: posture.rationale },
    ]),
  ]);
}

/** Splits a text into sentences: one per line, then at ". ", "! " and "? ". */
function sentences(text: string): string[] {
  return text
    .split("\n")
    .flatMap((line) => line.replace(/^\s*•\s*/, "").split(/(?<=[.!?])\s+/))
    .filter((s) => s.trim() !== "");
}

describe("posture catalog prose", () => {
  it(`keeps every sentence at ${MAX_WORDS} words or fewer`, () => {
    const tooLong = catalogTexts().flatMap(({ source, text }) =>
      sentences(text)
        .map((sentence) => ({ words: sentence.trim().split(/\s+/).length, sentence }))
        .filter(({ words }) => words > MAX_WORDS)
        .map(({ words, sentence }) => `${source} (${words} words): ${sentence}`),
    );
    expect(tooLong).toEqual([]);
  });

  it("finds the sentences it measures", () => {
    // Anchor: a splitter that found nothing would pass the length check vacuously.
    expect(catalogTexts().flatMap(({ text }) => sentences(text)).length).toBeGreaterThan(100);
  });
});

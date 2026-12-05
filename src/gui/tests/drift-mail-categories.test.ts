/**
 * The category cards of the drift report mail (buildDriftCategoriesHtml in
 * automation-engine.cjs), on reports built by hand for the cases a stubbed
 * tenant cannot produce. Pinned here: a category that failed as a whole is a
 * failed check even without a message, never "Matches baseline"; a check that cannot
 * be read keeps since when it drifted; a failed category without drift keeps
 * its resolved count and posture change; a category whose checks all match
 * gets a green card; names and messages are escaped.
 *
 * DATA_DIR is set before the engine loads: it fixes the template store path.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";

const dir = mkdtempSync(join(tmpdir(), "idemflow-drift-cards-"));
process.env.DATA_DIR = dir;
const { buildDriftCategoriesHtml } = require("../automation-engine.cjs");
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const SINCE = "2026-11-01T08:00:00.000Z";

/** A category of the report with the fields the cards read */
function category(over: Record<string, unknown>) {
  return {
    categoryId: "cat",
    categoryName: "Category",
    postureId: "p",
    postureName: "Posture",
    postureChanged: false,
    status: "ok",
    worstSeverity: null,
    driftCount: 0,
    newCount: 0,
    resolvedCount: 0,
    errorCount: 0,
    resources: [],
    ...over,
  };
}

/** One check of a category */
function check(over: Record<string, unknown>) {
  return { resourceKey: "r1", name: "Check", status: "matches", severity: null, driftCount: 0, newCount: 0, resolvedCount: 0, ...over };
}

/** The group heading a text sits under: the last heading before it */
const groupOf = (html: string, text: string) => {
  const at = html.indexOf(text);
  const before = ["Needs action", "Check failed — not drift", "Matches baseline"]
    .map((g) => ({ g, i: html.indexOf(`>${g}</p>`) }))
    .filter(({ i }) => i !== -1 && i < at)
    .sort((a, b) => b.i - a.i);
  return before[0]?.g.replace(" — not drift", "");
};

describe("drift mail category cards", () => {
  it("lists a category that failed as a whole without a message as failed, with the checks it saw drifting", () => {
    const html = buildDriftCategoriesHtml(
      { initial: false, categories: [category({ categoryId: "authz", categoryName: "Tenant Authorization", status: "error", errorMessage: "", errorCount: 1 })] },
      { checks: [{ categoryId: "authz", resourceKey: "r1", name: "Tenant Authorization Policy", since: SINCE }] },
    );
    expect(groupOf(html, "Tenant Authorization")).toBe("Check failed");
    expect(html).not.toContain(">Matches baseline</p>");
    expect(html).toContain("the whole category could not be read");
    expect(html).toContain("Check failed");
    expect(html).toContain("Tenant Authorization Policy<br>");
    expect(html).toContain("drifting since 2026-11-01 08:00 UTC at the last successful check");
  });

  it("keeps since on an unreadable check and the resolved count and posture change of a failed category", () => {
    const html = buildDriftCategoriesHtml(
      {
        initial: false,
        categories: [
          category({
            status: "error",
            errorCount: 1,
            resolvedCount: 2,
            postureChanged: true,
            resources: [check({ status: "error", message: "Forbidden" }), check({ resourceKey: "r2", name: "Other", resolvedCount: 2 })],
          }),
        ],
      },
      { checks: [{ categoryId: "cat", resourceKey: "r1", name: "Check", since: SINCE }] },
    );
    expect(groupOf(html, "<b>Category</b>")).toBe("Check failed");
    expect(html).toContain("2 resolved");
    expect(html).toContain("posture changed");
    expect(html).toContain("Forbidden");
    expect(html).toContain("drifting since 2026-11-01 08:00 UTC");
  });

  it("gives a category whose checks all match a green card that names a switched posture once", () => {
    const html = buildDriftCategoriesHtml(
      { initial: false, categories: [category({ categoryName: "Authentication Strength", postureChanged: true, resolvedCount: 1, resources: [check({ resolvedCount: 1 })] })] },
      { checks: [] },
    );
    expect(groupOf(html, "<b>Authentication Strength</b>")).toBe("Matches baseline");
    expect(html).toContain("border-left:4px solid #16a34a");
    expect(html).toMatch(/<b>Authentication Strength<\/b> <span[^>]*>compliant<\/span> <span[^>]*>1 resolved<\/span>/);
    expect(html.split("posture changed")).toHaveLength(2);
  });

  it("escapes category names, check names and messages", () => {
    const html = buildDriftCategoriesHtml(
      {
        initial: false,
        categories: [
          category({
            categoryName: "<i>Cat</i>",
            status: "error",
            errorCount: 1,
            resources: [check({ name: "<b>x</b>", status: "error", message: "<script>" }), check({ resourceKey: "r2", name: "<u>d</u>", status: "drifts", severity: "high", driftCount: 1 })],
            worstSeverity: "high",
          }),
        ],
      },
      { checks: [] },
    );
    for (const raw of ["<i>Cat</i>", "<b>x</b>", "<script>", "<u>d</u>"]) expect(html).not.toContain(raw);
    expect(html).toContain("&lt;script&gt;");
  });
});

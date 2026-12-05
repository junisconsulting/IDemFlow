/**
 * Tests for the enterprise-app-deleted mail template and the variable map
 * buildEnterpriseAppVariables (automation-engine.cjs) fills it with.
 *
 * A template token with no matching variable renders as an empty string, so
 * an owner would get a mail with a blank fact row and nobody would notice.
 * The coverage test therefore drives off the template's own {{tokens}}, like
 * group-notification.test.ts does for the group template.
 */
import { describe, it, expect, afterAll } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// TEMPLATES_PATH is resolved at module load, so DATA_DIR has to point at a
// throwaway directory before the module is loaded — hence require().
const dir = mkdtempSync(join(tmpdir(), "idemflow-templates-"));
process.env.DATA_DIR = dir;
const {
  readTemplates,
  buildBrandVariables,
  renderNotificationTemplate,
  DEFAULT_ENVELOPE_BODY,
} = require("../notification-templates.cjs");
const { buildEnterpriseAppVariables } = require("../automation-engine.cjs");

afterAll(() => rmSync(dir, { recursive: true, force: true }));

const OWNER = { displayName: "Jane Doe", mail: "jane.doe@example.com", userPrincipalName: "jane.doe@example.com" };
const SP = {
  id: "8a1b2c3d-9876-5432-fedc-ba0987654321",
  appId: "3f4c9b2e-1234-5678-abcd-ef0123456789",
  displayName: "Contoso Expenses",
  publisherName: "Contoso Ltd",
};

/** The variable map the backend route builds, brand tokens included. */
function vars(sp: object = SP, graceDays: number | undefined = 30) {
  return buildEnterpriseAppVariables(sp, OWNER, "noreply@example.com", graceDays, "", {}, "", buildBrandVariables());
}

describe("enterprise-app-deleted template", () => {
  const tpl = readTemplates()["enterprise-app-deleted"];

  it("is listed in its own category with every variable known to the registry", () => {
    expect(tpl.category).toBe("Enterprise Apps");
    expect(tpl.isCustomized).toBe(false);
    expect(tpl.variables.filter((v: { description: string }) => v.description.startsWith("(unknown"))).toEqual([]);
  });

  it("is filled completely by buildEnterpriseAppVariables", () => {
    // The only tokens lifecycleNotifyHandler adds after buildVars returns.
    const injectedByHandler = new Set(["teamName", "documentUrl", "faqUrl"]);
    const produced = vars();
    const missing = [...new Set([...(tpl.subject + tpl.body).matchAll(/\{\{(\w+)\}\}/g)].map((m) => m[1]))]
      .filter((t) => !injectedByHandler.has(t))
      .filter((t) => !(t in produced));
    expect(missing).toEqual([]);
  });

  it("renders the app and grace period, not app-registration wording", () => {
    const html = renderNotificationTemplate(tpl.body, DEFAULT_ENVELOPE_BODY, { ...vars(SP, 30), teamName: "IAM Team" });
    expect(html).toContain("Contoso Expenses");
    expect(html).toContain("Contoso Ltd");
    expect(html).toContain("For 30 days");
    expect(html).not.toMatch(/app registration|inactiv/i);
  });
});

describe("buildEnterpriseAppVariables", () => {
  it("defaults the grace period to Entra's 30-day recycle bin", () => {
    expect(vars(SP, undefined).gracePeriodDays).toBe("30");
  });

  it("dates the deletion by the grace period", () => {
    const expected = new Date();
    expected.setUTCDate(expected.getUTCDate() + 7);
    expect(vars(SP, 7).deletionDate).toBe(expected.toISOString().slice(0, 10));
  });

  it("renders a publisher placeholder rather than an empty row", () => {
    expect(vars({ ...SP, publisherName: undefined }).publisherName).toBe("—");
  });
});

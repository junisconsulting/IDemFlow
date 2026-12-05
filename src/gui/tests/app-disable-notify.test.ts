/**
 * The manual "Disable & send notification" on App Registrations
 * (POST /api/apps/notify-lifecycle, actionType "disable") sends the
 * inactive-apps-disabled mail without its deletion callout: the manual
 * disable records no deletion date and no job deletes that app (spec
 * cleanup-jobs 12a). Pinned here: what the callout-free body renders, and
 * that the route picks it for "disable" only. server.cjs listens on require,
 * so the wiring is read from its source, as mail-route-gate.test.ts does.
 */
import { describe, it, expect, afterAll } from "vitest";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

// The template store is resolved at module load, so DATA_DIR goes first.
const dir = mkdtempSync(join(tmpdir(), "idemflow-app-disable-notify-"));
process.env.DATA_DIR = dir;
const { readTemplates, renderNotificationTemplate, DEFAULT_ENVELOPE_BODY } = require("../notification-templates.cjs");
const { buildInactiveAppVariables, bodyWithoutDeletion, bodyForFallback, subjectForFallback } = require("../automation-engine.cjs");

afterAll(() => rmSync(dir, { recursive: true, force: true }));

const APP = { appId: "3f4c9b2e-1234-5678-abcd-ef0123456789", displayName: "Contoso Expenses", _lastActivity: null };
const OWNER = { displayName: "Jane Doe", mail: "jane.doe@example.com" };

describe("the manual disable mail", () => {
  const tpl = readTemplates()["inactive-apps-disabled"];
  const vars = { ...buildInactiveAppVariables(APP, OWNER, "noreply@example.com", 30, 90, "", {}, ""), teamName: "IAM Team" };

  it("names the disabled app and no deletion", () => {
    const html = renderNotificationTemplate(bodyWithoutDeletion(tpl), DEFAULT_ENVELOPE_BODY, vars);
    expect(html).toContain("Contoso Expenses");
    expect(html).toContain("was disabled");
    expect(html).not.toContain("Permanent deletion");
    expect(html).not.toContain(vars.deletionDate);
    // The anchor: the template's own body does carry the callout.
    expect(renderNotificationTemplate(tpl.body, DEFAULT_ENVELOPE_BODY, vars)).toContain(`Permanent deletion on ${vars.deletionDate}`);
  });

  it("is what the apps route renders for a disable, and only for a disable", () => {
    const server = readFileSync(fileURLToPath(new URL("../server.cjs", import.meta.url)), "utf8");
    const route = server.slice(server.indexOf('"/api/apps/notify-lifecycle"'), server.indexOf('"/api/apps/notify-created"'));
    expect(route).toContain('bodyFor: (tpl, actionType) => (actionType === "disable" ? bodyWithoutDeletion(tpl) : tpl.body)');
    expect(server).toContain("renderNotificationTemplate(bodyFor(tpl, actionType), DEFAULT_ENVELOPE_BODY, vars)");
  });
});

describe("the mail to a fallback recipient", () => {
  // W2-7 (wave 2, 2026-12-04): "Hello Fallback recipient, Your app registration … You can reactivate it yourself".
  it("greets nobody by name and says why the mail reaches them, for apps and guests", () => {
    const templates = readTemplates();
    const fallback = { displayName: "Fallback recipient", mail: "iam@example.com" };
    const appVars = { ...buildInactiveAppVariables(APP, fallback, "noreply@example.com", 30, 90, "", {}, ""), teamName: "IAM Team" };
    const app = renderNotificationTemplate(bodyForFallback(templates["inactive-apps-disabled"], "inactive-apps-disabled", true), DEFAULT_ENVELOPE_BODY, appVars);
    expect(app).toContain("Hello,");
    expect(app).toContain("has no owner who can be reached by mail");
    expect(app).not.toContain("Fallback recipient");
    expect(app).not.toContain("Your app registration");
    expect(subjectForFallback(templates["inactive-apps-disabled"], "inactive-apps-disabled")).not.toContain("Your");
    expect(app).toContain("Permanent deletion");
    expect(renderNotificationTemplate(bodyForFallback(templates["inactive-apps-disabled"], "inactive-apps-disabled", false), DEFAULT_ENVELOPE_BODY, appVars)).not.toContain("Permanent deletion");

    const guestVars = { guestName: "Ada Guest", sponsorName: "Fallback recipient", pendingThresholdDays: "30" };
    for (const key of ["guest-deactivated", "guest-pending-removed"]) {
      const html = renderNotificationTemplate(bodyForFallback(templates[key], key, true), DEFAULT_ENVELOPE_BODY, guestVars);
      expect(html).toContain("has no sponsor who can be reached by mail");
      expect(html).not.toContain("which you sponsor");
      expect(html).not.toContain("Fallback recipient");
    }
  });

  it("keeps a field the admin edited, such as a translation", () => {
    const tpl = readTemplates()["guest-deactivated"];
    const edited = { ...tpl, subject: "Gastkonto deaktiviert", content: { ...tpl.content, greeting: "Hallo,", summary: "Das Gastkonto wurde deaktiviert." } };
    const html = renderNotificationTemplate(bodyForFallback(edited, "guest-deactivated", true), DEFAULT_ENVELOPE_BODY, { guestName: "Ada Guest" });
    expect(html).toContain("Hallo,");
    expect(html).toContain("Das Gastkonto wurde deaktiviert.");
    expect(html).not.toContain("has no sponsor who can be reached by mail");
    expect(subjectForFallback(edited, "guest-deactivated")).toBe("Gastkonto deaktiviert");
  });
});

/**
 * Drift guard between the backend automations and the backend-identity setup script.
 *
 * Each backend-identity template declares its application permissions
 * (`requiredPermissions` in automation-templates.cjs) — that is what Settings checks
 * the token against. `scripts/Initialize-IdemFlowBackendIdentity.ps1` is what lands
 * on the identity. Two lists, one contract, and the failure mode when they drift is
 * silent: a report that lacks a read degrades or fails on a schedule nobody watches.
 *
 * So: every template that runs with the backend identity has an entry in the script,
 * each entry lists exactly its template's permissions, and the script's
 * -Automations choice offers every entry. An entry whose template writes is OptIn:
 * a run grants it only when -Automations names it.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const { getTemplate, getTemplateSummaries } = require("../automation-templates.cjs");

const script = readFileSync(
  fileURLToPath(new URL("../../../scripts/Initialize-IdemFlowBackendIdentity.ps1", import.meta.url)),
  "utf8",
);

/** The script's $AUTOMATION_PERMISSIONS entries: name, template id, permission names, OptIn. */
const entries = [
  ...script.matchAll(/Name\s*=\s*'([^']+)'\s*TemplateId\s*=\s*'([^']+)'\s*Permissions\s*=\s*@\(([\s\S]*?)\)([^}]*)\}/g),
].map((m) => ({
  name: m[1],
  templateId: m[2],
  permissions: [...m[3].matchAll(/'([^']+)'/g)].map((p) => p[1]).sort(),
  optIn: /OptIn\s*=\s*\$true/.test(m[4]),
}));

// Runs Live only with the backend identity, and its owner page needs it too, but it is
// not `requiresBackendIdentity`: that would take Run Now and its delegated Dry Run away.
const ALSO_SCRIPTED = ["app-owner-attestation"];

describe("Initialize-IdemFlowBackendIdentity.ps1", () => {
  it("parses the permission table (anchor — an unparsed table would prove nothing)", () => {
    expect(entries.length).toBeGreaterThanOrEqual(2);
  });

  it("covers every template that runs with the backend identity", () => {
    const backendTemplates = getTemplateSummaries()
      .filter((t: { requiresBackendIdentity: boolean }) => t.requiresBackendIdentity)
      .map((t: { id: string }) => t.id);
    expect(entries.map((e) => e.templateId).sort()).toEqual([...backendTemplates, ...ALSO_SCRIPTED].sort());
  });

  it("grants exactly each template's requiredPermissions", () => {
    for (const entry of entries) {
      expect(entry.permissions, entry.templateId).toEqual([...getTemplate(entry.templateId).requiredPermissions].sort());
    }
  });

  it("grants a template that writes only when -Automations names it", () => {
    for (const entry of entries) {
      expect(entry.optIn, entry.templateId).toBe(getTemplate(entry.templateId).readOnly !== true);
    }
  });

  it("offers every entry in -Automations", () => {
    const offered = script.match(/\[ValidateSet\(([^)]*)\)\]\s*\[string\[\]\]\$Automations/)?.[1] ?? "";
    for (const entry of entries) expect(offered, entry.name).toContain(`'${entry.name}'`);
  });
});

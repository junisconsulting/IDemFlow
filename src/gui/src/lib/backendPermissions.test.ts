/**
 * Tests for the backend identity's permission comparison
 * (src/lib/backendPermissions.ts): what the deployed automations need
 * versus what the identity's token carries.
 */

import { describe, it, expect } from "vitest";
import { compareBackendPermissions } from "@/lib/backendPermissions";

const TEMPLATES = [
  { id: "drift", name: "Drift Report", requiredPermissions: ["Policy.Read.All", "User.Read.All"] },
  { id: "guests", name: "Guest Cleanup", requiredPermissions: ["User.ReadWrite.All", "AuditLog.Read.All"] },
  { id: "unused", name: "Secret Cleanup", requiredPermissions: ["Application.ReadWrite.All"] },
  { id: "attestation", name: "Attestation", requiredPermissions: ["Application.ReadUpdate.All", "Directory.Read.All"] },
  { id: "watch", name: "Permission Watch", requiredPermissions: ["User.Read.All"] },
];

describe("compareBackendPermissions", () => {
  it("lists what the DEPLOYED automations need, with who needs it", () => {
    const { required } = compareBackendPermissions(
      ["Policy.Read.All"],
      [
        { name: "Drift report", templateId: "drift" },
        { name: "Drift report (copy)", templateId: "drift" },
      ],
      TEMPLATES,
    );

    // Application.ReadWrite.All belongs to an undeployed template — not required.
    expect(required.map((r) => r.permission)).toEqual(["Policy.Read.All", "User.Read.All"]);
    expect(required[0]).toMatchObject({
      status: "granted",
      neededBy: ["Drift report", "Drift report (copy)"],
    });
    expect(required[1].status).toBe("missing");
  });

  it("counts the ReadWrite sibling as covering a read, and does not list it as extra", () => {
    const { required, extra } = compareBackendPermissions(
      ["Policy.Read.All", "User.ReadWrite.All"],
      [{ name: "Drift report", templateId: "drift" }],
      TEMPLATES,
    );

    expect(required.find((r) => r.permission === "User.Read.All")).toMatchObject({
      status: "granted-broader",
      coveredBy: "User.ReadWrite.All",
      broaderThanNeeded: true,
    });
    expect(extra).toEqual([]);
  });

  it("counts Application.ReadWrite.All as covering Application.ReadUpdate.All, flagged as broader than needed", () => {
    const { required, extra } = compareBackendPermissions(
      ["Application.ReadWrite.All", "Directory.Read.All"],
      [{ name: "Attestation", templateId: "attestation" }],
      TEMPLATES,
    );

    expect(required.find((r) => r.permission === "Application.ReadUpdate.All")).toMatchObject({
      status: "granted-broader",
      coveredBy: "Application.ReadWrite.All",
      broaderThanNeeded: true,
    });
    expect(extra).toEqual([]);
  });

  it("does not call the covering permission broader than needed while another automation needs it", () => {
    const { required } = compareBackendPermissions(
      ["Application.ReadWrite.All", "Directory.Read.All"],
      [
        { name: "Attestation", templateId: "attestation" },
        { name: "Secrets", templateId: "unused" },
      ],
      TEMPLATES,
    );

    expect(required.find((r) => r.permission === "Application.ReadUpdate.All")?.broaderThanNeeded).toBe(false);
  });

  it("does not guess other broader permissions — Directory.Read.All is not a match", () => {
    const { required, prepared } = compareBackendPermissions(
      ["Policy.Read.All", "Directory.Read.All"],
      [{ name: "Drift report", templateId: "drift" }],
      TEMPLATES,
    );

    expect(required.find((r) => r.permission === "User.Read.All")?.status).toBe("missing");
    // Not swallowed as covering: it is still listed, for the template that needs it by name.
    expect(prepared.map((p) => p.permission)).toEqual(["Directory.Read.All"]);
  });

  it("calls a grant that only an undeployed template needs prepared, naming every such template", () => {
    const { prepared, extra } = compareBackendPermissions(
      ["Policy.Read.All", "User.Read.All", "Directory.Read.All"],
      [],
      TEMPLATES,
    );

    expect(prepared).toEqual([
      { permission: "Directory.Read.All", tier: "t2", preparedFor: ["Attestation"] },
      { permission: "Policy.Read.All", tier: "t2", preparedFor: ["Drift Report"] },
      { permission: "User.Read.All", tier: "t2", preparedFor: ["Drift Report", "Permission Watch"] },
    ]);
    expect(extra).toEqual([]);
  });

  it("counts a ReadWrite sibling as prepared for a template that needs the read, most privileged first", () => {
    const { prepared, extra } = compareBackendPermissions(["Policy.ReadWrite.All", "Application.ReadWrite.All"], [], TEMPLATES);

    expect(prepared.map((p) => [p.permission, p.preparedFor])).toEqual([
      ["Application.ReadWrite.All", ["Attestation", "Secret Cleanup"]],
      ["Policy.ReadWrite.All", ["Drift Report"]],
    ]);
    expect(extra).toEqual([]);
  });

  it("never names a deployed template as prepared-for, so a broader sibling it does not use is extra", () => {
    // Wave 1, 2026-12-04: User.ReadWrite.All was listed as "not set up yet" for a deployed drift report.
    const { prepared, extra } = compareBackendPermissions(
      ["Policy.Read.All", "User.Read.All", "User.ReadWrite.All"],
      [{ name: "Nightly drift", templateId: "drift" }],
      TEMPLATES,
    );

    expect(prepared).toEqual([{ permission: "User.ReadWrite.All", tier: "t1", preparedFor: ["Guest Cleanup", "Permission Watch"] }]);
    expect(extra).toEqual([]);

    const onlyDrift = compareBackendPermissions(
      ["Policy.Read.All", "User.Read.All", "Policy.ReadWrite.All"],
      [{ name: "Nightly drift", templateId: "drift" }],
      TEMPLATES,
    );
    expect(onlyDrift.prepared).toEqual([]);
    expect(onlyDrift.extra.map((e) => e.permission)).toEqual(["Policy.ReadWrite.All"]);
  });

  it("lists grants no template needs with the mail warning first, then by tier", () => {
    // Tiers from the tier data; Exchange.ManageAsApp is not a Microsoft Graph permission it lists.
    const { prepared, extra } = compareBackendPermissions(
      ["Exchange.ManageAsApp", "User.Read.All", "Mail.Send", "RoleManagement.ReadWrite.Directory", "Sites.Read.All"],
      [],
      TEMPLATES,
    );

    expect(extra.map((e) => [e.permission, e.tier])).toEqual([
      ["Mail.Send", "t1"],
      ["RoleManagement.ReadWrite.Directory", "t0"],
      ["Sites.Read.All", "t1"],
      ["Exchange.ManageAsApp", null],
    ]);
    expect(extra[0].warning).toMatch(/voids/);
    expect(prepared.map((p) => p.permission)).toEqual(["User.Read.All"]);
  });

  it("requires nothing when no automation is deployed", () => {
    expect(compareBackendPermissions(["Policy.Read.All"], [], TEMPLATES).required).toEqual([]);
  });
});

describe("compareBackendPermissions — incomplete template data", () => {
  it("names the automations whose template is unknown, so nothing may be called unused", () => {
    // The template list failed to load: every deployed automation is unresolved.
    const result = compareBackendPermissions(
      ["User.ReadWrite.All"],
      [{ name: "Guest cleanup", templateId: "guests" }],
      [],
    );

    expect(result.unresolved).toEqual(["Guest cleanup"]);
    expect(result.required).toEqual([]);
  });
});

/**
 * Tenant documentation diagrams (src/lib/baselines/tenantDocumentation/diagrams).
 *
 * What is pinned: the same policy draws the same bytes, whatever order Graph
 * listed its ids in; include/exclude, block, report-only and off read as the
 * visualizer drew them; an id without a name shows "unresolved" and the raw
 * id; tenant text reaches the SVG only as escaped text nodes, never an
 * attribute, and never trips the SVG gate; no date and no group member count;
 * a long list draws 40 entries and is cut into parts between bands; the
 * cross-tenant table and drawing say the same; a status badge is green,
 * amber or grey by its text, named by its slug, drawn once per distinct text
 * as a 40 px high PNG, and a badge that fails is listed instead of thrown.
 */
import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";
import {
  caPolicyRefs,
  crossTenantTable,
  DIAGRAM_WIDTH,
  renderTenantDocDiagram,
  statusBadgeFileName,
  statusBadgeSvg,
  type DiagramNames,
} from "@/lib/baselines/tenantDocumentation/diagrams";
import { applyNames, buildModel } from "@/lib/baselines/tenantDocumentation/diagrams/caModel";
import { COLOR } from "@/lib/baselines/tenantDocumentation/diagrams/svg";

const { checkSvg, svgToPng } = createRequire(import.meta.url)("../tenant-docs-pictures.cjs");
const { drawBadges } = createRequire(import.meta.url)("../tenant-docs-diagrams.cjs");

/** The tests' text measure: 0.55 × font size per character. */
const measure = (text: string, size: number) => text.length * 0.55 * size;
const G = (n: number, prefix = "1") => `${prefix.repeat(8)}-0000-4000-8000-${String(n).padStart(12, "0")}`;

const BG1 = G(1);
const BG2 = G(2);
const GROUP = G(3);
const APP = G(4);
const LOC = G(5);
const ROLE = "62e90394-69f5-4237-9190-012177145e10";

const POLICY = {
  id: G(9, "a"),
  displayName: "CA001 Require MFA",
  state: "enabled",
  createdDateTime: "2026-01-02T03:04:05Z",
  modifiedDateTime: "2026-02-03T04:05:06Z",
  conditions: {
    users: { includeUsers: ["All"], excludeUsers: [BG2, BG1], excludeGroups: [GROUP], includeRoles: [] },
    applications: { includeApplications: ["All"], excludeApplications: [APP] },
    locations: { includeLocations: ["All"], excludeLocations: [LOC] },
    clientAppTypes: ["all"],
  },
  grantControls: {
    operator: "OR",
    builtInControls: ["mfa"],
    termsOfUse: [G(7), G(8)],
    authenticationStrength: { displayName: "Phishing-resistant MFA", allowedCombinations: ["windowsHelloForBusiness", "fido2"] },
  },
  sessionControls: { signInFrequency: { isEnabled: true, type: "hours", value: 4 } },
};

const NAMES: DiagramNames = {
  [`object:${BG1}`]: { text: "Break Glass 1", detail: "bg1@contoso.example" },
  [`object:${BG2}`]: { text: "Break Glass 2", detail: "bg2@contoso.example" },
  [`object:${GROUP}`]: { text: "grp-ca-exclude-breakglass", detail: "5 transitive members" },
  [`app:${APP}`]: { text: "Office 365 Exchange Online", detail: APP },
  [`location:${LOC}`]: { text: "Head office" },
};

/** The one SVG of a diagram that has a single part. */
function draw(policy: unknown, names: DiagramNames = NAMES): string {
  const { parts } = renderTenantDocDiagram({ kind: "ca-policy", policy, names }, measure);
  return parts.map((p) => p.svg).join("\n");
}

/** Every attribute value of an SVG string. */
function attributeValues(svg: string): string[] {
  return [...svg.matchAll(/\s[\w:-]+="([^"]*)"/g)].map((m) => m[1]);
}

/** The text content of an SVG string, entity references decoded. */
function textContent(svg: string): string {
  return svg
    .replace(/<\/tspan><tspan[^>]*>/g, "")
    .replace(/<[^>]*>/g, "\n")
    .replace(/&#61;/g, "=").replace(/&#40;/g, "(").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&amp;/g, "&");
}

describe("Conditional Access diagram", () => {
  it("draws the same bytes twice and for ids in another order, with no date and no member count", () => {
    const a = draw(POLICY);
    expect(draw(POLICY)).toBe(a);
    const shuffled = structuredClone(POLICY);
    shuffled.conditions.users.excludeUsers.reverse();
    shuffled.grantControls.authenticationStrength.allowedCombinations.reverse();
    expect(draw(shuffled)).toBe(a);
    expect(a).not.toMatch(/\d{4}-\d{2}-\d{2}/);
    expect(a).not.toContain("transitive member");
    expect(a.startsWith('<svg xmlns="http://www.w3.org/2000/svg" width="1200"')).toBe(true);
    expect(a).toContain("<title>Conditional Access policy: CA001 Require MFA</title>");
  });

  it("shows include and exclude, the state chip, names, details and the sorted exclusions", () => {
    const text = textContent(draw(POLICY));
    expect(text).toContain("On: enforced");
    // An enforced policy's Grant band carries no state note.
    expect(text).not.toContain("unrecognised");
    for (const s of ["All users", "Break Glass 1", "bg1@contoso.example", "grp-ca-exclude-breakglass", "Office 365 Exchange Online",
      "Locations: Any network or location except Head office", "2 terms of use", "Phishing-resistant MFA", "Every 4 hours",
      "Passkeys (FIDO2)", "Require one of the selected controls", "Excluded", "2 users", "1 group"]) {
      expect(text).toContain(s);
    }
    expect(text.indexOf("Break Glass 1")).toBeLessThan(text.indexOf("Break Glass 2"));
    // The combinations are sorted by their label: Passkeys before Windows Hello.
    expect(text.indexOf("Passkeys (FIDO2)")).toBeLessThan(text.lastIndexOf("Windows Hello"));
  });

  it("draws the Exclude side tinted, its muted lines in the blocked ink (visuals spec 43)", () => {
    const svg = draw(POLICY);
    expect(svg).toContain(`fill="${COLOR.riskTint}"`);
    expect(svg).toMatch(new RegExp(`fill="${COLOR.risk}"><tspan[^>]*>2 users</tspan>`));
  });

  it("a block policy ends at a red Block station that always exits to Blocked", () => {
    const text = textContent(draw({ ...POLICY, grantControls: { operator: "OR", builtInControls: ["block"] }, sessionControls: null }));
    expect(text).toContain("Block access");
    expect(text).toContain("Always");
    expect(text).toContain("Blocked");
    expect(text).not.toContain("To the target resources");
  });

  it("report-only and off say what would happen", () => {
    const reportOnly = textContent(draw({ ...POLICY, state: "enabledForReportingButNotEnforced" }));
    expect(reportOnly).toContain("Report-only: evaluated, not enforced");
    expect(reportOnly).toContain("Would be blocked (report-only, not enforced)");
    expect(reportOnly).toContain("Would get access");
    const off = textContent(draw({ ...POLICY, state: "disabled" }));
    expect(off).toContain("Off: not evaluated");
    expect(off).toContain("(off, not evaluated)");
  });

  it("an id without a name shows its reason, the unresolved tag and the raw id", () => {
    const names = { ...NAMES, [`app:${APP}`]: { unresolved: "no service principal in this tenant" } };
    delete (names as Record<string, unknown>)[`location:${LOC}`];
    const text = textContent(draw({ ...POLICY, conditions: { ...POLICY.conditions, users: { includeRoles: [ROLE] } } }, names));
    expect(text).toContain("No service principal in this tenant");
    expect(text).toContain("Not read");
    expect(text).toContain("unresolved");
    expect(text).toContain(APP);
    expect(text).toContain(LOC);
    expect(text).toContain(ROLE);
  });

  it("tenant text is an escaped text node only and never trips the SVG gate", () => {
    const hostile = `x onload=alert(1) <b>&"'</b> ]]> url(http://e) | *a* _b_ [c](d) #`;
    const policy = { ...POLICY, displayName: hostile };
    const svg = draw(policy, { ...NAMES, [`object:${BG1}`]: { text: hostile, detail: hostile } });
    expect(textContent(svg)).toContain(hostile);
    for (const raw of ["onload=", "<b>", "]]>", "url(", "alert("]) expect(svg).not.toContain(raw);
    for (const value of attributeValues(svg)) expect(value).not.toMatch(/onload|alert|contoso|Break Glass|Head office/);
    expect(checkSvg(svg, 1_000_000)).toBeNull();
    const png: Buffer = svgToPng(svg, { width: 1200, maxLength: 1_000_000 });
    expect(png.subarray(1, 4).toString()).toBe("PNG");
  });

  it("a control character in a name becomes U+FFFD and the SVG still rasterises", () => {
    const svg = draw({ ...POLICY, displayName: "CA\u0001 x" });
    expect(svg).toContain("CA� x");
    expect(svg).not.toContain("\u0001");
    const png: Buffer = svgToPng(svg, { width: DIAGRAM_WIDTH, maxLength: 1_000_000 });
    expect(png.subarray(1, 4).toString()).toBe("PNG");
  });

  it("an authentication strength's own entries stay directly after it, whatever their text", () => {
    const policy = { ...POLICY, grantControls: { operator: "OR", builtInControls: ["mfa"],
      authenticationStrength: { id: "x", displayName: "Strong", allowedCombinations: ["fido2"], zzNew: "z" }, aaUnknown: "a" } };
    const grant = applyNames(buildModel(policy), NAMES).cards[3].grant;
    expect(grant.map((e) => [e.label, e.text, Boolean(e.part)])).toEqual([
      ["Grant", "Require multifactor authentication", false],
      ["Authentication strength", "Strong", false],
      ["Unrecognised", "z", true],
      ["Unrecognised", "a", false],
    ]);
  });

  it("never draws text under 12 px, and every text colour reaches 4.5:1 where it is drawn", () => {
    const svg = draw(POLICY);
    for (const m of svg.matchAll(/font-size="(\d+)"/g)) expect(Number(m[1])).toBeGreaterThanOrEqual(12);
    const lum = (hex: string) => {
      const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    const contrast = (a: string, b: string) => (Math.max(lum(a), lum(b)) + 0.05) / (Math.min(lum(a), lum(b)) + 0.05);
    const drawnOn: [string, string[]][] = [
      [COLOR.canvas, [COLOR.text, COLOR.title, COLOR.muted, COLOR.accent, COLOR.ok, COLOR.warn, COLOR.risk]],
      [COLOR.card, [COLOR.text, COLOR.title, COLOR.muted, COLOR.accent, COLOR.ok, COLOR.warn, COLOR.risk]],
      [COLOR.riskTint, [COLOR.text, COLOR.warn, COLOR.risk]],
      [COLOR.okTint, [COLOR.text, COLOR.title, COLOR.muted, COLOR.ok, COLOR.warn]],
      [COLOR.warnTint, [COLOR.warn]],
    ];
    for (const [bg, inks] of drawnOn) for (const ink of inks) expect(contrast(ink, bg), `${ink} on ${bg}`).toBeGreaterThanOrEqual(4.5);
  });

  it("lists every reference once, sorted by kind then id; terms of use are counted, not resolved", () => {
    expect(caPolicyRefs(POLICY)).toEqual([
      { kind: "app", id: APP },
      { kind: "group", id: GROUP },
      { kind: "location", id: LOC },
      { kind: "user", id: BG1 },
      { kind: "user", id: BG2 },
    ]);
  });

  it("a 300-user exclusion draws 40 entries, counts the rest and is cut between bands", () => {
    const users = Array.from({ length: 300 }, (_, i) => G(i + 100, "b"));
    const names: DiagramNames = Object.fromEntries(users.map((id, i) => [`object:${id}`, { text: `User ${String(i).padStart(3, "0")}`, detail: `user${i}@contoso.example` }]));
    const { parts } = renderTenantDocDiagram({ kind: "ca-policy", policy: { ...POLICY, conditions: { ...POLICY.conditions, users: { includeUsers: ["All"], excludeUsers: users } } }, names }, measure);
    const all = parts.map((p) => p.svg).join("");
    expect(textContent(all)).toContain("+ 260 more not drawn");
    expect(textContent(all)).toContain("300 users");
    expect(all).toContain("User 039");
    expect(all).not.toContain("User 040<");
    expect(parts.length).toBeGreaterThan(1);
    for (const p of parts) {
      expect(p.height).toBeLessThanOrEqual(2100);
      expect(p.svg).toMatch(new RegExp(`^<svg [^>]*height="${p.height}" viewBox="0 \\d+(\\.\\d+)? 1200 ${p.height}"><title>`));
      expect(p.svg).toContain(`fill="${COLOR.canvas}"`);
    }
  });

  it("a large policy (100 users, 50 groups, 30 apps) stays within the SVG limits", () => {
    const ids = (n: number, p: string) => Array.from({ length: n }, (_, i) => G(i, p));
    const [users, groups, apps] = [ids(100, "c"), ids(50, "d"), ids(30, "e")];
    const names: DiagramNames = Object.fromEntries([
      ...users.map((id, i) => [`object:${id}`, { text: `User ${i}`, detail: `user${i}@contoso.example` }]),
      ...groups.map((id, i) => [`object:${id}`, { text: `grp-team-${i}` }]),
      ...apps.map((id, i) => [`app:${id}`, { text: `App ${i}`, detail: id }]),
    ]);
    const policy = { ...POLICY, conditions: { ...POLICY.conditions, users: { includeUsers: users, includeGroups: groups }, applications: { includeApplications: apps } } };
    const { parts } = renderTenantDocDiagram({ kind: "ca-policy", policy, names }, measure);
    for (const p of parts) {
      expect(p.height).toBeLessThanOrEqual(2100);
      expect(checkSvg(p.svg, 1_000_000)).toBeNull();
    }
    expect(textContent(parts.map((p) => p.svg).join(""))).toContain("+ 110 more not drawn");
  });
});

describe("cross-tenant access diagram", () => {
  const DEFAULTS = {
    b2bCollaborationInbound: {
      usersAndGroups: { accessType: "allowed", targets: [{ target: "AllUsers", targetType: "user" }] },
      applications: { accessType: "allowed", targets: [{ target: "AllApplications", targetType: "application" }] },
    },
    b2bCollaborationOutbound: {
      usersAndGroups: { accessType: "allowed", targets: [{ target: G(1), targetType: "group" }] },
      applications: { accessType: "allowed", targets: [{ target: "AllApplications", targetType: "application" }] },
    },
    b2bDirectConnectInbound: {
      usersAndGroups: { accessType: "blocked", targets: [{ target: "AllUsers", targetType: "user" }] },
      applications: { accessType: "blocked", targets: [{ target: "AllApplications", targetType: "application" }] },
    },
    inboundTrust: { isMfaAccepted: true, isCompliantDeviceAccepted: false },
  };

  it("the table says per kind and direction what the drawing shows", () => {
    const table = crossTenantTable(DEFAULTS);
    expect(table.columns).toEqual(["Setting", "Inbound (from other tenants)", "Outbound (to other tenants)"]);
    expect(table.rows).toEqual([
      ["B2B collaboration", "Allowed", "Users and groups: Allowed for selected; applications: Allowed"],
      ["B2B direct connect", "Blocked", "Not set"],
      ["Accepts MFA from other tenants", "Yes", "Not applicable"],
      ["Accepts compliant devices from other tenants", "No", "Not applicable"],
      ["Accepts Microsoft Entra hybrid joined devices from other tenants", "Not set", "Not applicable"],
    ]);
    const { parts } = renderTenantDocDiagram({ kind: "cross-tenant", policy: DEFAULTS }, measure);
    expect(parts).toHaveLength(1);
    const text = textContent(parts[0].svg);
    for (const row of table.rows) for (const cell of row.filter((c) => c !== "Not applicable")) expect(text).toContain(cell);
    expect(parts[0].svg).toContain(`fill="${COLOR.ok}"`);
    expect(parts[0].svg).toContain(`fill="${COLOR.risk}"`);
    expect(parts[0].svg).toBe(renderTenantDocDiagram({ kind: "cross-tenant", policy: DEFAULTS }, measure).parts[0].svg);
    expect(parts[0].svg).toContain("organization-specific setting.");
    expect(checkSvg(parts[0].svg, 1_000_000)).toBeNull();
  });

  it("a missing or odd policy reads Not set everywhere", () => {
    for (const policy of [null, {}, { b2bDirectConnectOutbound: "x" }]) {
      expect(crossTenantTable(policy).rows.map((r) => r[1])).toEqual(["Not set", "Not set", "Not set", "Not set", "Not set"]);
    }
  });
});

describe("status badges", () => {
  it("names the file by the status slug", () => {
    expect(statusBadgeFileName("In sync")).toBe("status-in-sync.png");
    expect(statusBadgeFileName("3 deviations")).toBe("status-3-deviations.png");
    expect(statusBadgeFileName("Not available: Entra ID P2 missing")).toBe("status-not-available-entra-id-p2-missing.png");
    expect(statusBadgeFileName(" -Odd__ text!! ")).toBe("status-odd-text.png");
  });

  it("is green in sync, amber for deviations and grey otherwise, and fits its text", () => {
    expect(statusBadgeSvg("In sync", measure)).toContain(`fill="${COLOR.okTint}"`);
    expect(statusBadgeSvg("In sync", measure)).toContain(`fill="${COLOR.ok}"`);
    for (const text of ["1 deviation", "12 deviations"]) expect(statusBadgeSvg(text, measure)).toContain(`fill="${COLOR.warnTint}"`);
    for (const text of ["Not fully checked", "Not read", "Not available: Entra ID P2 missing"]) {
      const svg = statusBadgeSvg(text, measure);
      expect(svg).toContain(`fill="${COLOR.canvas}"`);
      expect(svg).not.toContain(COLOR.okTint);
      expect(svg).not.toContain(COLOR.warnTint);
    }
    const svg = statusBadgeSvg("Not fully checked", measure);
    const width = Number(/width="(\d+)"/.exec(svg)?.[1]);
    expect(width).toBeGreaterThanOrEqual(measure("Not fully checked", 18) + 32);
    expect(svg).toMatch(/^<svg [^>]*height="40"/);
    expect(textContent(svg)).toContain("Not fully checked");
    expect(checkSvg(svg)).toBeNull();
  });

  it("drawBadges draws each distinct text once as a 40 px high PNG", async () => {
    const engine = { statusBadgeSvg, statusBadgeFileName };
    const result = await drawBadges({ engine, statusTexts: ["In sync", "2 deviations", "In sync", "Not fully checked"] });
    expect(result.names).toEqual({
      "In sync": "status-in-sync.png",
      "2 deviations": "status-2-deviations.png",
      "Not fully checked": "status-not-fully-checked.png",
    });
    expect(Object.keys(result.files).sort()).toEqual(["status-2-deviations.png", "status-in-sync.png", "status-not-fully-checked.png"]);
    const png: Buffer = result.files["status-in-sync.png"];
    expect(png.subarray(1, 4).toString("ascii")).toBe("PNG");
    expect(png.readUInt32BE(20)).toBe(40); // IHDR height
  });

  it("drawBadges leaves out a badge that cannot be drawn and keeps the others", async () => {
    const engine = {
      statusBadgeFileName,
      statusBadgeSvg: (text: string, m: typeof measure) => (text === "Broken" ? "<svg" : statusBadgeSvg(text, m)),
    };
    const result = await drawBadges({ engine, statusTexts: ["Broken", "In sync"] });
    expect(Object.keys(result.names)).toEqual(["In sync"]);
    expect(Object.keys(result.files)).toEqual(["status-in-sync.png"]);
  });
});

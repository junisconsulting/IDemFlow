/**
 * Tenant documentation diagrams: the cross-tenant access defaults as a
 * direction diagram (visuals spec 19) and its text twin (spec 39, 45).
 *
 * Reads the Graph `crossTenantAccessPolicyConfigurationDefault`:
 * `b2bCollaborationInbound|Outbound` and `b2bDirectConnectInbound|Outbound`
 * (each `usersAndGroups` and `applications` with `accessType` + `targets`) and
 * `inboundTrust`. Both the table and the drawing come from `crossTenantFacts`,
 * so they cannot disagree. Fixed size, one part.
 */

import { splitIntoParts, type DiagramParts } from "@/lib/baselines/tenantDocumentation/diagrams/caLayout";
import { COLOR, arrowNode, textNode, type MeasureText, type SvgNode } from "@/lib/baselines/tenantDocumentation/diagrams/svg";

type Tone = "ok" | "warn" | "risk" | "none";
interface Cell { text: string; tone: Tone }
type Obj = Record<string, unknown>;

const NOT_SET: Cell = { text: "Not set", tone: "none" };
const KINDS = [["B2B collaboration", "b2bCollaboration"], ["B2B direct connect", "b2bDirectConnect"]] as const;
const TRUST = [
  ["Accepts MFA from other tenants", "isMfaAccepted"],
  ["Accepts compliant devices from other tenants", "isCompliantDeviceAccepted"],
  ["Accepts Microsoft Entra hybrid joined devices from other tenants", "isHybridAzureADJoinedDeviceAccepted"],
] as const;
const INK: Readonly<Record<Tone, string>> = { ok: COLOR.ok, warn: COLOR.warn, risk: COLOR.risk, none: COLOR.muted };
const ALL_TARGETS = ["AllUsers", "AllApplications"];

/** A value as an object to read from, or an empty one. */
function obj(v: unknown): Obj {
  return v !== null && typeof v === "object" && !Array.isArray(v) ? (v as Obj) : {};
}

/**
 * The word of one access setting: "Allowed" / "Blocked" for all users or
 * applications, "… for selected" when it names targets, "Not set" otherwise.
 */
function accessCell(value: unknown): Cell {
  const { accessType, targets } = obj(value);
  if (accessType !== "allowed" && accessType !== "blocked") return NOT_SET;
  const word = accessType === "allowed" ? "Allowed" : "Blocked";
  const list = Array.isArray(targets) ? targets : [];
  const all = list.length > 0 && list.every((t) => ALL_TARGETS.includes(obj(t).target as string));
  return all ? { text: word, tone: accessType === "allowed" ? "ok" : "risk" } : { text: `${word} for selected`, tone: "warn" };
}

/** One B2B kind in one direction: one word when users and applications agree, else both (spec 45). */
function directionCell(value: unknown): Cell {
  const users = accessCell(obj(value).usersAndGroups);
  const apps = accessCell(obj(value).applications);
  if (users.text === apps.text) return users;
  return { text: `Users and groups: ${users.text}; applications: ${apps.text}`, tone: "warn" };
}

/** An inbound-trust switch as Yes, No or Not set. */
function trustCell(value: unknown): Cell {
  return value === true ? { text: "Yes", tone: "none" } : value === false ? { text: "No", tone: "none" } : NOT_SET;
}

/** The facts the table and the drawing both show: per B2B kind both directions, and the inbound trust. */
function crossTenantFacts(policy: unknown) {
  const p = obj(policy);
  return {
    kinds: KINDS.map(([setting, key]) => ({ setting, inbound: directionCell(p[`${key}Inbound`]), outbound: directionCell(p[`${key}Outbound`]) })),
    trust: TRUST.map(([setting, key]) => ({ setting, value: trustCell(obj(p.inboundTrust)[key]) })),
  };
}

/** The cross-tenant text twin (visuals spec 39), same derivation as the drawing. */
export function crossTenantTable(policy: unknown): { columns: string[]; rows: string[][] } {
  const { kinds, trust } = crossTenantFacts(policy);
  return {
    columns: ["Setting", "Inbound (from other tenants)", "Outbound (to other tenants)"],
    rows: [
      ...kinds.map((k) => [k.setting, k.inbound.text, k.outbound.text]),
      ...trust.map((t) => [t.setting, t.value.text, "Not applicable"]),
    ],
  };
}

const PAD = 16;
const BOX_W = 260;
const ROW_H = 184;
const TOP = 56;
const RIGHT_X = 1200 - PAD - BOX_W;

/**
 * The direction diagram: "This tenant" on the left with its inbound trust,
 * "Any other tenant" on the right, and per B2B kind an outbound arrow to the
 * right and an inbound arrow to the left, each with its word in its colour.
 */
export function renderCrossTenant(policy: unknown, measure: MeasureText): DiagramParts {
  const { kinds, trust } = crossTenantFacts(policy);
  const bottom = TOP + kinds.length * ROW_H;
  const nodes: SvgNode[] = [
    textNode(PAD, PAD, "Cross-tenant access defaults", { size: 16, weight: 500, fill: COLOR.title, width: 1200 - 2 * PAD }, measure).node,
  ];
  for (const [x, title] of [[PAD, "This tenant"], [RIGHT_X, "Any other tenant"]] as const) {
    nodes.push(
      { tag: "rect", attrs: { x, y: TOP, width: BOX_W, height: bottom - TOP, rx: 10, fill: COLOR.card, stroke: COLOR.line } },
      textNode(x + 16, TOP + 16, title, { size: 16, weight: 500, fill: COLOR.title, width: BOX_W - 32 }, measure).node,
    );
  }
  // The default policy has no partner of its own: say whom "Any other tenant" means (visuals spec 52)
  nodes.push(
    textNode(RIGHT_X + 16, TOP + 56, "These defaults apply to every tenant without an organization-specific setting.", { size: 12, fill: COLOR.muted, width: BOX_W - 32, words: true }, measure).node,
  );
  let y = TOP + 56;
  nodes.push(textNode(PAD + 16, y, "Inbound trust", { size: 12, weight: 500, fill: COLOR.muted, width: BOX_W - 32 }, measure).node);
  y += 22;
  for (const t of trust) {
    const line = textNode(PAD + 16, y, `${t.setting}: ${t.value.text}`, { size: 12, width: BOX_W - 32, words: true }, measure);
    nodes.push(line.node);
    y += line.height + 8;
  }
  const textX = PAD + BOX_W + 24;
  const textW = RIGHT_X - textX - 24;
  kinds.forEach((k, i) => {
    const r = TOP + i * ROW_H;
    if (i) nodes.push({ tag: "rect", attrs: { x: PAD + BOX_W, y: r, width: RIGHT_X - PAD - BOX_W, height: 1, fill: COLOR.line } });
    nodes.push(textNode(textX, r + 14, k.setting, { size: 16, weight: 500, fill: COLOR.title, width: textW }, measure).node);
    const directions = [["Outbound (to other tenants)", k.outbound, PAD + BOX_W + 4, RIGHT_X - 4], ["Inbound (from other tenants)", k.inbound, RIGHT_X - 4, PAD + BOX_W + 4]] as const;
    directions.forEach(([label, cell, from, to], j) => {
      const d = r + 44 + j * 68;
      nodes.push(
        textNode(textX, d, label, { size: 12, weight: 500, fill: COLOR.muted, width: textW }, measure).node,
        textNode(textX, d + 18, cell.text, { size: 12, weight: 500, fill: INK[cell.tone], width: textW, maxLines: 1 }, measure).node,
        arrowNode(from, d + 48, to, d + 48, INK[cell.tone]),
      );
    });
  });
  return splitIntoParts("Cross-tenant access defaults: what this tenant allows to and from any other tenant, and which claims of other tenants it trusts",
    [{ nodes, top: 0, bottom }]);
}

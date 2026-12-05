/**
 * Tenant documentation diagrams: the "At a glance" flow of a Conditional
 * Access policy.
 *
 * Ported from junis's Conditional Access visualizer (junis-owned, relicensed
 * AGPL-3.0-only), `src/content/flow.js`. The policy as stations from left to
 * right, Users → Resources → Conditions → Grant → Access, with a grey exit
 * where the policy stops applying and a red one where it blocks. Every entry
 * is named or counted; the full lists stay in the bands below it.
 */

import type { IconName } from "@/lib/baselines/tenantDocumentation/diagrams/icons";
import { GENERIC_LABELS, OPERATOR_LINES, heading, type CaModel, type Entry, type GrantCard, type ScopeCard } from "@/lib/baselines/tenantDocumentation/diagrams/caModel";
import { COLOR, arrowNode, iconNode, tagNodes, textNode, type MeasureText, type SvgNode } from "@/lib/baselines/tenantDocumentation/diagrams/svg";

const PAD = 16;
const GAP = 12;
const STATION_GAP = 22;
const MAX_NAMES = 3;
const NOT_APPLIED = "This policy does not apply. Other policies decide.";
// What a state that is not On adds to the outcomes.
const OUTCOME_NOTES: Readonly<Record<string, string>> = { "Report-only": "(report-only, not enforced)", Off: "(policy is off)" };
// A condition's icon, by its label; any other condition gets the Conditions icon.
const CONDITION_ICONS: Readonly<Record<string, IconName>> = {
  "User risk": "shieldError", "Sign-in risk": "shieldError", "Insider risk": "shieldError", "Service principal risk": "shieldError",
  "Agent risk": "shieldError", "Device platforms": "laptop", "Device filter": "laptop", Devices: "laptop", "Device state": "laptop",
  Locations: "location", "Client apps": "window",
};

interface Line { text: string; weight?: 400 | 500; muted?: boolean; warn?: boolean; builtIn?: boolean; icon?: IconName | null }
interface Station {
  icon: IconName;
  title: string;
  tone?: "risk" | "ok";
  lines: Line[];
  warn?: string | null;
  exit?: { to: "notApplied" | "blocked"; lines: Line[] } | null;
}

/** Whether an entry can be named: not unresolved and not Unrecognised. */
function named(e: Entry): boolean {
  return !e.unresolved && e.label !== "Unrecognised";
}

/** The warn line for the entries that are only counted: "1 unresolved, 2 unrecognised", or null. */
function counted(entries: Entry[]): string | null {
  const n = (f: (e: Entry) => boolean) => entries.filter(f).length;
  const parts: [number, string][] = [[n((e) => Boolean(e.unresolved)), "unresolved"], [n((e) => e.label === "Unrecognised"), "unrecognised"]];
  return parts.filter(([k]) => k).map(([k, word]) => `${k} ${word}`).join(", ") || null;
}

/**
 * The lines naming a list: each run's heading as in the bands, at most
 * MAX_NAMES names in all, then how many more are listed below, and a warn
 * line counting what it cannot name.
 */
function summary(entries: Entry[]): Line[] {
  const lines: Line[] = [];
  let shown = 0;
  let hidden = 0;
  entries.forEach((e, i) => {
    const head = heading(entries, i);
    if (head) lines.push({ text: head, weight: 500 });
    if (!named(e)) return;
    if (shown < MAX_NAMES) {
      lines.push({ text: e.text, builtIn: e.builtIn });
      shown++;
    } else hidden++;
  });
  if (hidden) lines.push({ text: `+ ${hidden} more, listed below`, muted: true });
  const warn = counted(entries);
  if (warn) lines.push({ text: warn, icon: "warning", warn: true });
  return lines;
}

/** Users or Resources: what it includes, and a grey exit for everyone it leaves out. */
function scopeStation(card: ScopeCard, title: string, icon: IconName, all: string, others: string): Station {
  const exit: Line[] = [];
  if (!card.include.some((e) => e.builtIn && e.text === all)) exit.push({ text: others, weight: 500, muted: true });
  if (card.exclude.length) exit.push({ text: "Excluded", weight: 500 }, ...summary(card.exclude));
  return { icon, title, lines: summary(card.include), exit: exit.length ? { to: "notApplied", lines: exit } : null };
}

/** The Users icon: a key for roles only, one person for users only, else people. */
function usersIcon(include: Entry[]): IconName {
  if (include.length && include.every((e) => e.label === "Role")) return "personKey";
  return include.length && include.every((e) => e.label === "User" && !e.builtIn) ? "person" : "people";
}

/** Names of a few entries in a sentence, then the count of those it cannot name: "A, B, C and 2 more, 1 unresolved". */
function names(entries: Entry[]): string {
  const list = entries.filter(named);
  const more = list.length - MAX_NAMES;
  const text = list.slice(0, MAX_NAMES).map((e) => e.text).join(", ") + (more > 0 ? ` and ${more} more` : "");
  return [text, counted(entries)].filter(Boolean).join(", ");
}

/**
 * Conditions: one line per condition, included values except excluded ones,
 * an Unrecognised value counted in the line of the condition it belongs to;
 * "any" only for a side that holds nothing. A line of "any" values without an
 * exclusion restricts nothing and is muted.
 */
function conditionsStation(card: ScopeCard): Station {
  const all = [...card.include, ...card.exclude];
  const of = (e: Entry) => e.of || e.label;
  const lines: Line[] = [...new Set(all.map(of).filter((label) => label !== "Unrecognised"))].map((label) => {
    const [inc, exc] = [card.include, card.exclude].map((side) => side.filter((e) => of(e) === label));
    const text = label.endsWith("filter")
      ? `${label}: ${inc.length ? "only matching ones" : "matching ones excluded"}`
      : `${label}: ${names(inc) || "any"}${exc.length ? ` except ${names(exc)}` : ""}`;
    return { text, icon: CONDITION_ICONS[label] ?? "filter", muted: !exc.length && inc.every((e) => e.any) };
  });
  const warn = counted(all);
  const restricts = lines.some((l) => !l.muted) || Boolean(warn);
  return {
    icon: "filter", title: "Conditions", warn,
    lines: restricts ? lines : [{ text: "Any sign-in", muted: true }, ...lines],
    exit: restricts ? { to: "notApplied", lines: [{ text: "Not met", weight: 500, muted: true }] } : null,
  };
}

/** Grant: the controls to satisfy, or a block. */
function grantStation(card: GrantCard): Station {
  if (card.block) {
    return { icon: "prohibited", title: "Block access", tone: "risk", lines: [{ text: "Every sign-in that gets here" }],
      warn: counted(card.grant), exit: { to: "blocked", lines: [{ text: "Always", weight: 500, muted: true }] } };
  }
  const controls = card.grant.filter((e) => !e.part);
  const operator = card.operator ? OPERATOR_LINES[card.operator] : null;
  const lines: Line[] = operator ? [{ text: `Require ${card.operator === "AND" ? "all" : "one"} of:`, muted: true }] : [];
  controls.filter(named).forEach((e, i) => {
    if (i && operator) lines.push({ text: operator[1], muted: true });
    if (e.label === "Grant") lines.push({ text: e.text.replace(/^Require (\w)/, (_, c: string) => c.toUpperCase()) });
    else lines.push({ text: e.label, muted: true }, { text: e.text });
  });
  if (card.grant.some((e) => e.part && named(e))) lines.push({ text: "with restrictions, listed below", muted: true });
  if (!card.grant.length) lines.push({ text: "No control required", muted: true });
  return { icon: "shieldCheckmark", title: "Grant", lines, warn: counted(card.grant),
    exit: card.grant.length ? { to: "blocked", lines: [{ text: "Not satisfied", weight: 500, muted: true }] } : null };
}

/** Access: to the target resources, with the session controls it comes with, and the state's note. */
function accessStation(card: GrantCard, note: string | null): Station {
  const lines: Line[] = [{ text: "To the target resources" }];
  if (note) lines.push({ text: note, warn: true });
  for (const e of card.session.filter(named)) {
    lines.push({ text: GENERIC_LABELS.includes(e.label) ? e.text : `${e.label}: ${e.text}`, icon: e.label === "Sign-in frequency" ? "clock" : null });
  }
  return { icon: "doorArrowRight", title: note ? "Would get access" : "Access", tone: "ok", lines, warn: counted(card.session) };
}

/** The stations of a model, in reading order; a block policy ends at its Block station. */
function stationsOf(model: CaModel, note: string | null): Station[] {
  const [users, resources, conditions, grant] = model.cards;
  return [
    scopeStation(users, "Users", usersIcon(users.include), "All users", "Everyone else"),
    scopeStation(resources, "Resources", "apps", "All resources", "Any other resource"),
    conditionsStation(conditions),
    grantStation(grant),
    ...(grant.block ? [] : [accessStation(grant, note)]),
  ];
}

/**
 * The lines of a station or an exit, and their height: a small icon where a
 * line has one, the "built-in" tag after a built-in value, muted and warn
 * lines in their colour, the rest in `ink`.
 */
function linesNodes(lines: Line[], x: number, y: number, w: number, ink: string, off: boolean, measure: MeasureText) {
  const nodes: SvgNode[] = [];
  let h = 0;
  for (const l of lines) {
    const indent = l.icon ? 20 : 0;
    const fill = off || l.muted ? COLOR.muted : l.warn ? COLOR.warn : ink;
    if (l.icon) nodes.push(iconNode(l.icon, x, y + h + 1, 15, l.warn && !off ? COLOR.warn : COLOR.muted));
    const line = textNode(x + indent, y + h, l.text, { size: 12, weight: l.weight ?? 400, fill, width: w - indent, words: true }, measure);
    nodes.push(line.node);
    let lh = line.height;
    if (l.builtIn) {
      const tag = tagNodes("built-in", COLOR.muted, line, x, y + h, w, measure);
      nodes.push(...tag.nodes);
      lh += tag.height;
    }
    h += lh + 4;
  }
  return { nodes, height: h };
}

/** A station's inner nodes: icon, title (a heading), its lines and its warn line, and their height. */
function stationNodes(s: Station, x: number, y: number, w: number, off: boolean, measure: MeasureText) {
  const ink = off ? COLOR.muted : s.tone === "risk" ? COLOR.risk : s.tone === "ok" ? COLOR.ok : COLOR.accent;
  const title = textNode(x + 12, y + 42, s.title, { weight: 500, fill: off ? COLOR.muted : s.tone === "risk" ? COLOR.risk : COLOR.title,
    width: w - 24, words: true }, measure);
  const top = 42 + title.height + 4;
  const lines = linesNodes([...s.lines, ...(s.warn ? [{ text: s.warn, icon: "warning" as const, warn: true }] : [])], x + 12, y + top, w - 24,
    COLOR.text, off, measure);
  return { nodes: [iconNode(s.icon, x + 12, y + 12, 24, ink), title.node, ...lines.nodes], height: top + lines.height + 8 };
}

/** An outcome: grey for "does not apply", red for blocked, its icon and its words. */
function outcomeNodes(blocked: boolean, text: string, x: number, y: number, w: number, off: boolean, measure: MeasureText) {
  const [ink, tint, stroke, icon]: [string, string, string, IconName] = blocked && !off
    ? [COLOR.risk, COLOR.riskTint, COLOR.riskLine, "prohibited"]
    : [COLOR.muted, COLOR.canvas, COLOR.line, blocked ? "prohibited" : "arrowBounce"];
  const label = textNode(x + 34, y + 9, text, { size: 12, weight: 500, fill: ink, width: w - 44, words: true }, measure);
  const h = Math.max(label.height, 18) + 18;
  return {
    nodes: [{ tag: "rect", attrs: { x, y, width: w, height: h, rx: 8, fill: tint, stroke } }, iconNode(icon, x + 10, y + (h - 18) / 2, 18, ink), label.node],
    height: h,
  };
}

/** A station's frame: white, or tinted for a block (risk) and for access (ok); plain when off. */
function frameNode(s: Station, x: number, y: number, w: number, h: number, off: boolean): SvgNode {
  const [fill, stroke] = off || !s.tone ? [COLOR.card, COLOR.line] : s.tone === "risk" ? [COLOR.riskTint, COLOR.riskLine] : [COLOR.okTint, COLOR.okLine];
  return { tag: "rect", attrs: { x, y, width: w, height: h, rx: 10, fill, stroke } };
}

/**
 * The flow at the given top, left to right over the width, with the exits
 * under their stations and the outcomes in one lane below them.
 */
export function flowNodes(model: CaModel, top: number, width: number, measure: MeasureText): { nodes: SvgNode[]; height: number } {
  const off = model.state === "Off";
  const note = model.state === "On" ? null : OUTCOME_NOTES[model.state] ?? "(state unrecognised)";
  const blockedText = note ? `Would be blocked ${note}` : "Blocked";
  const arrowInk = off ? COLOR.line : COLOR.muted;
  const stations = stationsOf(model, note);
  const inner = width - 2 * PAD;
  const n = stations.length;
  const sw = Math.floor((inner - (n - 1) * STATION_GAP) / n);
  const xs = stations.map((_, i) => PAD + i * (sw + STATION_GAP));
  const gate = 3;
  const nodes: SvgNode[] = [];
  const y = top;
  // Left to right always: DIAGRAM_WIDTH leaves every station far more than the extension's 120 px minimum,
  // so its stacked layout for narrow panels is not ported.
  const drawn = stations.map((s, i) => stationNodes(s, xs[i], y, sw, off, measure));
  const exits = stations.map((s, i) => s.exit ? linesNodes(s.exit.lines, xs[i] + 26, y + drawn[i].height + 10, sw - 30, COLOR.risk, off, measure) : null);
  stations.forEach((s, i) => {
    nodes.push(frameNode(s, xs[i], y, sw, drawn[i].height, off), ...drawn[i].nodes);
    if (i) nodes.push(arrowNode(xs[i] - STATION_GAP + 3, y + 24, xs[i] - 3, y + 24, arrowInk));
  });
  // The outcomes run under every station, so one without an exit (Access) keeps a gap above them too.
  const lane = Math.max(...drawn.map((d, i) => y + d.height + (exits[i] ? exits[i].height + 22 : GAP)));
  let bottom = lane;
  if (stations.some((s) => s.exit?.to === "notApplied")) {
    const box = outcomeNodes(false, NOT_APPLIED, PAD, lane, xs[gate - 1] + sw - PAD, off, measure);
    nodes.push(...box.nodes);
    bottom = lane + box.height;
  }
  if (stations[gate].exit) {
    const box = outcomeNodes(true, blockedText, xs[gate], lane, width - PAD - xs[gate], off, measure);
    nodes.push(...box.nodes);
    bottom = Math.max(bottom, lane + box.height);
  }
  stations.forEach((s, i) => {
    const exit = exits[i];
    if (!s.exit || !exit) return;
    nodes.push(arrowNode(xs[i] + 14, y + drawn[i].height + 3, xs[i] + 14, lane - 3, s.exit.to === "blocked" && !off ? COLOR.risk : arrowInk),
      ...exit.nodes);
  });
  return { nodes, height: bottom - top };
}

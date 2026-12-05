/**
 * Tenant documentation diagrams: the layout of one Conditional Access policy.
 *
 * Ported from junis's Conditional Access visualizer (junis-owned, relicensed
 * AGPL-3.0-only), `src/content/svg.js`. A header with the state, the flow
 * "At a glance", then "In detail" the four cards as bands read as one
 * sentence: If Users and Target resources and Conditions, then Grant &
 * Session. Changes against the extension: no export header and no dates
 * (visuals spec 16), at most MAX_DRAWN entries per side (spec 29, 50), and the
 * drawing cut into parts between its top-level pieces (spec 30).
 */

import { OPERATOR_LINES, heading, type CaModel, type Entry, type GrantCard, type ScopeCard } from "@/lib/baselines/tenantDocumentation/diagrams/caModel";
import { flowNodes } from "@/lib/baselines/tenantDocumentation/diagrams/caFlow";
import { COLOR, FONT, serializeSvg, tagNodes, textNode, type MeasureText, type SvgNode } from "@/lib/baselines/tenantDocumentation/diagrams/svg";

/** Every diagram's width in px; the PNG is rasterised at scale 1 (visuals spec 28). */
export const DIAGRAM_WIDTH = 1200;
/** A part grows to about this height before the next top-level piece starts a new part (visuals spec 30). */
const PART_HEIGHT = 2000;
/** The entries one side of a band draws; the rest are counted (visuals spec 29, 50). */
const MAX_DRAWN = 40;
const PAD = 16;
const INSET = 16;
const GAP = 12;
const SIDE_GAP = 16;
// Each state with its meaning, its ink, tint and border, and the note at "then" when it is not enforced.
const STATE_LINES: Readonly<Record<string, [string, string, string, string, string | null]>> = {
  On: ["On: enforced", COLOR.ok, COLOR.okTint, COLOR.okLine, null],
  "Report-only": ["Report-only: evaluated, not enforced", COLOR.warn, COLOR.warnTint, COLOR.warnLine, "(report-only, not enforced)"],
  Off: ["Off: not evaluated", COLOR.muted, COLOR.card, COLOR.line, "(off, not evaluated)"],
};
const WORDS = ["If", "and", "and", "then"];

/** One top-level piece of the drawing: its nodes and the y range its content takes. */
export interface Chunk { nodes: SvgNode[]; top: number; bottom: number }
/** One drawing as the parts it is cut into; parts[0] always exists. */
export interface DiagramParts { width: typeof DIAGRAM_WIDTH; parts: { svg: string; height: number }[] }

/**
 * One entry: its text in full, an outlined "built-in" tag on its last line,
 * at most one second line in `muted` (UPN, appId), and an authentication
 * strength's combinations, one per line, joined by "or". An unresolved entry
 * leads with its reason in the warn colour and an "unresolved" tag, its id
 * below; an Unrecognised entry shows its field path and raw value, cut at
 * three lines.
 */
function entryNodes(e: Entry, x: number, y: number, width: number, muted: string, measure: MeasureText) {
  if (e.unresolved) {
    const main = textNode(x, y, e.unresolved[0].toUpperCase() + e.unresolved.slice(1), { fill: COLOR.warn, width }, measure);
    const tag = tagNodes("unresolved", COLOR.warn, main, x, y, width, measure);
    const id = textNode(x, y + main.height + tag.height, e.text, { size: 12, fill: muted, width }, measure);
    return { nodes: [main.node, ...tag.nodes, id.node], height: main.height + tag.height + id.height };
  }
  if (e.label === "Unrecognised") {
    const path = textNode(x, y, e.field ?? "", { fill: COLOR.warn, width }, measure);
    const value = textNode(x, y + path.height, e.text, { size: 12, fill: COLOR.warn, width, maxLines: 3 }, measure);
    return { nodes: [path.node, value.node], height: path.height + value.height };
  }
  const main = textNode(x, y, e.text, { weight: e.block ? 500 : 400, fill: e.block ? COLOR.risk : e.any ? muted : COLOR.text, width }, measure);
  const nodes: SvgNode[] = [main.node];
  let h = main.height;
  if (e.builtIn) {
    const tag = tagNodes("built-in", COLOR.muted, main, x, y, width, measure);
    nodes.push(...tag.nodes);
    h += tag.height;
  }
  const subs: [string, number][] = [
    ...(e.detail !== undefined ? [[e.detail, 0] as [string, number]] : []),
    ...(e.combos ?? []).map((c, i): [string, number] => [i ? `or ${c}` : c, 10]),
  ];
  for (const [l, indent] of subs) {
    // A combination that wraps hangs under its first line, so its rest cannot read as one of its own.
    const sub = textNode(x + indent, y + h, l, { size: 12, fill: muted, width: width - indent, hang: indent && 12 }, measure);
    nodes.push(sub.node);
    h += sub.height;
  }
  return { nodes, height: h };
}

interface Side { name: string; caption?: string; entries: Entry[]; risk?: boolean; joiner?: string }

/**
 * One side of a band: one muted line when empty ("Exclude: none"); else a bar
 * on its left, its caption and at most MAX_DRAWN entries under their headings
 * (counted over all entries), then "+ N more not drawn". Only a side with
 * `risk` (an Exclude that holds something, a Grant that blocks) is tinted, and
 * its muted lines take the blocked ink to keep 4.5:1 (visuals spec 43).
 */
function sideNodes(side: Side, x: number, y: number, width: number, measure: MeasureText) {
  const { name, caption = name, entries, risk, joiner } = side;
  if (!entries.length) {
    const none = textNode(x, y + 8, `${name}: none`, { fill: COLOR.muted, width }, measure);
    return { nodes: [none.node], height: none.height + 16 };
  }
  const ink = risk ? COLOR.risk : COLOR.accent;
  const muted = risk ? COLOR.risk : COLOR.muted;
  const left = x + 12;
  const inner = width - 20;
  const nodes: SvgNode[] = [];
  const cap = textNode(left, y + 8, caption, { size: 12, weight: 500, fill: ink, width: inner }, measure);
  nodes.push(cap.node);
  let h = 8 + cap.height + 4;
  entries.slice(0, MAX_DRAWN).forEach((e, i) => {
    if (i > 0 && joiner && !e.part) {
      const join = textNode(left, y + h, joiner, { size: 12, fill: muted, width: inner }, measure);
      nodes.push(join.node);
      h += join.height;
    }
    const text = heading(entries, i);
    if (text) {
      const head = textNode(left, y + h + (i ? 4 : 0), text, { size: 12, weight: 500, fill: muted, width: inner }, measure);
      nodes.push(head.node);
      h += head.height + (i ? 4 : 0) + 2;
    }
    const entry = entryNodes(e, left, y + h, inner, muted, measure);
    nodes.push(...entry.nodes);
    h += entry.height + 6;
  });
  if (entries.length > MAX_DRAWN) {
    const more = textNode(left, y + h, `+ ${entries.length - MAX_DRAWN} more not drawn`, { size: 12, weight: 500, fill: muted, width: inner }, measure);
    nodes.push(more.node);
    h += more.height + 6;
  }
  h += 2;
  return {
    nodes: [
      ...(risk ? [{ tag: "rect", attrs: { x, y, width, height: h, rx: 6, fill: COLOR.riskTint } }] : []),
      { tag: "rect", attrs: { x, y, width: 3, height: h, fill: ink } },
      ...nodes,
    ],
    height: h,
  };
}

/** A band's title row: the logic word, the state `note` when there is one, and the title. */
function titleNode(word: string, title: string, note: string | null, x: number, y: number): SvgNode {
  return {
    tag: "text",
    attrs: { "font-family": FONT, "font-size": 16, "font-weight": 500, fill: COLOR.title },
    children: [
      { tag: "tspan", attrs: { x, y: y + 16, fill: COLOR.accent, "font-weight": 400 }, text: word },
      ...(note ? [{ tag: "tspan", attrs: { fill: COLOR.warn }, text: ` ${note}` }] : []),
      { tag: "tspan", attrs: {}, text: ` ${title}` },
    ],
  };
}

/**
 * One band: its title row, then its two sides next to each other, each as
 * tall as its own content. Conditions ends with the conditions that are not
 * configured.
 */
function bandNodes(card: ScopeCard | GrantCard, word: string, note: string | null, x: number, y: number, width: number, measure: MeasureText) {
  const inner = width - 2 * INSET;
  const nodes: SvgNode[] = [titleNode(word, card.title, note, x + INSET, y + INSET)];
  let h = INSET + 22 + 10;
  let sides: Side[];
  if ("grant" in card) {
    const controls = card.operator ? OPERATOR_LINES[card.operator] : null;
    sides = [{ name: "Grant", caption: card.block ? "Grant" : controls ? controls[0] : "Grant access", entries: card.grant,
      risk: card.block, joiner: controls?.[1] }, { name: "Session", entries: card.session }];
  } else {
    sides = [{ name: "Include", entries: card.include }, { name: "Exclude", entries: card.exclude, risk: true }];
  }
  const half = Math.floor((inner - SIDE_GAP) / 2);
  const drawn = sides.map((s, i) => sideNodes(s, x + INSET + i * (half + SIDE_GAP), y + h, half, measure));
  drawn.forEach((d) => nodes.push(...d.nodes));
  h += Math.max(...drawn.map((d) => d.height));
  if (!("grant" in card) && card.notConfigured?.length) {
    const text = `Not configured (applies to all): ${card.notConfigured.join(", ")}`;
    const line = textNode(x + INSET, y + h + 10, text, { size: 12, fill: COLOR.muted, width: inner }, measure);
    nodes.push(line.node);
    h += line.height + 10;
  }
  h += INSET;
  return { nodes: [{ tag: "rect", attrs: { x, y, width, height: h, rx: 10, fill: COLOR.card, stroke: COLOR.line } }, ...nodes], height: h };
}

/** The header: the state with its meaning and, when there are any, the Unrecognised warning. */
function headerNodes(model: CaModel, width: number, measure: MeasureText) {
  const nodes: SvgNode[] = [];
  let y = PAD;
  const [text, ink, tint, line] = STATE_LINES[model.state] ?? [model.state, COLOR.warn, COLOR.warnTint, COLOR.warnLine];
  const state = textNode(PAD + 12, y + 4, text, { size: 12, weight: 500, fill: ink, width: width - 24 }, measure);
  const chip = Math.min(width, Math.max(...state.lines.map((l) => measure(l, 12, 500))) + 24);
  nodes.push({ tag: "rect", attrs: { x: PAD, y, width: chip, height: state.height + 8, rx: 12, fill: tint, stroke: line } }, state.node);
  y += state.height + 8 + 12;
  if (model.unrecognised) {
    const n = model.unrecognised;
    const warning = `${n} ${n === 1 ? "value this diagram does not recognise is" : "values this diagram does not recognise are"} shown as "Unrecognised".`;
    const warn = textNode(PAD + 12, y + 8, warning, { size: 12, fill: COLOR.warn, width: width - 24 }, measure);
    nodes.push({ tag: "rect", attrs: { x: PAD, y, width, height: warn.height + 16, rx: 6, fill: COLOR.warnTint } }, warn.node);
    y += warn.height + 16 + 12;
  }
  return { nodes, height: y };
}

/** A part's title ("At a glance", "In detail"). */
function partTitle(text: string, y: number, measure: MeasureText) {
  return textNode(PAD, y, text, { size: 16, weight: 500, fill: COLOR.title, width: DIAGRAM_WIDTH - 2 * PAD }, measure);
}

/**
 * The top-level pieces of one policy's drawing, top to bottom: header and
 * flow, then each band ("In detail" travels with the first band).
 */
function caChunks(model: CaModel, measure: MeasureText): Chunk[] {
  const width = DIAGRAM_WIDTH;
  const header = headerNodes(model, width - 2 * PAD, measure);
  // An enforced policy has no note (null); only a state the table lacks is marked unrecognised.
  const line = STATE_LINES[model.state];
  const note = line ? line[4] : "(state unrecognised)";
  const glance = partTitle("At a glance", header.height, measure);
  const flow = flowNodes(model, header.height + glance.height + 10, width, measure);
  const flowBottom = header.height + glance.height + 10 + flow.height;
  const chunks: Chunk[] = [{ nodes: [...header.nodes, glance.node, ...flow.nodes], top: 0, bottom: flowBottom }];
  let y = flowBottom + 24;
  const detail = partTitle("In detail", y, measure);
  let pending: SvgNode[] = [detail.node];
  let top = y;
  y += detail.height + 10;
  model.cards.forEach((card, i) => {
    const band = bandNodes(card, WORDS[i], "grant" in card ? note : null, PAD, y, width - 2 * PAD, measure);
    chunks.push({ nodes: [...pending, ...band.nodes], top, bottom: y + band.height });
    y += band.height + GAP;
    pending = [];
    top = y;
  });
  return chunks;
}

/**
 * The chunks as SVG parts of at most about PART_HEIGHT px each, cut only
 * between chunks (a single chunk is never cut). Each part is a whole SVG with
 * its own opaque canvas and a viewBox onto its slice of the drawing.
 */
export function splitIntoParts(title: string, chunks: Chunk[]): DiagramParts {
  const slice = (from: Chunk[]) => ({ y0: from[0].top === 0 ? 0 : from[0].top - PAD, y1: from[from.length - 1].bottom + PAD });
  const groups: Chunk[][] = [];
  for (const chunk of chunks) {
    const last = groups[groups.length - 1];
    if (last) {
      const { y0, y1 } = slice([...last, chunk]);
      if (y1 - y0 <= PART_HEIGHT) {
        last.push(chunk);
        continue;
      }
    }
    groups.push([chunk]);
  }
  return {
    width: DIAGRAM_WIDTH,
    parts: groups.map((group) => {
      const { y0, y1 } = slice(group);
      const height = y1 - y0;
      const svg = serializeSvg({
        tag: "svg",
        attrs: { width: DIAGRAM_WIDTH, height, viewBox: `0 ${y0} ${DIAGRAM_WIDTH} ${height}` },
        children: [
          { tag: "title", text: title },
          { tag: "rect", attrs: { x: 0, y: y0, width: DIAGRAM_WIDTH, height, fill: COLOR.canvas } },
          ...group.flatMap((c) => c.nodes),
        ],
      });
      return { svg, height };
    }),
  };
}

/** One resolved policy model drawn as SVG parts, titled with the policy's name. */
export function layoutCaPolicy(model: CaModel, measure: MeasureText): DiagramParts {
  return splitIntoParts(`Conditional Access policy: ${model.name}`, caChunks(model, measure));
}

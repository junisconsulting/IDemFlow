/**
 * Tenant documentation diagrams: the SVG primitives every diagram shares.
 *
 * Ported from junis's Conditional Access visualizer (junis-owned, relicensed
 * AGPL-3.0-only), `src/content/svg.js`. Pure: a drawing is a tree of
 * `{ tag, attrs, children, text }` nodes, text is measured through the
 * function the caller injects (Roboto's metrics in the backend, visuals
 * spec 38), and `serializeSvg` turns the tree into a string. Tenant text
 * only ever goes into `text`, which is XML-escaped (visuals spec 15).
 */

import { ICONS, type IconName } from "@/lib/baselines/tenantDocumentation/diagrams/icons";

/** Width in px of `text` in Roboto at `size` px; weight 400 = Regular, 500 = Medium. */
export type MeasureText = (text: string, size: number, weight: 400 | 500) => number;

/** One SVG element: attributes are fixed by code, `text` may be tenant text. */
export interface SvgNode {
  tag: string;
  attrs?: Record<string, string | number>;
  children?: SvgNode[];
  text?: string;
}

/** The font of every diagram; resvg renders it from the bundled Roboto files. */
export const FONT = "Roboto";

/**
 * The palette of the tenant documentation pictures (the COLOURS of the
 * illustrations' drawing prompt, from docs/design-system.md): neutral
 * surfaces, one accent, and a text/fill/border triple each for allowed,
 * caution and blocked.
 */
export const COLOR = {
  canvas: "#f7f7f7",
  card: "#ffffff",
  line: "#b8b8b8",
  title: "#303030",
  text: "#242424",
  muted: "#6b6b6b",
  accent: "#1e40af",
  ok: "#047857",
  okTint: "#d1fae5",
  okLine: "#a7f3d0",
  warn: "#92400e",
  warnTint: "#fef3c7",
  warnLine: "#fcd34d",
  risk: "#991b1b",
  riskTint: "#fee2e2",
  riskLine: "#fca5a5",
} as const;

/** The style of one text element; `width` is the room its lines get. */
export interface TextStyle {
  size?: number;
  weight?: 400 | 500;
  fill?: string;
  width: number;
  maxLines?: number;
  hang?: number;
  words?: boolean;
}

/** A laid-out text element with its height and the lines it broke into. */
export interface TextBox {
  node: SvgNode;
  height: number;
  lines: string[];
}

/**
 * Every character XML 1.0 forbids (C0 controls, lone surrogates, U+FFFE,
 * U+FFFF) as a visible U+FFFD, so the SVG stays well-formed and nothing a
 * tenant wrote is dropped silently.
 */
export function xmlSafe(text: string): string {
  return text.replace(/[^\t\n\r -퟿-�\u{10000}-\u{10FFFF}]/gu, "�");
}

/**
 * A text or attribute value as XML. Besides `& < > "`, `=` and `(` become
 * character references so a tenant name like `x onload=…` or `url(…)` can
 * never trip the text scan of checkSvg (visuals spec 44).
 */
function escapeXml(value: string): string {
  return xmlSafe(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/=/g, "&#61;")
    .replace(/\(/g, "&#40;");
}

/** An attribute value: numbers rounded to two decimals so the bytes stay short and stable. */
function attrValue(value: string | number): string {
  return typeof value === "number" ? String(Math.round(value * 100) / 100) : escapeXml(value);
}

/** The tree as SVG markup; the root (the first call) carries the SVG namespace. */
export function serializeSvg(node: SvgNode, root = true): string {
  const attrs = Object.entries(node.attrs ?? {})
    .map(([k, v]) => ` ${k}="${attrValue(v)}"`)
    .join("");
  const ns = root ? ' xmlns="http://www.w3.org/2000/svg"' : "";
  const inner = (node.text !== undefined ? escapeXml(node.text) : "") + (node.children ?? []).map((c) => serializeSvg(c, false)).join("");
  return `<${node.tag}${ns}${attrs}>${inner}</${node.tag}>`;
}

/**
 * Split text into at most maxLines lines that fit the width, breaking after a
 * space, or after a hyphen, slash or comma (GUIDs, raw JSON), when that
 * leaves the line at least half full, or with `words` whenever the word
 * fits; else at the width. Runs of blanks count as one space. Text that does
 * not fit is cut with "…".
 */
export function wrap(
  text: string,
  size: number,
  weight: 400 | 500,
  width: number,
  maxLines: number,
  measure: MeasureText,
  words = false,
): { lines: string[] } {
  const fits = (s: string) => measure(s, size, weight) <= width;
  const lines: string[] = [];
  let rest = String(text).replace(/[\s⠀ᅟᅠㅤﾠ]+/g, " ");
  while (rest && lines.length < maxLines) {
    let n = rest.length;
    if (!fits(rest)) {
      n = 1;
      while (n < rest.length && fits(rest.slice(0, n + 1))) n++;
      const min = words ? 1 : n / 2;
      const space = rest.lastIndexOf(" ", n);
      const brk = space >= min ? space : Math.max(...["-", "/", ","].map((c) => rest.lastIndexOf(c, n - 1)));
      if (brk >= min) n = brk + 1;
    }
    lines.push(rest.slice(0, n));
    rest = rest.slice(n);
  }
  if (!rest) return { lines: lines.length ? lines : [""] };
  let last = lines[lines.length - 1];
  while (last && !fits(`${last}…`)) last = last.slice(0, -1);
  lines[lines.length - 1] = `${last}…`;
  return { lines };
}

/**
 * A text element: its lines as tspans, every line after the first indented
 * by `hang`.
 */
export function textNode(x: number, y: number, text: string, style: TextStyle, measure: MeasureText): TextBox {
  const { size = 14, weight = 400, fill = COLOR.text, width, maxLines = Infinity, hang = 0, words = false } = style;
  const { lines } = wrap(text, size, weight, width - hang, maxLines, measure, words);
  const lineHeight = Math.round(size * 1.4);
  const children: SvgNode[] = lines.map((l, i) => ({ tag: "tspan", attrs: { x: i ? x + hang : x, y: y + size + i * lineHeight }, text: l }));
  return {
    node: { tag: "text", attrs: { "font-family": FONT, "font-size": size, "font-weight": weight, fill }, children },
    height: lines.length * lineHeight,
    lines,
  };
}

/**
 * An outlined tag after the last line of a text, or on the next line when it
 * does not fit: a word and a shape, which no tenant text can produce. Its
 * nodes and the height it adds.
 */
export function tagNodes(word: string, ink: string, text: TextBox, x: number, y: number, width: number, measure: MeasureText) {
  const attrs = text.node.attrs ?? {};
  const size = Number(attrs["font-size"]);
  const weight = Number(attrs["font-weight"]) as 400 | 500;
  const line = Math.round(size * 1.4);
  const tag = measure(word, 12, 400) + 12;
  const end = measure(text.lines[text.lines.length - 1].trimEnd(), size, weight) + 8;
  const fits = end + tag <= width;
  const [tx, ty] = fits ? [x + end, y + text.height - line + (line - 18) / 2] : [x, y + text.height + 1.5];
  return {
    nodes: [
      { tag: "rect", attrs: { x: tx, y: ty, width: tag, height: 18, rx: 9, fill: COLOR.card, stroke: ink } },
      textNode(tx + 6, ty + 1, word, { size: 12, fill: ink, width: tag }, measure).node,
    ] as SvgNode[],
    height: fits ? 0 : 21,
  };
}

/**
 * An arrow from (x1, y1) to (x2, y2), horizontal (either way) or vertical
 * (downwards), drawn as one filled shape.
 */
export function arrowNode(x1: number, y1: number, x2: number, y2: number, fill: string): SvgNode {
  const s = x2 < x1 ? -1 : 1;
  const d = x1 === x2
    ? `M${x1 - 0.75} ${y1}V${y2 - 7}H${x1 - 5}L${x1} ${y2}L${x1 + 5} ${y2 - 7}H${x1 + 0.75}V${y1}Z`
    : `M${x1} ${y1 - 0.75}H${x2 - 7 * s}V${y1 - 5}L${x2} ${y1}L${x2 - 7 * s} ${y1 + 5}V${y1 + 0.75}H${x1}Z`;
  return { tag: "path", attrs: { d, fill } };
}

/** An icon: a nested svg holding one path from the icon table, never tenant text. */
export function iconNode(name: IconName, x: number, y: number, size: number, fill: string): SvgNode {
  return { tag: "svg", attrs: { x, y, width: size, height: size, viewBox: "0 0 20 20" }, children: [{ tag: "path", attrs: { d: ICONS[name], fill } }] };
}

/**
 * Tenant documentation status badges (start page spec 21): a rounded pill
 * with the status text, drawn as SVG for a 40 px high PNG that the pages show
 * at 20 px. Pure; the backend rasterises it with the diagrams' resvg pipeline.
 */

import { COLOR, FONT, serializeSvg, type MeasureText } from "@/lib/baselines/tenantDocumentation/diagrams/svg";

/** Height the badge is drawn for, in px. */
const HEIGHT = 40;
/** Text size and room left and right of it, in px. */
const SIZE = 18;
const PAD = 16;

/** Text, fill and border colour of a status: green in sync, amber deviations, grey anything else. */
function inks(status: string): [string, string, string] {
  if (status === "In sync") return [COLOR.ok, COLOR.okTint, COLOR.okLine];
  if (/^\d+ deviations?\b/.test(status)) return [COLOR.warn, COLOR.warnTint, COLOR.warnLine];
  return [COLOR.muted, COLOR.canvas, COLOR.line];
}

/** The SVG of one status badge, as wide as its text needs (spec 21). */
export function statusBadgeSvg(status: string, measure: MeasureText): string {
  const [ink, fill, line] = inks(status);
  const width = Math.ceil(measure(status, SIZE, 500)) + 2 * PAD;
  return serializeSvg({
    tag: "svg",
    attrs: { width, height: HEIGHT, viewBox: `0 0 ${width} ${HEIGHT}` },
    children: [
      { tag: "title", text: status },
      { tag: "rect", attrs: { x: 1, y: 1, width: width - 2, height: HEIGHT - 2, rx: HEIGHT / 2 - 1, fill, stroke: line, "stroke-width": 2 } },
      // Baseline at 26 centres Roboto's cap height in the 40 px pill.
      { tag: "text", attrs: { x: PAD, y: 26, "font-family": FONT, "font-size": SIZE, "font-weight": 500, fill: ink }, text: status },
    ],
  });
}

/** The badge's file name: "status-<slug>.png", e.g. "3 deviations" → "status-3-deviations.png". */
export function statusBadgeFileName(status: string): string {
  return `status-${status.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "")}.png`;
}

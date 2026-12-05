/**
 * Tenant Documentation — the diagrams drawn by code (visuals spec 14–19, 26,
 * 28–31, 36, 38; ADR 0019).
 *
 * The bundle draws each diagram as SVG from the model; this module gives it
 * Roboto's text widths (jsPDF's metrics of the bundled fonts, so the bundle
 * needs no node_modules) and turns every part into a PNG with the same
 * checked resvg pipeline as the illustrations. Drawn on every run, Live and
 * Dry Run alike: the same tenant gives the same bytes, so an unchanged diagram
 * never makes a commit. No I/O happens at require time.
 */
"use strict";

/** Longest diagram SVG accepted: one drawn by code from a large policy passes the illustrations' 100,000 (decision 28). */
const MAX_DIAGRAM_SVG_LENGTH = 1_000_000;

let measurer; // a jsPDF document holding Roboto, made at the first measurement

/**
 * Width in px of `text` in Roboto at `size` px, weight 400 (Regular) or 500
 * (Medium), from the same font files resvg renders with (decision 38).
 */
function measureText(text, size, weight) {
  if (!measurer) {
    const { jsPDF } = require("jspdf");
    measurer = new jsPDF({ unit: "pt" });
    require("./tenant-docs-pdf.cjs").addRoboto(measurer);
  }
  measurer.setFont("Roboto", weight >= 500 ? "bold" : "normal");
  return measurer.getStringUnitWidth(String(text)) * size;
}

/**
 * Draw every diagram of the model and rasterise its parts (decisions 15, 30,
 * 31). Returns { states, files, pngs, rows, failed }: `states[id]` is the
 * number of PNG parts written or "failed"; `files` maps
 * `<folder>/.attachments/<id>.png`, `<id>-2.png`, … to the PNGs; `pngs[id]` the
 * parts in order, for the PDF. A diagram that cannot be drawn gets a failed
 * row and leaves its page's text twin alone (decision 26); the run goes on.
 * Async only to yield between diagrams (decision 54).
 */
async function drawDiagrams({ model, engine, folder, pictures }) {
  const result = { states: {}, files: {}, pngs: {}, rows: [], failed: false };
  const titles = new Map();
  for (const page of [model.home, ...model.pages]) {
    titles.set(page.id, page.title);
    for (const sub of page.subpages ?? []) titles.set(sub.id, sub.title);
  }
  for (const { id, pageId, spec } of model.diagrams) {
    try {
      // Loaded at the first diagram: a tenant without one never needs the native renderer.
      pictures = pictures ?? require("./tenant-docs-pictures.cjs");
      const drawing = engine.renderTenantDocDiagram(spec, measureText);
      const pngs = drawing.parts.map((part) => pictures.svgToPng(part.svg, { width: drawing.width, maxLength: MAX_DIAGRAM_SVG_LENGTH }));
      pngs.forEach((png, i) => {
        result.files[`${folder}/.attachments/${id}${i ? `-${i + 1}` : ""}.png`] = png;
      });
      result.states[id] = pngs.length;
      result.pngs[id] = pngs;
    } catch (err) {
      result.states[id] = "failed";
      result.failed = true;
      result.rows.push({
        resourceName: titles.get(pageId) ?? pageId,
        resourceIdentifier: "diagram",
        action: "Draw the diagram",
        result: "failed",
        error: `The diagram could not be drawn: ${err && err.message ? err.message : String(err)}`,
      });
    }
    // resvg frees its native pixmaps only after a garbage collection and an event-loop turn; the turn lets
    // its finalizers run (the job allocates enough to trigger collections) and keeps the backend answering.
    await new Promise((r) => setImmediate(r));
  }
  return result;
}

/**
 * Draw one PNG per distinct status text (start page spec 21, 23). Returns
 * { files, names }: `files` maps "status-<slug>.png" to its PNG and
 * `names[text]` its file name; a text that could not be drawn has none, and
 * the page shows the emoji and word for it. Never throws.
 */
async function drawBadges({ engine, statusTexts }) {
  const result = { files: {}, names: {} };
  for (const text of new Set(statusTexts)) {
    try {
      const svg = engine.statusBadgeSvg(text, measureText);
      // The badge is drawn 40 px high, so rendering at its own width keeps that height.
      const width = Number(/^<svg [^>]*?\bwidth="([\d.]+)"/.exec(svg)?.[1]);
      const name = engine.statusBadgeFileName(text);
      result.files[name] = require("./tenant-docs-pictures.cjs").svgToPng(svg, { width });
      result.names[text] = name;
    } catch {
      // Left out of `names`: the page falls back to the emoji and word.
    }
    // Same yield as drawDiagrams: lets resvg's finalizers free native memory.
    await new Promise((r) => setImmediate(r));
  }
  return result;
}

module.exports = { measureText, drawDiagrams, drawBadges };

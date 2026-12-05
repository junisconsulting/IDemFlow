/**
 * PDF edition of the Tenant Documentation job (spec decisions 29-32).
 *
 * Renders the same page model the Markdown pages come from into one PDF: a
 * title page with the customer's logo (or name), key facts and overall status
 * (start-page spec 28), a table of
 * contents with page numbers (plus a PDF outline for the viewer's sidebar),
 * then the home page and every category page in catalog order, each
 * Conditional Access policy's subpage on a page of its own (visuals spec 20,
 * 41). Pictures are the PNGs the job already produced, each with the AI
 * caption; diagrams are the PNG parts the job drew from code.
 *
 * jsPDF + jspdf-autotable (MIT, already dependencies) with the bundled Roboto
 * font in fonts/ (OFL, Medium serves as bold). The output is byte-identical for
 * the same input: the creation date comes from `changedOn`, never the run's
 * date (start-page spec 27), and the file id is derived from the input
 * instead of being random.
 */
"use strict";

const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { jsPDF } = require("jspdf");
const { autoTable } = require("jspdf-autotable");

const MARGIN = 48;
const FOOTER_SPACE = 28;
const INK = [36, 36, 36];
const MUTED = [100, 100, 100];
const LINK = [30, 64, 175];
const BANNER_FILL = [254, 243, 199];
const BANNER_INK = [146, 64, 14];
const IN_SYNC_FILL = [220, 252, 231];
const IN_SYNC_INK = [22, 101, 52];
const AI_CAPTION = "AI-generated; the tables are authoritative.";
const NO_DIAGRAM = "Diagram could not be drawn.";
const TOC_INDENT = 14;
const TOC_ROW = 18;
const TOC_TOP = MARGIN + 40;
const LOGO_BOX = { width: 200, height: 80 };
const BADGE_HEIGHT = 20;
const FACTS_WIDTH = 340;
// The title page's status pills: the status badge's colours (diagrams/svg.ts COLOR) as [ink, fill, border].
const PILL_TONES = {
  ok: [[4, 120, 87], [209, 250, 229], [167, 243, 208]],
  warn: [[146, 64, 14], [254, 243, 199], [252, 211, 77]],
  muted: [[107, 107, 107], [247, 247, 247], [184, 184, 184]],
};
const PILL_HEIGHT = 17;
const PILL_PAD = 8;
const STATUS_WIDTH = 190;
const RULE = [226, 226, 226];

/** A status's pill colours, as the badge picks them: green in sync, amber deviations, grey anything else. */
function toneOf(status) {
  if (status === "In sync") return "ok";
  return /^\d+ deviations?$/.test(status) ? "warn" : "muted";
}

// shortcut: Roboto covers Latin, Greek and Cyrillic only; jsPDF silently drops CJK, emoji and arrows, which stay on the Markdown pages. Upgrade: embed a fallback font when a customer needs those scripts.
/** Register Roboto Regular as "normal" and Roboto Medium as "bold" from the font folder shipped beside this file. */
function addRoboto(doc) {
  for (const [file, style] of [
    ["Roboto-Regular.ttf", "normal"],
    ["Roboto-Medium.ttf", "bold"],
  ]) {
    doc.addFileToVFS(file, fs.readFileSync(path.join(__dirname, "fonts", file)).toString("base64"));
    doc.addFont(file, "Roboto", style);
  }
}

/**
 * A paragraph or bullet as the PDF prints it: ">" for the arrows of the
 * IDemFlow page names ("IDemFlow → Tiering → …"), which Roboto lacks, and
 * trusted catalog prose without its code-span backticks. Tenant text keeps
 * its backticks.
 */
function prose(block, text) {
  const arrows = text.replace(/→/g, ">");
  return block.trusted ? arrows.replace(/`/g, "") : arrows;
}

/** A table cell as the PDF prints it: a setting's label above its technical path (visuals spec 6). */
function cellText(cell) {
  return typeof cell === "string" ? cell : `${cell.text}\n${cell.code}`;
}

/**
 * Build the documentation PDF for a TenantDocModel. `changedOn` (YYYY-MM-DD)
 * and `version` are the documentation's last change and version number from
 * the manifest; `customerName`, `facts` ([label, value] rows, printed as
 * given), `statusBadge` (the PNG badge of `model.home.status`, or null
 * to print the text) fill the title page, with a table of every area and
 * its status beneath; `logo` (PNG or JPEG bytes, or null) sits at
 * its top and, once drawn, stands in for the customer name (cover spec 2). `pictures` maps a pageId to
 * its PNG, and a page without one simply has no picture; `diagrams` maps a
 * diagram id to its PNG parts in order, and a diagram without them prints
 * "Diagram could not be drawn.". Async only to yield after each page
 * (visuals spec 54).
 */
async function buildTenantDocPdf(
  model,
  { changedOn, version, customerName, facts, statusBadge, logo, pictures = {}, diagrams = {} },
) {
  const doc = new jsPDF({ unit: "pt", format: "a4", compress: true });
  // Fixed metadata so the same input gives the same bytes (jsPDF otherwise stamps "now" and a random id).
  doc.setCreationDate(`D:${changedOn.replace(/-/g, "")}000000+00'00'`);
  doc.setFileId(crypto.createHash("sha256").update(`${model.tenantId}|${changedOn}|${version}`).digest("hex").slice(0, 32));
  doc.setDocumentProperties({
    title: `Tenant documentation of ${customerName}`,
    subject: `Version ${version}, as of ${changedOn}, generated by IDemFlow ${model.version}`,
    creator: `IDemFlow ${model.version}`,
  });
  addRoboto(doc);

  const pageWidth = doc.internal.pageSize.getWidth();
  const pageHeight = doc.internal.pageSize.getHeight();
  const contentWidth = pageWidth - 2 * MARGIN;
  const bottom = pageHeight - MARGIN - FOOTER_SPACE;
  // Every page in reading order; a subpage (depth 1) follows the page it belongs to.
  const entries = [model.home, ...model.pages].flatMap((page) => [
    { page, depth: 0 },
    ...(page.subpages ?? []).map((sub) => ({ page: sub, depth: 1 })),
  ]);

  /** Set font, size and colour in one call. */
  const style = (weight, size, rgb = INK) => {
    doc.setFont("Roboto", weight);
    doc.setFontSize(size);
    doc.setTextColor(...rgb);
  };

  // --- Title page (start-page spec 28): everything centred; without a logo its space stays blank.
  const centre = pageWidth / 2;
  // A logo jsPDF cannot read is left out: the logo never fails a run (start-page spec 18).
  let logoSize = null;
  try {
    logoSize = logo && doc.getImageProperties(logo);
  } catch {
    logoSize = null;
  }
  const hasLogo = Boolean(logoSize?.width && logoSize?.height);
  if (hasLogo) {
    // Fitted into the logo box, aspect ratio kept.
    const scale = Math.min(LOGO_BOX.width / logoSize.width, LOGO_BOX.height / logoSize.height);
    const w = logoSize.width * scale;
    const h = logoSize.height * scale;
    doc.addImage(logo, logoSize.fileType, centre - w / 2, 110 + (LOGO_BOX.height - h) / 2, w, h, "logo");
  }
  let y = 250;
  style("bold", 14, MUTED);
  doc.text("Microsoft Entra tenant documentation", centre, y, { align: "center" });
  y += 40;
  // The logo names the customer and the facts carry the name; without a readable name the heading stays (cover spec 2).
  if (!hasLogo || !model.organization?.displayName) {
    style("bold", 26);
    for (const line of doc.splitTextToSize(customerName, contentWidth)) {
      doc.text(line, centre, y, { align: "center" });
      y += 32;
    }
  }
  autoTable(doc, {
    startY: y,
    body: facts,
    theme: "plain",
    styles: { font: "Roboto", fontSize: 10, cellPadding: 4, overflow: "linebreak", textColor: INK },
    columnStyles: { 0: { fontStyle: "bold", textColor: MUTED, cellWidth: 110 } },
    tableWidth: FACTS_WIDTH,
    margin: { left: centre - FACTS_WIDTH / 2 },
  });
  y = doc.lastAutoTable.finalY + 28;
  style("normal", 10, MUTED);
  doc.text("Overall status", centre, y, { align: "center" });
  y += 10;
  if (statusBadge) {
    // Natural aspect from the PNG header (IHDR), as for the diagrams: our own resvg output.
    const w = (statusBadge.readUInt32BE(16) / statusBadge.readUInt32BE(20)) * BADGE_HEIGHT;
    doc.addImage(statusBadge, "PNG", centre - w / 2, y, w, BADGE_HEIGHT, "status-badge");
  } else {
    style("bold", 12);
    doc.text(model.home.status, centre, y + 14, { align: "center" });
  }
  style("bold", 11, MUTED);
  doc.text("Confidential", centre, pageHeight - MARGIN, { align: "center" });
  // Every area with its status in catalog order (cover spec 4): the rows' deviations add up to the badge.
  // The catalog's 6 areas fit the title page; a longer list continues on a page of its own before the contents.
  autoTable(doc, {
    startY: y + BADGE_HEIGHT + 24,
    head: [["Area", "Status"]],
    body: model.pages.map((page) => [page.title, page.status]),
    theme: "plain",
    styles: { font: "Roboto", fontSize: 9.5, cellPadding: { top: 6, bottom: 6, left: 6, right: 6 }, textColor: INK, valign: "middle" },
    headStyles: { fontStyle: "bold", textColor: MUTED, lineWidth: { bottom: 0.75 }, lineColor: RULE },
    bodyStyles: { lineWidth: { bottom: 0.5 }, lineColor: RULE },
    columnStyles: { 1: { cellWidth: STATUS_WIDTH, cellPadding: { top: 6, bottom: 6, left: 6 + PILL_PAD, right: 6 } } },
    tableWidth: FACTS_WIDTH,
    // The bottom margin keeps the rows clear of Confidential and, on a continuation page, of the footer.
    margin: { top: MARGIN, bottom: MARGIN + FOOTER_SPACE, left: centre - FACTS_WIDTH / 2 },
    didParseCell: ({ section, column, cell }) => {
      if (section !== "body" || column.index !== 1) return;
      cell.styles.fontStyle = "bold";
      cell.styles.textColor = PILL_TONES[toneOf(cell.raw)][0];
    },
    // The status as a pill in the badge's colours, drawn before autoTable writes the text on it.
    willDrawCell: ({ section, column, cell, doc: d }) => {
      if (section !== "body" || column.index !== 1) return;
      const [, fill, line] = PILL_TONES[toneOf(cell.raw)];
      const w = d.getTextWidth(cell.raw) + 2 * PILL_PAD;
      const top = cell.y + (cell.height - PILL_HEIGHT) / 2;
      d.setFillColor(...fill);
      d.setDrawColor(...line);
      d.setLineWidth(0.75);
      d.roundedRect(cell.x + 6, top, w, PILL_HEIGHT, PILL_HEIGHT / 2, PILL_HEIGHT / 2, "FD");
      // autoTable draws the row's rule with the current stroke colour, so hand it back.
      d.setDrawColor(...RULE);
      d.setLineWidth(0.5);
    },
  });

  // --- Table of contents: reserve its pages now, fill them once page numbers are known.
  const tocPerPage = Math.floor((bottom - TOC_TOP) / TOC_ROW);
  const tocPageCount = Math.max(1, Math.ceil(entries.length / tocPerPage));
  const tocFirstPage = doc.getNumberOfPages() + 1;
  for (let i = 0; i < tocPageCount; i++) doc.addPage();
  doc.outline.add(null, "Contents", { pageNumber: tocFirstPage });

  /** Start a new PDF page when `needed` points do not fit below y. */
  const ensureSpace = (needed) => {
    if (y + needed > bottom) {
      doc.addPage();
      y = MARGIN;
    }
  };

  /** Draw wrapped lines one by one so a long paragraph can continue on the next page. */
  const writeLines = (lines, x, lineHeight, onLine) => {
    lines.forEach((line, i) => {
      ensureSpace(lineHeight);
      y += lineHeight;
      doc.text(line, x, y);
      if (onLine) onLine(line, x, y, lineHeight, i);
    });
  };

  /** Draw a page's blocks; a `details` block prints its summary as a heading, then its own blocks. */
  const drawBlocks = (blocks) => {
    for (const block of blocks) {
      if (block.kind === "heading" || block.kind === "details") {
        ensureSpace(48);
        y += 10;
        // A sub-heading inside "All settings" prints a size smaller (visuals spec 51).
        const sub = block.kind === "heading" && block.level === 3;
        style("bold", sub ? 11 : 13);
        writeLines(doc.splitTextToSize(block.kind === "heading" ? block.text : block.summary, contentWidth), MARGIN, sub ? 16 : 18);
        y += 2;
        if (block.kind === "details") drawBlocks(block.blocks);
      } else if (block.kind === "paragraph") {
        style("normal", 10);
        writeLines(doc.splitTextToSize(prose(block, block.text), contentWidth), MARGIN, 14);
        y += 6;
      } else if (block.kind === "bullets") {
        style("normal", 10);
        for (const item of block.items) {
          writeLines(doc.splitTextToSize(prose(block, item), contentWidth - 14), MARGIN + 14, 14, (_line, _x, lineY, _lh, i) => {
            if (i === 0) doc.text("•", MARGIN + 2, lineY);
          });
        }
        y += 6;
      } else if (block.kind === "banner") {
        // The in-sync box is green, every other box amber, as the Markdown alert kinds (visuals spec 10).
        const inSync = block.text === "In sync";
        style("bold", 10, inSync ? IN_SYNC_INK : BANNER_INK);
        const lines = doc.splitTextToSize(block.text, contentWidth - 16);
        const h = lines.length * 14 + 12;
        ensureSpace(h + 8);
        doc.setFillColor(...(inSync ? IN_SYNC_FILL : BANNER_FILL));
        doc.rect(MARGIN, y + 4, contentWidth, h, "F");
        lines.forEach((line, i) => doc.text(line, MARGIN + 8, y + 20 + i * 14));
        y += h + 12;
      } else if (block.kind === "link") {
        style("normal", 10, LINK);
        writeLines(doc.splitTextToSize(block.text, contentWidth), MARGIN, 14, (line, x, lineY, lh) => {
          doc.link(x, lineY - lh + 3, doc.getTextWidth(line), lh, { url: block.url });
        });
        y += 6;
      } else if (block.kind === "diagram") {
        const parts = diagrams[block.id];
        if (!parts || parts.length === 0) {
          style("normal", 10, MUTED);
          writeLines([NO_DIAGRAM], MARGIN, 14);
          y += 6;
          continue;
        }
        parts.forEach((png, i) => {
          // Size from the PNG header (IHDR width and height): our own resvg output, so no decode is needed for it.
          const width = png.readUInt32BE(16);
          const height = png.readUInt32BE(20);
          // Content width, and never taller than one page, so a part is never cut.
          const scale = Math.min(contentWidth / width, (bottom - MARGIN - 8) / height);
          const w = width * scale;
          const h = height * scale;
          ensureSpace(h + 8);
          doc.addImage(png, "PNG", MARGIN, y + 4, w, h, `diagram-${block.id}-${i}`, "FAST");
          y += h + 8;
        });
      } else if (block.kind === "table") {
        autoTable(doc, {
          startY: y + 4,
          head: [block.columns],
          body: block.rows.map((row) => row.map(cellText)),
          theme: "grid",
          styles: { font: "Roboto", fontSize: 8, cellPadding: 3, overflow: "linebreak", textColor: INK },
          headStyles: { fontStyle: "bold", fillColor: [236, 236, 236], textColor: INK },
          margin: { top: MARGIN, bottom: MARGIN + FOOTER_SPACE, left: MARGIN, right: MARGIN },
        });
        y = doc.lastAutoTable.finalY + 12;
      }
    }
  };

  // --- Pages ----------------------------------------------------------------
  const startPages = [];
  let parentOutline = null; // the outline node a subpage hangs under
  for (const { page, depth } of entries) {
    doc.addPage();
    y = MARGIN;
    startPages.push(doc.getNumberOfPages());
    const node = doc.outline.add(depth === 0 ? null : parentOutline, page.title, { pageNumber: doc.getNumberOfPages() });
    if (depth === 0) parentOutline = node;

    style("bold", 18);
    writeLines(doc.splitTextToSize(page.title, contentWidth), MARGIN, 24);
    if (page.status) {
      style("normal", 10, MUTED);
      writeLines(doc.splitTextToSize(page.status, contentWidth), MARGIN, 14);
    }
    y += 8;

    const png = pictures[page.id];
    if (png) {
      const props = doc.getImageProperties(png);
      // Full content width, but never more than half a page high.
      const scale = Math.min(contentWidth / props.width, (pageHeight / 2) / props.height);
      const w = props.width * scale;
      const h = props.height * scale;
      ensureSpace(h + 24);
      doc.addImage(png, "PNG", MARGIN, y + 4, w, h, `picture-${page.id}`);
      y += h + 4;
      style("normal", 8, MUTED);
      writeLines([AI_CAPTION], MARGIN, 12);
      y += 8;
    }

    // A subpage opens with its title as a heading for the Markdown page, and the start page with its H1; the PDF page title already says it.
    const leading = page.blocks.findIndex((b) => b.kind === "heading");
    const head = page.blocks[leading];
    const repeatsTitle = head && (head.text === page.title || head.level === 1);
    drawBlocks(repeatsTitle ? page.blocks.filter((_, i) => i !== leading) : page.blocks);
    // Let the event loop run between pages: a large tenant's PDF would otherwise block the backend.
    await new Promise((r) => setImmediate(r));
  }

  // --- Fill the reserved contents pages, each entry linked to its page.
  entries.forEach(({ page, depth }, i) => {
    doc.setPage(tocFirstPage + Math.floor(i / tocPerPage));
    if (i % tocPerPage === 0) {
      style("bold", 18);
      doc.text("Contents", MARGIN, MARGIN + 16);
    }
    const rowY = TOC_TOP + (i % tocPerPage) * TOC_ROW;
    style("normal", 11);
    // One line per entry: a title too long for the row is cut, the page number stays readable.
    const indent = depth * TOC_INDENT; // a policy subpage sits under Conditional Access (visuals spec 41)
    const title = doc.splitTextToSize(page.title, contentWidth - 50 - indent)[0];
    doc.text(title, MARGIN + indent, rowY);
    doc.text(String(startPages[i]), pageWidth - MARGIN, rowY, { align: "right" });
    doc.link(MARGIN, rowY - 12, contentWidth, 16, { pageNumber: startPages[i] });
  });

  // --- Footer on every page after the title page (start-page spec 29).
  const total = doc.getNumberOfPages();
  for (let i = 2; i <= total; i++) {
    doc.setPage(i);
    style("normal", 8, MUTED);
    // A long customer name cuts the line so it never runs into the page number.
    const footer = `Confidential · Tenant documentation of ${customerName} · Version ${version} · As of ${changedOn}`;
    doc.text(doc.splitTextToSize(footer, contentWidth - 70)[0], MARGIN, pageHeight - MARGIN + 10);
    doc.text(`Page ${i} of ${total}`, pageWidth - MARGIN, pageHeight - MARGIN + 10, { align: "right" });
  }

  return Buffer.from(doc.output("arraybuffer"));
}

module.exports = { buildTenantDocPdf, addRoboto };

/**
 * PDF export for the Access Analyzer — a shareable, human-readable report
 * that mirrors the on-screen output: a titled header (what this is, the
 * principal, the tenant, the timestamp), the KPI summary, one table per access
 * plane, API permissions and credentials for applications, group memberships
 * and owned objects.
 *
 * Which sections appear follows the same visibleSections() predicate the page
 * and the workbook use. That matters more in a PDF than on screen: "No
 * assignments found" under a heading the principal kind cannot have reads as a
 * finding, and there is no footnote here to correct it with.
 *
 * jsPDF + jspdf-autotable are DYNAMICALLY imported inside the builder so they
 * stay in their own lazy chunk and never weigh on the initial bundle — the code
 * runs only when an admin actually exports. Cell text comes from the shared
 * accessExport formatters, so the PDF matches the table and the CSV exactly.
 *
 * The report is built from the already-resolved result in memory: no Graph,
 * ARM or Exchange call happens here.
 */

import type { jsPDF } from "jspdf";
import type { CellHookData } from "jspdf-autotable";
import { AZURE_LEVEL_LABEL, TIER_LABEL_SHORT } from "@/lib/tiers";
import { PLANE_LABEL } from "@/lib/access/accessLabels";
import {
  roleText,
  viaText,
  scopeText,
  stateText,
  assignmentTierText,
  highestTierText,
  slugify,
  ownedPrivilegeText,
  ownedObjectLink,
  groupMembershipLink,
  resourceLink,
  OWNED_KIND_LABEL,
  appPermissionTable,
  credentialTable,
} from "@/lib/access/accessExport";
import type { AccessReportMeta } from "@/lib/access/accessExport";
import { visibleSections } from "@/lib/access/principal";
import type {
  AccessAssignment,
  AccessPlane,
  AccessSection,
  GroupMembership,
  AccessResult,
} from "@/types/access";

const MARGIN = 40;

/** The seven planes with the section titles the page uses (verbatim). */
const PLANE_SECTIONS: { plane: AccessPlane; title: string }[] = [
  { plane: "entra", title: "Entra ID directory roles" },
  { plane: "azure", title: "Azure RBAC role assignments (management plane)" },
  { plane: "exchange", title: "Exchange Online management roles" },
  { plane: "sharepoint", title: "SharePoint access" },
  { plane: "fabric", title: "Fabric access" },
  { plane: "defender", title: "Microsoft Defender XDR (Unified RBAC)" },
  { plane: "billing", title: "Azure billing accounts" },
];

type Rgb = [number, number, number];
const RED: Rgb = [185, 28, 28];
const AMBER: Rgb = [146, 64, 14];
const BLUE: Rgb = [30, 64, 175];

/**
 * Tier text colour by cell text, matching the page badges: T0 / Azure Level 0
 * red, T1 / Azure Level 1 amber, T2 / Azure Level 2 blue.
 * Unclassified, Unknown and "—" stay plain.
 */
const TIER_TEXT_RGB = new Map<string, Rgb>([
  [TIER_LABEL_SHORT.t0, RED],
  [TIER_LABEL_SHORT.t1, AMBER],
  [TIER_LABEL_SHORT.t2, BLUE],
  [AZURE_LEVEL_LABEL["0"], RED],
  [AZURE_LEVEL_LABEL["1"], AMBER],
  [AZURE_LEVEL_LABEL["2"], BLUE],
]);

/** "2026-07-26 14:30" — locale-independent so the report is stable. */
function fmtDateTime(d: Date): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

/** The rows of one plane, keyed off the result. */
function planeRows(result: AccessResult, plane: AccessPlane): AccessAssignment[] {
  return result[plane];
}

/**
 * The KPI summary as label/value pairs — the same figures the page shows, and
 * gated by the same visibleSections() predicate so a line never counts a
 * section this principal kind cannot have.
 */
function kpiRows(result: AccessResult): [string, string][] {
  const sections = visibleSections(result.principal.kind);
  const eligible = result.entra.filter((a) => a.state === "eligible").length;
  const active = result.entra.length - eligible;
  const viaGroup = [...result.entra, ...result.azure, ...result.exchange].filter(
    (a) => a.via.kind === "group",
  ).length;

  const rows: [AccessSection | null, string, string][] = [
    [
      "entra",
      "Entra ID roles",
      `${result.entra.length} (${active} active · ${eligible} eligible)`,
    ],
    ["appPermissions", "Application permissions", String(result.appPermissions.length)],
    ["delegatedGrants", "Delegated permissions", String(result.delegatedGrants.length)],
    ["credentials", "Credentials", String(result.credentials.length)],
    ["azure", "Azure RBAC", String(result.azure.length)],
    ["exchange", "Exchange Online", String(result.exchange.length)],
    ["sharepoint", "SharePoint", String(result.sharepoint.length)],
    ["fabric", "Fabric", String(result.fabric.length)],
    ["defender", "Defender XDR", String(result.defender.length)],
    ["billing", "Azure Billing", String(result.billing.length)],
    ["ownership", "Owned objects", String(result.ownership.length)],
    ["membership", "Group memberships", String(result.groupMemberships.length)],
    [
      "signInActivity",
      "Last sign-in",
      result.signInActivity?.lastActivityDateTime.slice(0, 10) ?? "Not recorded",
    ],
    [null, "Inherited via groups", String(viaGroup)],
    // The page's own function, so the report and the screen cannot disagree.
    [null, "Highest tier", highestTierText(result)],
  ];
  return rows
    .filter(([section]) => section === null || sections.has(section))
    .map(([, label, value]): [string, string] => [label, value]);
}

function membershipType(g: GroupMembership): string {
  const flags = [
    g.isAssignableToRole && "Role-assignable",
    g.isDynamic && "Dynamic",
    g.isOnPremSynced && "On-prem",
  ].filter(Boolean) as string[];
  return flags.length ? `${flags.join(", ")} · ${g.category}` : g.category;
}

/** autoTable stamps finalY on the doc; read it to advance the cursor. */
function finalY(doc: jsPDF): number {
  return (doc as unknown as { lastAutoTable: { finalY: number } }).lastAutoTable
    .finalY;
}

/** Break to a new page if `needed` points won't fit below the cursor. */
function ensureSpace(doc: jsPDF, y: number, needed: number): number {
  const pageHeight = doc.internal.pageSize.getHeight();
  if (y + needed > pageHeight - MARGIN) {
    doc.addPage();
    return MARGIN + 16;
  }
  return y;
}

/**
 * Build the report document. Split from the save so it is unit-testable
 * (a test can inspect the bytes without triggering a browser download).
 */
export async function buildAccessPdf(
  result: AccessResult,
  meta: AccessReportMeta,
): Promise<jsPDF> {
  const { jsPDF } = await import("jspdf");
  const autoTable = (await import("jspdf-autotable")).default;

  const doc = new jsPDF({ unit: "pt", format: "a4" });
  const pageWidth = doc.internal.pageSize.getWidth();
  const contentWidth = pageWidth - 2 * MARGIN;

  // Base header style shared by every autoTable call.
  const baseHead = {
    fillColor: [241, 245, 249] as [number, number, number],
    textColor: [15, 23, 42] as [number, number, number],
    fontStyle: "bold" as const,
  };

  /**
   * Render one data table and return its bottom y. Colours the Tier cell and
   * turns a Link cell into a real clickable hyperlink (jsPDF draws the visible
   * URL; doc.link makes the cell rect open it).
   */
  const addTable = (
    startY: number,
    head: string[],
    body: string[][],
    opts: { tierCol?: number; linkCol?: number; widths?: Record<number, number> } = {},
  ): number => {
    // A URL, an ARM path or a group name has no break point: left to auto width it takes the table
    // and splits every other column mid-word ("Contrib/utor", seen 2026-12-04), so such columns get a width.
    const widths = { ...(opts.linkCol !== undefined && { [opts.linkCol]: 110 }), ...opts.widths };
    autoTable(doc, {
      startY,
      head: [head],
      body,
      theme: "grid",
      styles: { fontSize: 8, cellPadding: 3, overflow: "linebreak" },
      headStyles: baseHead,
      margin: { left: MARGIN, right: MARGIN },
      columnStyles: Object.fromEntries(
        Object.entries(widths).map(([col, cellWidth]) => [
          col,
          Number(col) === opts.tierCol ? { halign: "center", cellWidth } : { cellWidth },
        ]),
      ),
      didParseCell: (data: CellHookData) => {
        if (data.section !== "body") return;
        if (data.column.index === opts.tierCol) {
          const rgb = TIER_TEXT_RGB.get(String(data.cell.raw));
          if (rgb) {
            data.cell.styles.textColor = rgb;
            data.cell.styles.fontStyle = "bold";
          }
        }
        if (data.column.index === opts.linkCol && data.cell.raw) {
          data.cell.styles.textColor = [30, 64, 175];
        }
      },
      didDrawCell: (data: CellHookData) => {
        if (
          data.section === "body" &&
          data.column.index === opts.linkCol &&
          data.cell.raw
        ) {
          doc.link(data.cell.x, data.cell.y, data.cell.width, data.cell.height, {
            url: String(data.cell.raw),
          });
        }
      },
    });
    return finalY(doc);
  };

  // --- Header block ------------------------------------------------------
  doc.setFont("helvetica", "bold");
  doc.setFontSize(16);
  doc.setTextColor(15, 23, 42);
  doc.text("IDemFlow — Access Report", MARGIN, 52);

  let y = 68;
  doc.setFont("helvetica", "normal");
  doc.setFontSize(9);
  doc.setTextColor(100, 116, 139);
  const desc = doc.splitTextToSize(
    "Read-only snapshot of the user's resolved access across Entra ID, Azure, Exchange Online, SharePoint, Fabric, Defender XDR and Azure Billing — plus group memberships and owned objects.",
    contentWidth,
  );
  doc.text(desc, MARGIN, y);
  y += desc.length * 11 + 8;

  doc.setFont("helvetica", "bold");
  doc.setFontSize(11);
  doc.setTextColor(15, 23, 42);
  // The subtitle is a user's UPN or an application's client id — omit the
  // parentheses entirely rather than render an empty pair for a principal
  // that carries neither.
  doc.text(
    meta.principalSubtitle
      ? `${meta.principalDisplayName} (${meta.principalSubtitle})`
      : meta.principalDisplayName,
    MARGIN,
    y,
  );
  y += 14;

  doc.setFont("helvetica", "normal");
  doc.setFontSize(8);
  doc.setTextColor(100, 116, 139);
  doc.text(`Object ID: ${meta.principalId}`, MARGIN, y);
  y += 11;
  doc.text(`Tenant: ${meta.tenantName} (${meta.tenantId})`, MARGIN, y);
  y += 11;
  doc.text(`Generated: ${fmtDateTime(meta.generatedAt)}`, MARGIN, y);
  y += 11;

  if (result.exchangeInherited) {
    const ei = result.exchangeInherited;
    doc.setTextColor(30, 64, 175);
    const note = doc.splitTextToSize(
      `Note: ${ei.directoryRoles.join(" / ")} grant the full ${ei.roleGroup} role group in Exchange — ${ei.roleCount} inherited roles summarised, not listed individually.`,
      contentWidth,
    );
    doc.text(note, MARGIN, y);
    y += note.length * 10 + 2;
  }
  y += 8;

  // --- KPI summary -------------------------------------------------------
  autoTable(doc, {
    startY: y,
    head: [["Summary", "Count"]],
    body: kpiRows(result),
    theme: "grid",
    styles: { fontSize: 8, cellPadding: 3 },
    headStyles: baseHead,
    columnStyles: { 1: { halign: "right", cellWidth: 160 } },
    margin: { left: MARGIN, right: MARGIN },
  });
  y = finalY(doc) + 20;

  // --- One section per access plane -------------------------------------
  // Skip a plane the analyzed principal kind cannot have: "No assignments
  // found" under an inapplicable heading reads as a finding, and a PDF has no
  // footnote to correct it with.
  const sections = visibleSections(result.principal.kind);
  for (const { plane, title } of PLANE_SECTIONS) {
    if (!sections.has(plane)) continue;
    // The Exchange section is shared between kinds but fed by two different
    // permission systems, so the heading has to say which one produced the rows
    // — a PDF has no footnote to correct a wrong title with.
    const heading =
      plane === "exchange" && result.principal.kind !== "user"
        ? "Exchange Online application RBAC"
        : title;
    const rows = planeRows(result, plane);
    y = ensureSpace(doc, y, 60);
    doc.setFont("helvetica", "bold");
    doc.setFontSize(11);
    doc.setTextColor(15, 23, 42);
    doc.text(`${heading}  (${PLANE_LABEL[plane]})`, MARGIN, y);
    y += 6;

    if (rows.length === 0) {
      y += 12;
      doc.setFont("helvetica", "italic");
      doc.setFontSize(8);
      doc.setTextColor(120, 120, 120);
      doc.text("No assignments found.", MARGIN, y);
      y += 16;
      continue;
    }

    y =
      addTable(
        y + 4,
        ["Role", "Via", "Scope", "State", "Tier", "Link"],
        rows.map((a) => [
          roleText(a),
          viaText(a),
          scopeText(a),
          stateText(a),
          assignmentTierText(a),
          resourceLink(a),
        ]),
        // The Azure label ("Azure Level 1 · operates the workload") needs two lines'
        // width; "Unclassified" must not break mid-word on the other planes. Via holds group names, Scope ARM paths.
        { tierCol: 4, linkCol: 5, widths: { 1: 95, 2: 105, 4: plane === "azure" ? 84 : 54 } },
      ) + 18;
  }

  // --- API permissions and credentials (applications only) ---------------
  // Rendered from the shared accessExport tables, so the PDF, the workbook and
  // the screen cannot disagree about a cell. A table with only a header row is
  // skipped: for these two, "nothing" is better said by the absence than by an
  // empty grid.
  for (const [section, title, table] of [
    ["appPermissions", "API permissions", appPermissionTable(result)],
    ["credentials", "Credentials", credentialTable(result)],
  ] as [AccessSection, string, string[][]][]) {
    if (!sections.has(section) || table.length <= 1) continue;
    y = ensureSpace(doc, y, 60);
    doc.setFont("helvetica", "bold");
    doc.setFontSize(11);
    doc.setTextColor(15, 23, 42);
    doc.text(title, MARGIN, y);
    y = addTable(y + 10, table[0], table.slice(1)) + 18;
  }

  // --- Group memberships -------------------------------------------------
  y = ensureSpace(doc, y, 60);
  doc.setFont("helvetica", "bold");
  doc.setFontSize(11);
  doc.setTextColor(15, 23, 42);
  doc.text("Group memberships", MARGIN, y);
  if (result.groupMemberships.length === 0) {
    y += 18;
    doc.setFont("helvetica", "italic");
    doc.setFontSize(8);
    doc.setTextColor(120, 120, 120);
    doc.text("No direct group memberships.", MARGIN, y);
    y += 16;
  } else {
    y =
      addTable(
        y + 10,
        ["Group", "Type", "Link"],
        result.groupMemberships.map((g) => [
          g.displayName,
          membershipType(g),
          groupMembershipLink(g),
        ]),
        { linkCol: 2 },
      ) + 18;
  }

  // --- Owned objects -----------------------------------------------------
  y = ensureSpace(doc, y, 60);
  doc.setFont("helvetica", "bold");
  doc.setFontSize(11);
  doc.setTextColor(15, 23, 42);
  doc.text("Owned objects", MARGIN, y);
  if (result.ownership.length === 0) {
    y += 18;
    doc.setFont("helvetica", "italic");
    doc.setFontSize(8);
    doc.setTextColor(120, 120, 120);
    doc.text("No owned objects.", MARGIN, y);
  } else {
    addTable(
      y + 10,
      ["Name", "Kind", "Detail", "Status", "Privilege", "Link"],
      result.ownership.map((o) => [
        o.appId ? `${o.displayName} (${o.appId})` : o.displayName,
        OWNED_KIND_LABEL[o.kind],
        o.detail ?? o.notes ?? "",
        o.status ? (o.status === "enabled" ? "Enabled" : "Disabled") : "",
        ownedPrivilegeText(o),
        ownedObjectLink(o),
      ]),
      // A name carries its appId, a privilege long permission names: neither breaks, so the short columns get a width.
      { linkCol: 5, widths: { 0: 145, 1: 72, 3: 45, 4: 150, 5: 50 } },
    );
  }

  // --- Page footer on every page ----------------------------------------
  const totalPages = doc.getNumberOfPages();
  const pageHeight = doc.internal.pageSize.getHeight();
  for (let i = 1; i <= totalPages; i++) {
    doc.setPage(i);
    doc.setFont("helvetica", "normal");
    doc.setFontSize(8);
    doc.setTextColor(120, 120, 139);
    doc.text("IDemFlow · Access Report", MARGIN, pageHeight - 22);
    doc.text(`Page ${i} / ${totalPages}`, pageWidth - MARGIN, pageHeight - 22, {
      align: "right",
    });
  }

  return doc;
}

/** Build the report and trigger the browser download. */
export async function exportAccessPdf(
  result: AccessResult,
  meta: AccessReportMeta,
): Promise<void> {
  const doc = await buildAccessPdf(result, meta);
  const slug = slugify(meta.principalDisplayName, meta.principalId);
  const date = meta.generatedAt.toISOString().slice(0, 10);
  doc.save(`access-report-${slug}-${date}.pdf`);
}

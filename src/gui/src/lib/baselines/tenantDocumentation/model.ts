/**
 * Tenant documentation: the page model.
 *
 * Turns one all-categories baseline verify (the Drift Report's composition)
 * into plain-JSON pages: one per category plus a home page. The Markdown
 * renderer (markdown.ts) and the backend's PDF builder both draw from this
 * model, so the wiki and the PDF can never disagree.
 *
 * Determinism is the point (spec 13a): the same tenant must give the same
 * pages byte for byte, because a commit happens only when a file changed.
 * So lists from Graph are sorted, and no timestamp (`verifiedAt`, created
 * or modified dates) is ever copied into a block.
 */

import { enumerateDesiredLeaves } from "@/lib/baselines/baselineDiff";
import { CATEGORY_BY_ID } from "@/lib/baselines/postureCatalog";
import {
  caPolicyRefs,
  crossTenantTable,
  type CaRefKind,
  type DiagramName,
  type DiagramSpec,
} from "@/lib/baselines/tenantDocumentation/diagrams";
import {
  GENERIC_LABELS,
  OPERATOR_LINES,
  applyNames,
  buildModel,
  byString,
  type CaModel,
  type Entry,
  type GrantCard,
  type ScopeCard,
} from "@/lib/baselines/tenantDocumentation/diagrams/caModel";
import { settingLabel, settingValueLabel } from "@/lib/baselines/tenantDocumentation/settingLabels";
import {
  buildPictureInputs,
  canonical,
  pimCheckRows,
  valueAt,
} from "@/lib/baselines/tenantDocumentation/pictureInputs";
import type { UnifiedCategoryDriftEntry } from "@/lib/baselines/verifyAllCategories";
import { isGuid } from "@/lib/guid";
import { entraRoleEntry } from "@/lib/tiering/roleTiering";
import type { DirectoryObjectInfo } from "@/lib/access/permissionCheck";
import type { BaselineResourceVerifyResult, BaselineVerifyResult } from "@/types/baselines";
import { CA_STATE_LABEL, type CaNamedLocation, type CaPolicy } from "@/types/conditionalAccess";

/**
 * One block of a page. Text is plain, NOT Markdown-escaped: each renderer
 * escapes for itself. `trusted` marks IDemFlow's own catalog prose, never
 * tenant data: only there may a `…` span render as code.
 */
export type DocBlock =
  /** `level` 3: a sub-heading inside "All settings" (visuals spec 51); 1: the start page's title; otherwise a section heading. */
  | { kind: "heading"; text: string; level?: 1 | 3 }
  /** `status`: the status the paragraph sums up, shown as a badge on the start page (start page spec 10). */
  | { kind: "paragraph"; text: string; trusted?: true; status?: string }
  | { kind: "bullets"; items: string[]; trusted?: true }
  /**
   * `pageLinks[i]`: the page id the column-0 cell of row i links to;
   * `statusColumn`: the column holding status words (emoji in Markdown only).
   */
  | { kind: "table"; columns: string[]; rows: DocCell[][]; statusColumn?: number; pageLinks?: string[] }
  | { kind: "banner"; text: string }
  | { kind: "link"; text: string; url: string }
  /** A fold with a fixed summary text (visuals spec 9). */
  | { kind: "details"; summary: string; blocks: DocBlock[] }
  /** A drawn diagram (visuals spec 15); `alt` can hold tenant text. */
  | { kind: "diagram"; id: string; alt: string }
  /** A part of the start page that each renderer fills from its own options; the PDF skips it (start page spec 6-14). */
  | { kind: "slot"; name: StartPageSlot };

/** The start page parts that depend on the run, not on the tenant: logo, key facts, illustration, PDF link, IT contacts. */
export type StartPageSlot = "logo" | "facts" | "picture" | "pdf" | "contacts";

/** A table cell: plain text, or a setting's label with its technical path beneath (visuals spec 6). */
export type DocCell = string | { text: string; code: string };

/** One page of the documentation. */
export interface DocPage {
  /** "home", the catalog category id, or `conditional-access/<policy id>` for a CA subpage */
  id: string;
  title: string;
  /** Wiki file name without ".md"; "" for home (the renderer writes it as `<folder>.md`) */
  fileName: string;
  /** "In sync" | "N deviations" | "Not available: Entra ID P2 missing" | "Not fully checked" | "Not read"; a CA subpage: the policy's state */
  status: string;
  blocks: DocBlock[];
  /** Pages under this one; only the Conditional Access page has them (visuals spec 17). */
  subpages?: DocPage[];
}

/** One diagram to draw, shown on the page `pageId` (visuals spec 31). */
export interface DocDiagram {
  id: string;
  pageId: string;
  spec: DiagramSpec;
}

/** A read that failed: any entry fails the run before anything is published (spec 34). */
export interface DocReadError {
  category: string;
  resource: string;
  message: string;
}

/** What the LLM may see for one page's picture (spec 20): design settings only, keys sorted. */
export interface PictureInput {
  pageId: string;
  title: string;
  input: unknown;
}

/** The whole documentation of one tenant. */
export interface TenantDocModel {
  tenantLabel: string;
  tenantId: string;
  /** The tenant with its ID, as the PDF and the repository hints name it (spec 1, visuals spec 40) */
  tenantName: string;
  version: string;
  /** The tenant's organization as Graph names it; absent or null when that read failed. */
  organization?: TenantDocMeta["organization"];
  home: DocPage;
  /** Category pages in catalog order */
  pages: DocPage[];
  readErrors: DocReadError[];
  pictureInputs: PictureInput[];
  /** Every diagram of the pages, in page order */
  diagrams: DocDiagram[];
}

/** The display names getByIds returned, or why the read failed. */
export type DirectoryNames = { objects: ReadonlyMap<string, DirectoryObjectInfo> } | { error: string };

/** Who generated the documentation, for the home page. */
export interface TenantDocMeta {
  tenantLabel: string;
  tenantId: string;
  version: string;
  /** The tenant's organization as Graph names it; absent or null when that read failed. */
  organization?: { displayName: string; initialDomain: string | null; defaultDomain?: string | null } | null;
}

/**
 * The IDemFlow pages the catalog prose names by path, as the sidebar shows
 * them (components/layout/Sidebar.tsx). A path means nothing in a
 * repository, so the prose names the page; the Markdown renderer links the
 * name when the instance's IDemFlow URL is set.
 */
export const IDEMFLOW_PAGES: Record<string, string> = {
  "/tiering/pim": "IDemFlow → More tools → PIM Overview",
  "/tiering/ca": "IDemFlow → More tools → CA Audit",
};

/**
 * Catalog prose with every IDemFlow path replaced by its page's name; an
 * unknown path stays. Also applied to the verifiers' "missing" sentences,
 * which name pages too but stay untrusted (escaped, never linked).
 */
function catalogProse(text: string): string {
  return text.replace(/(?<![\w/])\/[a-z][a-z0-9/-]*[a-z0-9]/g, (path) => IDEMFLOW_PAGES[path] ?? path);
}

const CA_CATEGORY_ID = "conditional-access";
const NOT_FOUND = "(not found)";
/** Why a directory object Graph returned has no name (visuals spec 63). */
const NO_NAME = "exists, but its name was not returned";

/**
 * Azure DevOps wiki file name of a page title (spec 16b): a literal "-"
 * becomes %2D first, then a space becomes "-", and the characters the wiki
 * encodes are percent-encoded.
 */
export function wikiFileName(title: string): string {
  return title
    .replace(/%/g, "%25")
    .replace(/-/g, "%2D")
    .replace(/ /g, "-")
    .replace(/[:*?|"<>]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
}

/**
 * A setting's value as table text: the admin center's wording of a labelled
 * setting (visuals spec 6–8), plain JSON otherwise.
 */
function formatValue(resourceType: string, propertyName: string, value: unknown): string {
  if (value === undefined) return "(not set)";
  const labelled = settingValueLabel(resourceType, propertyName, value);
  if (labelled !== undefined) return labelled;
  return typeof value === "string" ? value : JSON.stringify(canonical(value));
}

/** The status sentence of a missing licence. */
function notAvailable(license: "P1" | "P2"): string {
  return `Not available: Entra ID ${license} missing`;
}

/** "1 deviation" / "N deviations". */
function deviations(count: number): string {
  return `${count} deviation${count === 1 ? "" : "s"}`;
}

/** The licence a category lacks, P2 before P1; undefined when nothing was refused for it. */
function missingLicense(result: BaselineVerifyResult): "P1" | "P2" | undefined {
  const licenses = result.resources.map((r) => r.licenseRequired);
  return licenses.includes("P2") ? "P2" : licenses.includes("P1") ? "P1" : undefined;
}

/** A setting's name: the admin center's label with the property path beneath, else the path (visuals spec 6). */
function settingCell(resourceType: string, path: string): DocCell {
  const label = settingLabel(resourceType, path);
  return label ? { text: label, code: path } : path;
}

const NOT_FULLY_CHECKED = "Not fully checked";

/**
 * A page's status (spec 43): deviations first, then a licence missing for every check, then
 * "Not fully checked" when a check reported "missing" (no snapshot, no
 * break-glass account, no CA policy, a 404 singleton), else in sync.
 */
function pageStatus(result: BaselineVerifyResult): string {
  if (result.totalDriftedProperties > 0) return deviations(result.totalDriftedProperties);
  const license = missingLicense(result);
  // Only when the licence rules out every check: a single unavailable setting shows on its own row.
  if (license && result.resources.every((r) => r.licenseRequired)) return notAvailable(license);
  return result.resources.some((r) => r.status === "missing") ? NOT_FULLY_CHECKED : "In sync";
}

/**
 * The posture's rationale as blocks: plain lines become paragraphs, runs of
 * "•" lines become one bullet list.
 */
function rationaleBlocks(rationale: string): DocBlock[] {
  const blocks: DocBlock[] = [];
  for (const raw of rationale.split("\n")) {
    const line = raw.trim();
    if (!line) continue;
    if (!line.startsWith("•")) {
      blocks.push({ kind: "paragraph", text: catalogProse(line), trusted: true });
      continue;
    }
    const item = catalogProse(line.replace(/^•\s*/, ""));
    const last = blocks[blocks.length - 1];
    if (last?.kind === "bullets") last.items.push(item);
    else blocks.push({ kind: "bullets", items: [item], trusted: true });
  }
  return blocks;
}

/** What to say instead of a table when a resource has no live state to show. */
function unreadableSentence(r: BaselineResourceVerifyResult): string | null {
  if (r.licenseRequired) return `${notAvailable(r.licenseRequired)}.`;
  if (r.status === "error") return `Could not be read: ${r.errorMessage ?? "unknown error"}`;
  return null;
}

/** What one resource adds to a category page: its blocks under "All settings" and its rows of "Deviations". */
interface ResourcePart {
  blocks: DocBlock[];
  /** Setting, desired, live (visuals spec 9) */
  deviations: DocCell[][];
}

/** Desired vs live for every setting the posture names (spec 6), drift marked. */
function singletonBlocks(r: BaselineResourceVerifyResult): ResourcePart {
  const type = r.resource.resourceType;
  const blocks: DocBlock[] = [{ kind: "heading", text: r.resource.displayName }];
  // A rule comparison reports one entry of an array leaf as `<leaf>[<entry>]`, and one named
  // restriction at its parent path; either is one finding, whatever leaves it spans.
  const under = (path: string) =>
    r.driftedProperties.filter(
      (d) => d.propertyName.startsWith(`${path}[`) || (r.resource.comparison !== undefined && path.startsWith(`${d.propertyName}.`)),
    );
  // The diff stops at a live parent that is not an object, so its drift path is the parent's.
  const drifted = (path: string) =>
    under(path).length > 0 ||
    r.driftedProperties.some((d) => d.propertyName === "" || path === d.propertyName || path.startsWith(`${d.propertyName}.`));
  const leaves = enumerateDesiredLeaves(r.resource.desired);
  const unreadable = unreadableSentence(r);
  const live = (path: string): string => {
    if (unreadable) return r.licenseRequired ? notAvailable(r.licenseRequired) : "Could not be read";
    if (r.status === "missing") return "(does not exist)";
    return formatValue(type, path, valueAt(r.actual, path));
  };
  const status = (path: string): string => {
    if (r.licenseRequired) return "Not available";
    if (r.status === "error") return "Unknown";
    if (r.status === "missing") return "Missing";
    return drifted(path) ? "Drift" : "Matches";
  };
  if (r.status === "error" && !r.licenseRequired) blocks.push({ kind: "paragraph", text: unreadable ?? "" });
  const rows = leaves.map((leaf) => [
    settingCell(type, leaf.propertyName),
    formatValue(type, leaf.propertyName, leaf.desiredValue),
    live(leaf.propertyName),
    status(leaf.propertyName),
  ]);
  blocks.push({ kind: "table", columns: ["Setting", "Desired", "Live", "Status"], rows, statusColumn: 3 });
  if (r.resource.portalUrl) blocks.push({ kind: "link", text: "Open in the Entra admin center", url: r.resource.portalUrl });
  // Each finding of a rule comparison is one deviation, with only its own values and note.
  const listed = new Set<string>();
  const deviations = leaves.flatMap((leaf, i) => {
    const entries = under(leaf.propertyName);
    if (entries.length > 0) {
      const fresh = entries.filter((d) => !listed.has(d.propertyName));
      fresh.forEach((d) => listed.add(d.propertyName));
      return fresh.map((d) => [
        settingCell(type, d.propertyName),
        formatValue(type, d.propertyName, d.desiredValue),
        [formatValue(type, d.propertyName, d.currentValue), d.note].filter(Boolean).join(" "),
      ]);
    }
    return rows[i][3] === "Drift" ? [rows[i].slice(0, 3)] : [];
  });
  return { blocks, deviations };
}

/** Display text of a directory object id: "Name (id)", "id (not found)", or the id with why it has no name (visuals spec 63). */
function nameOf(id: string, objects: ReadonlyMap<string, DirectoryObjectInfo>): string {
  const object = objects.get(id);
  if (!object) return `${id} ${NOT_FOUND}`;
  const name = object.displayName ?? object.userPrincipalName;
  return name ? `${name} (${id})` : `${id} (${NO_NAME})`;
}

/** The keywords Graph mixes into a CA user list, as readers know them. */
const USER_KEYWORDS: Record<string, string> = {
  All: "All users",
  None: "None",
  GuestsOrExternalUsers: "Guests or external users",
};

/** One users-and-groups cell of the CA policy table, sorted, one principal per line. */
function principalsCell(
  users: string[] | undefined,
  groups: string[] | undefined,
  guests: { guestOrExternalUserTypes?: string } | null | undefined,
  objects: ReadonlyMap<string, DirectoryObjectInfo>,
): string {
  const lines = [
    ...(users ?? []).map((id) => USER_KEYWORDS[id] ?? (isGuid(id) ? nameOf(id, objects) : id)),
    ...(groups ?? []).map((id) => `Group: ${nameOf(id, objects)}`),
    ...(guests?.guestOrExternalUserTypes ? [`Guests or external users: ${guests.guestOrExternalUserTypes}`] : []),
  ].sort();
  return lines.length > 0 ? lines.join("\n") : "None";
}

/** Role template ids named from the tier data, sorted; an unclassified role keeps its id. */
function roleNames(ids: string[] | undefined): string[] {
  return (ids ?? []).map((id) => entraRoleEntry(id)?.name ?? `${id} (unclassified role)`).sort();
}

/** Name, then id; `<` on the strings, because localeCompare depends on the locale (spec 13a). */
function byNameThenId(a: { displayName: string; id: string }, b: { displayName: string; id: string }): number {
  if (a.displayName !== b.displayName) return a.displayName < b.displayName ? -1 : 1;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/**
 * One entry of a diagram band as a line of its text twin, marked the way the
 * diagram marks it (visuals spec 58); a Grant or Session entry, which the
 * diagram leaves unheaded, has no label either.
 */
function entryLine(e: Entry): string {
  const label = GENERIC_LABELS.includes(e.label) ? "" : `${e.label}: `;
  if (e.unresolved) return `${label}${e.text} (unresolved: ${e.unresolved})`;
  if (e.label === "Unrecognised") return `Unrecognised: ${e.field ?? ""}: ${e.text}`;
  const detail = e.detail !== undefined ? ` (${e.detail})` : "";
  const combos = e.combos?.length ? ` (${e.combos.join(" or ")})` : "";
  return `${label}${e.text}${detail}${e.builtIn ? " (built-in)" : ""}${combos}`;
}

/** One side of a band as one cell: its entries one per line, "None" when empty. */
function sideText(entries: Entry[], caption?: string): string {
  return entries.length > 0 ? [...(caption ? [caption] : []), ...entries.map(entryLine)].join("\n") : "None";
}

/**
 * A policy's facts as the diagram's text twin (visuals spec 58, 62): its id
 * and state, then every side of every band with the same entries the
 * diagram draws (from the same model), as field–value pairs.
 */
function caPolicyFields(p: CaPolicy, model: CaModel): [string, string][] {
  const [users, resources, conditions, grant] = model.cards;
  const controls = grant.operator ? OPERATOR_LINES[grant.operator][0] : undefined;
  const description = typeof p.description === "string" ? p.description.trim() : "";
  return [
    ["Policy ID", p.id],
    ["State", CA_STATE_LABEL[p.state] ?? p.state],
    // CA readability spec 15: the admin's description only when there is one, the last change always.
    ...(description ? [["Description", description] as [string, string]] : []),
    ["Last modified", utcDate(p.modifiedDateTime)],
    ...[users, resources, conditions].flatMap((card): [string, string][] => [
      [`${card.title}: include`, sideText(card.include)],
      [`${card.title}: exclude`, sideText(card.exclude)],
    ]),
    ...(conditions.notConfigured?.length ? [["Conditions not configured (applies to all)", conditions.notConfigured.join(", ")] as [string, string]] : []),
    ["Grant", sideText(grant.grant, controls)],
    ["Session", sideText(grant.session)],
  ];
}

/** The grant controls of a policy in one line for the CA index, joined by its operator; "None" when it has none. */
function grantLine(grant: GrantCard): string {
  const controls = grant.grant.filter((e) => !e.part).map((e) => (GENERIC_LABELS.includes(e.label) ? e.text : `${e.label}: ${e.text}`));
  return controls.length > 0 ? controls.join(` ${grant.operator ?? "OR"} `) : "None";
}

/** A Graph timestamp as its UTC date (CA readability spec 15); none as "Not recorded by Entra", an unparsable one as Graph wrote it. */
function utcDate(value: string | null | undefined): string {
  if (!value) return "Not recorded by Entra";
  const time = Date.parse(value);
  return Number.isNaN(time) ? value : new Date(time).toISOString().slice(0, 10);
}

/** Entries the sentence lists: at most three, then "<word> N more" (CA readability spec 5). */
function sentenceList(items: string[], word = "and"): string {
  if (items.length <= 1) return items[0] ?? "";
  if (items.length > 3) return `${items.slice(0, 3).join(", ")} ${word} ${items.length - 3} more`;
  return `${items.slice(0, -1).join(", ")} ${word} ${items[items.length - 1]}`;
}

/**
 * Lower-cases a text's first letter, for a label or control continuing a
 * sentence; a capitalised second word marks a product name ("Microsoft
 * Entra …", "Conditional Access App Control"), which keeps its capital.
 */
const lowerFirst = (text: string) => (/^\S+ [A-Z]/.test(text) ? text : text.charAt(0).toLowerCase() + text.slice(1));

/** An entry's text, with the diagram's reason when its name could not be resolved (spec 6). */
const entryText = (e: Entry) => (e.unresolved ? `${e.text} (${e.unresolved})` : e.text);

/** One user or resource as the summary names it: a built-in value as it is, an object with its kind ("role Global Administrator"). */
function scopeItem(e: Entry): string {
  return e.builtIn ? entryText(e) : `${lowerFirst(e.label)} ${entryText(e)}`;
}

/** Labels of the tenants that narrow a policy's guest types; a guest must match both. */
const GUEST_TENANT_LABELS = ["Guests from", "Guests only from tenant"];

/**
 * Users as the summary names them: the guest types and the tenants that
 * narrow them become one item ("guests or external users (…) from …"), so the
 * summary never reads the intersection as two groups.
 */
function userItems(entries: Entry[]): string[] {
  const types = entries.find((e) => e.label === "Guests or external users");
  if (!types) return entries.map(scopeItem);
  const tenants = entries.filter((e) => GUEST_TENANT_LABELS.includes(e.label)).map(entryText);
  return entries
    .filter((e) => !GUEST_TENANT_LABELS.includes(e.label))
    .map((e) => (e === types ? `guests or external users (${e.text})${tenants.length > 0 ? ` from ${tenants.join(" or ")}` : ""}` : scopeItem(e)));
}

/**
 * A grant or session control in the summary: Entra's "Require …" controls as
 * what is required, the others as their label with the value in brackets
 * ("sign-in frequency (Every 30 days)"), so no colon follows the list's own.
 */
function controlItem(e: Entry): string {
  if (GENERIC_LABELS.includes(e.label)) return lowerFirst(e.text.replace(/^Require /, ""));
  if (e.label === "Terms of use") return `acceptance of ${entryText(e)}`;
  return `${lowerFirst(e.label)} (${entryText(e)})`;
}

/** Resource labels a policy targets instead of apps, listed under their own label, singular for one entry (CA list spec 5). */
const ACTION_RESOURCES: Readonly<Record<string, [string, string]>> = {
  "User action": ["User action", "User actions"],
  "Authentication context": ["Authentication context", "Authentication contexts"],
};

/**
 * What the policy is about as a list item: "Resources: <resources>", or
 * "User action(s): …" / "Authentication context(s): …" when it targets those
 * (Graph lets a policy target apps, user actions or authentication contexts,
 * never a mix).
 */
function resourceItem(entries: Entry[], fallback: string): string {
  const kind = entries[0]?.label;
  if (kind && Object.prototype.hasOwnProperty.call(ACTION_RESOURCES, kind) && entries.every((e) => e.label === kind)) {
    const [one, many] = ACTION_RESOURCES[kind];
    return `${entries.length === 1 ? one : many}: ${sentenceList(entries.map(entryText))}`;
  }
  return `Resources: ${sentenceList(entries.map(scopeItem)) || fallback}`;
}

/**
 * The conditions as list items (CA list spec 5, 6): per condition the included
 * values, then the excluded after "except". A condition whose only value means
 * "any" restricts nothing and is left out, as the diagram mutes it. Nothing
 * included reads "any" (a device filter in exclude mode), unless the included
 * values are ones IDemFlow does not recognise.
 */
function conditionItems(card: ScopeCard): string[] {
  const known = (e: Entry) => e.label !== "Unrecognised";
  const labels = [...new Set([...card.include, ...card.exclude].filter(known).map((e) => e.label))];
  return labels.flatMap((label) => {
    const include = card.include.filter((e) => known(e) && e.label === label);
    const exclude = card.exclude.filter((e) => known(e) && e.label === label);
    if (exclude.length === 0 && include.every((e) => e.any)) return [];
    const included =
      include.length > 0
        ? sentenceList(include.map(entryText))
        : card.include.some((e) => e.of === label)
          ? "values IDemFlow does not recognise"
          : "any";
    return [`${label}: ${included}${exclude.length > 0 ? ` except ${sentenceList(exclude.map(entryText))}` : ""}`];
  });
}

/**
 * What a policy does, as a short lead sentence and a list (CA list spec 1-8),
 * built from the same named model the diagram draws, so the two cannot
 * disagree. The lead sentence names only the grant action, so it stays short
 * whatever the tenant holds; whom and what the policy covers goes into the
 * list. The state prefix uses the page's own labels; Unrecognised entries are
 * not put into words, a closing paragraph points to the facts instead.
 */
function caSummaryBlocks(p: CaPolicy, model: CaModel): DocBlock[] {
  const [users, resources, conditions, grant] = model.cards;
  const recognised = (entries: Entry[]) => entries.filter((e) => e.label !== "Unrecognised");
  /** An include side: its entries, else "none" only when it is truly empty, never when IDemFlow just could not read it. */
  const included = (entries: Entry[], items: string[], noun: string) =>
    sentenceList(items) || (entries.length > 0 ? `${noun} IDemFlow does not recognise` : `no ${noun}`);
  const whoNot = userItems(recognised(users.exclude));
  const whatNot = recognised(resources.exclude).map(scopeItem);
  const controls = recognised(grant.grant).filter((e) => !e.part).map(controlItem);
  const session = recognised(grant.session).map(controlItem);
  const action = grant.block
    ? "blocks access"
    : controls.length > 0
      ? `requires ${sentenceList(controls, grant.operator === "AND" ? "and" : "or")}`
      : grant.grant.length > 0
        ? // Only controls IDemFlow cannot name: Entra still enforces them, so never "no grant control" (CA list spec 2).
          "requires grant controls IDemFlow does not recognise"
        : session.length > 0
        ? "applies only session controls"
        : "sets no grant or session control";
  const lead =
    p.state === "disabled"
      ? `${CA_STATE_LABEL.disabled}. If enabled, this policy ${action}.`
      : `${p.state === "enabledForReportingButNotEnforced" ? `${CA_STATE_LABEL.enabledForReportingButNotEnforced}: logged, not enforced. ` : ""}This policy ${action}.`;
  const items = [
    `Users: ${included(users.include, userItems(recognised(users.include)), "users")}`,
    ...(whoNot.length > 0 ? [`Except users: ${sentenceList(whoNot)}`] : []),
    resourceItem(recognised(resources.include), included(resources.include, [], "resources")),
    ...(whatNot.length > 0 ? [`Except resources: ${sentenceList(whatNot)}`] : []),
    ...conditionItems(conditions),
    ...(session.length > 0 ? [`Session controls: ${sentenceList(session)}`] : []),
  ];
  return [
    { kind: "paragraph", text: lead },
    { kind: "bullets", items },
    // The model also counts a state it does not know, which has no entry of its own.
    ...(model.unrecognised > 0
      ? [{ kind: "paragraph", text: "This policy also sets settings IDemFlow does not recognise; see the policy facts." } satisfies DocBlock]
      : []),
  ];
}

/**
 * The one-line summary of the CA index (visuals spec 17): who is included
 * (the first entry, plus how many more), then the first grant line.
 */
function caSummary(p: CaPolicy, objects: ReadonlyMap<string, DirectoryObjectInfo>, grant: GrantCard): string {
  const users = p.conditions?.users;
  const scope = [
    ...principalsCell(users?.includeUsers, users?.includeGroups, users?.includeGuestsOrExternalUsers, objects)
      .split("\n")
      .filter((line) => line !== "None"),
    ...roleNames(users?.includeRoles),
  ];
  const who = scope.length === 0 ? "None" : scope.length === 1 ? scope[0] : `${scope[0]} (+${scope.length - 1} more)`;
  return `${who}; ${grantLine(grant)}`;
}

/** The directory object kinds a CA diagram names from the getByIds read. */
const OBJECT_KINDS: ReadonlySet<CaRefKind> = new Set<CaRefKind>(["user", "group", "servicePrincipal", "agent"]);

/** Why a referenced object or list entry has no name: the read did not return it. */
export const NOT_IN_TENANT = "not found in this tenant (deleted, or an ID from elsewhere)";

/** A directory object as a diagram names it: users with their UPN, service and agent identities with their appId. */
function objectName(object: DirectoryObjectInfo | undefined): DiagramName {
  if (!object) return { unresolved: NOT_IN_TENANT };
  if (!object.displayName) return { unresolved: NO_NAME };
  const detail = object.userPrincipalName ?? object.appId;
  return detail ? { text: object.displayName, detail } : { text: object.displayName };
}

/**
 * The names one policy's diagram shows, and only that policy's (visuals spec
 * 32): objects from getByIds, roles from the tier data, named locations,
 * authentication contexts and apps from `lookups`. A key left out is drawn
 * as "not read" (external tenants, filtering profiles).
 */
function diagramNames(
  policy: CaPolicy,
  objects: ReadonlyMap<string, DirectoryObjectInfo>,
  lookups: Readonly<Record<string, DiagramName>>,
): Record<string, DiagramName> {
  const names: Record<string, DiagramName> = {};
  for (const { kind, id } of caPolicyRefs(policy)) {
    if (OBJECT_KINDS.has(kind)) names[`object:${id}`] = objectName(objects.get(id));
    else if (kind === "role") {
      const role = entraRoleEntry(id);
      names[`role:${id}`] = role ? { text: role.name } : { unresolved: "not in IDemFlow's role data" };
    } else {
      const key = `${kind}:${id}`;
      if (Object.prototype.hasOwnProperty.call(lookups, key)) names[key] = lookups[key];
    }
  }
  return names;
}

/** The longest title a subpage file name takes, in characters (visuals spec 55): keeps the name under 255 bytes. */
const MAX_TITLE_CHARS = 60;

/**
 * File names of pages listed under one page (visuals spec 25, 33, 46, 55):
 * the title's first 60 characters through `map` (the platform's file-name
 * rule), compared without case; on a clash every clashing page gets
 * `-<first 8 characters of its id>`, and a name that still clashes after that
 * gets its full id; a title that maps to nothing takes the id. Control
 * characters become spaces before the mapping and leading dots and hyphens go
 * after it, so tenant text never names a hidden file.
 */
export function subpageFileNames(pages: { id: string; title: string }[], map: (title: string) => string): string[] {
  const name = (text: string) => map(text.replace(/[\u0000-\u001f\u007f]/g, " ")).replace(/^[.-]+/, "");
  const objectId = (pageId: string) => pageId.slice(pageId.lastIndexOf("/") + 1);
  // Code points, not UTF-16 units, so the cut never splits a surrogate pair.
  const names = pages.map((p) => name(Array.from(p.title).slice(0, MAX_TITLE_CHARS).join("")) || name(objectId(p.id)));
  /** Whether a name occurs more than once in a list, ignoring case. */
  const clashes = (list: string[]) => {
    const count = new Map<string, number>();
    for (const n of list) count.set(n.toLowerCase(), (count.get(n.toLowerCase()) ?? 0) + 1);
    return (n: string) => (count.get(n.toLowerCase()) ?? 0) > 1;
  };
  const first = clashes(names);
  const suffixed = names.map((n, i) => (first(n) ? `${n}-${name(objectId(pages[i].id).slice(0, 8))}` : n));
  const second = clashes(suffixed);
  return suffixed.map((n, i) => (second(n) ? `${names[i]}-${name(objectId(pages[i].id))}` : n));
}

/**
 * Azure DevOps wiki file name of a subpage: "/", "\" and "#" would leave or
 * break the page path and surrogate characters (emoji) are not allowed, so
 * they become spaces; a trailing "." is dropped (visuals spec 46, 56).
 */
function wikiSubpageName(title: string): string {
  return wikiFileName(title.replace(/[\\/#]|[\uD800-\uDBFF][\uDC00-\uDFFF]|[\uD800-\uDFFF]/g, " ").trim().replace(/[.\s]+$/, ""));
}

/** A CA policy's subpage: its diagram, then its facts as the diagram's text twin (visuals spec 17, 58). */
function caSubpage(p: CaPolicy, model: CaModel, fileName: string): DocPage {
  return {
    id: `${CA_CATEGORY_ID}/${p.id}`,
    title: p.displayName,
    fileName,
    status: CA_STATE_LABEL[p.state] ?? p.state,
    blocks: [
      { kind: "heading", text: p.displayName },
      ...caSummaryBlocks(p, model),
      { kind: "diagram", id: `ca-${p.id}`, alt: `Diagram of the Conditional Access policy ${p.displayName}` },
      { kind: "heading", text: "Policy facts" },
      { kind: "table", columns: ["Field", "Value"], rows: caPolicyFields(p, model) },
    ],
  };
}

/** One CA governance check: its findings, sorted, plus the declared break-glass accounts. */
function caCheckBlocks(r: BaselineResourceVerifyResult, objects: ReadonlyMap<string, DirectoryObjectInfo>): ResourcePart {
  const blocks: DocBlock[] = [{ kind: "heading", text: r.resource.displayName }];
  let drift: DocCell[][] = [];
  if (r.resource.aggregateCheck?.type === "ca-governance" && r.resource.aggregateCheck.check === "break-glass") {
    const ids = [...((r.resource.desired.breakGlassUserIds as string[] | undefined) ?? [])].sort();
    if (ids.length > 0) {
      blocks.push({
        kind: "table",
        columns: ["Declared break-glass account"],
        rows: ids.map((id) => [nameOf(id, objects)]),
      });
    }
  }
  const unreadable = unreadableSentence(r);
  if (unreadable) blocks.push({ kind: "paragraph", text: unreadable });
  else if (r.status === "missing") blocks.push({ kind: "paragraph", text: catalogProse(`Not checked: ${r.errorMessage ?? ""}`) });
  else if (r.status === "matches") blocks.push({ kind: "paragraph", text: "No findings." });
  else {
    const rows = r.driftedProperties
      .map((d) => [d.propertyName, String(d.desiredValue), String(d.currentValue), "Drift"])
      .sort((a, b) => (a.join("\u0000") < b.join("\u0000") ? -1 : 1));
    blocks.push({ kind: "table", columns: ["Item", "Desired", "Finding", "Status"], rows, statusColumn: 3 });
    drift = rows.map(([item, desired, finding]) => [`${r.resource.displayName}: ${item}`, desired, finding]);
  }
  return { blocks, deviations: drift };
}

/**
 * The CA page body (visuals spec 17): an index of every policy linking its
 * subpage, then the three checks; plus the subpages and their diagrams.
 */
function caBlocks(
  result: BaselineVerifyResult,
  objects: ReadonlyMap<string, DirectoryObjectInfo>,
  lookups: Readonly<Record<string, DiagramName>>,
  namedLocations: readonly CaNamedLocation[] | undefined,
): { part: ResourcePart; subpages: DocPage[]; diagrams: DocDiagram[] } {
  const part: ResourcePart = { blocks: [], deviations: [] };
  const subpages: DocPage[] = [];
  const diagrams: DocDiagram[] = [];
  const listed = result.resources.find((r) => Array.isArray(r.actual))?.actual as CaPolicy[] | undefined;
  const policies = listed ? [...listed].sort(byNameThenId) : [];
  // Only beside a readable policy list, or every location would read "No policy" (CA readability spec 19).
  const locations = listed ? namedLocations : undefined;
  // The named locations page sits after the policy pages and shares their file-name clash rule (CA readability spec 7).
  const files = subpageFileNames(
    [
      ...policies.map((p) => ({ id: p.id, title: p.displayName })),
      ...(locations ? [{ id: NAMED_LOCATIONS_PAGE_ID, title: NAMED_LOCATIONS_TITLE }] : []),
    ],
    wikiSubpageName,
  );
  if (listed) {
    const grants: GrantCard[] = [];
    policies.forEach((p, i) => {
      const names = diagramNames(p, objects, lookups);
      // The same named model the diagram draws, so the text twin lists what it shows (visuals spec 58).
      const model = applyNames(buildModel(p), names);
      grants.push(model.cards[3]);
      const subpage = caSubpage(p, model, files[i]);
      subpages.push(subpage);
      // The id names the PNG file; Graph's ids are GUIDs, anything else is not drawn.
      if (isGuid(p.id)) {
        diagrams.push({ id: `ca-${p.id}`, pageId: subpage.id, spec: { kind: "ca-policy", policy: p, names } });
      }
    });
    part.blocks.push(
      { kind: "heading", text: "Policies" },
      { kind: "paragraph", text: stateCountLine(policies) },
      {
        kind: "table",
        columns: ["Policy", "State", "Summary"],
        rows: policies.map((p, i) => [p.displayName, CA_STATE_LABEL[p.state] ?? p.state, caSummary(p, objects, grants[i])]),
        pageLinks: subpages.map((s) => s.id),
      },
    );
  }
  if (locations) {
    const page = namedLocationsPage(locations, policies, files[files.length - 1]);
    subpages.push(page);
    part.blocks.push(
      { kind: "heading", text: NAMED_LOCATIONS_TITLE },
      {
        kind: "table",
        columns: ["Page", "Contents"],
        rows: [[NAMED_LOCATIONS_TITLE, countOf(locations.length, "named location", "named locations")]],
        pageLinks: [page.id],
      },
    );
  }
  for (const r of result.resources) {
    const check = caCheckBlocks(r, objects);
    part.blocks.push(...check.blocks);
    part.deviations.push(...check.deviations);
  }
  const portalUrl = result.resources[0]?.resource.portalUrl;
  if (portalUrl) part.blocks.push({ kind: "link", text: "Open in the Entra admin center", url: portalUrl });
  return { part, subpages, diagrams };
}

/** "1 policy", "3 named locations": a count with its noun in the right number. */
function countOf(n: number, one: string, many: string): string {
  return `${n} ${n === 1 ? one : many}`;
}

/**
 * The CA index's count line (CA readability spec 14): the three known states
 * always, with the page's own labels, then any state Graph adds later under
 * its own value, so the parts always add up to the total.
 */
function stateCountLine(policies: readonly CaPolicy[]): string {
  const count = (state: string) => policies.filter((p) => p.state === state).length;
  const known: string[] = ["enabled", "enabledForReportingButNotEnforced", "disabled"];
  const others = [...new Set(policies.map((p) => String(p.state)).filter((s) => !known.includes(s)))].sort(byString);
  const label = (s: string) => (Object.prototype.hasOwnProperty.call(CA_STATE_LABEL, s) ? CA_STATE_LABEL[s as CaPolicy["state"]] : s);
  return `${countOf(policies.length, "policy", "policies")}: ${[...known, ...others].map((s) => `${count(s)} ${label(s)}`).join(", ")}`;
}

/** Page id and title of the named locations subpage (CA readability spec 7). */
const NAMED_LOCATIONS_PAGE_ID = `${CA_CATEGORY_ID}/named-locations`;
const NAMED_LOCATIONS_TITLE = "Named locations";

/** English country names; built once, since every location's countries go through it. */
const COUNTRY_NAMES = new Intl.DisplayNames(["en"], { type: "region" });

/** A country code as "Germany (DE)", or the code alone when it names no country (CA readability spec 10). */
function countryLabel(code: string): string {
  let name: string | undefined;
  try {
    name = COUNTRY_NAMES.of(code.toUpperCase());
  } catch {
    name = undefined; // not a well-formed region code
  }
  return name && name.toUpperCase() !== code.toUpperCase() ? `${name} (${code})` : code;
}

/** How Entra determines a country, as the portal names it (CA readability spec 10). */
const COUNTRY_LOOKUP: Readonly<Record<string, string>> = {
  clientIpAddress: "Determined by: IP address",
  authenticatorAppGps: "Determined by: GPS of the Authenticator app",
};

/** One named location as a row: Name, Type, Trusted, Definition (CA readability spec 9, 10); Used by is added by the caller. */
function namedLocationCells(l: CaNamedLocation): [string, string, string, string] {
  const name = l.displayName || l.id;
  const type = l["@odata.type"] ?? "";
  if (type === "#microsoft.graph.ipNamedLocation") {
    const ranges = (l.ipRanges ?? []).map((r) => r.cidrAddress ?? "").filter(Boolean);
    return [name, "IP ranges", l.isTrusted === true ? "Yes" : "No", ranges.join("\n") || "None"];
  }
  if (type === "#microsoft.graph.countryNamedLocation") {
    const countries = (l.countriesAndRegions ?? []).map(countryLabel).sort(byString);
    const lines = [
      ...countries,
      ...(l.includeUnknownCountriesAndRegions === true ? ["Unknown countries and regions included"] : []),
      ...(l.countryLookupMethod && Object.prototype.hasOwnProperty.call(COUNTRY_LOOKUP, l.countryLookupMethod)
        ? [COUNTRY_LOOKUP[l.countryLookupMethod]]
        : []),
    ];
    return [name, "Countries", "Not applicable", lines.join("\n") || "None"];
  }
  return [name, `Unrecognised (${type || "no type"})`, "", ""];
}

/** Whether a policy includes or excludes "All trusted networks and locations". */
function usesAllTrusted(p: CaPolicy): boolean {
  const l = (p.conditions as { locations?: { includeLocations?: unknown; excludeLocations?: unknown } } | undefined)?.locations;
  return [l?.includeLocations, l?.excludeLocations].some((list) => Array.isArray(list) && list.includes("AllTrusted"));
}

/**
 * The named locations subpage (CA readability spec 7-12, 21): every location
 * of the tenant, sorted by name then id, with the policies that include or
 * exclude it by name, and for a trusted IP location also those that use "All
 * trusted networks and locations".
 */
function namedLocationsPage(locations: readonly CaNamedLocation[], policies: readonly CaPolicy[], fileName: string): DocPage {
  const usedBy = (l: CaNamedLocation) => {
    const named = policies.filter((p) => caPolicyRefs(p).some((r) => r.kind === "location" && r.id === l.id)).map((p) => p.displayName);
    const trusted = l["@odata.type"] === "#microsoft.graph.ipNamedLocation" && l.isTrusted === true
      ? policies.filter(usesAllTrusted).map((p) => `${p.displayName} (via all trusted locations)`)
      : [];
    return [...named.sort(byString), ...trusted.sort(byString)];
  };
  const sorted = [...locations].sort((a, b) =>
    byNameThenId({ displayName: a.displayName ?? "", id: a.id }, { displayName: b.displayName ?? "", id: b.id }),
  );
  const rows = sorted.map((l) => {
    const users = usedBy(l);
    return [...namedLocationCells(l), users.length > 0 ? users.join("\n") : "No policy"];
  });
  return {
    id: NAMED_LOCATIONS_PAGE_ID,
    title: NAMED_LOCATIONS_TITLE,
    fileName,
    status: "",
    blocks: [
      { kind: "heading", text: NAMED_LOCATIONS_TITLE },
      rows.length > 0
        ? { kind: "table", columns: ["Name", "Type", "Trusted", "Definition", "Used by"], rows }
        : { kind: "paragraph", text: "No named locations are configured." },
    ],
  };
}

/** One PIM tier: the tier's target against every check, with the live values pimCheckRows evaluates. */
function pimBlocks(r: BaselineResourceVerifyResult): ResourcePart {
  const blocks: DocBlock[] = [{ kind: "heading", text: r.resource.displayName }];
  const unreadable = unreadableSentence(r);
  const rows = pimCheckRows(r);
  let drift: DocCell[][] = [];
  if (unreadable) blocks.push({ kind: "paragraph", text: unreadable });
  else if (r.status === "missing") blocks.push({ kind: "paragraph", text: catalogProse(`Not checked: ${r.errorMessage ?? ""}`) });
  else if (rows) {
    blocks.push({
      kind: "table",
      columns: ["Check", "Target", "Live", "Status"],
      rows: rows.map((row) => [row.parameter, row.expected, row.live, row.drifted ? "Drift" : "Matches"]),
      statusColumn: 3,
    });
    drift = rows.filter((row) => row.drifted).map((row) => [`${r.resource.displayName}: ${row.parameter}`, row.expected, row.live]);
  }
  if (r.resource.portalUrl) blocks.push({ kind: "link", text: "Open in the Entra admin center", url: r.resource.portalUrl });
  return { blocks, deviations: drift };
}

/** The read errors of one category (spec 34); a missing licence is not one (spec 35). */
function readErrorsOf(entry: UnifiedCategoryDriftEntry, title: string): DocReadError[] {
  if (!entry.result) return [{ category: title, resource: "", message: entry.errorMessage ?? "Unknown error" }];
  return entry.result.resources
    .filter((r) => r.status === "error" && !r.licenseRequired)
    .map((r) => ({ category: title, resource: r.resource.displayName, message: r.errorMessage ?? "Unknown error" }));
}

const CROSS_TENANT_DEFAULT = "microsoft.entra.crossTenantAccessPolicyConfigurationDefault";
const CROSS_TENANT_DIAGRAM = "cross-tenant-access";

/**
 * The direction diagram of the cross-tenant access defaults and its text
 * twin, from the same function (visuals spec 19, 39); nothing when the
 * defaults could not be read.
 */
function crossTenantPart(result: BaselineVerifyResult, pageId: string): { blocks: DocBlock[]; diagrams: DocDiagram[] } {
  const r = result.resources.find((x) => x.resource.resourceType === CROSS_TENANT_DEFAULT);
  if (!r || r.status === "error" || r.status === "missing" || r.licenseRequired || r.actual === null || typeof r.actual !== "object") {
    return { blocks: [], diagrams: [] };
  }
  const twin = crossTenantTable(r.actual);
  return {
    blocks: [
      { kind: "diagram", id: CROSS_TENANT_DIAGRAM, alt: "Diagram of the cross-tenant access defaults" },
      { kind: "table", columns: twin.columns, rows: twin.rows },
    ],
    diagrams: [{ id: CROSS_TENANT_DIAGRAM, pageId, spec: { kind: "cross-tenant", policy: r.actual } }],
  };
}

/** The status box sentences of a page (visuals spec 37): at least one, "In sync" when nothing is wrong. */
function statusBanners(result: BaselineVerifyResult, status: string): DocBlock[] {
  const texts: string[] = [];
  if (result.totalDriftedProperties > 0) texts.push(`${deviations(result.totalDriftedProperties)} from the desired state.`);
  const license = missingLicense(result);
  if (license) texts.push(`Not available: Entra ID ${license} is missing, so the settings that need it could not be read.`);
  if (texts.length === 0) {
    texts.push(status === NOT_FULLY_CHECKED ? `${NOT_FULLY_CHECKED}: a check could not run; the sections below say which.` : "In sync");
  }
  return texts.map((text) => ({ kind: "banner", text }));
}

/**
 * One category page (visuals spec 9): status box, what it checks, the
 * deviations, all settings, then the rationale and references folded.
 */
function categoryPage(
  entry: UnifiedCategoryDriftEntry,
  objects: ReadonlyMap<string, DirectoryObjectInfo>,
  lookups: Readonly<Record<string, DiagramName>>,
  namedLocations: readonly CaNamedLocation[] | undefined,
): { page: DocPage; diagrams: DocDiagram[] } {
  const title = CATEGORY_BY_ID[entry.categoryId]?.displayName ?? entry.categoryId;
  const page = { id: entry.categoryId, title, fileName: wikiFileName(title) };
  const result = entry.result;
  if (!result) {
    return {
      page: {
        ...page,
        status: "Not read",
        blocks: [{ kind: "banner", text: `Could not be read: ${entry.errorMessage ?? "unknown error"}` }],
      },
      diagrams: [],
    };
  }

  const status = pageStatus(result);
  const { posture } = result;
  const diagrams: DocDiagram[] = [];
  let subpages: DocPage[] | undefined;
  const settings: DocBlock[] = [];
  const deviationRows: DocCell[][] = [];
  if (entry.categoryId === CA_CATEGORY_ID) {
    const ca = caBlocks(result, objects, lookups, namedLocations);
    settings.push(...ca.part.blocks);
    deviationRows.push(...ca.part.deviations);
    diagrams.push(...ca.diagrams);
    subpages = ca.subpages;
  } else {
    const crossTenant = crossTenantPart(result, entry.categoryId);
    settings.push(...crossTenant.blocks);
    diagrams.push(...crossTenant.diagrams);
    for (const r of result.resources) {
      const part = r.resource.aggregateCheck?.type === "pim-tier" ? pimBlocks(r) : singletonBlocks(r);
      settings.push(...part.blocks);
      deviationRows.push(...part.deviations);
    }
  }

  const blocks: DocBlock[] = [
    ...statusBanners(result, status),
    { kind: "heading", text: "What this page checks" },
    { kind: "paragraph", text: catalogProse(result.category.summary), trusted: true },
    { kind: "paragraph", text: catalogProse(`Posture: ${posture.displayName} (${posture.style}). ${posture.summary}`), trusted: true },
  ];
  if (deviationRows.length > 0) {
    blocks.push({ kind: "heading", text: "Deviations" }, { kind: "table", columns: ["Setting", "Desired", "Live"], rows: deviationRows });
  }
  blocks.push(
    { kind: "heading", text: "All settings" },
    ...settings.map((b): DocBlock => (b.kind === "heading" ? { ...b, level: 3 } : b)),
  );
  const rationale = rationaleBlocks(posture.rationale);
  if (rationale.length > 0) blocks.push({ kind: "details", summary: "Why this posture", blocks: rationale });
  if (posture.references.length > 0) {
    blocks.push({
      kind: "details",
      summary: "References",
      blocks: posture.references.map((ref): DocBlock => ({ kind: "link", text: ref.label, url: ref.url })),
    });
  }
  return { page: { ...page, status, blocks, ...(subpages ? { subpages } : {}) }, diagrams };
}

/** The tenant with its ID (spec 1): Graph's organization, else IDemFlow's label. */
function tenantNameOf(meta: TenantDocMeta): string {
  const org = meta.organization;
  return org
    ? `${org.displayName} (${org.initialDomain ? `${org.initialDomain}, ` : ""}tenant ID ${meta.tenantId})`
    : `${meta.tenantLabel} (${meta.tenantId})`;
}

/** The customer as the start page names it (start page spec 7): the organization's name, else IDemFlow's label. */
export function customerNameOf(model: Pick<TenantDocModel, "organization" | "tenantLabel">): string {
  return model.organization?.displayName ?? model.tenantLabel;
}

/**
 * The key facts of the start page and the PDF title page (start page spec 9),
 * as [label, value] rows; a fact that could not be read is "Unknown".
 * `version` and `changedOn` come from the job's manifest, not from the tenant.
 */
export function startPageFacts(model: TenantDocModel, opts: { version: number; changedOn: string }): [string, string][] {
  return [
    ["Organization", model.organization?.displayName || "Unknown"],
    ["Tenant ID", model.tenantId || "Unknown"],
    ["Primary domain", model.organization?.defaultDomain || "Unknown"],
    ["Version", String(opts.version)],
    ["As of", opts.changedOn],
    ["Generated by", `IDemFlow ${model.version}`],
  ];
}

/** What the documentation is and how it is made (start page spec 8). */
const START_PAGE_PURPOSE =
  "IDemFlow generates this documentation from the live Microsoft Entra tenant and checks every area against its desired state. " +
  "The job rewrites it on its schedule, and every change is one commit, so the history shows what was configured when. " +
  "The job writes the documentation folder: do not edit it by hand, the next run overwrites any change.";

/** How to read a status, one sentence each (start page spec 13). */
const READING_GUIDE = [
  "In sync: every setting of the area matches the desired state.",
  "N deviations: N settings differ from the desired state; the area's page lists each with its desired and live value.",
  "Not fully checked: a check could not run, for example for a missing licence or permission; the area's page says which.",
  "Not available: the tenant lacks the licence the area needs (for example Entra ID P2), so its settings could not be read.",
  "Not read: the area could not be read at all in this run; its page names the error.",
];

/** The first sentence of a category summary, for the home table; IDemFlow's code spans lose their backticks there. */
function firstSentence(text: string): string {
  const plain = catalogProse(text).replace(/`/g, "");
  return plain.match(/^.*?[.!?](?=\s|$)/)?.[0] ?? plain;
}

/**
 * The home page, which is the start page (start page spec 5-14): logo,
 * title, what this is, key facts, one sentence on the whole tenant with its
 * status, the illustration, every category with status and what it covers,
 * the PDF, how to read a status, the IT contacts. The slots are the run's
 * parts the renderer fills. Its status is the deviations total, else
 * "In sync" only when every category page is (spec 43), else "Not fully
 * checked". No banners.
 */
function homePage(entries: UnifiedCategoryDriftEntry[], pages: DocPage[], meta: TenantDocMeta): DocPage {
  const total = entries.reduce((sum, e) => sum + (e.result?.totalDriftedProperties ?? 0), 0);
  const deviating = entries.filter((e) => (e.result?.totalDriftedProperties ?? 0) > 0).length;
  const unsynced = pages.filter((p) => p.status !== "In sync").length;
  const areas = pages.length;
  const sentence =
    deviating > 0
      ? `${deviating} of ${areas} areas deviate from the desired state, ${total} setting${total === 1 ? "" : "s"} in total.`
      : unsynced === 0
        ? `All ${areas} areas match the desired state.`
        : `No area deviates from the desired state; ${unsynced} of ${areas} could not be fully checked.`;
  const status = total > 0 ? deviations(total) : unsynced === 0 ? "In sync" : NOT_FULLY_CHECKED;
  return {
    id: "home",
    title: "Tenant Documentation",
    fileName: "",
    status,
    blocks: [
      { kind: "slot", name: "logo" },
      { kind: "heading", text: `${customerNameOf(meta)} – Microsoft Entra tenant documentation`, level: 1 },
      { kind: "paragraph", text: START_PAGE_PURPOSE },
      { kind: "slot", name: "facts" },
      { kind: "paragraph", text: sentence, status },
      { kind: "slot", name: "picture" },
      { kind: "heading", text: "Contents" },
      {
        kind: "table",
        columns: ["Category", "Status", "What it covers"],
        rows: pages.map((page, i) => [
          page.title,
          page.status,
          firstSentence(entries[i]?.result?.category.summary ?? CATEGORY_BY_ID[page.id]?.summary ?? ""),
        ]),
        statusColumn: 1,
        pageLinks: pages.map((page) => page.id),
      },
      { kind: "slot", name: "pdf" },
      { kind: "heading", text: "How to read the status" },
      { kind: "bullets", items: READING_GUIDE },
      { kind: "slot", name: "contacts" },
    ],
  };
}

/** The CA policies the verify run listed, or none when that read failed. */
export function caPoliciesOf(entries: UnifiedCategoryDriftEntry[]): CaPolicy[] {
  const ca = entries.find((e) => e.categoryId === CA_CATEGORY_ID)?.result;
  return (ca?.resources.find((r) => Array.isArray(r.actual))?.actual as CaPolicy[] | undefined) ?? [];
}

/**
 * The object ids whose names the documentation shows (spec 6): the CA
 * policies' included and excluded users and groups, the service principals
 * and agent identities their diagrams name (visuals spec 32), and the
 * declared break-glass accounts. GUIDs only, sorted, without duplicates.
 */
export function directoryIdsToName(entries: UnifiedCategoryDriftEntry[], breakGlassUserIds: string[] = []): string[] {
  const ids = new Set(breakGlassUserIds);
  for (const p of caPoliciesOf(entries)) {
    const users = p.conditions?.users;
    for (const id of [
      ...(users?.includeUsers ?? []),
      ...(users?.excludeUsers ?? []),
      ...(users?.includeGroups ?? []),
      ...(users?.excludeGroups ?? []),
    ]) ids.add(id);
    for (const ref of caPolicyRefs(p)) if (OBJECT_KINDS.has(ref.kind)) ids.add(ref.id);
  }
  return [...ids].filter(isGuid).sort();
}

/**
 * Build the page model from one verify run and the names read for it. A
 * failed name read becomes a read error like any other (spec 6).
 * `lookups` holds the names of named locations, authentication contexts and
 * apps, keyed `location:<id>`, `authContext:<id>`, `app:<appId>` (visuals spec 32).
 * `namedLocations`: every named location of the tenant for the CA subpage
 * (CA readability spec 7-13); left out, the subpage is not written.
 */
export function buildTenantDocModel(
  entries: UnifiedCategoryDriftEntry[],
  names: DirectoryNames,
  meta: TenantDocMeta,
  lookups: Readonly<Record<string, DiagramName>> = {},
  namedLocations?: readonly CaNamedLocation[],
): TenantDocModel {
  const objects = "objects" in names ? names.objects : new Map<string, DirectoryObjectInfo>();
  const built = entries.map((entry) => categoryPage(entry, objects, lookups, namedLocations));
  const pages = built.map((b) => b.page);
  const readErrors = entries.flatMap((entry, i) => readErrorsOf(entry, pages[i].title));
  if ("error" in names) {
    readErrors.push({
      category: CATEGORY_BY_ID[CA_CATEGORY_ID]?.displayName ?? CA_CATEGORY_ID,
      resource: "Names of users and groups",
      message: names.error,
    });
  }
  return {
    ...meta,
    tenantName: tenantNameOf(meta),
    home: homePage(entries, pages, meta),
    pages,
    readErrors,
    pictureInputs: buildPictureInputs(entries),
    diagrams: built.flatMap((b) => b.diagrams),
  };
}

/**
 * The tier data generator (ADR 0017): validates junis's lists and exceptions, reads Microsoft's
 * facts, applies the rules and the exceptions, and returns the three data files plus the pull
 * request summary. The Node script `generate-tier-data.mjs` runs it; nothing here touches disk.
 */

import { classifyApplicationPermission } from "./applicationRules";
import { classifyAzureRole } from "./azureRules";
import { classifyEntraRole, type RuleResult } from "./entraRules";
import { applyException, exceptionKey, validateExceptions, type ExceptionKind } from "./exceptions";
import { readAzureFacts, readEntraFacts, readApplicationPermissionFacts, type JsonGet } from "./facts";
import {
  IDENTITY_TAKEOVER_KINDS,
  T0_CATEGORIES,
  TAKEOVER_PRECONDITIONS,
  type ApplicationPermissionEntry,
  type ApplicationPermissionException,
  type ApplicationPermissionFact,
  type AzureOperationLists,
  type AzureRoleEntry,
  type AzureRoleException,
  type AzureRoleFact,
  type EntraActionFact,
  type EntraActionLists,
  type EntraRoleEntry,
  type EntraRoleException,
  type EntraRoleFact,
  type GraphPathLists,
} from "./types";

export interface TierFacts {
  entra: { roles: EntraRoleFact[]; catalog: EntraActionFact[] };
  application: ApplicationPermissionFact[];
  azure: AzureRoleFact[];
}
export interface TierLists {
  entra: EntraActionLists;
  graph: GraphPathLists;
  azure: AzureOperationLists;
}
export interface TierExceptions {
  entra: EntraRoleException[];
  application: ApplicationPermissionException[];
  azure: AzureRoleException[];
}
export interface TierDataFiles {
  entraRoles: EntraRoleEntry[];
  applicationPermissions: ApplicationPermissionEntry[];
  azureRoles: AzureRoleEntry[];
}

/** What the pull request lists besides the diff (spec decision 43). */
export interface TierReport {
  redundant: { kind: ExceptionKind; key: string; name: string }[];
  stale: { kind: ExceptionKind; key: string; name: string }[];
  /** T2 roles holding an action Microsoft labels privileged (decision 37). */
  privilegedT2: { name: string; actions: string[] }[];
  /** Azure roles at level 1 because a `condition` limits their role-assignment rights (decision 28). */
  conditionedAssignments: string[];
  /**
   * Application permissions whose name says they write but that no exception judged and the rules
   * leave Unclassified or rate T2 only reads (spec decision 17): the name selects them for a hand
   * review, it never sets a tier.
   */
  writesByName: string[];
}

// ── Validation (before any read) ────────────────────────────────────────────

/** Throws when a list entry lacks its reason or names an unknown category. */
function validateList(file: string, entries: unknown, check: (e: Record<string, unknown>) => string | null): void {
  if (!Array.isArray(entries)) throw new Error(`${file}: must be an array`);
  entries.forEach((e: unknown, i) => {
    const problem =
      typeof e !== "object" || e === null
        ? "must be an object"
        : typeof (e as Record<string, unknown>).reason !== "string" || (e as { reason: string }).reason.trim() === ""
          ? `"reason" is mandatory`
          : check(e as Record<string, unknown>);
    if (problem) throw new Error(`${file}: entry ${i + 1}: ${problem}`);
  });
}

const str = (v: unknown) => typeof v === "string" && v !== "";
const matcher = (e: Record<string, unknown>) =>
  str(e.permission) || (str(e.method) && str(e.path)) ? null : `needs "permission", or "method" and "path"`;
const oneOf = (values: readonly string[], v: unknown, field: string) => (values.includes(v as string) ? null : `"${field}" must be one of ${values.join(", ")}`);

/** Validate lists and exceptions; the run stops here, before any read, on a bad file. */
export function validateInputs(lists: TierLists, exceptions: TierExceptions): void {
  const l = "entra lists";
  validateList(`${l} t0`, lists.entra.t0, (e) => (str(e.action) ? oneOf(T0_CATEGORIES, e.category, "category") : `"action" missing`));
  validateList(`${l} preconditions`, lists.entra.preconditions, (e) => (str(e.action) ? oneOf(TAKEOVER_PRECONDITIONS, e.precondition, "precondition") : `"action" missing`));
  for (const k of ["sensitive", "narrow", "ignored"] as const) validateList(`${l} ${k}`, lists.entra[k], (e) => (str(e.action) ? null : `"action" missing`));
  const g = "graph lists";
  validateList(`${g} t0`, lists.graph.t0, (e) => matcher(e) ?? oneOf(T0_CATEGORIES, e.category, "category"));
  validateList(`${g} preconditions`, lists.graph.preconditions, (e) => matcher(e) ?? oneOf(TAKEOVER_PRECONDITIONS, e.precondition, "precondition"));
  for (const k of ["sensitive", "narrow"] as const) validateList(`${g} ${k}`, lists.graph[k], matcher);
  validateList(`${g} readOnlyPost`, lists.graph.readOnlyPost, (e) => (str(e.path) ? null : `"path" missing`));
  const a = "azure lists";
  validateList(`${a} ignored`, lists.azure.ignored, (e) => (str(e.operation) ? null : `"operation" missing`));
  validateList(`${a} takesOverIdentity`, lists.azure.takesOverIdentity, (e) =>
    !str(e.operation) || (e.operation as string).includes("*")
      ? `"operation" must be one explicit operation`
      : typeof e.dataAction !== "boolean"
        ? `"dataAction" must be true or false`
        : oneOf(IDENTITY_TAKEOVER_KINDS, e.kind, "kind"),
  );
  validateExceptions("entra", "entra role exceptions", exceptions.entra);
  validateExceptions("application", "application permission exceptions", exceptions.application);
  validateExceptions("azure", "azure role exceptions", exceptions.azure);
}

// ── Facts ───────────────────────────────────────────────────────────────────

/** Read every fact the rules need. Any failed read throws (decision 44). */
export async function readTierFacts(get: { graph: JsonGet; arm: JsonGet; devx: JsonGet }): Promise<TierFacts> {
  const [entra, application, azure] = await Promise.all([
    readEntraFacts(get.graph),
    readApplicationPermissionFacts(get.graph, get.devx),
    readAzureFacts(get.arm),
  ]);
  return { entra, application, azure };
}

// ── Building the data ───────────────────────────────────────────────────────

/** Anchor of a Learn page heading, or null where the rule is unsure (decision 20). */
function anchor(name: string): string | null {
  if (!/^[\x20-\x7e]+$/.test(name)) return null;
  const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
  return slug === "" ? null : slug;
}
const withAnchor = (page: string, a: string | null) => (a ? `${page}#${a}` : page);
const ENTRA_DOCS = "https://learn.microsoft.com/en-us/entra/identity/role-based-access-control/permissions-reference";
const GRAPH_DOCS = "https://learn.microsoft.com/en-us/graph/permissions-reference";
const AZURE_DOCS = "https://learn.microsoft.com/en-us/azure/role-based-access-control/built-in-roles";

const TIER_RANK = { t0: 0, t1: 1, t2: 2 } as const;
/** Names that say a permission writes (spec decision 17); they only select entries for review. */
const WRITES_BY_NAME = /ReadWrite|Write|FullControl|ManageAsApp|ReadUpdate|Create|Delete/;
const byTierThenName = (a: { tier: keyof typeof TIER_RANK | null; name: string }, b: typeof a) =>
  (a.tier === null ? 3 : TIER_RANK[a.tier]) - (b.tier === null ? 3 : TIER_RANK[b.tier]) || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0);

/** Drop rule-only fields and empty flags, so the data holds only what the product reads. */
function tierFields(r: RuleResult) {
  return {
    tier: r.tier,
    ...(r.sensitiveDataAccess ? { sensitiveDataAccess: true } : {}),
    ...(r.tier === "t1" && r.takeoverPreconditions?.length ? { takeoverPreconditions: r.takeoverPreconditions } : {}),
    explanation: r.explanation,
  };
}

/**
 * Apply the exceptions of one kind over rule results, keyed like the entries. Records redundant
 * exceptions and stale ones (key gone from the facts) in the report (decisions 7, 8).
 */
function withExceptions<R extends RuleResult | ReturnType<typeof classifyAzureRole>>(
  kind: ExceptionKind,
  results: Map<string, { name: string; result: R }>,
  exceptions: readonly (EntraRoleException | ApplicationPermissionException | AzureRoleException)[],
  report: TierReport,
): void {
  for (const exception of exceptions) {
    const key = exceptionKey(kind, exception as unknown as Record<string, unknown>);
    const target = results.get(key);
    if (!target) {
      report.stale.push({ kind, key, name: exception.name ?? key });
      continue;
    }
    const { result, redundant } = applyException(target.result as never, exception as never);
    // Preconditions are written on T1 entries only, so on any other tier they have no effect.
    const idle = "takeoverPreconditions" in exception && (result as RuleResult).tier !== "t1";
    // On a permission whose name says it writes, the exception records the decision-17 review even where the rules agree.
    const review = kind === "application" && WRITES_BY_NAME.test(target.name);
    if ((redundant && !review) || idle) report.redundant.push({ kind, key, name: target.name });
    target.result = result as R;
  }
}

/** Build the three data files and the report from facts, lists and exceptions. */
export function buildTierData(facts: TierFacts, lists: TierLists, exceptions: TierExceptions): TierDataFiles & { report: TierReport } {
  const report: TierReport = { redundant: [], stale: [], privilegedT2: [], conditionedAssignments: [], writesByName: [] };
  const catalog = new Map(facts.entra.catalog.map((a) => [a.name.toLowerCase(), a]));

  const entra = new Map(facts.entra.roles.map((r) => [r.id, { name: r.name, result: classifyEntraRole(r, catalog, lists.entra) }]));
  withExceptions("entra", entra, exceptions.entra, report);
  const entraRoles: EntraRoleEntry[] = facts.entra.roles.map((r) => {
    const { result } = entra.get(r.id)!;
    if (result.tier === "t2" && result.privileged?.length) report.privilegedT2.push({ name: r.name, actions: result.privileged });
    return { id: r.id, name: r.name, ...tierFields(result), description: r.description, documentationUri: withAnchor(ENTRA_DOCS, anchor(r.name)) };
  });

  const application = new Map(
    facts.application.map((p) => [`${p.resourceAppId}/${p.id}`, { name: p.name, result: classifyApplicationPermission(p, lists.graph) }]),
  );
  withExceptions("application", application, exceptions.application, report);
  const applicationPermissions: ApplicationPermissionEntry[] = facts.application.map((p) => ({
    resourceAppId: p.resourceAppId,
    id: p.id,
    name: p.name,
    ...tierFields(application.get(`${p.resourceAppId}/${p.id}`)!.result),
    description: p.description,
    documentationUri: withAnchor(GRAPH_DOCS, p.name.toLowerCase().replace(/[^a-z0-9]/g, "") || null),
  }));

  const azure = new Map(facts.azure.map((r) => [r.id, { name: r.name, result: classifyAzureRole(r, lists.azure) }]));
  withExceptions("azure", azure, exceptions.azure, report);
  const azureRoles: AzureRoleEntry[] = facts.azure.map((r) => {
    const { result } = azure.get(r.id)!;
    if (result.conditionedAssignments && result.level === "1") report.conditionedAssignments.push(r.name);
    return {
      id: r.id,
      name: r.name,
      level: result.level,
      canTakeOverIdentity: result.canTakeOverIdentity,
      explanation: result.explanation,
      description: r.description,
      documentationUri: withAnchor(AZURE_DOCS, anchor(r.name)),
    };
  });

  report.privilegedT2.sort((a, b) => (a.name < b.name ? -1 : 1));
  report.conditionedAssignments.sort();
  report.writesByName = applicationPermissions
    .filter(
      (p) =>
        WRITES_BY_NAME.test(p.name) &&
        !p.explanation.some((f) => f.rule === "exception") &&
        (p.tier === null || p.explanation[0]?.rule === "t2:readsOnly"),
    )
    .map((p) => p.name)
    .sort();
  return {
    entraRoles: entraRoles.sort(byTierThenName),
    applicationPermissions: applicationPermissions.sort(byTierThenName),
    azureRoles: azureRoles.sort((a, b) => Number(a.level) - Number(b.level) || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0)),
    report,
  };
}

// ── Pull request summary ────────────────────────────────────────────────────

/** One entry as the summary compares it: its key, name and tier or level. */
interface Comparable {
  key: string;
  kind: string;
  name: string;
  tier: string;
}

/** Every entry of the data files keyed by kind and id, with the tier or level the summary compares. */
function comparable(files: Partial<Record<keyof TierDataFiles, unknown[]>>): Map<string, Comparable> {
  const out = new Map<string, Comparable>();
  const add = (kind: string, entries: unknown[] | undefined, keyOf: (e: Record<string, unknown>) => string, tierOf: (e: Record<string, unknown>) => string) => {
    for (const e of (entries ?? []) as Record<string, unknown>[]) {
      out.set(`${kind}:${keyOf(e)}`, { key: keyOf(e), kind, name: String(e.name), tier: tierOf(e) });
    }
  };
  const tier = (e: Record<string, unknown>) => (e.tier === null || e.tier === undefined ? "Unclassified" : String(e.tier).toUpperCase());
  add("Entra role", files.entraRoles, (e) => String(e.id), tier);
  add("Application permission", files.applicationPermissions, (e) => `${e.resourceAppId}/${e.id}`, tier);
  // T0 Protection counts a level-1 role that can take over an identity, so that change is a tier change too.
  add("Azure role", files.azureRoles, (e) => String(e.id), (e) => `Level ${e.level}${e.canTakeOverIdentity ? " · takes over an identity" : ""}`);
  return out;
}

const cell = (s: string) => s.replace(/\|/g, "\\|");
/** One Markdown table for the pull request description. */
function table(header: string[], rows: string[][]): string {
  return [`| ${header.join(" | ")} |`, `| ${header.map(() => "---").join(" | ")} |`, ...rows.map((r) => `| ${r.map(cell).join(" | ")} |`)].join("\n");
}

/**
 * The pull request description: tier changes of existing entries, Unclassified entries, new and
 * removed entries, then the warnings (spec decision 43). `previous` is the data on `main`.
 */
export function summarize(previous: Partial<Record<keyof TierDataFiles, unknown[]>>, next: TierDataFiles, report: TierReport): string {
  const before = comparable(previous);
  const after = comparable(next);
  const changed = [...after].filter(([k, e]) => before.has(k) && before.get(k)!.tier !== e.tier).map(([k, e]) => [e.kind, e.name, before.get(k)!.tier, e.tier]);
  const unclassified = [...next.entraRoles.map((e) => ["Entra role", e] as const), ...next.applicationPermissions.map((e) => ["Application permission", e] as const)]
    .filter(([, e]) => e.tier === null)
    .map(([kind, e]) => [kind, e.name, e.explanation.map((f) => f.reason ?? f.rule).join("; ")]);
  const added = [...after].filter(([k]) => !before.has(k)).map(([, e]) => [e.kind, e.name, e.tier]);
  const removed = [...before].filter(([k]) => !after.has(k)).map(([, e]) => [e.kind, e.name, e.tier]);

  const section = (title: string, body: string | null) => `## ${title}\n\n${body ?? "None."}\n`;
  return [
    "# Tier data refresh\n",
    "Generated by the tier rules (ADR 0017) from Microsoft's facts. Review the diff entry by entry before merging.\n",
    section("Tier changes of existing entries (each needs a release note)", changed.length ? table(["Kind", "Name", "Before", "After"], changed) : null),
    section("Unclassified entries", unclassified.length ? table(["Kind", "Name", "Why"], unclassified) : null),
    section("New entries", added.length ? table(["Kind", "Name", "Tier"], added) : null),
    section("Removed entries", removed.length ? table(["Kind", "Name", "Tier before"], removed) : null),
    section(
      "Warnings",
      [
        ...report.privilegedT2.map((p) => `- T2 role with actions Microsoft labels privileged: ${p.name} (${p.actions.join(", ")})`),
        ...report.writesByName.map((n) => `- Name says it writes, rated Unclassified or T2 only reads: ${n} (review by hand, add an exception)`),
        ...report.conditionedAssignments.map((n) => `- Azure role at level 1 because a condition limits its role assignments: ${n}`),
        ...report.redundant.map((r) => `- Redundant exception (the rules agree): ${r.name} (${r.kind})`),
        ...report.stale.map((s) => `- Stale exception (no longer in Microsoft's data), ignored: ${s.name} (${s.kind})`),
      ].join("\n") || null,
    ),
  ].join("\n");
}

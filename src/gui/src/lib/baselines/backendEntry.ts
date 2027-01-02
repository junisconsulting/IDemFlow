/**
 * The one module the Express backend loads from the frontend codebase.
 *
 * `npm run build:server` bundles this file (and everything it imports) to
 * `dist-server/baselines.cjs`, which the automation engine requires for
 * the scheduled "Baseline drift report", "Permission Watch", "T0 Rights
 * Watch", "Tenant Documentation" and the Hard Deletion Protection job's
 * selection (its write stays in the engine). Bundling
 * instead of porting keeps ONE engine each: the drift mail can never check a
 * different desired state than the Drift Overview shows, and a watch can
 * never see other holders than the Permission Check page.
 *
 * Read only, enforced twice: the Graph binding below refuses everything
 * but a read, whatever the engines grow into, and the build refuses any
 * bundle that pulls in the apply path (build-server.mjs).
 */

import { resolveActivePostures } from "@/lib/baselines/activePostures";
import { GROUP_SETTINGS_ENDPOINT, holdsGroupSettingsRead } from "@/lib/baselines/groupSettings";
import { buildDriftReport, type DriftReport, type DriftState } from "@/lib/baselines/driftReport";
import type { PostureOverridesMap } from "@/lib/baselines/postureOverrides";
import { verifyAllCategories } from "@/lib/baselines/verifyAllCategories";
import { createNodeGraphFetch } from "@/lib/graph/nodeGraphFetch";
import type { GraphFetch } from "@/lib/graph/executeGraphFetch";
import {
  countWatchedRights,
  decideWatchFailure,
  parseWatchSelection,
  watchHolderCards,
  watchMailSubject,
  watchRightIds,
  type WatchHolderCard,
  type WatchSelection,
  type WatchState,
} from "@/lib/access/permissionWatch";
import { failedWatchRun, runWatch, type WatchRunResult } from "@/lib/access/resolvers/permissionWatch";
import {
  buildT0WatchResult,
  t0WatchSelection,
  watchCustomRoles,
  withCustomRoleRights,
  type CustomRoleWatch,
  type T0WatchHolders,
  type T0WatchState,
} from "@/lib/access/t0RightsWatch";
import { readCustomRoleVerdicts } from "@/lib/tiering/customRoleReads";
import { selectHdpTargets, type HdpOptions, type HdpSelection } from "@/lib/tiering/hdpSelection";
import { buildT0Protection, type Read } from "@/lib/tiering/t0Protection";
import { readAzureGrants, readDirectoryFacts, type AzureFacts } from "@/lib/tiering/t0ProtectionReads";
import { runResourceGraphPages, type ResourceGraphRunner } from "@/lib/graph/armScope";
import { DEFAULT_GROUP_NAMING_CONVENTION } from "@/lib/naming";
import type { GroupNamingConvention } from "@/types/group";
import { MICROSOFT_GRAPH_APP_ID } from "@/lib/tiering/roleTiering";
import type { T0WatchResult } from "@/types/automation";
import type { ResourceApi } from "@/types/permissionCheck";
import { getByIds } from "@/lib/access/resolvers/permissionCheck";
import {
  buildTenantDocModel,
  caPoliciesOf,
  customerNameOf,
  directoryIdsToName,
  NOT_IN_TENANT,
  startPageFacts,
  type DirectoryNames,
  type DocReadError,
  type TenantDocModel,
} from "@/lib/baselines/tenantDocumentation/model";
import {
  renderTenantDocumentation,
  tenantDocPagePaths,
  TENANT_DOC_LAYOUT_VERSION,
  type DiagramState,
} from "@/lib/baselines/tenantDocumentation/markdown";
import {
  caPolicyRefs,
  renderTenantDocDiagram,
  type CaRefKind,
  type DiagramName,
  type DiagramParts,
} from "@/lib/baselines/tenantDocumentation/diagrams";
import { CATEGORY_BY_ID } from "@/lib/baselines/postureCatalog";
import { graphBatch } from "@/lib/graph/graphBatch";
import { fetchAllPages } from "@/lib/graphHelpers";
import { isGuid } from "@/lib/guid";
import { GraphApiError, getErrorMessage, isPremiumLicenseError } from "@/lib/errors";
import type { CaTenantGovernance } from "@/types/caGovernance";
import type { CaNamedLocation } from "@/types/conditionalAccess";

export type { DiagramParts, DiagramState, DriftReport, DriftState, TenantDocModel, WatchRunResult, WatchState };
export { customerNameOf, parseWatchSelection, renderTenantDocDiagram, renderTenantDocumentation, startPageFacts, tenantDocPagePaths, TENANT_DOC_LAYOUT_VERSION };
export { statusBadgeFileName, statusBadgeSvg } from "@/lib/baselines/tenantDocumentation/diagrams";
// The drift report's stored result, built from the report each run (spec drift-signal).
export { buildDriftResult } from "@/lib/baselines/driftResult";

/** Graph beta of the global cloud — the backend supports no other (backlog). */
const GRAPH_BETA = "https://graph.microsoft.com/beta";

/**
 * The only POSTs a backend run may send: both read. getByIds takes its id
 * list in the body because it is too long for a URL, and a JSON batch is let
 * through only when every request inside it is a GET.
 */
function isReadOnlyPost(endpoint: string, body: unknown): boolean {
  const path = endpoint.replace(/^https:\/\/graph\.microsoft\.com\/(v1\.0|beta)/, "");
  if (path === "/directoryObjects/getByIds") return true;
  if (path !== "/$batch" || typeof body !== "string") return false;
  try {
    const requests = (JSON.parse(body) as { requests?: { method?: string }[] }).requests;
    return Array.isArray(requests) && requests.every((r) => (r.method ?? "GET").toUpperCase() === "GET");
  } catch {
    return false;
  }
}

/**
 * Bind Graph to the backend token, refusing anything but a read before it
 * reaches Graph. The backend identity may hold write permissions for other
 * automations; a report must never use them. Exported for its test.
 *
 * A group settings read without the permission is refused here as well: Graph
 * answers it 200 with an empty list, which would read as Microsoft's defaults.
 */
export function createReadOnlyGraphFetch(getToken: () => Promise<string>, label: string): GraphFetch {
  const tokenFetch = createNodeGraphFetch(getToken);
  return (endpoint, options) => {
    const method = (options?.method ?? "GET").toUpperCase();
    if (method !== "GET" && !(method === "POST" && isReadOnlyPost(endpoint, options?.body))) {
      throw new Error(`${label} is read-only — refused ${method} ${endpoint}`);
    }
    if (endpoint !== GROUP_SETTINGS_ENDPOINT) return tokenFetch(endpoint, options);
    return getToken().then((token) => {
      if (!holdsGroupSettingsRead(token)) throw new GraphApiError(403, null);
      return tokenFetch(endpoint, options);
    });
  };
}

/** What the backend hands over — all of it read from its own JSON stores */
export interface HeadlessDriftCheckInput {
  /** App-only Graph token of the backend identity */
  token: string;
  /** Tenant the token was issued for (its `tid` claim) */
  tenantId: string;
  /** `activePostures` slice of posture-overrides.json */
  activePostures?: Record<string, string>;
  /** `overrides` slice of posture-overrides.json */
  overrides?: PostureOverridesMap;
  /** This tenant's ca-governance.json entry plus the instance naming schema */
  caConfig?: CaTenantGovernance;
  /** The state the previous run of the same automation left behind */
  previousState?: DriftState | null;
  /** Test seam: replaces the token-backed Graph binding */
  graphFetch?: GraphFetch;
}

/** A drift check plus the tenant's own name for the mail. */
export interface HeadlessDriftReport extends DriftReport {
  /**
   * The organization's display name, null when the read failed (the backend
   * then falls back to its label). The report's own permissions read it,
   * although Microsoft names Organization.Read.All (verified live 2026-11-30).
   */
  tenantName: string | null;
}

/**
 * Verify every category's active posture against the tenant and report
 * what changed since the previous run. Same composition as the Drift
 * Overview: stored postures resolved against catalog defaults, admin
 * overrides merged, the tenant's CA governance config injected. The
 * tenant's name is read beside it, best effort.
 */
export async function runHeadlessDriftCheck(
  input: HeadlessDriftCheckInput,
): Promise<HeadlessDriftReport> {
  const graphFetch =
    input.graphFetch ?? createReadOnlyGraphFetch(async () => input.token, "The baseline drift report");
  const [entries, org] = await Promise.all([
    verifyAllCategories(graphFetch, {
      activePostureIds: resolveActivePostures(input.activePostures ?? {}),
      overridesFor: (categoryId, postureId) =>
        input.overrides?.[categoryId]?.[postureId] ?? {},
      caConfig: input.caConfig ?? {},
    }),
    readOrganization(graphFetch),
  ]);
  const report = await buildDriftReport(entries, {
    tenantId: input.tenantId,
    previousState: input.previousState ?? null,
  });
  return { ...report, tenantName: org?.displayName ?? null };
}

/** What the backend hands over for one Permission Watch run */
export interface HeadlessPermissionWatchInput {
  /** App-only Graph token of the backend identity */
  token: string;
  /** The watch's stored `rights` parameter (JSON) */
  rights: unknown;
  /** Who this run reaches (sorted, lowercase, comma-joined) */
  audience: string;
  /** The state the previous run of the same watch left behind */
  previousState?: WatchState | null;
  /** The watch's name, for the mail subject */
  watchName?: string;
  /** Test seam: the run's clock */
  now?: string;
  /** Test seam: replaces the token-backed Graph binding */
  graphFetch?: GraphFetch;
}

/** A watch run plus what only the bundle can word for its mail. */
export interface HeadlessWatchResult extends WatchRunResult {
  /** "{organization name} ({default domain})", null when the read failed. */
  tenantName: string | null;
  /** The new grants per holder, with their Entra links. */
  cards: WatchHolderCard[];
  /** Plain text, "" when the run sends no mail. */
  subject: string;
}

/**
 * Run one Permission Watch: the same reads as the Permission Check page,
 * compared with the previous run. Never throws for a failed read — that is
 * a "failing" result the backend mails once. The tenant's name is read
 * beside it, so a failing mail still names the tenant.
 */
export async function runHeadlessPermissionWatch(input: HeadlessPermissionWatchInput): Promise<HeadlessWatchResult> {
  const graphFetch = input.graphFetch ?? createReadOnlyGraphFetch(async () => input.token, "Permission Watch");
  const [result, tenantName] = await Promise.all([
    runWatch(graphFetch, GRAPH_BETA, {
      selection: parseWatchSelection(input.rights),
      audience: input.audience,
      previousState: input.previousState ?? null,
      now: input.now ?? new Date().toISOString(),
    }),
    readTenantName(graphFetch),
  ]);
  return {
    ...result,
    tenantName,
    cards: watchHolderCards(result.alerts),
    subject: watchMailSubject(result, input.watchName ?? "Permission Watch"),
  };
}

/** What the backend hands over for one T0 Rights Watch run */
export interface HeadlessT0RightsWatchInput {
  /** App-only Graph token of the backend identity */
  token: string;
  /** Who this run reaches (sorted, lowercase, comma-joined) */
  audience: string;
  /** The watch snapshot the previous run of the same mode left behind */
  previousState?: T0WatchState | null;
  /** The holder keys the job's previous successful run left behind (server only) */
  previousHolders?: T0WatchHolders | null;
  /** The job's previous result record */
  previousResult?: T0WatchResult | null;
  /** The job's name, for the mail subject */
  watchName?: string;
  /** Test seam: the run's clock */
  now?: string;
  /** Test seam: replaces the token-backed Graph binding */
  graphFetch?: GraphFetch;
}

/** A T0 Rights Watch run: Permission Watch's result plus the job's own record. */
export interface HeadlessT0WatchResult extends HeadlessWatchResult {
  /** The rights this run watched, for the mail's wording */
  selection: WatchSelection;
  /** The job's new record; absent when the tenant read failed (decision 6a) */
  t0WatchResult?: T0WatchResult;
  /** The holder keys the next run compares against; absent with the record */
  t0WatchHolders?: T0WatchHolders;
}

/**
 * Run the T0 Rights Watch: Permission Watch's run over every T0 right of
 * the tier data (spec t0-rights-watch), plus the job's own record. Microsoft
 * Graph's service principal is looked up first, since its app role
 * assignments are read by object id; a failed lookup is a failed read, the
 * same "failing" result runWatch returns for its own.
 *
 * The custom roles judged T0 in the tenant are watched too (ADR 0025). Both
 * snapshots compare against rights that already hold them, so the holders
 * of a custom role that turned T0 are reported; the first run that judges
 * custom roles only records them. Their read never fails the run: what it
 * could not read is one of the run's gaps.
 */
export async function runHeadlessT0RightsWatch(input: HeadlessT0RightsWatchInput): Promise<HeadlessT0WatchResult> {
  const graphFetch = input.graphFetch ?? createReadOnlyGraphFetch(async () => input.token, "The T0 Rights Watch");
  const now = input.now ?? new Date().toISOString();
  const previousState = input.previousState ?? null;
  const previousHolders = input.previousHolders ?? null;
  const watch = async (): Promise<{ selection: WatchSelection; run: WatchRunResult; custom: CustomRoleWatch | null }> => {
    let graph: ResourceApi;
    try {
      graph = await readGraphResource(graphFetch);
    } catch (err) {
      // No read happened: only the count matters for a failed run, and no id is ever read from it.
      const selection = t0WatchSelection({ id: "", appId: MICROSOFT_GRAPH_APP_ID, displayName: "Microsoft Graph" });
      return { selection, run: failedWatchRun(previousState, now, countWatchedRights(selection), err), custom: null };
    }
    const custom = watchCustomRoles(await readCustomRoleVerdicts(graphFetch), previousState?.customRoles, previousHolders?.customRoles);
    const selection = t0WatchSelection(graph, custom.roles);
    const compared = previousState && {
      ...previousState,
      rights: withCustomRoleRights(previousState.rights, previousState.customRoles, custom.roles),
    };
    const run = await runWatch(graphFetch, GRAPH_BETA, { selection, audience: input.audience, previousState: compared, now });
    // A failed read keeps the snapshot as it was, not with the custom-role rights it never compared.
    return { selection, run: run.error ? { ...run, nextState: decideWatchFailure(previousState, now).nextState } : run, custom };
  };
  const [{ selection, run, custom }, tenantName] = await Promise.all([watch(), readTenantName(graphFetch)]);

  // A run that read the tenant: its custom-role gaps, the "Why T0" line on a custom role's new
  // holders, and the custom roles in the snapshot. A failed run keeps the snapshot as it was.
  let result = run;
  if (custom && !run.error) {
    const whyT0 = new Map(custom.roles.map((r) => [r.displayName, r.whyT0]));
    const nextState: T0WatchState = { ...run.nextState, ...(custom.snapshot ? { customRoles: custom.snapshot } : {}) };
    result = {
      ...run,
      alerts: run.alerts.map((a) => (a.row.rightType === "role" && whyT0.has(a.right) ? { ...a, whyT0: whyT0.get(a.right) } : a)),
      unreadable: [...run.unreadable, ...custom.unreadable],
      nextState,
    };
  }

  const rights = watchRightIds(selection);
  const record =
    custom && !result.error
      ? buildT0WatchResult(
          result,
          {
            state: previousHolders && {
              ...previousHolders,
              rights: withCustomRoleRights(previousHolders.rights, previousHolders.customRoles, custom.roles),
            },
            result: input.previousResult ?? null,
          },
          rights,
          now,
        )
      : null;
  const customRoles = custom?.snapshot ?? previousHolders?.customRoles;
  return {
    ...result,
    tenantName,
    cards: watchHolderCards(result.alerts),
    subject: watchMailSubject(result, input.watchName ?? "T0 Rights Watch"),
    selection,
    ...(record ? { t0WatchResult: record.result, t0WatchHolders: { ...record.holders, ...(customRoles ? { customRoles } : {}) } } : {}),
  };
}

/** Microsoft Graph's service principal in this tenant, one read by its appId; throws when it cannot be read. */
async function readGraphResource(graphFetch: GraphFetch): Promise<ResourceApi> {
  const response = await graphFetch(`/servicePrincipals(appId='${MICROSOFT_GRAPH_APP_ID}')?$select=id,appId,displayName`);
  const sp = (await response.json()) as { id?: string; appId?: string; displayName?: string | null };
  if (!sp.id) throw new Error("Microsoft Graph's service principal was not returned.");
  return { id: sp.id, appId: sp.appId ?? MICROSOFT_GRAPH_APP_ID, displayName: sp.displayName || "Microsoft Graph" };
}

/**
 * The tenant's organization object: its name, default and initial domain,
 * read live on every run. Best effort — null on any failure or an empty
 * answer, and the caller falls back to IDemFlow's own label for the tenant.
 */
async function readOrganization(
  graphFetch: GraphFetch,
): Promise<{ displayName: string; defaultDomain: string | null; initialDomain: string | null } | null> {
  try {
    const response = await graphFetch("/organization?$select=displayName,verifiedDomains");
    const data = (await response.json()) as {
      value?: {
        displayName?: string | null;
        verifiedDomains?: { name?: string; isDefault?: boolean; isInitial?: boolean }[] | null;
      }[];
    };
    const org = data.value?.[0];
    if (!org?.displayName) return null;
    return {
      displayName: org.displayName,
      defaultDomain: org.verifiedDomains?.find((d) => d.isDefault)?.name ?? null,
      initialDomain: org.verifiedDomains?.find((d) => d.isInitial)?.name ?? null,
    };
  } catch {
    return null;
  }
}

/** The tenant as admins know it: "{organization name} ({default domain})", null when the read failed. */
async function readTenantName(graphFetch: GraphFetch): Promise<string | null> {
  const org = await readOrganization(graphFetch);
  if (!org) return null;
  return org.defaultDomain ? `${org.displayName} (${org.defaultDomain})` : org.displayName;
}

/** What the backend hands over for one Tenant Documentation run */
export interface TenantDocumentationInput {
  /** App-only Graph token of the backend identity */
  token: string;
  /** Tenant the token was issued for (its `tid` claim) */
  tenantId: string;
  /** The home tenant's label in IDemFlow's tenant list */
  tenantLabel: string;
  /** IDemFlow's version, shown on the home page */
  version: string;
  /** `activePostures` slice of posture-overrides.json */
  activePostures?: Record<string, string>;
  /** `overrides` slice of posture-overrides.json */
  overrides?: PostureOverridesMap;
  /** This tenant's ca-governance.json entry plus the instance naming schema */
  caConfig?: CaTenantGovernance;
  /** Test seam: replaces the token-backed Graph binding */
  graphFetch?: GraphFetch;
}

/** Why an app has no name in a diagram (visuals spec 32). */
const NO_SERVICE_PRINCIPAL = "no service principal in this tenant";
const APP_NOT_READABLE = "not readable with the backend identity's permissions";

/**
 * The names the CA diagrams show besides directory objects and roles
 * (visuals spec 18, 32), keyed `location:<id>`, `authContext:<id>` and
 * `app:<appId>`: the named locations read in full on every run, because the
 * CA page documents each one (CA readability spec 13), authentication
 * contexts listed only when a policy references one; apps one `$batch`
 * sub-request each. An app Graph does not find (404) or may not show (403) stays
 * unresolved; any other failure is a read error, so a transient one never
 * commits a different picture. Read one after another, so errors keep their order.
 */
async function readDiagramLookups(
  graphFetch: GraphFetch,
  policies: unknown[],
): Promise<{ lookups: Record<string, DiagramName>; errors: DocReadError[]; namedLocations?: CaNamedLocation[] }> {
  const refs = policies.flatMap((p) => caPolicyRefs(p));
  /** The distinct ids of one reference kind across all policies, sorted, so the reads ask in a fixed order. */
  const idsOf = (kind: CaRefKind) => [...new Set(refs.filter((r) => r.kind === kind).map((r) => r.id))].sort();
  const lookups: Record<string, DiagramName> = {};
  const errors: DocReadError[] = [];
  const category = CATEGORY_BY_ID["conditional-access"]?.displayName ?? "Conditional Access";
  const fail = (resource: string, err: unknown) => errors.push({ category, resource, message: getErrorMessage(err) });

  /** Names the referenced ids of one kind from a full list; an id not listed stays unresolved. */
  const nameFrom = (kind: CaRefKind, items: { id: string; displayName?: string | null }[]) => {
    const byId = new Map(items.map((item) => [item.id, item]));
    for (const id of idsOf(kind)) {
      const item = byId.get(id);
      lookups[`${kind}:${id}`] = !item
        ? { unresolved: NOT_IN_TENANT }
        : item.displayName
          ? { text: item.displayName }
          : { unresolved: "its name was not returned" };
    }
  };
  /** One full list read, made only when a policy references one of its entries. */
  const listed = async (kind: CaRefKind, url: string, resource: string) => {
    if (idsOf(kind).length === 0) return;
    try {
      nameFrom(kind, await fetchAllPages<{ id: string; displayName?: string | null }>(graphFetch, url, []));
    } catch (err) {
      fail(resource, err);
    }
  };
  // Without $select: the ranges, countries and trust flag live on the derived types only.
  let namedLocations: CaNamedLocation[] | undefined;
  try {
    namedLocations = await fetchAllPages<CaNamedLocation>(graphFetch, "/identity/conditionalAccess/namedLocations", []);
    nameFrom("location", namedLocations);
  } catch (err) {
    // Without Entra ID P1 the CA page already says "not available"; that is no read error (CA readability spec 19).
    if (!isPremiumLicenseError(err)) fail("Named locations", err);
  }
  await listed(
    "authContext",
    "/identity/conditionalAccess/authenticationContextClassReferences?$select=id,displayName",
    "Authentication contexts",
  );

  // Only GUIDs reach the URL; anything else stays out of the read and is drawn as not read.
  const appIds = idsOf("app").filter(isGuid);
  if (appIds.length > 0) {
    try {
      const answers = await graphBatch(
        graphFetch,
        appIds.map((appId, i) => ({ id: String(i), url: `/servicePrincipals(appId='${appId}')?$select=appId,displayName` })),
        [],
      );
      const failed: string[] = [];
      appIds.forEach((appId, i) => {
        const answer = answers.get(String(i));
        const name = (answer?.body as { displayName?: unknown } | null | undefined)?.displayName;
        if (answer?.status === 200) {
          lookups[`app:${appId}`] = typeof name === "string" && name ? { text: name, detail: appId } : { unresolved: "its name was not returned" };
        } else if (answer?.status === 404) lookups[`app:${appId}`] = { unresolved: NO_SERVICE_PRINCIPAL };
        else if (answer?.status === 403) lookups[`app:${appId}`] = { unresolved: APP_NOT_READABLE };
        else failed.push(`${appId}: HTTP ${answer?.status ?? 0}`);
      });
      if (failed.length > 0) fail("Applications", new Error(`Graph did not answer for ${failed.join(", ")}`));
    } catch (err) {
      // graphBatch throws a 403 when every app answered 403: a missing permission, the same for all.
      if (err instanceof GraphApiError && err.status === 403) {
        for (const appId of appIds) lookups[`app:${appId}`] = { unresolved: APP_NOT_READABLE };
      } else fail("Applications", err);
    }
  }
  return { lookups, errors, namedLocations };
}

/**
 * Read everything the tenant documentation shows: the Drift Report's verify
 * composition, plus one getByIds read naming the CA policies' users,
 * groups, service principals and agent identities and the break-glass
 * accounts (spec 6), plus the names of named locations, authentication
 * contexts and apps the diagrams show (visuals spec 32). Never throws for a
 * failed read: it lands in `readErrors`, which fails the run before anything
 * is published (spec 34).
 */
export async function readTenantDocumentation(input: TenantDocumentationInput): Promise<TenantDocModel> {
  const graphFetch =
    input.graphFetch ?? createReadOnlyGraphFetch(async () => input.token, "The tenant documentation");
  const entries = await verifyAllCategories(graphFetch, {
    activePostureIds: resolveActivePostures(input.activePostures ?? {}),
    overridesFor: (categoryId, postureId) => input.overrides?.[categoryId]?.[postureId] ?? {},
    caConfig: input.caConfig ?? {},
  });
  const ids = directoryIdsToName(entries, input.caConfig?.breakGlassUserIds);
  // Only a label for the home page: a failed read falls back to IDemFlow's, never a read error.
  const org = await readOrganization(graphFetch);
  let names: DirectoryNames;
  try {
    names = { objects: ids.length > 0 ? await getByIds(graphFetch, ids) : new Map() };
  } catch (err) {
    names = { error: getErrorMessage(err) };
  }
  const { lookups, errors, namedLocations } = await readDiagramLookups(graphFetch, caPoliciesOf(entries));
  const model = buildTenantDocModel(
    entries,
    names,
    {
      tenantLabel: input.tenantLabel,
      tenantId: input.tenantId,
      version: input.version,
      organization: org && { displayName: org.displayName, initialDomain: org.initialDomain, defaultDomain: org.defaultDomain },
    },
    lookups,
    namedLocations,
  );
  return { ...model, readErrors: [...model.readErrors, ...errors] };
}

/** What the backend hands over for one Hard Deletion Protection job run */
export interface HeadlessHdpInput {
  /** App-only Graph token of the backend identity */
  token: string;
  /** Tenant the token was issued for (its `tid` claim): it names the tenant root management group */
  tenantId: string;
  /** App-only token for Azure Resource Manager; null: Azure is not read, and the run names that gap */
  armToken: (() => Promise<string>) | null;
  /** The instance's security group naming convention, null for the shipped one */
  namingConvention: GroupNamingConvention | null;
  /** The tiers and object types the job protects */
  options: HdpOptions;
}

/** Why Azure was not read when the job holds no Azure token (spec decision 21). */
const AZURE_NOT_READ: Read<AzureFacts> = {
  ok: false,
  reason: "Azure Resource Graph was not read, so groups holding Azure rights are not listed.",
};

/**
 * Resource Graph over an app-only ARM token, the backend's counterpart of `runResourceGraphQuery`:
 * same endpoints and options, a fresh token per page, a non-OK answer thrown as `GraphApiError`
 * so T0 Protection's reasons apply. A query is a read, never a write.
 */
function nodeResourceGraphRunner(armToken: () => Promise<string>): ResourceGraphRunner {
  return (query, managementGroupId, authorizationScopeFilter) =>
    runResourceGraphPages(
      async (endpoint, body) => {
        const response = await fetch(endpoint, {
          method: "POST",
          body,
          headers: { Authorization: `Bearer ${await armToken()}`, "Content-Type": "application/json" },
        });
        if (!response.ok) throw new GraphApiError(response.status, await response.json().catch(() => null));
        return response;
      },
      query,
      [managementGroupId],
      authorizationScopeFilter,
    );
}

/**
 * Read the objects T0 Protection lists, headless, and select what the Hard Deletion Protection job
 * protects (spec hard-deletion-protection-job, decisions 6, 12, 33). The same reads and rules as the
 * page: directory facts, custom-role verdicts and the Azure groups at the tenant root management
 * group, all read only. Never throws for a failed read: it becomes one of the selection's gaps.
 */
export async function runHeadlessHdpSelection(input: HeadlessHdpInput): Promise<HdpSelection> {
  const graphFetch = createReadOnlyGraphFetch(async () => input.token, "The Hard Deletion Protection job");
  const run = input.armToken && nodeResourceGraphRunner(input.armToken);
  const [directory, customRoles, azure] = await Promise.all([
    readDirectoryFacts(graphFetch, GRAPH_BETA),
    readCustomRoleVerdicts(graphFetch),
    run ? readAzureGrants(run, input.tenantId, graphFetch) : AZURE_NOT_READ,
  ]);
  const protection = buildT0Protection(
    {
      ...directory,
      customRoles,
      // A refused Azure read is the outcome of both parts, as on the page (useT0Protection).
      azure: azure.ok ? { ok: true, value: azure.value.grants } : azure,
      azurePreconditions: azure.ok ? azure.value.preconditions : azure,
    },
    { convention: input.namingConvention ?? DEFAULT_GROUP_NAMING_CONVENTION },
  );
  return selectHdpTargets(protection, input.options);
}

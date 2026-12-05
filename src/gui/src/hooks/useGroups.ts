import { useCallback, useMemo } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useGraphFetch } from "@/hooks/useGraphFetch";
import { useActiveTenantKey } from "@/contexts/TenantContext";
import { useSettings } from "@/contexts/SettingsContext";
import { GROUP_READ_SCOPES } from "@/config/authConfig";
import { getErrorMessage } from "@/lib/errors";
import { fetchAllPages, type GraphFetchFn } from "@/lib/graphHelpers";
import { graphBatch } from "@/lib/graph/graphBatch";
import {
  useBackgroundEnrichment,
  type EnrichmentProgress,
} from "@/hooks/useBackgroundEnrichment";
import { parseGroupName, isManagedGroup } from "@/lib/naming";
import { useGroupNamingConvention } from "@/hooks/useNamingConvention";
import type { GroupNamingConvention } from "@/types/group";
import type {
  DirectoryGroup,
  GroupOwner,
  GroupStats,
  ParsedGroupName,
} from "@/types/group";

/** A group enriched with parsed naming data and derived classification flags */
export interface EnrichedGroup extends DirectoryGroup {
  /** Parsed naming convention segments */
  parsed: ParsedGroupName;
  /** True when the name follows the grp-* convention scheme */
  isManaged: boolean;
  /** Three-way display category (same split the access analyzer uses) */
  category: "security" | "m365" | "distribution";
  /** True for dynamic-membership groups */
  isDynamic: boolean;
  /** True when the group backs a Microsoft Teams team */
  isTeam: boolean;
  /** True when the tenant-wide license-error query flagged this group */
  hasLicenseErrors: boolean;
  /** Direct member count — undefined: enrichment pending, null: failed/capped */
  memberCount?: number | null;
  /** Owners — undefined: enrichment pending, null: failed/capped */
  owners?: GroupOwner[] | null;
}

interface GroupsResult {
  /** All loaded groups with parsed naming data */
  groups: EnrichedGroup[];
  /** Summary statistics */
  stats: GroupStats;
  /** Total role-assignable groups in tenant (for 500-limit monitoring) */
  roleAssignableTotalCount: number;
  /** Whether the initial fetch is in progress */
  isLoading: boolean;
  /** Whether a manual refresh over already-loaded data is in progress */
  isRefetching: boolean;
  /** Error message from the last failed operation */
  error: string | null;
  /** When the list was read (ms), 0 before the first read: the start page's "as of" */
  dataUpdatedAt: number;
  /** Background member/owner enrichment progress */
  enrichment: EnrichmentProgress;
  /** Re-fetch groups from Graph API */
  refetch: () => void;
  /** In-place cache patch after owner management — no refetch */
  updateGroupOwners: (groupId: string, owners: GroupOwner[]) => void;
  /** In-place cache patch after a description edit — no refetch */
  updateGroupDescription: (groupId: string, description: string | null) => void;
}

// ── Raw Graph shapes ────────────────────────────────────────────────────

interface RawGroup {
  id: string;
  displayName: string;
  description?: string | null;
  isAssignableToRole?: boolean | null;
  groupTypes?: string[] | null;
  securityEnabled?: boolean | null;
  mailEnabled?: boolean | null;
  mailNickname?: string | null;
  mail?: string | null;
  createdDateTime?: string | null;
  membershipRule?: string | null;
  membershipRuleProcessingState?: string | null;
  visibility?: string | null;
  expirationDateTime?: string | null;
  renewedDateTime?: string | null;
  onPremisesSyncEnabled?: boolean | null;
  resourceProvisioningOptions?: string[] | null;
  assignedLicenses?: { skuId: string }[] | null;
  disableNesting?: boolean | null;
}

interface RawOwner {
  id: string;
  displayName?: string | null;
  userPrincipalName?: string | null;
  mail?: string | null;
}

interface FetchResult {
  groups: EnrichedGroup[];
  roleAssignableTotalCount: number;
}

// ── Fetch (free functions so the query core stays state-free) ───────────

const GROUP_SELECT = [
  "id",
  "displayName",
  "description",
  "isAssignableToRole",
  "groupTypes",
  "securityEnabled",
  "mailEnabled",
  "mailNickname",
  "mail",
  "createdDateTime",
  "membershipRule",
  "membershipRuleProcessingState",
  "visibility",
  "expirationDateTime",
  "renewedDateTime",
  "onPremisesSyncEnabled",
  "resourceProvisioningOptions",
  "assignedLicenses",
  // Undocumented on the group resource page (group is an OData open type) but
  // a real v1.0 property. NEVER returned by default — it only appears because
  // it is named here. Pinned by a projection tripwire in graph-core.int.test.
  "disableNesting",
].join(",");

/** Which group kinds to query — both default to excluded (see SettingsContext) */
export interface GroupsDataScope {
  includeSynced: boolean;
  includeM365: boolean;
}

/**
 * Fetch all in-scope groups plus the tenant-wide role-assignable count and
 * the license-error flag set.
 *
 * ConsistencyLevel: eventual + $count=true are required on the base list:
 * `ne`, `NOT`, and $orderby-combined-with-$filter are all advanced queries.
 * They stay on even when no filter is applied (harmless).
 */
async function fetchGroups(
  graphFetch: GraphFetchFn,
  scope: GroupsDataScope,
  convention: GroupNamingConvention
): Promise<FetchResult> {
  // Narrowing server-side is what keeps big tenants fast: every excluded
  // group also saves its two enrichment calls (member count + owners).
  const clauses: string[] = [];
  // `ne true` also matches cloud-native groups, where the property is null
  if (!scope.includeSynced) clauses.push("onPremisesSyncEnabled ne true");
  // Microsoft 365 groups are the "Unified" groupType — Teams-heavy tenants
  // have thousands of them and they are rarely the object of governance work
  if (!scope.includeM365) clauses.push("NOT (groupTypes/any(c:c eq 'Unified'))");
  const filter = clauses.length > 0 ? `&$filter=${clauses.join(" and ")}` : "";

  const raw = await fetchAllPages<RawGroup>(
    graphFetch,
    `/groups?$select=${GROUP_SELECT}&$top=999&$count=true&$orderby=displayName${filter}`,
    GROUP_READ_SCOPES,
    { ConsistencyLevel: "eventual" }
  );

  // Total role-assignable count for 500-limit monitoring — raw fetch because
  // fetchAllPages discards @odata.count.
  const raResponse = await graphFetch(
    "/groups?$filter=isAssignableToRole eq true&$count=true&$top=1",
    {
      scopes: GROUP_READ_SCOPES,
      headers: { ConsistencyLevel: "eventual" },
    }
  );
  const raData = await raResponse.json();
  const roleAssignableTotalCount = raData["@odata.count"] ?? 0;

  // hasMembersWithLicenseErrors is filter-only (never returned by $select),
  // so the flagged groups come from one extra id-only query. Deliberately a
  // PLAIN query: the advanced-query pipeline (ConsistencyLevel eventual +
  // $count) rejects this property with Request_UnsupportedQuery — verified
  // live against the DEV tenant. Best-effort: on failure the signal stays off.
  let licenseErrorIds = new Set<string>();
  try {
    const flagged = await fetchAllPages<{ id: string }>(
      graphFetch,
      "/groups?$filter=hasMembersWithLicenseErrors eq true&$select=id&$top=999",
      GROUP_READ_SCOPES
    );
    licenseErrorIds = new Set(flagged.map((g) => g.id));
  } catch {
    // degrade silently — the signal is additive, not load-bearing
  }

  const groups = raw.map((g): EnrichedGroup => {
    const groupTypes = g.groupTypes ?? [];
    const provisioning = g.resourceProvisioningOptions ?? [];
    return {
      id: g.id,
      displayName: g.displayName,
      description: g.description ?? null,
      isAssignableToRole: !!g.isAssignableToRole,
      groupTypes,
      securityEnabled: !!g.securityEnabled,
      mailEnabled: !!g.mailEnabled,
      mailNickname: g.mailNickname ?? "",
      mail: g.mail ?? null,
      createdDateTime: g.createdDateTime ?? "",
      membershipRule: g.membershipRule ?? null,
      membershipRuleProcessingState: g.membershipRuleProcessingState ?? null,
      visibility: g.visibility ?? null,
      expirationDateTime: g.expirationDateTime ?? null,
      renewedDateTime: g.renewedDateTime ?? null,
      onPremisesSyncEnabled: g.onPremisesSyncEnabled ?? null,
      resourceProvisioningOptions: provisioning,
      assignedLicenses: g.assignedLicenses ?? [],
      // Graph reports the unset state as null rather than false; kept as-is
      // here instead of coerced, so the column decides what "unset" means.
      disableNesting: g.disableNesting ?? null,
      parsed: parseGroupName(g.displayName, convention),
      isManaged: isManagedGroup(g.displayName),
      category: groupTypes.includes("Unified")
        ? "m365"
        : g.securityEnabled
          ? "security"
          : "distribution",
      isDynamic: groupTypes.includes("DynamicMembership"),
      isTeam: provisioning.includes("Team"),
      hasLicenseErrors: licenseErrorIds.has(g.id),
      // memberCount / owners stay undefined = enrichment pending
    };
  });

  return { groups, roleAssignableTotalCount };
}

// ── Enrichment (member counts + owners, batched) ────────────────────────

/** Groups per chunk: 200 sub-requests, i.e. 10 batches (4 in flight), and
 *  one cache patch every few seconds instead of one per 20 groups. */
const ENRICHMENT_CHUNK_SIZE = 100;

/** Groups beyond this cap keep "—" instead of being read. Each group costs
 *  2 resource units of the budget every IDemFlow admin of the tenant shares,
 *  and the batch pool keeps a run at ~10-20 % of it, so 10,000 groups fill in
 *  over a few minutes while the page is usable.
 *  shortcut: flat cap — enriching the rendered rows first is the upgrade
 *  path if a larger tenant ever needs full coverage. */
export const ENRICHMENT_MAX_GROUPS = 10_000;

/**
 * Read a group's owners. Used both by the background enrichment below and by
 * the delete-and-notify dialog, which cannot trust the enrichment cache: at
 * that moment `owners` may still be pending, may have failed, or may never be
 * filled at all because the group sits past ENRICHMENT_MAX_GROUPS. Reading it
 * fresh also satisfies the project rule that navigation properties are read
 * BEFORE the mutation that deletes their parent.
 *
 * `mail` is what notifications actually send to — a UPN is not guaranteed to
 * be a mailbox, and a service-principal owner has neither.
 */
export async function fetchGroupOwners(
  graphFetch: GraphFetchFn,
  groupId: string
): Promise<GroupOwner[]> {
  const res = await graphFetch(groupOwnersUrl(groupId), { scopes: GROUP_READ_SCOPES });
  return toGroupOwners((await res.json()).value ?? []);
}

/** A group's owners read. shortcut: first page only — Microsoft limits a
 *  group to 100 owners, so $top=999 is always the whole list. */
function groupOwnersUrl(groupId: string): string {
  return `/groups/${groupId}/owners?$select=id,displayName,userPrincipalName,mail&$top=999`;
}

function toGroupOwners(raw: RawOwner[]): GroupOwner[] {
  return raw.map((o) => ({
    id: o.id,
    // Never surface a bare GUID as the primary label (UX rule 1)
    displayName: o.displayName?.trim() || o.id,
    userPrincipalName: o.userPrincipalName ?? null,
    mail: o.mail ?? null,
  }));
}

type EnrichmentPatch = Pick<EnrichedGroup, "memberCount" | "owners">;

/**
 * Enrich one chunk of groups: member count + owners, as JSON batches — two
 * sub-requests per group. The count comes from `members?$count=true&$top=1`
 * because `/members/$count` answers text/plain, which a batch sub-response
 * does not carry cleanly; @odata.count is the same number (pinned in
 * list-loading.int.test.ts). A sub-request that failed leaves its field
 * null ("—"), never 0 / no owners. `withCounts: false` reads the owners only
 * and leaves the count undefined for the Groups list's own read. Exported for
 * its unit test.
 */
export async function enrichChunk(
  graphFetch: GraphFetchFn,
  ids: string[],
  withCounts: boolean
): Promise<Map<string, EnrichmentPatch>> {
  const results = await graphBatch(
    graphFetch,
    ids.flatMap((id) => [
      ...(withCounts
        ? [
            {
              id: `${id}:count`,
              url: `/groups/${id}/members?$count=true&$top=1&$select=id`,
              headers: { ConsistencyLevel: "eventual" },
            },
          ]
        : []),
      { id: `${id}:owners`, url: groupOwnersUrl(id) },
    ]),
    GROUP_READ_SCOPES
  );
  return new Map(
    ids.map((id) => {
      const count = results.get(`${id}:count`);
      const owners = results.get(`${id}:owners`);
      const counted = (count?.body as { "@odata.count"?: unknown } | undefined)?.["@odata.count"];
      return [
        id,
        {
          memberCount: !withCounts
            ? undefined
            : count?.status === 200 && typeof counted === "number"
              ? counted
              : null,
          owners:
            owners?.status === 200
              ? toGroupOwners((owners.body as { value: RawOwner[] }).value)
              : null,
        },
      ];
    })
  );
}

// ── Hook ────────────────────────────────────────────────────────────────

/**
 * Hook for fetching all directory groups of the active tenant.
 *
 * Base list is one advanced query (session-cached per tenant + data scope);
 * member counts and owners arrive progressively via chunked background
 * enrichment that patches the query cache — the table renders immediately
 * and the enriched columns fill in.
 *
 * `ownersOnly`: the background read fetches owners and no member count (the
 * start page shows owners only, spec ui-refocus decision 22); the Groups
 * list, opened later, reads the counts still missing.
 */
export function useGroups({ ownersOnly = false } = {}): GroupsResult {
  const graphFetch = useGraphFetch();
  const queryClient = useQueryClient();
  const tenantKey = useActiveTenantKey();
  const { settings, serverConfig } = useSettings();
  // The data scope is an instance setting. While it is still being read, wait
  // instead of loading the default scope first and the real one moments later
  // (a second full read of every group). If it cannot be read, the defaults
  // are loaded and the page says the instance's scope is unknown.
  const scopePending = serverConfig.status === "loading";
  const scope = useMemo(
    (): GroupsDataScope => ({
      includeSynced: settings.includeOnPremSyncedGroups,
      includeM365: settings.includeM365Groups,
    }),
    [settings.includeOnPremSyncedGroups, settings.includeM365Groups]
  );

  const convention = useGroupNamingConvention();

  // Tenant- and data-scope-scoped key: each connected tenant and each
  // toggle combination keeps its own cached snapshot, so flipping a scope
  // toggle back is instant.
  const queryKey = useMemo(
    () =>
      [
        "groups",
        tenantKey,
        scope.includeSynced ? "with-synced" : "cloud-only",
        scope.includeM365 ? "with-m365" : "no-m365",
        // Names are parsed once at fetch time and cached forever, so the
        // convention has to be part of the key — otherwise editing it in
        // Settings changes nothing until a hard reload. TanStack hashes the
        // object stably, so it needs no fingerprint of its own.
        convention,
      ] as const,
    [tenantKey, scope, convention]
  );

  const { data, isLoading, isRefetching, error, dataUpdatedAt } = useQuery({
    queryKey,
    queryFn: () => fetchGroups(graphFetch, scope, convention),
    enabled: !scopePending,
    staleTime: Infinity,
    // Session cache: never garbage-collect, so returning to the page does
    // not re-run the expensive full fetch (same policy as the other lists).
    gcTime: Infinity,
  });

  // Progressive enrichment: member counts + owners fill in chunk by chunk.
  const enrichment = useBackgroundEnrichment<FetchResult, EnrichmentPatch>({
    queryKey,
    dataUpdatedAt,
    pendingIds: (s) =>
      s.groups.filter((g) => (ownersOnly ? g.owners : g.memberCount) === undefined).map((g) => g.id),
    chunkSize: ENRICHMENT_CHUNK_SIZE,
    maxRows: ENRICHMENT_MAX_GROUPS,
    unreadPatch: ownersOnly ? { owners: null } : { memberCount: null, owners: null },
    enrichChunk: (ids) => enrichChunk(graphFetch, ids, !ownersOnly),
    // Fill only what is still unknown: an owner edit made while a chunk was in
    // flight (or before a failed / capped chunk is marked unread) must win.
    applyPatches: (s, patches) => ({
      ...s,
      groups: s.groups.map((g) => {
        const patch = patches.get(g.id);
        if (!patch) return g;
        return {
          ...g,
          memberCount: g.memberCount === undefined ? patch.memberCount : g.memberCount,
          owners: g.owners === undefined ? patch.owners : g.owners,
        };
      }),
    }),
  });

  /** Re-fetch without flashing the page skeleton (invalidate → refetch). */
  const refetch = useCallback(() => {
    queryClient.invalidateQueries({ queryKey });
  }, [queryClient, queryKey]);

  /** Patch one group's row in the cache, immutably. updatedAt is preserved
   *  so a targeted patch never re-triggers the enrichment effect — read at
   *  write time, because callers patch after an await and a refetch landing
   *  in between must not get its timestamp rolled back. */
  const patchGroup = useCallback(
    (groupId: string, patch: Partial<EnrichedGroup>) => {
      queryClient.setQueryData<FetchResult>(
        queryKey,
        (prev) =>
          prev && {
            ...prev,
            groups: prev.groups.map((g) =>
              g.id === groupId ? { ...g, ...patch } : g
            ),
          },
        { updatedAt: queryClient.getQueryState(queryKey)?.dataUpdatedAt }
      );
    },
    [queryClient, queryKey]
  );

  /** Targeted cache update after owner add/remove (signals and KPIs follow). */
  const updateGroupOwners = useCallback(
    (groupId: string, owners: GroupOwner[]) => patchGroup(groupId, { owners }),
    [patchGroup]
  );

  /** Targeted cache update after a description edit. */
  const updateGroupDescription = useCallback(
    (groupId: string, description: string | null) =>
      patchGroup(groupId, { description }),
    [patchGroup]
  );

  const groups = useMemo(() => data?.groups ?? [], [data]);

  /** Compute summary statistics from the loaded groups */
  const stats = useMemo((): GroupStats => {
    const perTier: Record<string, number> = { t0: 0, t1: 0, t2: 0 };
    const perFamily: Record<string, number> = {};
    let managedCount = 0;
    let roleAssignableCount = 0;
    let syncedCount = 0;
    let enrichedCount = 0;
    let ownerlessCount = 0;
    let ownersUncheckedCount = 0;
    let emptyCount = 0;
    let membersUncheckedCount = 0;

    for (const g of groups) {
      if (g.isManaged) managedCount++;
      if (g.parsed.family) {
        perFamily[g.parsed.family] = (perFamily[g.parsed.family] ?? 0) + 1;
      }
      if (g.parsed.tier) perTier[g.parsed.tier] = (perTier[g.parsed.tier] ?? 0) + 1;
      if (g.isAssignableToRole) roleAssignableCount++;
      if (g.onPremisesSyncEnabled) syncedCount++;
      // Empty/ownerless verdicts only where the enrichment result is known
      if (typeof g.memberCount === "number") {
        enrichedCount++;
        if (g.memberCount === 0) emptyCount++;
      }
      if (g.memberCount === null) membersUncheckedCount++;
      if (g.owners && g.owners.length === 0) ownerlessCount++;
      if (g.owners === null) ownersUncheckedCount++;
    }

    return {
      total: groups.length,
      managedCount,
      unmanagedCount: groups.length - managedCount,
      perFamily,
      roleAssignableCount,
      syncedCount,
      enrichedCount,
      ownerlessCount,
      ownersUncheckedCount,
      emptyCount,
      membersUncheckedCount,
      perTier,
    };
  }, [groups]);

  return {
    groups,
    stats,
    roleAssignableTotalCount: data?.roleAssignableTotalCount ?? 0,
    isLoading: isLoading || scopePending,
    isRefetching,
    error: error ? getErrorMessage(error) : null,
    dataUpdatedAt,
    enrichment,
    refetch,
    updateGroupOwners,
    updateGroupDescription,
  };
}

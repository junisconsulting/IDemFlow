import { useCallback, useMemo } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useGraphFetch } from "@/hooks/useGraphFetch";
import { useActiveTenantKey } from "@/contexts/TenantContext";
import { getErrorMessage } from "@/lib/errors";
import { forgetDisabledSince } from "@/lib/lifecycle/disabledSince";
import { CLOUD_USERS_READ_SCOPES, ADMIN_ACCOUNT_READ_SCOPES } from "@/config/authConfig";
import type { CloudUser, SponsorInfo, UserStatus } from "@/types/cloudUser";
import type { ManagerInfo } from "@/types/adminAccountUser";
import type { GraphPagedResponse } from "@/types/graph";
import { graphBatch } from "@/lib/graph/graphBatch";
import { fetchAllPages } from "@/lib/graphHelpers";
import { useBackgroundEnrichment } from "@/hooks/useBackgroundEnrichment";
import { notifyGraphRefusal } from "@/lib/graphErrorToast";

/** Raw user shape from Graph API with cloud-only fields */
interface GraphCloudUser {
  id: string;
  displayName: string;
  userPrincipalName: string;
  givenName: string | null;
  surname: string | null;
  accountEnabled: boolean;
  userType: "Member" | "Guest";
  createdDateTime: string;
  signInActivity?: {
    lastSignInDateTime: string | null;
    lastNonInteractiveSignInDateTime: string | null;
  };
  externalUserState: string | null;
  companyName: string | null;
  jobTitle: string | null;
  department: string | null;
  mail: string | null;
  /** Read only for the role holders outside the cloud-only list (fetchRoleHolders). */
  onPremisesSyncEnabled?: boolean | null;
}

/**
 * Soft-deleted user object returned by the directory deletedItems endpoint.
 * Same fields as GraphCloudUser plus deletedDateTime. Sign-in activity is
 * not surfaced for deleted users — Graph does not expose `signInActivity`
 * on the recycle-bin record, and `lastSignInDateTime` would be moot anyway
 * since the account is no longer signing in.
 */
interface GraphDeletedUser {
  id: string;
  displayName: string | null;
  userPrincipalName: string | null;
  givenName: string | null;
  surname: string | null;
  accountEnabled: boolean | null;
  userType: "Member" | "Guest" | null;
  createdDateTime: string | null;
  externalUserState: string | null;
  companyName: string | null;
  jobTitle: string | null;
  department: string | null;
  mail: string | null;
  deletedDateTime: string | null;
}

type GraphFetchFn = (
  endpoint: string,
  options?: { headers?: Record<string, string>; scopes?: string[]; method?: string }
) => Promise<Response>;

type UserRelationsPatch = Pick<CloudUser, "manager" | "sponsors" | "relationsSettled">;

/** Projects exactly the ManagerInfo fields, so a read maps onto it as-is. */
const REF_SELECT = "id,displayName,userPrincipalName,accountEnabled";

/** Users per enrichment chunk: up to 200 sub-requests (guests cost two),
 *  i.e. one cache patch per 100 users. */
const ENRICHMENT_CHUNK_SIZE = 100;

/**
 * Read the manager of every given user and the sponsors of the guests among
 * them, as JSON batches. A manager 404 means "none set" (null); any other
 * failure leaves the field undefined — unknown, never "no manager".
 * `withManagers: false` reads the guests' sponsors only (the start page,
 * spec ui-refocus decision 22): such a row stays unsettled for the Users
 * list's full read, unless its sponsors could not be read — then it settles,
 * so they count as unknown and the manager stays unread.
 * shortcut: first page of sponsors only — invitations allow five, a page
 * holds 100.
 * Exported for its unit test.
 */
export async function enrichUsers(
  graphFetch: GraphFetchFn,
  ids: readonly string[],
  isGuest: (id: string) => boolean,
  withManagers = true
): Promise<Map<string, UserRelationsPatch>> {
  const results = await graphBatch(
    graphFetch,
    ids.flatMap((id) => [
      ...(withManagers
        ? [{ id: `${id}:manager`, url: `/users/${id}/manager?$select=${REF_SELECT}` }]
        : []),
      ...(isGuest(id)
        ? [{ id: `${id}:sponsors`, url: `/users/${id}/sponsors?$select=${REF_SELECT}` }]
        : []),
    ]),
    ADMIN_ACCOUNT_READ_SCOPES
  );
  return new Map(
    ids.map((id) => {
      const manager = results.get(`${id}:manager`);
      const sponsors = results.get(`${id}:sponsors`);
      const sponsorList = !isGuest(id)
        ? []
        : sponsors?.status === 200
          ? ((sponsors.body as { value?: SponsorInfo[] }).value ?? [])
          : undefined;
      return [
        id,
        {
          manager:
            manager?.status === 200
              ? (manager.body as ManagerInfo)
              : manager?.status === 404
                ? null
                : undefined,
          sponsors: sponsorList,
          relationsSettled: withManagers || sponsorList === undefined ? true : undefined,
        },
      ];
    })
  );
}

/** Merge an enrichment patch into a row, filling only what is still unknown —
 *  a manager/sponsor edited while the read was in flight must win. A settled
 *  row stays settled. */
function fillRelations(u: CloudUser, patch: UserRelationsPatch): CloudUser {
  return {
    ...u,
    manager: u.manager === undefined ? patch.manager : u.manager,
    sponsors: u.sponsors === undefined ? patch.sponsors : u.sponsors,
    relationsSettled: u.relationsSettled || patch.relationsSettled,
  };
}

/**
 * Fetch the soft-deleted users currently sitting in the directory recycle
 * bin. Mirrors the App Registrations pattern — non-fatal on failure (e.g.
 * missing User.Read.All permission on a tenant that hasn't granted it
 * yet), so admins still get the active list even if recycle-bin access
 * is denied.
 *
 * Filtering by `onPremisesSyncEnabled` is intentionally NOT applied here:
 * once an account is soft-deleted the sync-state flag becomes unreliable,
 * and identity admins generally want to see EVERY recently-removed user
 * regardless of origin so they can spot accidental deletions of synced
 * accounts (those usually need to be restored on-prem).
 */
async function fetchDeletedUsers(graphFetch: GraphFetchFn): Promise<GraphDeletedUser[]> {
  const selectFields =
    "id,displayName,userPrincipalName,givenName,surname,accountEnabled," +
    "userType,createdDateTime,externalUserState," +
    "companyName,jobTitle,department,mail,deletedDateTime";

  try {
    const deleted: GraphDeletedUser[] = [];
    let url: string | null =
      `/directory/deletedItems/microsoft.graph.user?$select=${selectFields}&$top=999`;

    while (url) {
      const response = await graphFetch(url, { scopes: CLOUD_USERS_READ_SCOPES });
      const data: GraphPagedResponse<GraphDeletedUser> = await response.json();
      deleted.push(...data.value);
      url = data["@odata.nextLink"] ?? null;
    }
    return deleted;
  } catch (err) {
    // Non-fatal — log and continue with active users only. Most common cause
    // is that the signed-in admin lacks Directory.Read.All on the tenant.
    console.warn("[Cloud Users] Could not fetch deleted users:", err);
    return [];
  }
}

/** Map a raw Graph user to a CloudUser row. Manager (and a guest's sponsor)
 *  stay undefined until the background read fills them in. */
function toCloudUser(u: GraphCloudUser): CloudUser {
  return {
    id: u.id,
    displayName: u.displayName,
    userPrincipalName: u.userPrincipalName,
    givenName: u.givenName,
    surname: u.surname,
    accountEnabled: u.accountEnabled,
    userType: u.userType,
    createdDateTime: u.createdDateTime,
    signInActivity: u.signInActivity,
    externalUserState: u.externalUserState,
    companyName: u.companyName,
    jobTitle: u.jobTitle,
    department: u.department,
    mail: u.mail,
    sponsors: u.userType === "Guest" ? undefined : [],
    userStatus: u.accountEnabled ? "enabled" : "disabled",
    deletedDateTime: null,
  };
}

/**
 * Fetch the given users by object id and map them to CloudUser rows — the
 * targeted-refresh counterpart of fetchCloudUsers, used after IDemFlow
 * itself created or changed specific accounts. Reads only those objects
 * (plus their managers, and sponsors for guests, in one batched pass)
 * instead of re-querying the whole tenant. A refused relationship read
 * keeps the rows with the relationship unknown rather than failing the
 * refresh — the caller would fall back to a full-tenant reload.
 *
 * `signInActivity` is intentionally not requested: it needs the audit-log
 * scope fallback dance from the full fetch, and a just-created or
 * just-mutated account has nothing new to show — callers keep the cached
 * value for existing rows.
 */
async function fetchUsersById(
  graphFetch: GraphFetchFn,
  userIds: string[]
): Promise<CloudUser[]> {
  const selectFields =
    "id,displayName,userPrincipalName,givenName,surname,accountEnabled," +
    "userType,createdDateTime,externalUserState," +
    "companyName,jobTitle,department,mail";

  // Basic read scope only — signInActivity (and its AuditLog scope) is not
  // requested here, so don't demand a consent the tenant may not have.
  // shortcut: 10-wide chunks — plenty for dialog-sized batches, revisit
  // only if bulk imports feel slow
  const raw: GraphCloudUser[] = [];
  for (let i = 0; i < userIds.length; i += 10) {
    const chunk = userIds.slice(i, i + 10);
    raw.push(
      ...(await Promise.all(
        chunk.map(async (id) => {
          const response = await graphFetch(`/users/${id}?$select=${selectFields}`, {
            scopes: ADMIN_ACCOUNT_READ_SCOPES,
          });
          return (await response.json()) as GraphCloudUser;
        })
      ))
    );
  }

  const guests = new Set(raw.filter((u) => u.userType === "Guest").map((u) => u.id));
  let relations: Map<string, UserRelationsPatch> | undefined;
  try {
    relations = await enrichUsers(graphFetch, userIds, (id) => guests.has(id));
  } catch (err) {
    notifyGraphRefusal(err);
  }
  return raw.map((u) =>
    fillRelations(toCloudUser(u), relations?.get(u.id) ?? { relationsSettled: true })
  );
}

/**
 * The T0/T1 role holders the cloud-only list leaves out (synced accounts),
 * read with the list's fields and sign-in activity, so the admin-account
 * views judge them like every other row (ADR 0027). A list read filtered by
 * id, 15 ids a request (Graph's `in` limit), keeps the requests that select
 * `signInActivity`, which Graph throttles hard, to a handful. When that read
 * fails, read again without sign-in activity, as fetchCloudUsers does (a
 * tenant without P1 refuses it). An id that no longer exists is not returned.
 */
export async function fetchRoleHolders(graphFetch: GraphFetchFn, ids: readonly string[]): Promise<CloudUser[]> {
  const select =
    "id,displayName,userPrincipalName,givenName,surname,accountEnabled," +
    "userType,createdDateTime,signInActivity,externalUserState," +
    "companyName,jobTitle,department,mail,onPremisesSyncEnabled";
  const read = async (fields: string, scopes: string[]) => {
    const users: GraphCloudUser[] = [];
    for (let i = 0; i < ids.length; i += 15) {
      const filter = `id in (${ids.slice(i, i + 15).map((id) => `'${id}'`).join(",")})`;
      users.push(...(await fetchAllPages<GraphCloudUser>(graphFetch, `/users?$filter=${filter}&$select=${fields}`, scopes)));
    }
    return users;
  };
  let withSignIn = true;
  let raw: GraphCloudUser[];
  try {
    raw = await read(select, CLOUD_USERS_READ_SCOPES);
  } catch (err) {
    notifyGraphRefusal(err);
    withSignIn = false;
    raw = await read(select.replace(",signInActivity", ""), ADMIN_ACCOUNT_READ_SCOPES);
  }

  const guests = new Set(raw.filter((u) => u.userType === "Guest").map((u) => u.id));
  let relations: Map<string, UserRelationsPatch> | undefined;
  try {
    relations = await enrichUsers(graphFetch, raw.map((u) => u.id), (id) => guests.has(id));
  } catch (err) {
    notifyGraphRefusal(err);
  }
  return raw.map((u) => ({
    ...fillRelations(toCloudUser(u), relations?.get(u.id) ?? { relationsSettled: true }),
    signInActivity: withSignIn ? (u.signInActivity ?? null) : undefined,
    synced: u.onPremisesSyncEnabled === true,
  }));
}

/** Core fetch logic extracted for use with TanStack Query (exported for its unit test) */
export async function fetchCloudUsers(graphFetch: GraphFetchFn): Promise<CloudUser[]> {
  const graphUsers: GraphCloudUser[] = [];

  const selectFields =
    "id,displayName,userPrincipalName,givenName,surname,accountEnabled," +
    "userType,createdDateTime,signInActivity,externalUserState," +
    "companyName,jobTitle,department,mail";

  let url: string | null =
    `/users?$filter=onPremisesSyncEnabled ne true` +
    `&$count=true` +
    `&$select=${selectFields}` +
    `&$orderby=displayName` +
    `&$top=999`;

  let scopes = CLOUD_USERS_READ_SCOPES;
  let fetchAttempted = false;

  // Attempt with full scopes; fall back to basic scopes without signInActivity
  while (!fetchAttempted || url) {
    fetchAttempted = true;
    try {
      while (url) {
        const response = await graphFetch(url, {
          headers: { ConsistencyLevel: "eventual" },
          scopes,
        });
        const data: GraphPagedResponse<GraphCloudUser> = await response.json();
        graphUsers.push(...data.value);
        url = data["@odata.nextLink"] ?? null;
      }
      break;
    } catch (err) {
      if (scopes === CLOUD_USERS_READ_SCOPES && graphUsers.length === 0) {
        // The list still loads, with sign-in activity unknown — say why
        // (most often a tenant without Microsoft Entra ID P1/P2).
        // shortcut: only a 401/403 gets a toast; a 5xx, network or MSAL error
        // leaves just the Unknown cells, and Refresh retries. Upgrade to an
        // inline note naming the cause if admins miss it.
        console.warn("[Cloud Users] Sign-in activity unreadable, listing users without it:", err);
        notifyGraphRefusal(err);
        scopes = ADMIN_ACCOUNT_READ_SCOPES;
        const fallbackSelect = selectFields.replace(",signInActivity", "");
        url =
          `/users?$filter=onPremisesSyncEnabled ne true` +
          `&$count=true` +
          `&$select=${fallbackSelect}` +
          `&$orderby=displayName` +
          `&$top=999`;
        continue;
      }
      throw err;
    }
  }

  // After the base read, not beside it: that read may still have to sign
  // the admin in, and a second interactive request would fail and read as
  // "no deleted users".
  const deletedRaw = await fetchDeletedUsers(graphFetch);
  // null: read, none recorded; undefined: the fallback read without it.
  const signInRead = scopes === CLOUD_USERS_READ_SCOPES;
  const activeUsers: CloudUser[] = graphUsers.map((u) => ({
    ...toCloudUser(u),
    signInActivity: signInRead ? (u.signInActivity ?? null) : undefined,
  }));

  // Surface deleted users as synthetic CloudUser entries so they appear in
  // the table alongside active accounts. Manager / sponsor lookups are
  // skipped — both navigation properties 404 once the parent user is
  // soft-deleted, and admins typically want the snapshot at deletion
  // time anyway. Empty/missing fields fall back to safe defaults so the
  // column renderers (which assume non-null where the type allows) don't
  // need special-case handling.
  const deletedUsers: CloudUser[] = deletedRaw.map((u) => ({
    id: u.id,
    displayName: u.displayName ?? "(unnamed account)",
    userPrincipalName: u.userPrincipalName ?? "(no UPN)",
    givenName: u.givenName,
    surname: u.surname,
    accountEnabled: u.accountEnabled ?? false,
    userType: u.userType ?? "Member",
    createdDateTime: u.createdDateTime ?? "",
    externalUserState: u.externalUserState,
    companyName: u.companyName,
    jobTitle: u.jobTitle,
    department: u.department,
    mail: u.mail,
    manager: null,
    sponsors: [],
    relationsSettled: true,
    userStatus: "deleted",
    deletedDateTime: u.deletedDateTime,
  }));

  return [...activeUsers, ...deletedUsers];
}

/**
 * Fetches all cloud-only users (not synced from on-premises AD).
 *
 * Loads ONCE per tenant and session (staleTime: Infinity). The list renders
 * after the base read; managers and guest sponsors fill in afterwards through
 * batched background reads (one sub-request per user, two per guest), which
 * on large tenants still means thousands of them. After IDemFlow's own
 * mutations, callers patch or refresh only the affected rows via
 * updateUserStatus / refreshUsers instead of re-reading the whole tenant.
 * External changes (portal, other admins) only appear via the manual
 * Refresh button — the table is a working snapshot, not a live monitor.
 *
 * `guestSponsorsOnly`: the background read fetches the guests' sponsors and
 * no manager (the start page shows sponsors only, spec ui-refocus decision
 * 22); the Users list, opened later, reads what is still missing.
 */
export function useCloudUsers({ guestSponsorsOnly = false } = {}) {
  const graphFetch = useGraphFetch();
  const queryClient = useQueryClient();
  const tenantKey = useActiveTenantKey();

  // Tenant-scoped key: each connected tenant keeps its own cached snapshot,
  // so switching tenants loads fresh data instead of showing the old tenant.
  const queryKey = useMemo(() => ["cloudUsers", tenantKey] as const, [tenantKey]);

  const { data, isLoading, isRefetching, error, dataUpdatedAt } = useQuery({
    queryKey,
    queryFn: () => {
      // A list read afresh (Refresh) must not keep "disabled since" times read before it.
      forgetDisabledSince(queryClient, tenantKey);
      return fetchCloudUsers(graphFetch);
    },
    staleTime: Infinity,
    // Session cache: never garbage-collect the snapshot, so returning to
    // this page later doesn't silently re-run the expensive full fetch.
    gcTime: Infinity,
    // No placeholderData here: a same-key refetch keeps showing current
    // data natively, and on a tenant switch (key change) placeholderData
    // would show the OLD tenant's rows as if they were current.
  });

  // Manager + guest sponsor, filled in chunk by chunk. One run per mounted
  // consumer — Users and the Dashboard are separate routes, so
  // at most one runs at a time; the next one picks up what is still pending.
  // shortcut: no row cap (the old blocking read had none either) — add one
  // like Groups' ENRICHMENT_MAX_GROUPS if a tenant's run proves too long.
  const guestIds = useMemo(
    () => new Set((data ?? []).filter((u) => u.userType === "Guest").map((u) => u.id)),
    [data]
  );
  const enrichment = useBackgroundEnrichment<CloudUser[], UserRelationsPatch>({
    queryKey,
    dataUpdatedAt,
    // Guests first: their sponsors gate the start page's guests-without-a-sponsor
    // number, which should not wait for every member's manager
    pendingIds: (rows) => {
      const pending = rows.filter((u) => !u.relationsSettled);
      if (guestSponsorsOnly)
        return pending.filter((u) => u.userType === "Guest" && u.sponsors === undefined).map((u) => u.id);
      return [
        ...pending.filter((u) => u.userType === "Guest"),
        ...pending.filter((u) => u.userType !== "Guest"),
      ].map((u) => u.id);
    },
    chunkSize: ENRICHMENT_CHUNK_SIZE,
    maxRows: Infinity,
    unreadPatch: { relationsSettled: true },
    enrichChunk: (ids) => enrichUsers(graphFetch, ids, (id) => guestIds.has(id), !guestSponsorsOnly),
    applyPatches: (rows, patches) =>
      rows.map((u) => {
        const patch = patches.get(u.id);
        return patch ? fillRelations(u, patch) : u;
      }),
  });

  const refetch = useCallback(() => {
    queryClient.invalidateQueries({ queryKey });
  }, [queryClient, queryKey]);

  /** Patch the cached list, keeping updatedAt so the patch neither restarts
   *  the background enrichment nor resets the "Updated X min ago" label.
   *  Read at write time: refreshUsers patches after an await, and a full
   *  refetch landing in between must not get its timestamp rolled back. */
  const patchUsers = useCallback(
    (update: (prev: CloudUser[]) => CloudUser[]) => {
      queryClient.setQueryData<CloudUser[]>(
        queryKey,
        (prev) => (prev === undefined ? prev : update(prev)),
        { updatedAt: queryClient.getQueryState(queryKey)?.dataUpdatedAt }
      );
    },
    [queryClient, queryKey]
  );

  /**
   * Patch the cached manager of a single user in place. Avoids a full
   * refetch (which would re-query every user + their manager + their
   * sponsor) when the caller already knows the resulting manager — e.g.,
   * after an optimistic add/remove from the manager popover.
   */
  const updateUserManager = useCallback(
    (userId: string, manager: ManagerInfo | null) => {
      patchUsers((prev) => prev.map((u) => (u.id === userId ? { ...u, manager } : u)));
    },
    [patchUsers]
  );

  /** Patch the cached sponsors of a single user in place (same rationale as
   *  updateUserManager). Applied to the CURRENT cached list, so two writes in
   *  flight at once do not undo each other. */
  const updateUserSponsors = useCallback(
    (userId: string, update: (prev: SponsorInfo[]) => SponsorInfo[]) => {
      patchUsers((prev) =>
        prev.map((u) => (u.id === userId ? { ...u, sponsors: update(u.sponsors ?? []) } : u))
      );
    },
    [patchUsers]
  );

  /**
   * Locally flip the lifecycle status of a single user after a
   * disable/enable/delete action. The caller already knows the outcome,
   * and re-reading immediately can return stale data (Graph is eventually
   * consistent) — so the local patch is authoritative until the next
   * Refresh. Mirrors updateDeviceStatus / updateAppStatus.
   */
  const updateUserStatus = useCallback(
    (userId: string, nextStatus: UserStatus) => {
      forgetDisabledSince(queryClient, tenantKey, userId);
      patchUsers((prev) =>
        prev.map((u) => {
          if (u.id !== userId) return u;
          return {
            ...u,
            userStatus: nextStatus,
            accountEnabled: nextStatus === "enabled",
            deletedDateTime:
              nextStatus === "deleted"
                ? u.deletedDateTime ?? new Date().toISOString()
                : null,
          };
        })
      );
    },
    [patchUsers, queryClient, tenantKey]
  );

  /**
   * Targeted refresh: re-read ONLY the given users from Graph and upsert
   * them into the cached list. Used after IDemFlow created or restored
   * accounts — a handful of calls instead of a full-tenant reload.
   * Existing rows keep their cached signInActivity (the targeted read
   * doesn't request it); new rows are appended.
   */
  const refreshUsers = useCallback(
    async (userIds: string[]) => {
      const fresh = await fetchUsersById(graphFetch, userIds);
      patchUsers((prev) => {
        const byId = new Map(fresh.map((u) => [u.id, u]));
        const next = prev.map((u) => {
          const f = byId.get(u.id);
          if (!f) return u;
          byId.delete(u.id);
          return { ...f, signInActivity: u.signInActivity };
        });
        return [...next, ...byId.values()];
      });
    },
    [graphFetch, patchUsers]
  );

  return {
    users: data ?? [],
    isLoading,
    // True while a manual Refresh runs over already-loaded data — drives
    // the button's spinner without the table flashing its first-load skeleton.
    isRefetching,
    error: error ? getErrorMessage(error) : null,
    // Timestamp (ms) of the last successful full fetch — feeds the
    // "Updated X min ago" label next to the Refresh button.
    dataUpdatedAt,
    // Background manager/sponsor progress
    enrichment,
    refetch,
    updateUserManager,
    updateUserSponsors,
    updateUserStatus,
    refreshUsers,
  };
}

/**
 * The Enterprise Apps row actions' Graph writes, plus the two live reads
 * their dialogs need: the assignment count and the owners.
 *
 * Every write patches the list row at once and restores it when Graph refuses
 * the change; a deleted row leaves the list only after the DELETE succeeded.
 */
import { useCallback, useState } from "react";
import { useGraphFetch } from "@/hooks/useGraphFetch";
import { APP_READ_SCOPES, APP_WRITE_SCOPES } from "@/config/authConfig";
import { fetchAllPages, type GraphFetchFn } from "@/lib/graphHelpers";
import { getErrorMessage, isPermissionError, isRoleRestrictionError } from "@/lib/errors";
import {
  isHiddenFromUsers,
  withHideAppTag,
  type EnterpriseAppAction,
} from "@/lib/apps/enterpriseAppActions";
import type { EnterpriseApp } from "@/types/enterpriseApp";

/** The actions that are one Graph write; delete & notify runs "delete" and then mails. */
export type EnterpriseAppWrite = Exclude<EnterpriseAppAction, "deleteAndNotify">;

/** An owner of a service principal as the delete & notify dialog reads it. */
export interface EnterpriseAppOwner {
  id: string;
  displayName?: string;
  userPrincipalName?: string;
  mail?: string | null;
}

/**
 * How many distinct users, groups and service principals are assigned to the
 * app (decision 8). Paged, because Microsoft documents no `$count` on
 * `appRoleAssignedTo`; one principal holding two roles counts once.
 */
export async function readAssignedPrincipalCount(graphFetch: GraphFetchFn, spId: string): Promise<number> {
  const rows = await fetchAllPages<{ principalId: string }>(
    graphFetch,
    `/servicePrincipals/${spId}/appRoleAssignedTo?$select=principalId&$top=999`,
    APP_READ_SCOPES
  );
  return new Set(rows.map((r) => r.principalId)).size;
}

/** The service principal's owners, read before it is deleted (decision 16). */
export function readEnterpriseAppOwners(graphFetch: GraphFetchFn, spId: string): Promise<EnterpriseAppOwner[]> {
  return fetchAllPages<EnterpriseAppOwner>(
    graphFetch,
    `/servicePrincipals/${spId}/owners?$select=id,displayName,userPrincipalName,mail&$top=999`,
    APP_READ_SCOPES
  );
}

/** Shown when Show was saved but the read-back still carries `HideApp` (decision 6). */
export const STILL_HIDDEN_AFTER_SHOW =
  "The change was saved, but the app still reads as hidden. Either the HideApp tag is set on its app registration (for a third-party app: by the publisher, so it cannot be removed here), or Entra has not applied the change everywhere yet — refresh in a minute to see which.";

/**
 * Hide or show one app: reads the live tags, never cached ones, and writes them
 * back complete with only `HideApp` changed (decision 15). Showing reads back,
 * because a `HideApp` that comes from the app registration stays (decision 6).
 * A failed read or PATCH rejects (nothing was written); a failed or still-hidden
 * read-back does not, since the PATCH landed. Returns the tags the row shows.
 */
export async function writeHideApp(
  graphFetch: GraphFetchFn,
  spId: string,
  hidden: boolean,
  retryDelayMs = 2_000
): Promise<{ tags: string[]; stillHidden: boolean }> {
  const readTags = async () => {
    const res = await graphFetch(`/servicePrincipals/${spId}?$select=tags`, { scopes: APP_READ_SCOPES });
    return ((await res.json()) as { tags?: string[] }).tags ?? [];
  };
  const written = withHideAppTag(await readTags(), hidden);
  await graphFetch(`/servicePrincipals/${spId}`, {
    method: "PATCH",
    scopes: APP_WRITE_SCOPES,
    body: JSON.stringify({ tags: written }),
  });
  if (hidden) return { tags: written, stillHidden: false };
  try {
    // shortcut: three reads 2 s apart ride out most replication lag; a slower
    // tenant gets the honest "refresh in a minute" message, not a wrong cause.
    let after = await readTags();
    for (let i = 0; i < 2 && isHiddenFromUsers(after); i++) {
      await new Promise((resolve) => setTimeout(resolve, retryDelayMs));
      after = await readTags();
    }
    return { tags: after, stillHidden: isHiddenFromUsers(after) };
  } catch {
    // The PATCH landed; an unreadable read-back leaves the row at what was written.
    return { tags: written, stillHidden: false };
  }
}

/** A refused write in plain words, naming the roles it needs (decision 13). */
function writeErrorMessage(err: unknown): string {
  // A missing directory role has its own mapped wording; check it before any 403.
  if (isRoleRestrictionError(err)) return getErrorMessage(err);
  if (isPermissionError(err)) {
    return "Microsoft Entra refused the request. Changing an enterprise app needs the Application Administrator or Cloud Application Administrator role — activate it in PIM if it is eligible.";
  }
  return getErrorMessage(err);
}

/**
 * Runs one row action against Graph and tracks which rows have one in flight.
 * `updateApp` patches (or with `null` removes) the cached row.
 */
export function useEnterpriseAppActions(
  updateApp: (spObjectId: string, patch: Partial<EnterpriseApp> | null) => void
) {
  const graphFetch = useGraphFetch();
  const [pendingAppIds, setPendingAppIds] = useState<ReadonlySet<string>>(new Set());

  /** Add or remove a row from the in-flight set. */
  const setPending = useCallback((id: string, on: boolean) => {
    setPendingAppIds((prev) => {
      const next = new Set(prev);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });
  }, []);

  /** PATCH one property with an optimistic row update, rolled back on failure (decisions 14, 17). */
  const patchProperty = useCallback(
    async (app: EnterpriseApp, row: Partial<EnterpriseApp>, previous: Partial<EnterpriseApp>, body: object) => {
      updateApp(app.id, row);
      try {
        await graphFetch(`/servicePrincipals/${app.id}`, {
          method: "PATCH",
          scopes: APP_WRITE_SCOPES,
          body: JSON.stringify(body),
        });
      } catch (err) {
        updateApp(app.id, previous);
        throw err;
      }
    },
    [graphFetch, updateApp]
  );

  /**
   * Hide or show with an optimistic row update. Only a failed write rolls the
   * row back; after a landed PATCH the row shows what Graph read back.
   */
  const setHidden = useCallback(
    async (app: EnterpriseApp, hidden: boolean) => {
      updateApp(app.id, { tags: withHideAppTag(app.tags, hidden) });
      let result: { tags: string[]; stillHidden: boolean };
      try {
        result = await writeHideApp(graphFetch, app.id, hidden);
      } catch (err) {
        updateApp(app.id, { tags: app.tags });
        throw err;
      }
      updateApp(app.id, { tags: result.tags });
      if (result.stillHidden) throw new Error(STILL_HIDDEN_AFTER_SHOW);
    },
    [graphFetch, updateApp]
  );

  /**
   * Run one write for a row: spinner while it runs, the row patched at once.
   * Rejects with a plain-language Error the caller shows as a toast.
   */
  const perform = useCallback(
    async (app: EnterpriseApp, action: EnterpriseAppWrite) => {
      setPending(app.id, true);
      try {
        switch (action) {
          case "requireAssignment":
          case "stopRequiringAssignment": {
            const required = action === "requireAssignment";
            await patchProperty(
              app,
              { assignmentRequired: required },
              { assignmentRequired: app.assignmentRequired },
              { appRoleAssignmentRequired: required }
            );
            break;
          }
          case "disable":
          case "enable": {
            const enabled = action === "enable";
            await patchProperty(
              app,
              { accountEnabled: enabled },
              { accountEnabled: app.accountEnabled },
              { accountEnabled: enabled }
            );
            break;
          }
          case "hide":
          case "show":
            await setHidden(app, action === "hide");
            break;
          case "delete":
            await graphFetch(`/servicePrincipals/${app.id}`, { method: "DELETE", scopes: APP_WRITE_SCOPES });
            updateApp(app.id, null);
            break;
        }
      } catch (err) {
        throw new Error(writeErrorMessage(err));
      } finally {
        setPending(app.id, false);
      }
    },
    [graphFetch, patchProperty, setHidden, setPending, updateApp]
  );

  return { perform, pendingAppIds };
}

/**
 * Azure Resource Manager (ARM) access for the Access Analyzer's Azure plane and
 * T0 Protection's groups with Azure rights that control access or take over an
 * identity. Read-only: enumerate Azure RBAC role
 * assignments via the Azure Resource Graph (the efficient cross-scope path), never mutate.
 *
 * ARM is a SEPARATE token audience from Microsoft Graph (management.azure.com),
 * so this does NOT reuse executeGraphFetch's redirect-on-interaction flow:
 *   - Graph uses a full-page redirect for the home tenant. For ARM that would
 *     discard the in-flight analysis, and — worse — if the Azure Service
 *     Management admin-consent is missing, the redirect would loop.
 *   - So ARM uses acquireTokenPopup on interaction: a missing consent surfaces
 *     as a clean, catchable failure instead of a redirect loop.
 *   - A session marked `silentOnly` (the start page, spec ui-refocus decision 10b)
 *     never opens the popup: the InteractionRequiredAuthError reaches the caller.
 */

import { InteractionRequiredAuthError } from "@azure/msal-browser";
import { AZURE_ARM_SCOPES } from "@/config/authConfig";
import { GraphApiError } from "@/lib/errors";
import type { ActiveTenantSession } from "@/contexts/TenantContext";
import type { GraphErrorResponse } from "@/types/graph";
import { runResourceGraphPages, type AuthorizationScopeFilter } from "@/lib/graph/armScope";

/** A tenant session for ARM; `silentOnly` turns the interactive token fallback off. */
export type ArmSession = ActiveTenantSession & { silentOnly?: boolean };

/** Execute one ARM request with a delegated Azure Service Management token. */
export async function executeArmFetch(
  session: ArmSession,
  url: string,
  init: { method?: string; body?: string },
): Promise<Response> {
  const { account, instance } = session;
  if (!account) {
    throw new Error(
      `Not signed in to "${session.tenant.displayName}". Open the Tenants page to connect this tenant.`,
    );
  }

  let accessToken: string;
  try {
    const res = await instance.acquireTokenSilent({
      scopes: AZURE_ARM_SCOPES,
      account,
    });
    accessToken = res.accessToken;
  } catch (error) {
    if (error instanceof InteractionRequiredAuthError && !session.silentOnly) {
      // Popup, never redirect — see the file header for why.
      const res = await instance.acquireTokenPopup({
        scopes: AZURE_ARM_SCOPES,
        account,
      });
      accessToken = res.accessToken;
    } else {
      throw error;
    }
  }

  const response = await fetch(url, {
    ...init,
    headers: {
      Authorization: `Bearer ${accessToken}`,
      "Content-Type": "application/json",
    },
  });

  if (!response.ok) {
    let errorBody: GraphErrorResponse | null = null;
    try {
      errorBody = await response.json();
    } catch {
      // ARM error bodies aren't always JSON — status alone still drives mapping.
    }
    throw new GraphApiError(response.status, errorBody);
  }

  return response;
}

/** Top-level shape of a paged ARM list response. */
interface ArmListResponse<T> {
  value?: T[];
  nextLink?: string;
}

/**
 * GET an ARM list endpoint, following `nextLink` until exhausted. Billing lists
 * (Microsoft.Billing/…) page by `nextLink`, not the Resource-Graph `$skipToken`,
 * so they need their own pager. Read-only: GET only.
 */
export async function armGetAllPages<T>(
  session: ActiveTenantSession,
  url: string,
): Promise<T[]> {
  const rows: T[] = [];
  let next: string | undefined = url;
  while (next) {
    const res = await executeArmFetch(session, next, { method: "GET" });
    const data: ArmListResponse<T> = await res.json();
    rows.push(...(data.value ?? []));
    next = data.nextLink;
  }
  return rows;
}

/**
 * Run one Azure Resource Graph KQL query, paging through `$skipToken`.
 *
 * `managementGroups` scopes the query across a whole MG subtree (MG →
 * Subscription → Resource Group → Resource) in one pass — the efficient path.
 * Rows the signed-in account cannot read are simply absent (documented ceiling).
 *
 * `authorizationScopeFilter` moves the call to an API version that takes it; callers that
 * pass none keep the version they were verified against.
 */
export async function runResourceGraphQuery<T>(
  session: ArmSession,
  query: string,
  managementGroups?: string[],
  authorizationScopeFilter?: AuthorizationScopeFilter,
): Promise<T[]> {
  return runResourceGraphPages<T>(
    (endpoint, body) => executeArmFetch(session, endpoint, { method: "POST", body }),
    query,
    managementGroups,
    authorizationScopeFilter,
  );
}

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
import type { AccessScopeLevel } from "@/types/access";

const ARM_BASE = "https://management.azure.com";
const RESOURCE_GRAPH_ENDPOINT = `${ARM_BASE}/providers/Microsoft.ResourceGraph/resources?api-version=2021-03-01`;
/** The first GA version that takes `options.authorizationScopeFilter` (documented from 2021-06-01-preview). */
const RESOURCE_GRAPH_SCOPE_FILTER_ENDPOINT = `${ARM_BASE}/providers/Microsoft.ResourceGraph/resources?api-version=2022-10-01`;

/** Which inherited role and policy assignments `authorizationresources` returns for the given scopes. */
export type AuthorizationScopeFilter = "AtScopeAndBelow" | "AtScopeAndAbove" | "AtScopeExact" | "AtScopeAboveAndBelow";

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

/** Top-level shape of an Azure Resource Graph `resources` response. */
interface ResourceGraphResponse<T> {
  data?: T[];
  "$skipToken"?: string;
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
  const rows: T[] = [];
  let skipToken: string | undefined;

  do {
    const body = JSON.stringify({
      query,
      ...(managementGroups && managementGroups.length
        ? { managementGroups }
        : {}),
      options: {
        resultFormat: "objectArray",
        $top: 1000,
        ...(skipToken ? { $skipToken: skipToken } : {}),
        ...(authorizationScopeFilter ? { authorizationScopeFilter } : {}),
      },
    });

    const endpoint = authorizationScopeFilter ? RESOURCE_GRAPH_SCOPE_FILTER_ENDPOINT : RESOURCE_GRAPH_ENDPOINT;
    const res = await executeArmFetch(session, endpoint, {
      method: "POST",
      body,
    });
    const data: ResourceGraphResponse<T> = await res.json();
    rows.push(...(data.data ?? []));
    skipToken = data["$skipToken"];
  } while (skipToken);

  return rows;
}

/** A parsed Azure scope string: its level + the human label to show for it. */
export interface ParsedAzureScope {
  level: Extract<
    AccessScopeLevel,
    "managementGroup" | "subscription" | "resourceGroup" | "resource" | "other"
  >;
  /** Present for subscription/RG/resource scopes — used to resolve the sub name. */
  subscriptionId?: string;
  /** Present for management-group scopes — used to resolve the MG display name. */
  managementGroupId?: string;
  /** Most-specific human label for the scope (id when no better name exists). */
  name: string;
}

/**
 * Parse an ARM scope string into a scope level + its display label. Pure — the
 * Azure counterpart of parseDirectoryScope. Segment matching is case-insensitive
 * because Azure scope casing varies (`resourceGroups` vs `resourcegroups`).
 */
export function parseAzureScope(scope: string): ParsedAzureScope {
  const segments = scope.split("/").filter(Boolean);
  const lower = segments.map((s) => s.toLowerCase());

  // /providers/Microsoft.Management/managementGroups/{mg}
  if (
    lower[0] === "providers" &&
    lower[1] === "microsoft.management" &&
    lower[2] === "managementgroups" &&
    segments[3]
  ) {
    return {
      level: "managementGroup",
      managementGroupId: segments[3],
      name: segments[3],
    };
  }

  // /subscriptions/{sub}[/resourceGroups/{rg}[/providers/.../{resource}]]
  if (lower[0] === "subscriptions" && segments[1]) {
    const subscriptionId = segments[1];

    if (segments.length === 2) {
      return { level: "subscription", subscriptionId, name: subscriptionId };
    }

    if (lower[2] === "resourcegroups" && segments[3]) {
      if (segments.length === 4) {
        return { level: "resourceGroup", subscriptionId, name: segments[3] };
      }
      if (lower[4] === "providers") {
        return {
          level: "resource",
          subscriptionId,
          name: segments[segments.length - 1],
        };
      }
    }
  }

  return { level: "other", name: scope };
}

/**
 * The MSAL-free part of Azure Resource Manager access: scope parsing, the Resource Graph name
 * queries and their row shapes, and the runner type T0 Protection's Azure reads take. Kept apart
 * from `arm.ts`, which acquires tokens through MSAL, so the backend bundle (the Hard Deletion
 * Protection job runs T0 Protection's reads headless) can import it without a browser library.
 */

import type { AccessScopeLevel } from "@/types/access";

/** Which inherited role and policy assignments `authorizationresources` returns for the given scopes. */
export type AuthorizationScopeFilter = "AtScopeAndBelow" | "AtScopeAndAbove" | "AtScopeExact" | "AtScopeAboveAndBelow";

/**
 * Runs one Azure Resource Graph query at one management group and returns every row. The browser
 * builds it from the signed-in session (`runResourceGraphQuery`), the backend from an app-only ARM
 * token. `authorizationScopeFilter` as in `runResourceGraphQuery`: absent keeps the verified API version.
 */
export type ResourceGraphRunner = (
  query: string,
  managementGroupId: string,
  authorizationScopeFilter?: AuthorizationScopeFilter,
) => Promise<unknown[]>;

const RESOURCE_GRAPH_ENDPOINT = "https://management.azure.com/providers/Microsoft.ResourceGraph/resources?api-version=2021-03-01";
/** The first GA version that takes `options.authorizationScopeFilter` (documented from 2021-06-01-preview). */
const RESOURCE_GRAPH_SCOPE_FILTER_ENDPOINT =
  "https://management.azure.com/providers/Microsoft.ResourceGraph/resources?api-version=2022-10-01";

/** Top-level shape of an Azure Resource Graph `resources` response. */
interface ResourceGraphResponse<T> {
  data?: T[];
  "$skipToken"?: string;
}

/**
 * Run one Azure Resource Graph KQL query, paging through `$skipToken`. `post` sends one page's
 * request with a token of its own (MSAL in the browser, an app-only token in the backend) and
 * throws on a non-OK answer. `authorizationScopeFilter` moves the call to an API version that
 * takes it; callers that pass none keep the version they were verified against.
 */
export async function runResourceGraphPages<T>(
  post: (endpoint: string, body: string) => Promise<Response>,
  query: string,
  managementGroups?: string[],
  authorizationScopeFilter?: AuthorizationScopeFilter,
): Promise<T[]> {
  const rows: T[] = [];
  let skipToken: string | undefined;
  do {
    const body = JSON.stringify({
      query,
      ...(managementGroups && managementGroups.length ? { managementGroups } : {}),
      options: {
        resultFormat: "objectArray",
        $top: 1000,
        ...(skipToken ? { $skipToken: skipToken } : {}),
        ...(authorizationScopeFilter ? { authorizationScopeFilter } : {}),
      },
    });
    const endpoint = authorizationScopeFilter ? RESOURCE_GRAPH_SCOPE_FILTER_ENDPOINT : RESOURCE_GRAPH_ENDPOINT;
    const data: ResourceGraphResponse<T> = await (await post(endpoint, body)).json();
    rows.push(...(data.data ?? []));
    skipToken = data["$skipToken"];
  } while (skipToken);
  return rows;
}

/** Subscription id → display-name row from the Resource Graph. */
export interface ArgSubscriptionRow {
  subscriptionId: string;
  name?: string;
}

/** Management-group id → display-name row from the Resource Graph. */
export interface ArgManagementGroupRow {
  mgId: string;
  displayName?: string;
}

/** Subscription id → display name, for scope labelling (also T0 Protection's takeover preconditions). */
export const AZURE_SUBSCRIPTION_QUERY = `resourcecontainers
| where type =~ 'microsoft.resources/subscriptions'
| project subscriptionId = tolower(tostring(subscriptionId)), name`;

/** Management-group id → display name, for scope labelling (also T0 Protection's "Listed because"). */
export const AZURE_MANAGEMENT_GROUP_QUERY = `resourcecontainers
| where type =~ 'microsoft.management/managementgroups'
| project mgId = tolower(tostring(name)), displayName = tostring(properties.displayName)`;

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

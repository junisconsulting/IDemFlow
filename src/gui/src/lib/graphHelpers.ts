import type { GraphPagedResponse } from "@/types/graph";
import type { GraphFetchOptions } from "@/lib/graph/executeGraphFetch";

export type GraphFetchFn = (
  endpoint: string,
  options?: Pick<GraphFetchOptions, "headers" | "scopes" | "method" | "retryThrottled" | "interactive"> & {
    body?: string;
  }
) => Promise<Response>;

/**
 * Fetch all pages of a Graph API collection.
 *
 * `onPage` reports the running item count after each page, for reads long
 * enough to need a visible counter, and the page itself, for reads whose
 * caller uses the rows before the last page has arrived.
 */
export async function fetchAllPages<T>(
  graphFetch: GraphFetchFn,
  initialUrl: string,
  scopes: string[],
  headers?: Record<string, string>,
  onPage?: (itemsSoFar: number, page: T[]) => void
): Promise<T[]> {
  const items: T[] = [];
  let url: string | null = initialUrl;

  while (url) {
    const response = await graphFetch(url, { scopes, headers });
    const data: GraphPagedResponse<T> = await response.json();
    items.push(...data.value);
    onPage?.(items.length, data.value);
    url = data["@odata.nextLink"] ?? null;
  }

  return items;
}

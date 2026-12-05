import { runPool } from "@/lib/concurrency/runPool";
import { GraphApiError } from "@/lib/errors";
import { MAX_THROTTLE_WAIT_MS, throttleDelayMs } from "@/lib/graph/throttle";
import { fetchAllPages, type GraphFetchFn } from "@/lib/graphHelpers";
import type { GraphErrorResponse, GraphPagedResponse } from "@/types/graph";

/**
 * Microsoft's documented ceiling for an expanded directory relationship:
 * `$expand` returns at most this many items and no nextLink, so an object
 * that comes back with this many may hold more and is re-read in full.
 *
 * The real cut-off is not exactly 20: servicePrincipal.appRoleAssignedTo
 * came back with 28 of 64 on the DEV tenant (2026-09-24). Treating ">= 20"
 * as "possibly truncated" stays sound for any cut-off of 20 or more — which
 * tests/integration/list-loading.int.test.ts pins.
 */
export const EXPAND_CAP = 20;

/** One GET inside a JSON batch. `id` must be unique within the call. */
export interface BatchRequest {
  id: string;
  /** Relative v1.0 URL, e.g. `/groups/{id}/owners?$select=id`. */
  url: string;
  /** Per-request headers — ConsistencyLevel goes here, not on the batch. */
  headers?: Record<string, string>;
}

/** What Graph answered for one sub-request. */
export interface BatchResult {
  status: number;
  body: unknown;
}

interface RawBatchResponse extends BatchResult {
  id: string;
  headers?: Record<string, string>;
}

/** Graph's documented maximum number of requests per batch. */
const BATCH_SIZE = 20;

/**
 * Batches in flight at once. Each sub-request still costs its own resource
 * units against the tenant budget that every IDemFlow admin of that tenant
 * shares (8,000 RU / 10 s), so the pool keeps a page load to a fraction of it.
 */
const BATCH_CONCURRENCY = 4;

/** Rounds of re-sending throttled sub-requests before reporting them as 429. */
const MAX_THROTTLE_ROUNDS = 3;

/**
 * Run many per-object Graph GETs as JSON `$batch` calls (20 per POST) and
 * return every answer by request id.
 *
 * This replaces the "one call per row" fan-outs of the list pages: 20× fewer
 * round trips for the same reads. Contract, all of which callers rely on:
 *
 * - Never throws for one failed sub-request: a 404, 403 or 500 comes back as
 *   its status, so the caller can tell "none" (e.g. a manager 404) from
 *   "unknown" (anything else) per row instead of losing the whole page. A
 *   request Graph did not answer at all comes back as status 0 (unknown).
 * - EXCEPT a refusal, which throws a GraphApiError so it reaches the refusal
 *   toast instead of quietly turning a whole column into "unknown": any 401
 *   (the token itself), or 403 on EVERY sub-request (a missing consent or
 *   role hits all rows alike). A 403 on some objects only — a hidden-
 *   membership group, say — is per-object and stays a status.
 * - Sub-requests are throttled one by one (the batch itself answers 200), so
 *   429s are re-sent in a follow-up batch after the longest retry-after, up
 *   to MAX_THROTTLE_ROUNDS; a wait above MAX_THROTTLE_WAIT_MS is not sat out.
 *   Whatever is still throttled comes back with status 429.
 * - v1.0 only: the batch goes to the session's relative `/$batch`, which
 *   resolves per cloud. A paged sub-response keeps its `@odata.nextLink` in
 *   `body` — following it is the caller's job.
 *
 * `scopes` must cover every sub-request: one token authorises the batch.
 */
export async function graphBatch(
  graphFetch: GraphFetchFn,
  requests: readonly BatchRequest[],
  scopes: string[],
): Promise<Map<string, BatchResult>> {
  const results = new Map<string, BatchResult>();
  const chunks: BatchRequest[][] = [];
  for (let i = 0; i < requests.length; i += BATCH_SIZE) {
    chunks.push(requests.slice(i, i + BATCH_SIZE));
  }

  // runPool keeps pulling chunks after one worker rejects; this stops the
  // rest from firing once a 401 is already on its way to the caller.
  let unauthorized = false;

  await runPool(chunks, BATCH_CONCURRENCY, async (chunk) => {
    let pending = chunk;
    for (let round = 0; pending.length > 0 && !unauthorized; round++) {
      const res = await graphFetch("/$batch", {
        method: "POST",
        // A read: every sub-request below is a GET, so a throttled envelope
        // may be sent again
        retryThrottled: true,
        scopes,
        body: JSON.stringify({
          requests: pending.map((r) => ({ id: r.id, method: "GET", url: r.url, headers: r.headers })),
        }),
      });
      const { responses = [] } = (await res.json()) as { responses?: RawBatchResponse[] };

      const throttled = new Set<string>();
      let waitMs = 0;
      for (const r of responses) {
        if (r.status === 401) {
          unauthorized = true;
          throw new GraphApiError(401, (r.body as GraphErrorResponse | undefined) ?? null);
        }
        if (r.status === 429 && round < MAX_THROTTLE_ROUNDS) {
          throttled.add(r.id);
          // Headers() matches names case-insensitively; sub-responses vary.
          const retryAfter = new Headers(r.headers).get("retry-after");
          waitMs = Math.max(waitMs, throttleDelayMs(retryAfter, round));
          continue;
        }
        results.set(r.id, { status: r.status, body: r.body });
      }

      // An id Graph left out of `responses` is unknown, never absent — a
      // missing map entry would read as "not asked" to the caller.
      for (const r of pending) {
        if (!throttled.has(r.id) && !results.has(r.id)) results.set(r.id, { status: 0, body: null });
      }

      pending = pending.filter((r) => throttled.has(r.id));
      if (pending.length === 0) break;
      if (waitMs > MAX_THROTTLE_WAIT_MS) {
        for (const r of pending) results.set(r.id, { status: 429, body: null });
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, waitMs));
    }
  });

  // 403 on every object is the shape of a missing consent or directory role.
  const answers = [...results.values()];
  if (answers.length > 0 && answers.every((a) => a.status === 403)) {
    throw new GraphApiError(403, (answers[0].body as GraphErrorResponse | undefined) ?? null);
  }
  return results;
}

/**
 * Read complete collections — the follow-up for objects whose `$expand`
 * came back with EXPAND_CAP items on a list read. One batched GET per id
 * (`urlById`), each sub-response's nextLink followed.
 *
 * Throws if any collection cannot be read: callers use this exactly where a
 * partial list would be a wrong finding (an app "without owners", a missing
 * application permission), so failing the load is the honest outcome.
 * `what` names the collection for that plain-language error.
 *
 * `skipNotFound`: a 404 leaves the id out of the result instead of failing —
 * for ids listed by an advanced query, whose index can still hold an object
 * deleted moments ago.
 */
export async function readFullCollections<T>(
  graphFetch: GraphFetchFn,
  urlById: ReadonlyMap<string, string>,
  scopes: string[],
  what: string,
  skipNotFound = false,
): Promise<Map<string, T[]>> {
  const full = new Map<string, T[]>();
  if (urlById.size === 0) return full;

  const results = await graphBatch(
    graphFetch,
    [...urlById].map(([id, url]) => ({ id, url })),
    scopes,
  );
  for (const id of urlById.keys()) {
    const res = results.get(id);
    if (skipNotFound && res?.status === 404) continue;
    // Still throttled after graphBatch's own retries: say so, as a 429, so
    // the query layer does not re-send every sub-request into the throttle.
    if (res?.status === 429) throw new GraphApiError(429, null);
    if (res?.status !== 200) {
      throw new Error(`Could not read the complete ${what}. Refresh to try again.`);
    }
    const page = res.body as GraphPagedResponse<T>;
    const rest = page["@odata.nextLink"]
      ? await fetchAllPages<T>(graphFetch, page["@odata.nextLink"], scopes)
      : [];
    full.set(id, [...page.value, ...rest]);
  }
  return full;
}

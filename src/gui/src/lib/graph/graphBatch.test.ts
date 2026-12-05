/**
 * Characterization tests for graphBatch — the JSON $batch helper the list
 * pages use instead of one Graph call per row.
 *
 * The contract the pages depend on is pinned here: 20 requests per POST,
 * answers mapped back by id, a failed sub-request returned as its status
 * (so "none" and "unknown" stay distinguishable per row), a refusal thrown
 * (so it reaches the refusal toast), and throttled sub-requests re-sent on
 * their own, since the batch itself answers 200.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { graphBatch, readFullCollections } from "@/lib/graph/graphBatch";
import { GraphApiError } from "@/lib/errors";
import type { GraphFetchFn } from "@/lib/graphHelpers";

interface SentRequest {
  id: string;
  method: string;
  url: string;
  headers?: Record<string, string>;
}

type Answer = { status: number; body?: unknown; headers?: Record<string, string> };

/**
 * A fake `/$batch` endpoint: records every POST and answers each
 * sub-request through `answer(request, postIndex)`.
 */
function fakeBatchEndpoint(answer: (req: SentRequest, post: number) => Answer) {
  const posts: SentRequest[][] = [];
  const graphFetch: GraphFetchFn = async (endpoint, options) => {
    expect(endpoint).toBe("/$batch");
    expect(options?.method).toBe("POST");
    // The envelope is declared a read, so executeGraphFetch retries its 429
    expect(options?.retryThrottled).toBe(true);
    const { requests } = JSON.parse(options!.body!) as { requests: SentRequest[] };
    const post = posts.push(requests) - 1;
    const responses = requests.map((r) => ({ id: r.id, ...answer(r, post) }));
    return new Response(JSON.stringify({ responses }), { status: 200 });
  };
  return { graphFetch, posts };
}

const requests = (n: number) =>
  Array.from({ length: n }, (_, i) => ({ id: `r${i}`, url: `/users/u${i}/manager` }));

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("graphBatch", () => {
  it("sends at most 20 requests per POST and maps every answer by id", async () => {
    const { graphFetch, posts } = fakeBatchEndpoint((r) => ({ status: 200, body: { echo: r.url } }));

    const results = await graphBatch(graphFetch, requests(45), []);

    expect(posts.map((p) => p.length).sort((a, b) => b - a)).toEqual([20, 20, 5]);
    expect(results.size).toBe(45);
    expect(results.get("r44")).toEqual({ status: 200, body: { echo: "/users/u44/manager" } });
    expect(posts.flat().every((r) => r.method === "GET")).toBe(true);
  });

  it("passes per-request headers through (ConsistencyLevel lives on the sub-request)", async () => {
    const { graphFetch, posts } = fakeBatchEndpoint(() => ({ status: 200, body: {} }));

    await graphBatch(
      graphFetch,
      [{ id: "g", url: "/groups/g/members?$count=true", headers: { ConsistencyLevel: "eventual" } }],
      [],
    );

    expect(posts[0][0].headers).toEqual({ ConsistencyLevel: "eventual" });
  });

  it("returns a failed sub-request as its status instead of throwing", async () => {
    // A manager 404 means "no manager"; a 500 means "unknown" — the caller
    // needs both statuses, not one lost page.
    const { graphFetch } = fakeBatchEndpoint((r) =>
      r.id === "r0" ? { status: 404, body: { error: { code: "Request_ResourceNotFound" } } } : { status: 500 },
    );

    const results = await graphBatch(graphFetch, requests(2), []);

    expect(results.get("r0")?.status).toBe(404);
    expect(results.get("r1")?.status).toBe(500);
  });

  it("throws on a 401 even when other sub-requests succeeded", async () => {
    const { graphFetch } = fakeBatchEndpoint((r) =>
      r.id === "r1" ? { status: 401, body: { error: { code: "InvalidAuthenticationToken", message: "" } } } : { status: 200 },
    );

    const call = graphBatch(graphFetch, requests(3), []);
    await expect(call).rejects.toBeInstanceOf(GraphApiError);
    await expect(call).rejects.toMatchObject({ status: 401 });
  });

  it("stops sending further batches once a 401 came back", async () => {
    const { graphFetch, posts } = fakeBatchEndpoint(() => ({ status: 401 }));

    await expect(graphBatch(graphFetch, requests(120), [])).rejects.toMatchObject({ status: 401 });
    expect(posts).toHaveLength(4); // the four in flight at once, not all six
  });

  it("throws a 403 only when EVERY sub-request was refused (missing consent or role)", async () => {
    const { graphFetch } = fakeBatchEndpoint(() => ({
      status: 403,
      body: { error: { code: "Authorization_RequestDenied", message: "" } },
    }));

    await expect(graphBatch(graphFetch, requests(25), [])).rejects.toMatchObject({ status: 403 });
  });

  it("keeps a per-object 403 as a status when other objects were readable", async () => {
    // e.g. a hidden-membership group among readable ones: that row is
    // unknown, the rest of the page must still load.
    const { graphFetch } = fakeBatchEndpoint((r) => (r.id === "r0" ? { status: 403 } : { status: 200 }));

    const results = await graphBatch(graphFetch, requests(3), []);

    expect(results.get("r0")?.status).toBe(403);
    expect(results.get("r1")?.status).toBe(200);
  });

  it("reports a request Graph left unanswered as status 0, never as missing", async () => {
    const graphFetch: GraphFetchFn = async () =>
      new Response(JSON.stringify({ responses: [{ id: "r0", status: 200, body: {} }] }), { status: 200 });

    const results = await graphBatch(graphFetch, requests(2), []);

    expect(results.get("r1")).toEqual({ status: 0, body: null });
  });

  it("re-sends only the throttled sub-requests, after the longest retry-after", async () => {
    const { graphFetch, posts } = fakeBatchEndpoint((r, post): Answer => {
      if (post === 0 && r.id === "r0") return { status: 429, headers: { "Retry-After": "2" } };
      if (post === 0 && r.id === "r1") return { status: 429, headers: { "retry-after": "5" } };
      return { status: 200, body: { ok: r.id } };
    });

    const call = graphBatch(graphFetch, requests(3), []);
    await vi.advanceTimersByTimeAsync(4_999);
    expect(posts).toHaveLength(1); // still waiting for the LONGEST retry-after
    await vi.advanceTimersByTimeAsync(1);
    const results = await call;

    expect(posts).toHaveLength(2);
    expect(posts[1].map((r) => r.id).sort()).toEqual(["r0", "r1"]);
    expect(results.get("r0")).toEqual({ status: 200, body: { ok: "r0" } });
    expect(results.get("r2")?.status).toBe(200);
  });

  it("reports a sub-request as 429 once the re-send rounds are used up", async () => {
    const { graphFetch, posts } = fakeBatchEndpoint(() => ({ status: 429, headers: { "Retry-After": "1" } }));

    const call = graphBatch(graphFetch, requests(1), []);
    await vi.runAllTimersAsync();
    const results = await call;

    expect(posts).toHaveLength(4); // first send + 3 re-sends
    expect(results.get("r0")?.status).toBe(429);
  });

  it("does not sit out a retry-after above 30 s", async () => {
    const { graphFetch, posts } = fakeBatchEndpoint(() => ({ status: 429, headers: { "Retry-After": "90" } }));

    const results = await graphBatch(graphFetch, requests(1), []);

    expect(posts).toHaveLength(1);
    expect(results.get("r0")?.status).toBe(429);
  });

  it("returns an empty map without a request for an empty list", async () => {
    const { graphFetch, posts } = fakeBatchEndpoint(() => ({ status: 200 }));
    expect((await graphBatch(graphFetch, [], [])).size).toBe(0);
    expect(posts).toHaveLength(0);
  });
});

describe("readFullCollections", () => {
  // The follow-up to a list read whose $expand hit the 20-item cap: a
  // partial list there would be a wrong finding, so it reads everything or
  // throws.
  it("reads each collection and follows a sub-response's nextLink", async () => {
    const gets: string[] = [];
    const graphFetch: GraphFetchFn = async (endpoint) => {
      if (endpoint === "/$batch") {
        const body = { value: [{ id: "o1" }], "@odata.nextLink": "https://graph.test/next" };
        return new Response(JSON.stringify({ responses: [{ id: "sp1", status: 200, body }] }));
      }
      gets.push(endpoint);
      return new Response(JSON.stringify({ value: [{ id: "o2" }] }));
    };

    const full = await readFullCollections<{ id: string }>(
      graphFetch,
      new Map([["sp1", "/servicePrincipals/sp1/owners"]]),
      [],
      "owner list",
    );

    expect(full.get("sp1")).toEqual([{ id: "o1" }, { id: "o2" }]);
    expect(gets).toEqual(["https://graph.test/next"]);
  });

  it("throws a plain-language error when one collection cannot be read", async () => {
    const { graphFetch } = fakeBatchEndpoint((r) => (r.id === "b" ? { status: 500 } : { status: 200, body: { value: [] } }));

    await expect(
      readFullCollections(
        graphFetch,
        new Map([
          ["a", "/x/a"],
          ["b", "/x/b"],
        ]),
        [],
        "owner list of every enterprise application",
      ),
    ).rejects.toThrow("Could not read the complete owner list of every enterprise application");
  });

  it("sends nothing when no collection hit the cap", async () => {
    const { graphFetch, posts } = fakeBatchEndpoint(() => ({ status: 200 }));
    expect((await readFullCollections(graphFetch, new Map(), [], "x")).size).toBe(0);
    expect(posts).toHaveLength(0);
  });
});

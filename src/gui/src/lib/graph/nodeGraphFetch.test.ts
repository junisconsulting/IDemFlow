/**
 * Tests for the Node-side GraphFetch adapter
 * (src/lib/graph/nodeGraphFetch.ts) with a stubbed global `fetch`.
 *
 * What matters: the request shape the engine relies on (base URL, auth,
 * the locale header Graph's PIM endpoints need), the GraphApiError it
 * throws, and a retry that repeats throttled requests without ever
 * repeating a write that may already have gone through.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createNodeGraphFetch } from "@/lib/graph/nodeGraphFetch";
import { GraphApiError } from "@/lib/errors";

const fetchMock = vi.fn<typeof fetch>();
const graphFetch = createNodeGraphFetch(async () => "token-1");

/** A response with the given status and optional headers */
function reply(status: number, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify({ error: { code: `E${status}` } }), {
    status,
    headers,
  });
}

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("createNodeGraphFetch — request shape", () => {
  it("prefixes relative endpoints, passes nextLinks through and sends auth + locale", async () => {
    fetchMock.mockResolvedValue(new Response("{}", { status: 200 }));

    await graphFetch("/users", { scopes: ["User.Read.All"] });
    await graphFetch("https://graph.microsoft.com/v1.0/users?$skiptoken=x");

    const [firstUrl, firstInit] = fetchMock.mock.calls[0];
    expect(firstUrl).toBe("https://graph.microsoft.com/v1.0/users");
    expect(firstInit?.headers).toMatchObject({
      Authorization: "Bearer token-1",
      "Accept-Language": "en-US",
    });
    // MSAL scopes are meaningless to fetch and must not leak into it.
    expect(firstInit).not.toHaveProperty("scopes");
    expect(fetchMock.mock.calls[1][0]).toBe(
      "https://graph.microsoft.com/v1.0/users?$skiptoken=x",
    );
  });

  it("resolves a relative endpoint against beta when asked, and keeps the flag out of fetch", async () => {
    fetchMock.mockResolvedValue(new Response("{}", { status: 200 }));

    await graphFetch("/policies/defaultAppManagementPolicy", { beta: true });

    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("https://graph.microsoft.com/beta/policies/defaultAppManagementPolicy");
    expect(init).not.toHaveProperty("beta");
  });

  it("throws GraphApiError carrying status and body on a non-retryable failure", async () => {
    fetchMock.mockResolvedValue(reply(403));

    const error = await graphFetch("/users").catch((e: unknown) => e);

    expect(error).toBeInstanceOf(GraphApiError);
    expect((error as GraphApiError).status).toBe(403);
    expect((error as GraphApiError).body?.error?.code).toBe("E403");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe("createNodeGraphFetch — retry", () => {
  it("waits for Retry-After and repeats a throttled request", async () => {
    fetchMock
      .mockResolvedValueOnce(reply(429, { "Retry-After": "2" }))
      .mockResolvedValueOnce(new Response("{}", { status: 200 }));

    const pending = graphFetch("/policies/authorizationPolicy");
    await vi.advanceTimersByTimeAsync(1_999);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);

    expect((await pending).status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("caps a long Retry-After at 30 seconds", async () => {
    fetchMock
      .mockResolvedValueOnce(reply(429, { "Retry-After": "600" }))
      .mockResolvedValueOnce(new Response("{}", { status: 200 }));

    const pending = graphFetch("/users");
    await vi.advanceTimersByTimeAsync(30_000);

    expect((await pending).status).toBe(200);
  });

  it("gives up after three tries and throws the last status", async () => {
    fetchMock.mockImplementation(async () => reply(429));

    const pending = graphFetch("/users").catch((e: unknown) => e);
    await vi.runAllTimersAsync();

    expect(await pending).toBeInstanceOf(GraphApiError);
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it("repeats a read on 503 but never a write", async () => {
    fetchMock.mockImplementation(async () => reply(503));

    const read = graphFetch("/users").catch((e: unknown) => e);
    await vi.runAllTimersAsync();
    await read;
    expect(fetchMock).toHaveBeenCalledTimes(3);

    fetchMock.mockClear();
    const write = graphFetch("/groups", { method: "POST", body: "{}" }).catch(
      (e: unknown) => e,
    );
    await vi.runAllTimersAsync();
    expect(await write).toBeInstanceOf(GraphApiError);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

/**
 * The backend's Graph binding admits reads only.
 *
 * The backend identity may hold write permissions for other automations,
 * and the scheduled reports (drift report, Permission Watch) must never
 * use them. Their fetch refuses everything but a GET, a getByIds lookup and
 * a JSON batch of GETs before anything reaches the network.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { createReadOnlyGraphFetch } from "@/lib/baselines/backendEntry";

const batchOf = (...methods: (string | undefined)[]) =>
  JSON.stringify({ requests: methods.map((method, i) => ({ id: String(i), url: "/users", ...(method ? { method } : {}) })) });

describe("createReadOnlyGraphFetch", () => {
  const network = vi.fn(async () => new Response("{}", { status: 200 }));
  const fetchGraph = () => createReadOnlyGraphFetch(async () => "token", "Test report");

  afterEach(() => {
    vi.unstubAllGlobals();
    network.mockClear();
  });

  it.each([
    ["a GET", "/users", undefined, undefined],
    ["getByIds", "/directoryObjects/getByIds", "POST", JSON.stringify({ ids: [] })],
    ["getByIds on an absolute URL", "https://graph.microsoft.com/v1.0/directoryObjects/getByIds", "POST", "{}"],
    ["a batch of GETs", "/$batch", "POST", batchOf("GET", undefined)],
  ])("lets %s through", async (_label, endpoint, method, body) => {
    vi.stubGlobal("fetch", network);
    await fetchGraph()(endpoint, { method, body });
    expect(network).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["a PATCH", "/users/1", "PATCH", "{}"],
    ["a DELETE", "/groups/1", "DELETE", undefined],
    ["a mutating POST", "/users/1/revokeSignInSessions", "POST", "{}"],
    ["a batch hiding a write", "/$batch", "POST", batchOf("GET", "PATCH")],
    ["a batch that is not JSON", "/$batch", "POST", "not json"],
    ["getByIds lookalike", "/directoryObjects/getByIds/../../users", "POST", "{}"],
  ])("refuses %s before it reaches Graph", (_label, endpoint, method, body) => {
    vi.stubGlobal("fetch", network);
    expect(() => fetchGraph()(endpoint, { method, body })).toThrow(/read-only/);
    expect(network).not.toHaveBeenCalled();
  });
});

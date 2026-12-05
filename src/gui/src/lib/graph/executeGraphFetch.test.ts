/**
 * Characterization tests for the throttling retry in executeGraphFetch.
 *
 * Every Graph call in the app goes through this function, writes included,
 * so the retry contract is pinned here: a throttled READ is repeated, a
 * write never is (it fails on the first 429, exactly as the admin started
 * it), nothing but 429 is retried, the retry budget and each single wait are
 * finite, and one token serves every attempt (a re-acquire after a sleep
 * could need a popup with no gesture).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { executeGraphFetch } from "@/lib/graph/executeGraphFetch";
import { throttleDelayMs } from "@/lib/graph/throttle";
import { GraphApiError } from "@/lib/errors";
import type { ActiveTenantSession } from "@/contexts/TenantContext";

/** A signed-in home-tenant session whose token is always a cache hit. */
function fakeSession() {
  const acquireTokenSilent = vi.fn(async () => ({ accessToken: "token" }));
  const session = {
    tenant: { displayName: "Test tenant" },
    instance: { acquireTokenSilent },
    account: { homeAccountId: "account" },
    graphBaseUrl: "https://graph.test/v1.0",
    graphBetaUrl: "https://graph.test/beta",
    isHome: true,
  } as unknown as ActiveTenantSession;
  return { session, acquireTokenSilent };
}

/** Stub global fetch with one queued response per expected request. */
function queueResponses(...responses: Array<() => Response>) {
  const fetchMock = vi.fn(async () => {
    const next = responses.shift();
    if (!next) throw new Error("unexpected extra request");
    return next();
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

const throttled = (headers?: Record<string, string>) => () =>
  new Response(JSON.stringify({ error: { code: "TooManyRequests", message: "" } }), {
    status: 429,
    headers,
  });
const status = (code: number) => () =>
  new Response(JSON.stringify({ error: { code: "Error", message: "" } }), { status: code });
const ok = () => new Response("{}", { status: 200 });

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("executeGraphFetch URL", () => {
  it("resolves a relative endpoint against the session cloud's beta base when asked", async () => {
    const fetchMock = queueResponses(ok, ok);
    const { session } = fakeSession();

    await executeGraphFetch(session, "/policies/x", { beta: true });
    await executeGraphFetch(session, "/policies/x");

    const calls = fetchMock.mock.calls as unknown as Array<[string, RequestInit]>;
    expect(calls[0][0]).toBe("https://graph.test/beta/policies/x");
    expect(calls[0][1]).not.toHaveProperty("beta");
    expect(calls[1][0]).toBe("https://graph.test/v1.0/policies/x");
  });
});

describe("executeGraphFetch throttling", () => {
  it.each(["GET", "get"])("retries an explicit %s like an unset method", async (method) => {
    const fetchMock = queueResponses(throttled(), ok);
    const { session } = fakeSession();

    const pending = executeGraphFetch(session, "/users", { method });
    await vi.runAllTimersAsync();
    await pending;

    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("retries a 429 and returns the next successful response", async () => {
    const fetchMock = queueResponses(throttled(), ok);
    const { session, acquireTokenSilent } = fakeSession();

    const pending = executeGraphFetch(session, "/users");
    await vi.runAllTimersAsync();
    const response = await pending;

    expect(response.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(acquireTokenSilent).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["POST", "/groups"],
    ["PATCH", "/users/u1"],
    ["PUT", "/users/u1/manager/$ref"],
    ["DELETE", "/devices/d1"],
    ["post", "/groups"],
    // The endpoint alone never makes a POST a read — only the opt-in does
    ["POST", "/$batch"],
  ])("never repeats a throttled %s %s", async (method, endpoint) => {
    // A write goes out once per admin action: never later, never twice. The
    // queue holds ONE response, so a retry fails fast on "unexpected extra
    // request" instead of passing.
    const fetchMock = queueResponses(throttled());
    const { session } = fakeSession();

    const pending = executeGraphFetch(session, endpoint, {
      method,
      body: JSON.stringify({ displayName: "x" }),
    });
    const assertion = expect(pending).rejects.toMatchObject({ status: 429 });
    await vi.runAllTimersAsync();
    await assertion;
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it.each(["PATCH", "PUT", "DELETE"])("ignores the read opt-in on a %s", async (method) => {
    // retryThrottled is honoured for POST only — a write that carries it by
    // mistake is still sent exactly once
    const fetchMock = queueResponses(throttled());
    const { session } = fakeSession();

    const pending = executeGraphFetch(session, "/users/u1", {
      method,
      retryThrottled: true,
      body: JSON.stringify({ displayName: "x" }),
    });
    const assertion = expect(pending).rejects.toMatchObject({ status: 429 });
    await vi.runAllTimersAsync();
    await assertion;
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("retries a POST read that opts in, sending the same body again", async () => {
    const fetchMock = queueResponses(throttled(), ok);
    const { session } = fakeSession();
    const body = JSON.stringify({ requests: [{ id: "1", method: "GET", url: "/me" }] });

    const pending = executeGraphFetch(session, "/$batch", {
      method: "POST",
      retryThrottled: true,
      body,
    });
    await vi.runAllTimersAsync();
    await pending;

    const sent = fetchMock.mock.calls.map((call) => call as unknown as [string, RequestInit]);
    expect(sent.map(([, init]) => init.body)).toEqual([body, body]);
    // The opt-in is IDemFlow's, not fetch's — it must not reach the request
    expect(sent.every(([, init]) => !("retryThrottled" in init))).toBe(true);
  });

  it("gives up after three retries and surfaces the 429", async () => {
    const fetchMock = queueResponses(throttled(), throttled(), throttled(), throttled());
    const { session } = fakeSession();

    const pending = executeGraphFetch(session, "/users");
    const assertion = expect(pending).rejects.toMatchObject({ status: 429 });
    await vi.runAllTimersAsync();
    await assertion;
    await expect(pending).rejects.toBeInstanceOf(GraphApiError);

    expect(fetchMock).toHaveBeenCalledTimes(4);
  });

  it("waits the Retry-After seconds when the header is readable", async () => {
    const fetchMock = queueResponses(throttled({ "Retry-After": "7" }), ok);
    const { session } = fakeSession();

    const pending = executeGraphFetch(session, "/users");
    await vi.advanceTimersByTimeAsync(6_999);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(1);
    await pending;
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("surfaces the 429 at once when Retry-After asks for more than 30 s", async () => {
    // A multi-minute silent spinner helps nobody; "too many requests, wait a
    // moment" is something the admin can act on.
    const fetchMock = queueResponses(throttled({ "Retry-After": "120" }));
    const { session } = fakeSession();

    await expect(executeGraphFetch(session, "/users")).rejects.toMatchObject({ status: 429 });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it.each([500, 503, 404, 400])("never retries a %i", async (code) => {
    // 5xx: a write may already have landed. 4xx other than 429: repeating
    // the same request cannot change the answer.
    const fetchMock = queueResponses(status(code));
    const { session } = fakeSession();

    await expect(executeGraphFetch(session, "/users")).rejects.toMatchObject({ status: code });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe("throttleDelayMs", () => {
  it("honours a numeric Retry-After in seconds", () => {
    expect(throttleDelayMs("3", 0)).toBe(3_000);
    expect(throttleDelayMs(" 7 ", 2)).toBe(7_000);
  });

  it("backs off exponentially with jitter when the header is missing or unusable", () => {
    // "0" is unusable on purpose: it would fire every retry at once at a
    // service that is already throttling.
    for (const header of [null, "", "  ", "soon", "-1", "0"]) {
      const first = throttleDelayMs(header, 0);
      const third = throttleDelayMs(header, 2);
      expect(first).toBeGreaterThanOrEqual(1_000);
      expect(first).toBeLessThan(2_000);
      expect(third).toBeGreaterThanOrEqual(4_000);
      expect(third).toBeLessThan(5_000);
    }
  });
});

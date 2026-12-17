/**
 * Pins the Last Usage tooltip's credential check: the only path on which the
 * app lists show a report's "App-only auth" value as "Delegated". It must see
 * federated credentials, read silently (a hover never redirects), and answer
 * "unknown", never "none", whenever a read fails.
 */
import { describe, it, expect } from "vitest";
import { GraphApiError } from "@/lib/errors";
import type { GraphFetchFn } from "@/lib/graphHelpers";
import { readCredentialCheck } from "./credentials";

const SP = "22222222-2222-2222-2222-222222222222";
const APP = "11111111-1111-1111-1111-111111111111";
const EMPTY = { keyCredentials: [], passwordCredentials: [], federatedIdentityCredentials: [] };

/** A graphFetch answering the service principal and application reads, recording every call. */
function fakeGraph(sp: object | Error, app: object | Error) {
  const calls: { url: string; options?: Parameters<GraphFetchFn>[1] }[] = [];
  const graphFetch: GraphFetchFn = async (url, options) => {
    calls.push({ url, options });
    const answer = url.startsWith("/servicePrincipals/") ? sp : app;
    if (answer instanceof Error) throw answer;
    return new Response(JSON.stringify(answer));
  };
  return { graphFetch, calls };
}

describe("readCredentialCheck", () => {
  it("answers none when both objects hold nothing, reading silently with federated credentials", async () => {
    const { graphFetch, calls } = fakeGraph(EMPTY, EMPTY);
    expect(await readCredentialCheck(graphFetch, SP, APP, "Application")).toBe("none");
    expect(calls).toHaveLength(2);
    for (const call of calls) {
      expect(call.url).toContain("$expand=federatedIdentityCredentials");
      expect(call.options).toMatchObject({ interactive: false });
    }
  });

  it("answers has for an application whose only credential is a federated one", async () => {
    const federated = {
      ...EMPTY,
      federatedIdentityCredentials: [
        { id: "f", name: "gh", issuer: "https://token.actions.githubusercontent.com", subject: "repo:o/r:ref:refs/heads/main" },
      ],
    };
    const { graphFetch } = fakeGraph(EMPTY, federated);
    expect(await readCredentialCheck(graphFetch, SP, APP, "Application")).toBe("has");
  });

  it("answers unknown when the application cannot be read", async () => {
    const { graphFetch } = fakeGraph(EMPTY, new GraphApiError(404, { error: { code: "Request_ResourceNotFound", message: "not found" } }));
    expect(await readCredentialCheck(graphFetch, SP, APP, "Application")).toBe("unknown");
  });

  it("answers unknown instead of throwing when the service principal cannot be read", async () => {
    const { graphFetch } = fakeGraph(new GraphApiError(403, { error: { code: "Authorization_RequestDenied", message: "denied" } }), EMPTY);
    expect(await readCredentialCheck(graphFetch, SP, APP, "Application")).toBe("unknown");
  });
});

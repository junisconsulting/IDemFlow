/**
 * Integration: the App Proxy page's Graph query shapes against the real DEV
 * tenant. Read-only throughout.
 *
 * The page (useAppProxyApps.ts) rests on two platform facts about
 * `onPremisesPublishing` (root CLAUDE.md, Tenant & Platform Facts), pinned
 * here as tripwires: if Microsoft ever fixes the alternate-key read, a red
 * test says the workaround can be simplified.
 */
import { describe, it, expect, beforeAll } from "vitest";
import type { GraphFetch } from "@/lib/graph/executeGraphFetch";
import { createNodeGraphFetch } from "@/lib/graph/nodeGraphFetch";
// @ts-expect-error — plain ESM module shared with standalone node scripts; not type-checked.
import { getToken } from "./auth.mjs";

let graphFetch: GraphFetch;
/** Any app registration in the tenant — the tripwires need one to address. */
let app: { id: string; appId: string } | undefined;

/** Did this request get rejected? Returns the status, or 0 if it succeeded. */
async function statusOf(url: string): Promise<number> {
  try {
    await graphFetch(url);
    return 0;
  } catch (err) {
    const status = (err as { status?: number }).status;
    return typeof status === "number" ? status : -1;
  }
}

beforeAll(async () => {
  graphFetch = createNodeGraphFetch(() => getToken());
  const res = await graphFetch("/applications?$top=1&$select=id,appId");
  app = ((await res.json()).value ?? [])[0];
});

describe("App Proxy — the page's query shapes", () => {
  it("accepts the tag-filtered service-principal listing (advanced query)", async () => {
    // The page's step 1. Throws on rejection, so reaching the assertion IS
    // the acceptance proof; a DEV tenant legitimately has zero matches.
    const resp = await graphFetch(
      "/servicePrincipals?$filter=tags/any(t:t eq 'WindowsAzureActiveDirectoryOnPremApp')" +
        "&$count=true&$select=id,appId&$top=1",
      { headers: { ConsistencyLevel: "eventual" } }
    );
    const data = (await resp.json()) as { value?: unknown[] };
    expect(Array.isArray(data.value)).toBe(true);
  });

  it("TRIPWIRE: the alternate-key form cannot $select onPremisesPublishing", async (ctx) => {
    if (!app) return ctx.skip(); // tenant without app registrations
    // Today this answers 404 (an HTML-wrapped UnknownError) for EVERY app,
    // publishing configured or not — the reason the page reads the block by
    // object id instead. Only this property is affected; other properties
    // $select fine on the alternate key (see credentials resolver).
    const status = await statusOf(
      `https://graph.microsoft.com/beta/applications(appId='${app.appId}')?$select=id,onPremisesPublishing`
    );
    expect(status).toBe(404);
  });

  it("by OBJECT id, 404 means 'no App Proxy config', not 'app missing'", async (ctx) => {
    if (!app) return ctx.skip();
    // 200 when the app is published via App Proxy; 404 Application_NotFound
    // ("…or OnPremisesPublishing is not enabled for your tenant") otherwise.
    // Anything else would break the hook's 404-tolerant publishing read.
    const status = await statusOf(
      `https://graph.microsoft.com/beta/applications/${app.id}?$select=onPremisesPublishing`
    );
    expect([0, 404]).toContain(status);
  });
});

/**
 * Tests for the hide/show write of the Enterprise Apps row actions
 * (writeHideApp in useEnterpriseAppActions.ts), through a stubbed graphFetch.
 *
 * What matters: the PATCH carries the live tags with only HideApp changed; a
 * failed write rejects (the hook then rolls the row back); after a landed
 * PATCH, a read-back that still shows HideApp or that fails does NOT reject as
 * a write failure, so the row is never rolled back over a change that happened.
 */
import { describe, it, expect } from "vitest";
import { writeHideApp } from "@/hooks/useEnterpriseAppActions";
import { GraphApiError } from "@/lib/errors";
import type { GraphFetchFn } from "@/lib/graphHelpers";

/** A JSON 200 response. */
function ok(body: unknown): Response {
  return new Response(JSON.stringify(body), { status: 200 });
}

/**
 * A stub whose tag reads answer the given sequence in order (the last one
 * repeats), whose PATCH can be refused, and which records every PATCH body.
 */
function stub(reads: Array<string[] | Error>, opts: { refusePatch?: boolean } = {}) {
  const patches: unknown[] = [];
  let i = 0;
  const fetch: GraphFetchFn = async (endpoint, options) => {
    if (options?.method === "PATCH") {
      if (opts.refusePatch) throw new GraphApiError(403, { error: { code: "Authorization_RequestDenied", message: "no" } });
      patches.push(JSON.parse(options.body ?? "{}"));
      return new Response(null, { status: 204 });
    }
    if (endpoint.endsWith("?$select=tags")) {
      const next = reads[Math.min(i++, reads.length - 1)];
      if (next instanceof Error) throw next;
      return ok({ tags: next });
    }
    throw new Error(`unexpected ${endpoint}`);
  };
  return { fetch, patches };
}

describe("writeHideApp", () => {
  it("hides with the live tags, keeping every other tag, and reads nothing back", async () => {
    const s = stub([["WindowsAzureActiveDirectoryIntegratedApp", "custom"]]);
    const result = await writeHideApp(s.fetch, "sp1", true, 0);
    expect(s.patches).toEqual([{ tags: ["WindowsAzureActiveDirectoryIntegratedApp", "custom", "HideApp"] }]);
    expect(result).toEqual({ tags: ["WindowsAzureActiveDirectoryIntegratedApp", "custom", "HideApp"], stillHidden: false });
  });

  it("shows and returns the read-back once HideApp is gone", async () => {
    const s = stub([["custom", "HideApp"], ["custom", "HideApp"], ["custom"]]);
    const result = await writeHideApp(s.fetch, "sp1", false, 0);
    expect(s.patches).toEqual([{ tags: ["custom"] }]);
    expect(result).toEqual({ tags: ["custom"], stillHidden: false });
  });

  it("reports stillHidden instead of rejecting when the read-back keeps HideApp", async () => {
    const s = stub([["HideApp"]]);
    const result = await writeHideApp(s.fetch, "sp1", false, 0);
    expect(s.patches).toEqual([{ tags: [] }]);
    expect(result).toEqual({ tags: ["HideApp"], stillHidden: true });
  });

  it("does not reject when the read-back fails after the PATCH landed", async () => {
    const s = stub([["custom", "HideApp"], new Error("network")]);
    const result = await writeHideApp(s.fetch, "sp1", false, 0);
    expect(result).toEqual({ tags: ["custom"], stillHidden: false });
  });

  it("rejects when the PATCH is refused, so the hook rolls the row back", async () => {
    const s = stub([["HideApp"]], { refusePatch: true });
    await expect(writeHideApp(s.fetch, "sp1", false, 0)).rejects.toBeInstanceOf(GraphApiError);
  });
});

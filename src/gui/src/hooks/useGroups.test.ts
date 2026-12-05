import { describe, expect, it, vi } from "vitest";
import type { GraphFetchFn } from "@/lib/graphHelpers";
import { enrichChunk } from "@/hooks/useGroups";

// The start page reads group owners only (spec ui-refocus, decision 22).
describe("enrichChunk without member counts", () => {
  it("reads only the owners and leaves the member count pending for the Groups list", async () => {
    const batch = vi.fn(async (_url: string, init?: { body?: string }) => {
      const { requests } = JSON.parse(init?.body ?? "{}") as { requests: { id: string }[] };
      return new Response(
        JSON.stringify({ responses: requests.map((r) => ({ id: r.id, status: 200, body: { value: [] } })) })
      );
    });
    const patches = await enrichChunk(batch as unknown as GraphFetchFn, ["g1"], false);
    const urls = batch.mock.calls.flatMap(
      ([, init]) => (JSON.parse(init!.body!) as { requests: { url: string }[] }).requests.map((r) => r.url)
    );
    expect(urls).toEqual([expect.stringContaining("/groups/g1/owners")]);
    expect(patches.get("g1")).toEqual({ memberCount: undefined, owners: [] });
  });
});

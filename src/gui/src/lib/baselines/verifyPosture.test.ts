import { describe, expect, it } from "vitest";
import { verifyPosture } from "@/lib/baselines/verifyPosture";
import { CATEGORY_BY_ID } from "@/lib/baselines/postureCatalog";
import { GraphApiError } from "@/lib/errors";
import type { GraphFetch, GraphFetchOptions } from "@/lib/graph/executeGraphFetch";

const category = CATEGORY_BY_ID["app-policies"];
const posture = category.postures.find((p) => p.id === category.defaultPostureId)!;

/** A fake Graph that records each call's options and answers by endpoint. */
function recording(answer: (endpoint: string) => unknown) {
  const calls: Array<{ endpoint: string; options?: GraphFetchOptions }> = [];
  const graphFetch: GraphFetch = async (endpoint, options) => {
    calls.push({ endpoint, options });
    const body = answer(endpoint);
    if (body instanceof Error) throw body;
    return new Response(JSON.stringify(body), { status: 200 });
  };
  return { graphFetch, calls };
}

describe("verifyPosture — Application Policies", () => {
  it("reads the default app management policy from beta and user consent from v1.0", async () => {
    const { graphFetch, calls } = recording(() => ({}));
    await verifyPosture(graphFetch, category, posture);
    const beta = Object.fromEntries(calls.map((c) => [c.endpoint, c.options?.beta]));
    expect(beta).toEqual({ "/policies/defaultAppManagementPolicy": true, "/policies/authorizationPolicy": undefined });
  });

  it("reports a 404 of the always-existing default policy as a failed read, not as missing", async () => {
    const notFound = new GraphApiError(404, { error: { code: "Request_ResourceNotFound", message: "" } });
    const { graphFetch } = recording((e) => (e === "/policies/defaultAppManagementPolicy" ? notFound : {}));
    const result = await verifyPosture(graphFetch, category, posture);
    expect(result.resources.find((r) => r.resource.comparison === "app-management-policy")?.status).toBe("error");
  });
});

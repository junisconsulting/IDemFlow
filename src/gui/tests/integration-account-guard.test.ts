/**
 * The integration suite's account pin (assertDevTenant in
 * tests/integration/auth.mjs): with IDEMFLOW_INT_EXPECTED_UPN set, a session
 * of any other account is refused before the suites touch the DEV tenant;
 * unset, nothing beyond the tenant check runs. Graph is stubbed.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";

// Real env wins over src/gui/.env in loadIntegrationEnv, so these keep a
// developer's own .env out of the test.
process.env.IDEMFLOW_INT_TENANT_ID = "00000000-0000-4000-8000-0000000000aa";
process.env.IDEMFLOW_INT_CLIENT_ID = "00000000-0000-4000-8000-0000000000bb";
// @ts-expect-error — plain ESM module shared with standalone node scripts; not type-checked.
const { assertDevTenant } = await import("./integration/auth.mjs");

let calls: string[];

/** Graph stub: the configured tenant, and the given signed-in UPN on /me */
function stubGraph(upn: string) {
  calls = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      calls.push(url);
      if (url.includes("/organization")) {
        return Response.json({ value: [{ id: process.env.IDEMFLOW_INT_TENANT_ID, displayName: "DEV" }] });
      }
      return Response.json({ userPrincipalName: upn });
    }),
  );
}

describe("integration account guard", () => {
  beforeEach(() => {
    process.env.IDEMFLOW_INT_EXPECTED_UPN = "";
  });
  afterEach(() => vi.unstubAllGlobals());

  it("refuses a session of another account", async () => {
    process.env.IDEMFLOW_INT_EXPECTED_UPN = "test.admin@dev.example";
    stubGraph("real.admin@corp.example");
    await expect(assertDevTenant("token")).rejects.toThrow(/ACCOUNT GUARD: signed in as real\.admin@corp\.example/);
  });

  it("admits the pinned account, ignoring case and surrounding spaces", async () => {
    process.env.IDEMFLOW_INT_EXPECTED_UPN = " Test.Admin@DEV.example ";
    stubGraph("test.admin@dev.example");
    await expect(assertDevTenant("token")).resolves.toMatchObject({ displayName: "DEV" });
    expect(calls.some((u) => u.includes("/me"))).toBe(true);
  });

  it("checks only the tenant while no account is pinned", async () => {
    stubGraph("anyone@corp.example");
    await expect(assertDevTenant("token")).resolves.toMatchObject({ displayName: "DEV" });
    expect(calls.some((u) => u.includes("/me"))).toBe(false);
  });
});

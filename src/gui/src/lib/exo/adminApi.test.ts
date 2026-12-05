import { describe, it, expect, vi, afterEach } from "vitest";
import { invokeExoCmdlet, ExchangeApiError } from "@/lib/exo/adminApi";
import { mapExchangeError } from "@/lib/access/resolvers/exchange";
import type { ActiveTenantSession } from "@/contexts/TenantContext";

/** A connected-tenant session whose Exchange token is a silent cache hit. */
const session = {
  tenant: { id: "tenant-a", displayName: "Tenant A" },
  account: { tenantId: "tenant-a", username: "admin@tenant-a.example" },
  instance: { acquireTokenSilent: async () => ({ accessToken: "exchange-token" }) },
} as unknown as ActiveTenantSession;

/** Stub fetch with one answer of the relay. */
function relayAnswers(body: unknown, status: number) {
  const fetchSpy = vi.fn().mockResolvedValue(new Response(JSON.stringify(body), { status }));
  vi.stubGlobal("fetch", fetchSpy);
  return fetchSpy;
}

describe("invokeExoCmdlet", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("reports a gate refusal in IDemFlow's words, never as an Exchange consent or RBAC gap", async () => {
    const sentence = "Sign-in is not configured on this instance (ENTRA_TENANT_ID / ENTRA_CLIENT_ID are not set).";
    for (const status of [401, 403, 503]) {
      relayAnswers({ error: sentence, gate: true }, status);
      const err = await invokeExoCmdlet(session, "Get-ManagementRoleAssignment").catch((e: unknown) => e);
      expect(err).toBeInstanceOf(Error);
      expect(err).not.toBeInstanceOf(ExchangeApiError);
      expect((err as Error).message).toBe(sentence);
      const mapped = mapExchangeError(err);
      expect(mapped).toContain(sentence);
      expect(mapped).not.toMatch(/consent|RBAC|cancelled/i);
    }
  });

  it("still reads an Exchange refusal without the marker as an Exchange error", async () => {
    relayAnswers({ error: "Exchange Admin API returned HTTP 403." }, 403);
    const err = await invokeExoCmdlet(session, "Get-ManagementRoleAssignment").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ExchangeApiError);
    expect(mapExchangeError(err)).toMatch(/RBAC/);
  });

  it("keeps the Exchange token on Authorization", async () => {
    const fetchSpy = relayAnswers({ value: [] }, 200);
    await invokeExoCmdlet(session, "Get-ManagementRoleAssignment");
    const [url, init] = fetchSpy.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("/api/exo/invoke");
    expect((init.headers as Record<string, string>).Authorization).toBe("Bearer exchange-token");
  });
});

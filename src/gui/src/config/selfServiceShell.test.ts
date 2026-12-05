import { afterEach, describe, expect, it, vi } from "vitest";
import type { AccountInfo } from "@azure/msal-browser";

// The two-shell bootstrap (B43 decisions 34, 35, 40, 84): which path gets which
// MSAL client, where its ids come from, and when a shell counts as signed in.
// Placeholder ids only.
const TENANT = "11111111-1111-1111-1111-111111111111";
const ADMIN_CLIENT = "22222222-2222-2222-2222-222222222222";
const SELF_SERVICE_CLIENT = "33333333-3333-3333-3333-333333333333";
const OTHER_TENANT = "44444444-4444-4444-4444-444444444444";

/** Fresh modules per test: runtimeConfig caches the resolved config. */
async function loadWith(authConfigAnswer: unknown, viteEnv: { clientId: string; tenantId: string }) {
  vi.resetModules();
  vi.stubEnv("VITE_ENTRA_CLIENT_ID", viteEnv.clientId);
  vi.stubEnv("VITE_ENTRA_TENANT_ID", viteEnv.tenantId);
  vi.stubGlobal(
    "fetch",
    vi.fn().mockImplementation(async () =>
      authConfigAnswer instanceof Error ? Promise.reject(authConfigAnswer) : new Response(JSON.stringify(authConfigAnswer)),
    ),
  );
  vi.stubGlobal("window", { location: { origin: "https://idemflow.example" } });
  const runtime = await import("@/config/runtimeConfig");
  const config = await runtime.fetchAuthConfig();
  return {
    config,
    authConfig: await import("@/config/authConfig"),
    adminApi: await import("@/lib/adminApi"),
  };
}

const SERVER_IDS = { clientId: ADMIN_CLIENT, tenantId: TENANT, selfServiceClientId: SELF_SERVICE_CLIENT };
const NO_VITE = { clientId: "", tenantId: "" };

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("isSelfServicePath", () => {
  it("matches /me and /me/… in any case, nothing else", async () => {
    const { isSelfServicePath } = await import("@/config/authConfig");
    for (const path of ["/me", "/me/", "/me/apps", "/ME/Apps", "/Me", "/me/unknown/deeper"]) {
      expect(isSelfServicePath(path), path).toBe(true);
    }
    for (const path of ["/", "", "/meet", "/media", "/me-too", "/groups", "/app-attestation", "/x/me"]) {
      expect(isSelfServicePath(path), path).toBe(false);
    }
  });
});

describe("clearOtherClientInteraction", () => {
  /** A sessionStorage stand-in holding one interaction flag. */
  function storageWith(flag: string | null) {
    const items = new Map<string, string>(flag === null ? [] : [["msal.interaction.status", flag]]);
    return { getItem: (k: string) => items.get(k) ?? null, removeItem: (k: string) => void items.delete(k), items };
  }

  it("removes the flag the other client left behind", async () => {
    const { clearOtherClientInteraction } = await import("@/config/authConfig");
    const storage = storageWith(ADMIN_CLIENT);
    clearOtherClientInteraction(storage, ADMIN_CLIENT);
    expect(storage.items.has("msal.interaction.status")).toBe(false);
  });

  it("leaves this client's own flag, and an absent one, alone", async () => {
    const { clearOtherClientInteraction } = await import("@/config/authConfig");
    const own = storageWith(SELF_SERVICE_CLIENT);
    clearOtherClientInteraction(own, ADMIN_CLIENT);
    expect(own.items.get("msal.interaction.status")).toBe(SELF_SERVICE_CLIENT);
    const none = storageWith(null);
    clearOtherClientInteraction(none, "");
    expect(none.items.size).toBe(0);
  });
});

describe("runtime auth config", () => {
  it("takes all three ids from /api/auth-config", async () => {
    const { config } = await loadWith(SERVER_IDS, NO_VITE);
    expect(config).toEqual(SERVER_IDS);
  });

  it("falls back to VITE_ENTRA_* for the pair only; the self-service id stays the backend's", async () => {
    const { config } = await loadWith(
      { clientId: "", tenantId: "", selfServiceClientId: SELF_SERVICE_CLIENT },
      { clientId: ADMIN_CLIENT, tenantId: TENANT },
    );
    expect(config).toEqual(SERVER_IDS);
  });

  it("prefers the backend's pair over a different build-time pair (recreated, not rebuilt)", async () => {
    const { config } = await loadWith(SERVER_IDS, { clientId: SELF_SERVICE_CLIENT, tenantId: OTHER_TENANT });
    expect(config).toEqual(SERVER_IDS);
  });

  it("has no self-service id when the backend cannot be reached", async () => {
    const { config } = await loadWith(new Error("ECONNREFUSED"), { clientId: ADMIN_CLIENT, tenantId: TENANT });
    expect(config).toEqual({ clientId: ADMIN_CLIENT, tenantId: TENANT, selfServiceClientId: "" });
  });
});

describe("buildMsalConfig", () => {
  it("keeps the admin client and {origin} by default, and gives the self-service client {origin}/me", async () => {
    const { authConfig } = await loadWith(SERVER_IDS, NO_VITE);
    const admin = authConfig.buildMsalConfig();
    expect(admin.auth).toEqual({
      clientId: ADMIN_CLIENT,
      authority: `https://login.microsoftonline.com/${TENANT}`,
      redirectUri: "https://idemflow.example",
    });
    const selfService = authConfig.buildMsalConfig(true);
    expect(selfService.auth).toEqual({
      clientId: SELF_SERVICE_CLIENT,
      authority: `https://login.microsoftonline.com/${TENANT}`,
      redirectUri: "https://idemflow.example/me",
    });
    expect(selfService.cache).toEqual(admin.cache);
  });
});

describe("signedInAccount (AuthGuard's decision)", () => {
  /** An account as getAllAccounts() returns it; idTokenClaims only when this client holds the ID token. */
  function account(tenantId: string, withOwnIdToken: boolean): AccountInfo {
    return {
      homeAccountId: `oid.${tenantId}`,
      environment: "login.microsoftonline.com",
      tenantId,
      username: "owner@contoso.example",
      localAccountId: "oid",
      ...(withOwnIdToken ? { idToken: "header.payload.sig", idTokenClaims: { tid: tenantId } } : {}),
    };
  }

  it("shows the splash for a home account the other client signed in", async () => {
    const { adminApi } = await loadWith(SERVER_IDS, NO_VITE);
    // A connected tenant's account with a token comes first; the home account
    // is cached, but this client holds no ID token for it.
    expect(adminApi.signedInAccount([account(OTHER_TENANT, true), account(TENANT, false)])).toBeUndefined();
    expect(adminApi.signedInAccount([])).toBeUndefined();
  });

  it("renders the shell once this client holds the home account's ID token", async () => {
    const { adminApi } = await loadWith(SERVER_IDS, NO_VITE);
    const home = account(TENANT, true);
    expect(adminApi.signedInAccount([account(OTHER_TENANT, true), home])).toBe(home);
  });

  it("takes the home account this client signed in when the other client's comes first", async () => {
    const { adminApi } = await loadWith(SERVER_IDS, NO_VITE);
    // One tab: the admin shell signed in an admin account, then the owner page an
    // Office account. Both are home accounts; only the second has this client's token.
    const otherClients = { ...account(TENANT, false), homeAccountId: `admin.${TENANT}`, localAccountId: "admin" };
    const own = account(TENANT, true);
    expect(adminApi.homeAccount([otherClients, own])).toBe(own);
    expect(adminApi.signedInAccount([otherClients, own])).toBe(own);
  });

  it("signs in a B2B guest owner: the account's home tenant is foreign, its profile for this tenant counts", async () => {
    const { adminApi } = await loadWith(SERVER_IDS, NO_VITE);
    // MSAL 3.x gives one AccountInfo per tenant profile: homeAccountId names the
    // guest's own tenant, tenantId and localAccountId the profile's (from `tid` / `oid`).
    const guestHomeId = `guest-home-oid.${OTHER_TENANT}`;
    const ownTenantProfile = { ...account(OTHER_TENANT, true), homeAccountId: guestHomeId, localAccountId: "guest-home-oid" };
    const guest = {
      ...account(TENANT, true),
      homeAccountId: guestHomeId,
      localAccountId: "guest-oid",
      username: "owner@fabrikam.example",
      idTokenClaims: { tid: TENANT, oid: "guest-oid", idp: `https://sts.windows.net/${OTHER_TENANT}/` },
    };
    expect(adminApi.signedInAccount([ownTenantProfile, guest])).toBe(guest);
    // Before this client holds the guest's ID token for this tenant: the splash.
    expect(adminApi.signedInAccount([ownTenantProfile, { ...guest, idToken: undefined, idTokenClaims: undefined }])).toBeUndefined();
  });
});

describe("account selection in the components", () => {
  it("never takes accounts[0] or useAccount(): the shared account list holds the other shell's and connected tenants' accounts", async () => {
    const { readdirSync, readFileSync } = await import("node:fs");
    const { join } = await import("node:path");
    const root = join(__dirname, "..");
    const offenders = (readdirSync(root, { recursive: true }) as string[])
      .filter((file) => /\.tsx?$/.test(file) && !/\.test\.tsx?$/.test(file))
      .filter((file) => {
        // Comments may name the trap; code may not use it.
        const code = readFileSync(join(root, file), "utf-8").replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, "");
        return /accounts\[0\]|\buseAccount\(/.test(code);
      });
    expect(offenders, "use useHomeAccount() (src/hooks/useHomeAccount.ts)").toEqual([]);
  });
});

/**
 * Auth configuration loader — the ids MSAL is initialized with.
 *
 * GET /api/auth-config (public, served by server.cjs) answers the backend's
 * ENTRA_CLIENT_ID, ENTRA_TENANT_ID and ENTRA_SELF_SERVICE_CLIENT_ID, each ""
 * when unset. The pair falls back to VITE_ENTRA_CLIENT_ID and
 * VITE_ENTRA_TENANT_ID, baked into the bundle at build time (local .env or
 * container build arguments, see docs/setup/reference.md), when the backend has no
 * pair or cannot be reached. The self-service client id has no fallback: the
 * backend's /api/me gate and its Live attestation precondition read that one
 * value, so the /me shell must use the same one or none.
 */

export interface AuthConfig {
  clientId: string;
  tenantId: string;
  /** The IDemFlow Self-Service registration's client id; "" when the backend has none. */
  selfServiceClientId: string;
}

/** Cached config — set once during app startup, read everywhere after */
let resolvedConfig: AuthConfig | null = null;

/** A string field of the /api/auth-config answer, "" for anything else. */
function stringField(data: unknown, key: keyof AuthConfig): string {
  const value = (data as Record<string, unknown> | null)?.[key];
  return typeof value === "string" ? value : "";
}

/**
 * Fetch auth configuration from the backend, falling back to Vite env vars
 * for the pair. Must be called once before MSAL initialization in main.tsx.
 */
export async function fetchAuthConfig(): Promise<AuthConfig> {
  // Return cached value if already loaded
  if (resolvedConfig) return resolvedConfig;

  let server: unknown = null;
  try {
    const res = await fetch("/api/auth-config");
    if (res.ok) server = await res.json();
  } catch {
    // Backend not available (or not JSON) — the pair falls through to env vars
  }

  const selfServiceClientId = stringField(server, "selfServiceClientId");
  const serverClientId = stringField(server, "clientId");
  const serverTenantId = stringField(server, "tenantId");
  if (serverClientId && serverTenantId) {
    resolvedConfig = { clientId: serverClientId, tenantId: serverTenantId, selfServiceClientId };
    return resolvedConfig;
  }

  // Fall back to the build-time env vars baked into the bundle
  const clientId = import.meta.env.VITE_ENTRA_CLIENT_ID;
  const tenantId = import.meta.env.VITE_ENTRA_TENANT_ID;

  if (!clientId || !tenantId) {
    throw new Error(
      "Missing auth configuration: the backend sends no ENTRA_CLIENT_ID / ENTRA_TENANT_ID, and " +
      "VITE_ENTRA_CLIENT_ID / VITE_ENTRA_TENANT_ID were not set at build time (see docs/setup/reference.md)."
    );
  }

  resolvedConfig = { clientId, tenantId, selfServiceClientId };
  return resolvedConfig;
}

/** Get the resolved auth config. Throws if fetchAuthConfig() was not called first. */
export function getAuthConfig(): AuthConfig {
  if (!resolvedConfig) {
    throw new Error("Auth config not loaded yet. Call fetchAuthConfig() first.");
  }
  return resolvedConfig;
}

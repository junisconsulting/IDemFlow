/**
 * Vitest globalSetup — the trust boundary of the integration suite.
 *
 * Runs ONCE before any test file. Aborts the entire run unless:
 *   1. IDEMFLOW_INT_TENANT_ID + IDEMFLOW_INT_CLIENT_ID are configured,
 *   2. a cached (non-interactive) token exists — otherwise it points to
 *      `npm run test:integration:login`,
 *   3. the signed-in session's tenant id EQUALS the configured DEV tenant,
 *   4. with IDEMFLOW_INT_EXPECTED_UPN set, the session is THAT account.
 *
 * This guarantees the suites — which create and delete real directory
 * objects — can never touch a production tenant. Never weaken this file.
 */
// @ts-expect-error — plain ESM module shared with standalone node scripts; not type-checked.
import { getToken, assertDevTenant } from "./auth.mjs";

export default async function tenantGuard(): Promise<void> {
  // Throws with a clear setup message when env/config is missing (1),
  // or when no cached session exists (2).
  const token: string = await getToken({ allowDeviceCode: false });

  // Throws on tenant mismatch (3).
  const org = await assertDevTenant(token);
  console.log(
    `[tenant-guard] verified DEV tenant "${org.displayName}" (${org.id}) — integration run allowed.`,
  );
}

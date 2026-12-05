/**
 * One-time interactive sign-in for the integration test suite.
 *
 * Runs the device code flow against the DEV tenant and persists the token
 * cache so subsequent `npm run test:integration` runs are silent.
 *
 * Usage: npm run test:integration:login
 */
import { getToken, getAccount, getIntegrationConfig, assertDevTenant } from "./auth.mjs";

const { tenantId } = getIntegrationConfig();

console.log(`Signing in to DEV tenant ${tenantId} (device code flow)…`);
const token = await getToken({ allowDeviceCode: true });

// Confirm who we are and that the tenant matches the configured DEV tenant —
// the same check the test guard enforces, surfaced here for immediate feedback.
const org = await assertDevTenant(token);
const account = await getAccount();

console.log(`Signed in as ${account?.username} on tenant "${org.displayName}" (${org.id}).`);
console.log("Token cache persisted — integration tests will now run silently.");

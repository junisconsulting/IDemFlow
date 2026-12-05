/**
 * Integration: the authentication-method registration report behind the start
 * page's admin-accounts tile (spec ui-refocus, decision 14 and Test seams).
 *
 * The tile reads `GET /reports/authenticationMethods/userRegistrationDetails`
 * once per enabled admin account, `$filter=userPrincipalName eq '…'` inside a
 * `$batch` (`fetchAdminAuthMethods`): the admin-account suffix sits before the
 * "@", where `startswith` cannot reach it, so which accounts are admin accounts
 * is decided in the browser from the users list. Pinned here:
 *
 * - that request shape answers the account's row, matched case-insensitively;
 * - a device-bound passkey shows as `passKeyDeviceBound` in `methodsRegistered`
 *   (skips visibly when no enabled account in DEV has one);
 * - without a reports reader role the read is refused with a code that names
 *   the role. Only one of the role tests can run: which one depends on whether
 *   the signed-in test account holds Reports Reader, Security Reader, Security
 *   Administrator or Global Reader (or a role above them).
 *
 * Read-only: nothing is written.
 */
import { describe, it, expect, beforeAll } from "vitest";
import type { GraphFetch } from "@/lib/graph/executeGraphFetch";
import { createNodeGraphFetch } from "@/lib/graph/nodeGraphFetch";
import { isRoleRestrictionError } from "@/lib/errors";
import { fetchAdminAuthMethods, refusalOf } from "@/hooks/useAdminAuthMethods";
import { DEVICE_BOUND_PASSKEY } from "@/lib/dashboard/tiles";
import { tenantHasEntraPremium, warnPremiumSkip } from "./premium";
// @ts-expect-error — plain ESM module shared with standalone node scripts; not type-checked.
import { getToken } from "./auth.mjs";

let graphFetch: GraphFetch;
let me: string;
let premium: boolean;
/** The refusal of the signed-in account's own read, or null when it was read. */
let refusal: unknown;

beforeAll(async () => {
  graphFetch = createNodeGraphFetch(() => getToken());
  me = ((await (await graphFetch("/me?$select=userPrincipalName")).json()) as { userPrincipalName: string })
    .userPrincipalName;
  premium = await tenantHasEntraPremium(graphFetch);
  if (!premium) warnPremiumSkip("authentication-method registration report");
  refusal = premium ? await fetchAdminAuthMethods(graphFetch, [me]).then(() => null, (e: unknown) => e) : null;
  if (refusal !== null) {
    process.stderr.write(`\n[admin-auth-methods] the session's read was refused: ${String(refusal)}\n`);
  }
}, 60_000);

describe("authentication-method registration report — request shape", () => {
  it("one eq read per UPN in a $batch answers the account's row, whatever the UPN's case", async (ctx) => {
    if (!premium || refusal !== null) ctx.skip();
    const rows = await fetchAdminAuthMethods(graphFetch, [me.toUpperCase()]);
    expect(rows).toHaveLength(1);
    expect(rows[0].userPrincipalName.toLowerCase()).toBe(me.toLowerCase());
    expect(Array.isArray(rows[0].methodsRegistered)).toBe(true);
  });

  it(`a device-bound passkey shows as "${DEVICE_BOUND_PASSKEY}" in methodsRegistered`, async (ctx) => {
    if (!premium || refusal !== null) ctx.skip();
    // Microsoft documents `methodsRegistered/any(x:x eq '…')`; the report holds enabled users only.
    const res = await graphFetch(
      `/reports/authenticationMethods/userRegistrationDetails?$filter=methodsRegistered/any(x:x eq '${DEVICE_BOUND_PASSKEY}')`
    );
    const [holder] = (await res.json()).value as { userPrincipalName: string }[];
    // A tenant where no enabled account has a device-bound passkey cannot show this.
    if (!holder) {
      process.stderr.write(`\n[admin-auth-methods] no account in DEV has a device-bound passkey — skipping\n`);
      ctx.skip();
    }
    const [row] = await fetchAdminAuthMethods(graphFetch, [holder!.userPrincipalName]);
    expect(row.methodsRegistered).toContain(DEVICE_BOUND_PASSKEY);
  });
});

describe("authentication-method registration report — without a reader role", () => {
  it("the refusal names the missing role, not a missing consent", (ctx) => {
    // Not testable while the test account holds a reader role: the read then succeeds above.
    if (!premium || refusal === null) ctx.skip();
    expect(isRoleRestrictionError(refusal)).toBe(true);
    expect(refusalOf(refusal)).toMatch(/Reports Reader/);
  });
});

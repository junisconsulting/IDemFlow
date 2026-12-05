/**
 * Integration: the single-object reads the cleanup jobs' deletion stage
 * relies on (ADR 0020, spec cleanup-jobs decisions 3b and 8), against the
 * real DEV tenant. READ-ONLY: no object is created, changed or deleted.
 *
 * Each read goes through the engine's own `graphGet` with the engine's own
 * path helpers, so a change to either request shape is what this pins:
 *   - a guest is read with `signInActivity`, whose
 *     `lastSuccessfulSignInDateTime` decides "signed in since the record";
 *     Graph must project that field through the plain `$select`,
 *   - an app registration is read with `isDisabled` on v1.0 (documented on
 *     beta only) and must project it,
 *   - the guest job's own list read (its template's query, advanced
 *     pipeline) projects the same field, since a due guest in the run's
 *     query is not read again (decision 8d),
 *   - a missing app answers 404, which the stage reads as "deleted by
 *     someone else" and drops the record on.
 */
import { describe, it, expect, beforeAll } from "vitest";
// @ts-expect-error — untyped .cjs backend module (not part of tsc -b).
import { graphGet, freshGuestPath, freshAppPath } from "../../automation-engine.cjs";
// @ts-expect-error — untyped .cjs backend module (not part of tsc -b).
import { getTemplate } from "../../automation-templates.cjs";
// @ts-expect-error — plain ESM module shared with standalone node scripts; not type-checked.
import { getToken } from "./auth.mjs";
import { createNodeGraphFetch } from "@/lib/graph/nodeGraphFetch";
import { tenantHasEntraPremium, warnPremiumSkip } from "./premium";

let token: string;
// `signInActivity` needs Entra ID P1/P2 on the tenant; without it the
// sign-in assertion skips visibly instead of failing.
let hasPremium: boolean;

beforeAll(async () => {
  token = await getToken();
  hasPremium = await tenantHasEntraPremium(createNodeGraphFetch(() => getToken()));
  if (!hasPremium) warnPremiumSkip("cleanup fresh read (signInActivity.lastSuccessfulSignInDateTime)");
});

describe("the deletion stage's fresh reads", () => {
  it("reads a user's lastSuccessfulSignInDateTime through the guest read", async (ctx) => {
    if (!hasPremium) return ctx.skip();
    // The signed-in test account: it has signed in successfully (this session
    // is one), so the field must carry a date. A member, not a guest, but
    // signInActivity has one shape for both.
    const me = await graphGet("/me?$select=id", token);
    const user = await graphGet(freshGuestPath(me.id), token);

    expect(user.id).toBe(me.id);
    expect(typeof user.accountEnabled).toBe("boolean");
    expect(user.signInActivity).toHaveProperty("lastSuccessfulSignInDateTime");
    expect(typeof user.signInActivity.lastSuccessfulSignInDateTime).toBe("string");
    expect(Number.isNaN(Date.parse(user.signInActivity.lastSuccessfulSignInDateTime))).toBe(false);
  });

  it("projects lastSuccessfulSignInDateTime through the guest job's list read too", async (ctx) => {
    if (!hasPremium) return ctx.skip();
    // The deletion stage takes a guest in the run's query from it (decision 8d):
    // the template's own $select under the advanced pipeline, narrowed to the test account.
    const query = getTemplate("inactive-guest-cleanup").steps[0];
    const me = await graphGet("/me?$select=id", token);
    const params = new URLSearchParams({ ...query.queryParams, $filter: `id eq '${me.id}'` });
    const list = await graphGet(`${query.endpoint}?${params}`, token, query.headers);

    expect(list.value).toHaveLength(1);
    expect(typeof list.value[0].signInActivity.lastSuccessfulSignInDateTime).toBe("string");
    // B60: the job counts from the later of sign-in and acceptance, so the read must project it (null for a member).
    expect(list.value[0]).toHaveProperty("externalUserStateChangeDateTime");
  });

  it("reads an app registration's isDisabled on v1.0 through the app read", async () => {
    const list = await graphGet("/applications?$top=1&$select=id", token);
    expect(list.value.length).toBeGreaterThan(0);
    const app = await graphGet(freshAppPath(list.value[0].id), token);

    expect(app.id).toBe(list.value[0].id);
    expect(app).toHaveProperty("isDisabled");
    expect([true, false, null]).toContain(app.isDisabled);
  });

  it("answers 404 for an app registration that does not exist", async () => {
    await expect(graphGet(freshAppPath("00000000-0000-4000-8000-00000000dead"), token)).rejects.toMatchObject({ status: 404 });
  });
});

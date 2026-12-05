/**
 * Integration: core Graph plumbing against the real DEV tenant.
 *
 * Exercises the exact helpers the app uses — `fetchAllPages` and
 * `GraphApiError`/`mapGraphError` — against live Graph, so pagination
 * traversal, advanced-query headers, and error mapping are proven against
 * reality instead of fixtures.
 */
import { describe, it, expect, beforeAll } from "vitest";
import { fetchAllPages } from "@/lib/graphHelpers";
import { GraphApiError, mapGraphError } from "@/lib/errors";
import { groupSearchEndpoint } from "@/hooks/useGroupSearch";
import type { GraphFetch } from "@/lib/graph/executeGraphFetch";
import { createNodeGraphFetch } from "@/lib/graph/nodeGraphFetch";
import { ensureSeedUsers } from "./seed";
// @ts-expect-error — plain ESM module shared with standalone node scripts; not type-checked.
import { getToken } from "./auth.mjs";

let graphFetch: GraphFetch;

beforeAll(async () => {
  graphFetch = createNodeGraphFetch(() => getToken());
  // Guarantees the tenant has at least 2 users so $top=1 forces paging.
  await ensureSeedUsers(graphFetch);
});

describe("fetchAllPages against live Graph", () => {
  it("traverses @odata.nextLink across pages ($top=1 forces paging)", async () => {
    // $top=1 turns every user into its own page — any tenant with the two
    // seed users must produce at least two pages, proving nextLink handling.
    const users = await fetchAllPages<{ id: string }>(
      graphFetch,
      "/users?$select=id&$top=1",
      [],
    );
    expect(users.length).toBeGreaterThanOrEqual(2);

    // No duplicates: each page contributed distinct objects.
    const ids = new Set(users.map((u) => u.id));
    expect(ids.size).toBe(users.length);
  });

  it("matches the single-request result set (paging loses nothing)", async () => {
    const paged = await fetchAllPages<{ id: string }>(
      graphFetch,
      "/users?$select=id&$top=1",
      [],
    );
    const single = await fetchAllPages<{ id: string }>(
      graphFetch,
      "/users?$select=id&$top=999",
      [],
    );
    expect(new Set(paged.map((u) => u.id))).toEqual(
      new Set(single.map((u) => u.id)),
    );
  });
});

describe("advanced queries (ConsistencyLevel: eventual)", () => {
  it("supports $count + $filter startswith on displayName", async () => {
    // startswith is the only reliably supported displayName filter — this is
    // the exact query shape the sweeper and several hooks depend on.
    const res = await graphFetch(
      "/users?$count=true&$filter=startswith(displayName,'zz-inttest-')&$select=id,displayName",
      { headers: { ConsistencyLevel: "eventual" } },
    );
    const body = await res.json();
    expect(typeof body["@odata.count"]).toBe("number");
    expect(body["@odata.count"]).toBeGreaterThanOrEqual(2); // the seed users
  });
});

describe("group disableNesting projection", () => {
  // `disableNesting` is a real v1.0 group property but is absent from the
  // documented `group` resource table (group is an OData open type), so its
  // list-endpoint behaviour cannot be read off the docs. The Groups page
  // renders it as a column, which is only cheap if $select projects it on the
  // LIST endpoint — otherwise the hook needs the same id-only filter fallback
  // that `hasMembersWithLicenseErrors` already uses. These tests pin whichever
  // shape actually works, so a Microsoft-side change goes red here first.
  it("is projected by $select under the advanced-query pipeline", async () => {
    // Deliberately the SHAPE `fetchGroups` actually sends: ConsistencyLevel
    // eventual + $count + $orderby + $filter. A plain query proves nothing
    // here — this repo's other undocumented open-type property,
    // `hasMembersWithLicenseErrors`, is accepted plain and rejected with
    // Request_UnsupportedQuery under exactly this pipeline. The $select has
    // no try/catch fallback, so a rejection takes the whole Groups page down.
    const res = await graphFetch(
      "/groups?$select=id,displayName,securityEnabled,disableNesting" +
        "&$top=5&$count=true&$orderby=displayName" +
        "&$filter=onPremisesSyncEnabled ne true",
      { headers: { ConsistencyLevel: "eventual" } },
    );
    const body = await res.json();
    const rows = (body.value ?? []) as Record<string, unknown>[];
    expect(rows.length).toBeGreaterThan(0);

    // A silently-absent property is the failure mode that matters: Graph
    // answers 200 and simply omits it, which would render every group as
    // "nesting allowed" instead of failing loudly.
    const projected = rows.filter((g) => "disableNesting" in g);
    // Not silent: the projection verdict must be visible in the run output.
    console.log(
      `[disableNesting] $select on /groups: ${projected.length}/${rows.length} rows carry it; ` +
        `sample=${JSON.stringify(rows[0])}`,
    );
    expect(projected.length).toBe(rows.length);

    // The value is TRI-state: Graph reports the unset state as null, not
    // false — including for security groups, where the property does apply.
    // The Nesting column folds null into "allowed" on the strength of that,
    // so a new value here (or false replacing null) must be seen.
    for (const g of rows) {
      expect([true, false, null]).toContain(g.disableNesting);
    }
  });

  it("supports $filter as a plain (non-advanced) query", async () => {
    // The fallback path if $select ever stops projecting. Deliberately NO
    // ConsistencyLevel/$count — that pipeline is exactly what rejects
    // `hasMembersWithLicenseErrors`.
    const res = await graphFetch(
      "/groups?$filter=disableNesting eq true&$select=id&$top=999",
    );
    const body = await res.json();
    expect(Array.isArray(body.value)).toBe(true);
    console.log(
      `[disableNesting] plain $filter eq true: ${body.value.length} group(s)`,
    );
  });
});

describe("admin-account group search", () => {
  // The picker must offer only groups a member can be ADDED to. Two ways this
  // breaks silently: Graph rejects the `not …/any()` + `ne` combination under
  // $search (the search swallows errors, so the picker just stays empty), or
  // `ne true` also drops cloud groups, whose onPremisesSyncEnabled is null.
  // Compared against an unfiltered baseline search, so both show up here.
  it("returns exactly the non-dynamic, cloud-mastered groups of the unfiltered search", async (ctx) => {
    // "grp" matches the DEV tenant's naming-convention groups.
    const query = "grp";
    const baseline = await graphFetch(
      `/groups?$search="displayName:${query}"&$count=true` +
        `&$filter=securityEnabled eq true and mailEnabled eq false` +
        `&$select=id,groupTypes,onPremisesSyncEnabled&$top=999`,
      { headers: { ConsistencyLevel: "eventual" } },
    );
    const baselineRows = ((await baseline.json()).value ?? []) as {
      id: string;
      groupTypes: string[];
      onPremisesSyncEnabled: boolean | null;
    }[];
    if (baselineRows.length === 0) ctx.skip();
    const expected = baselineRows
      .filter((g) => !g.groupTypes.includes("DynamicMembership") && g.onPremisesSyncEnabled !== true)
      .map((g) => g.id)
      .sort();
    // Not silent: whether excluded kinds existed at all decides what this proved.
    console.log(
      `[group-search] baseline ${baselineRows.length}, expected after filter ${expected.length}`,
    );

    const res = await graphFetch(groupSearchEndpoint(query).replace("$top=10", "$top=999"), {
      headers: { ConsistencyLevel: "eventual" },
    });
    const actual = (((await res.json()).value ?? []) as { id: string }[])
      .map((g) => g.id)
      .sort();

    expect(expected.length).toBeGreaterThan(0);
    expect(actual).toEqual(expected);
  });
});

describe("error mapping on real Graph errors", () => {
  it("throws GraphApiError with status 404 for a nonexistent user", async () => {
    const missingId = "00000000-0000-4000-8000-000000000001";
    const err = await graphFetch(`/users/${missingId}`).then(
      () => null,
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(GraphApiError);
    const graphErr = err as GraphApiError;
    expect(graphErr.status).toBe(404);

    // The mapped message must be plain language, never raw Graph JSON.
    const message = mapGraphError(graphErr.status, graphErr.body);
    expect(message).not.toMatch(/odata|"code"|\{/);
    expect(message.length).toBeGreaterThan(10);
  });
});

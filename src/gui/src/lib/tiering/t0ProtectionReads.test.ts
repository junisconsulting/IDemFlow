/**
 * How the T0 Protection reads turn Graph's answers into facts (decision 33): a 404 means
 * "none" only where it really does, a missing licence marks the whole read unlicensed, and
 * every other status stays unknown, never "none". Graph is a fake: plain GETs answer the list
 * reads, `/$batch` answers each sub-request by its URL (the pattern of graphBatch.test.ts).
 */
import { beforeAll, describe, expect, it } from "vitest";
import { InteractionRequiredAuthError } from "@azure/msal-browser";
import { GraphApiError } from "@/lib/errors";
import type { ResourceGraphRunner } from "@/lib/graph/armScope";
import type { GraphFetchFn } from "@/lib/graphHelpers";
import { MICROSOFT_GRAPH_APP_ID } from "@/lib/tiering/roleTiering";
import type { DirectoryFacts } from "@/lib/tiering/t0Protection";
import { readAzureGrants, readDirectoryFacts } from "@/lib/tiering/t0ProtectionReads";

/** RoleManagement.ReadWrite.Directory: a T0 Microsoft Graph application permission in the tier data. */
const GRAPH_T0 = "9e3f62cf-ca93-4989-b6ce-bf83c28f9fe8";
/** Mail.Read: a T1 Microsoft Graph application permission in the tier data. */
const GRAPH_T1 = "810c84a8-4a9e-49e6-bf7d-12d183f40d01";
/** The Microsoft Services tenant, which owns Microsoft's first-party apps. */
const MICROSOFT_TENANT = "f8cdef31-a31e-4b4a-93e4-5f571e91255a";
/** Directory Readers: a built-in role that is not T0. */
const NOT_T0_ROLE = "88d8e3e3-8f55-4a1e-953a-9b9898b8876b";
const BETA = "https://graph.example/beta";
const user = (id: string) => ({ "@odata.type": "#microsoft.graph.user", id });
const group = (id: string) => ({ "@odata.type": "#microsoft.graph.group", id });
const servicePrincipal = (id: string) => ({ "@odata.type": "#microsoft.graph.servicePrincipal", id });

/** Plain GETs by URL prefix: the tenant-wide list reads, the beta members and owners reads, and one nextLink. An error is thrown. */
const PAGES: [string, unknown][] = [
  [`/servicePrincipals?$filter=appId eq '${MICROSOFT_GRAPH_APP_ID}'`, { value: [{ id: "graph" }] }],
  [
    "/servicePrincipals/graph/appRoleAssignedTo",
    {
      value: [
        ...["sp-404", "sp-0", "sp-429", "sp-gone", "sp-t0"].map((principalId) => ({ principalId, appRoleId: GRAPH_T0, principalType: "ServicePrincipal" })),
        { principalId: "sp-t1", appRoleId: GRAPH_T1, principalType: "ServicePrincipal" },
      ],
    },
  ],
  ["/identity/conditionalAccess/policies", { value: [{ id: "p", displayName: "P", conditions: { users: { includeGroups: ["g-ok", "g-404", "g-500"] } } }] }],
  [
    "/roleManagement/directory/roleAssignments?",
    {
      value: [
        ...[user("u1"), group("rg1"), group("rg2"), group("rg3"), servicePrincipal("sp-direct")].map((principal) => ({
          principalId: principal.id,
          roleDefinitionId: NOT_T0_ROLE,
          principal,
        })),
        { principalId: "sp-custom", roleDefinitionId: "custom-role", principal: servicePrincipal("sp-custom") },
      ],
    },
  ],
  ["/roleManagement/directory/", { value: [] }],
  ["/groups?", { value: [] }],
  // Decisions 91, 96: members and owners on beta, service principals included.
  [`${BETA}/groups/rg1/members?`, { value: [user("u2"), servicePrincipal("sp-member")] }],
  [`${BETA}/groups/rg2/members?`, new GraphApiError(500, null)],
  [`${BETA}/groups/rg3/members?`, new GraphApiError(404, null)],
  [`${BETA}/groups/rg1/owners?`, new GraphApiError(404, null)],
  [`${BETA}/groups/rg2/owners?`, { value: [servicePrincipal("sp-owner")] }],
  [BETA, { value: [] }],
  ["/next/u1-memberOf", { value: [{ id: "pg2", isAssignableToRole: true }] }],
];

/** A `$batch` sub-request's answer by its URL; undefined: Graph left it out of the batch. */
function subAnswer(url: string): { status: number; body?: unknown; headers?: Record<string, string> } | undefined {
  if (url.startsWith("/servicePrincipals/sp-t0/owners?")) return { status: 200, body: { value: [user("o1"), servicePrincipal("sp-x")] } };
  if (url.startsWith("/servicePrincipals/sp-429/owners?")) return { status: 500 };
  if (url.startsWith("/applications/app-t0/owners?")) return { status: 200, body: { value: [user("o2")] } };
  if (/^\/(servicePrincipals|applications)\/[\w-]+\/owners\?/.test(url)) return { status: 200, body: { value: [] } };
  if (/^\/users\/o[12]\/(memberOf|ownedObjects)\//.test(url)) return { status: 200, body: { value: [] } };
  const sp = url.match(/^\/servicePrincipals\/(sp-[\w-]+)\?/)?.[1];
  if (sp)
    return sp === "sp-gone"
      ? { status: 500 }
      : { status: 200, body: { appId: `app-${sp}`, displayName: sp, ...(sp === "sp-member" ? { appOwnerOrganizationId: MICROSOFT_TENANT } : {}) } };
  if (url.startsWith("/applications(appId='app-sp-t0')")) return { status: 200, body: { id: "app-t0", displayName: "T0" } };
  if (url.startsWith("/applications(appId='app-sp-404')")) return { status: 404 };
  if (url.startsWith("/applications(appId='app-sp-0')")) return undefined;
  if (url.startsWith("/applications(appId='app-sp-429')")) return { status: 429, headers: { "Retry-After": "120" } };
  if (url.startsWith("/applications(appId='app-sp-direct')")) return { status: 200, body: { id: "app-direct", displayName: "Direct" } };
  if (["member", "custom", "t1"].some((sp) => url.startsWith(`/applications(appId='app-sp-${sp}')`))) return { status: 404 };
  if (url.startsWith("/applications(appId='app-sp-owner')")) return { status: 200, body: { id: "app-owner", displayName: "Owner" } };
  const answers: Record<string, { status: number; body?: unknown }> = {
    "/groups/g-ok?": { status: 200, body: { id: "g-ok", displayName: "G", isAssignableToRole: true } },
    "/groups/g-404?": { status: 404 },
    "/groups/g-500?": { status: 500 },
    "/identityGovernance/": { status: 400, body: { error: { code: "AadPremiumLicenseRequired", message: "P2 required" } } },
    "/users/u1/memberOf/": { status: 200, body: { value: [{ id: "pg", isAssignableToRole: true }], "@odata.nextLink": "/next/u1-memberOf" } },
    "/users/u2/memberOf/": { status: 503 },
    "/users/u1/ownedObjects/": { status: 200, body: { value: [] } },
    "/users/u2/ownedObjects/": { status: 404 },
    "/users/u1?": { status: 200, body: { id: "u1", onPremisesSyncEnabled: true } },
    "/users/u2?": { status: 500 },
  };
  const key = Object.keys(answers).find((prefix) => url.startsWith(prefix));
  if (!key) throw new Error(`Unexpected sub-request ${url}`);
  return answers[key];
}

const graphFetch: GraphFetchFn = async (endpoint, options) => {
  if (endpoint === "/$batch") {
    const { requests } = JSON.parse(options!.body!) as { requests: { id: string; url: string }[] };
    const responses = requests.flatMap((r) => {
      const answer = subAnswer(r.url);
      return answer ? [{ id: r.id, ...answer }] : [];
    });
    return new Response(JSON.stringify({ responses }), { status: 200 });
  }
  const page = PAGES.find(([prefix]) => endpoint.startsWith(prefix));
  if (!page) throw new Error(`Unexpected read ${endpoint}`);
  if (page[1] instanceof Error) throw page[1];
  return new Response(JSON.stringify(page[1]), { status: 200 });
};

let facts: DirectoryFacts;
beforeAll(async () => {
  facts = await readDirectoryFacts(graphFetch, BETA);
});

/** A read's value; fails the test when the read itself failed. */
function value<T>(read: { ok: true; value: T } | { ok: false; reason: string }): T {
  if (!read.ok) throw new Error(read.reason);
  return read.value;
}

describe("readDirectoryFacts: Graph's answers as facts", () => {
  it("reads an app registration answering 404 as none here; no answer, 429 or an unread service principal as unreadable", () => {
    const apps = value(facts.servicePrincipalApps);
    expect(apps.get("sp-404")).toBeNull();
    for (const id of ["sp-0", "sp-429", "sp-gone"]) expect(apps.get(id), id).toEqual({ unreadable: expect.any(String) });
  });

  it("leaves a deleted group (404) out and keeps any other failure as unreadable", () => {
    const groups = value(facts.caGroups);
    expect([...groups.keys()].sort()).toEqual(["g-500", "g-ok"]);
    expect(groups.get("g-500")).toEqual({ id: "g-500", unreadable: expect.any(String) });
  });

  it("reads a 404 collection as empty and keeps any other failure as its reason", () => {
    expect(value(facts.members).get("rg2")).toEqual(expect.any(String));
    expect(value(facts.members).get("rg3")).toEqual([]);
    expect(value(facts.owners).get("rg1")).toEqual([]);
  });

  it("reads the members and owners of role-holding groups on beta, service principals included (decisions 91, 96)", () => {
    expect(value(facts.members).get("rg1")).toEqual([user("u2"), servicePrincipal("sp-member")]);
    expect(value(facts.owners).get("rg2")).toEqual([servicePrincipal("sp-owner")]);
  });

  it("reads the app registration of every service principal holding a role, directly, as a member or as an owner (decisions 91, 96)", () => {
    const apps = value(facts.servicePrincipalApps);
    expect(apps.get("sp-direct")).toEqual({ id: "app-direct", displayName: "Direct" });
    expect(apps.get("sp-member")).toBeNull();
    expect(apps.get("sp-owner")).toEqual({ id: "app-owner", displayName: "Owner" });
  });

  it("reads the owners of every service principal that can be listed as T0, and of its app registration (ADR 0012)", () => {
    const owners = value(facts.appOwners);
    expect(owners.get("sp-t0")).toEqual([user("o1"), servicePrincipal("sp-x")]);
    expect(owners.get("app-t0")).toEqual([user("o2")]);
    expect(owners.get("sp-404")).toEqual([]);
    // A failed read stays its reason: unknown, never "no owners".
    expect(typeof owners.get("sp-429")).toBe("string");
    // A service principal holding a role that is not T0 cannot be listed: its owners are not read.
    expect(owners.has("sp-direct")).toBe(false);
    expect(owners.has("app-direct")).toBe(false);
    // The owners are judged by the account rule, so their groups are read like an admin account's …
    expect(value(facts.memberOf).get("o1")).toEqual([]);
    expect(value(facts.ownedObjects).get("o2")).toEqual([]);
  });

  it("selects T0 and T1 Graph permission holders in one pass, reads a T1 one's app registration but not its owners (spec hard-deletion-protection-job, decision 35)", () => {
    expect(value(facts.graphPermissions)).toContainEqual({ id: "sp-t1", displayName: "sp-t1", tier: "t1", permissions: ["Mail.Read"] });
    expect(value(facts.graphPermissions).find((h) => h.id === "sp-t0")?.tier).toBe("t0");
    expect(value(facts.servicePrincipalApps).get("sp-t1")).toBeNull();
    expect(value(facts.appOwners).has("sp-t1")).toBe(false);
  });

  it("marks the service principals owned by Microsoft, from the same read (decision 36)", () => {
    expect([...facts.microsoftServicePrincipals].filter(([, microsoft]) => microsoft).map(([id]) => id)).toEqual(["sp-member"]);
  });

  it("reads the owners of a service principal holding a custom role whatever its verdict, which is read apart (ADR 0025)", () => {
    expect(value(facts.appOwners).get("sp-custom")).toEqual([]);
  });

  it("marks the whole read unlicensed when Graph answers that a licence is missing", () => {
    expect(facts.groupEligibility).toMatchObject({ ok: false, unlicensed: true });
  });

  it("reads the groups of every user it may list, following a nextLink, and keeps a failed user's reason (decision 87)", () => {
    // u1 holds a role directly, u2 through rg1's members; o1 and o2 own a listed application.
    expect(value(facts.memberOf)).toEqual(
      new Map<string, unknown>([
        ["u1", [{ id: "pg", isAssignableToRole: true }, { id: "pg2", isAssignableToRole: true }]],
        ["u2", expect.any(String)],
        ["o1", []],
        ["o2", []],
      ]),
    );
    expect(value(facts.ownedObjects)).toEqual(new Map([["u1", []], ["u2", []], ["o1", []], ["o2", []]]));
    // A failed sync read leaves the user out: judged like a cloud-only one (decision 74).
    // … but not their sync state, which matters only for the accounts the table lists.
    expect(value(facts.roleUserSync)).toEqual(new Map([["u1", true]]));
  });

  it("names the directory roles that may read Conditional Access when Graph refuses the policies (403)", async () => {
    const refused: GraphFetchFn = (endpoint, options) =>
      endpoint.startsWith("/identity/conditionalAccess/policies")
        ? Promise.reject(new GraphApiError(403, null))
        : graphFetch(endpoint, options);
    const { caPolicies } = await readDirectoryFacts(refused, BETA);
    expect(caPolicies).toMatchObject({ ok: false, reason: expect.stringContaining("Security Reader, Global Reader") });
    // A licence refusal is no missing role: no role would help there.
    const unlicensed: GraphFetchFn = (endpoint, options) =>
      endpoint.startsWith("/identity/conditionalAccess/policies")
        ? Promise.reject(new GraphApiError(403, { error: { code: "AadPremiumLicenseRequired", message: "" } }))
        : graphFetch(endpoint, options);
    const licence = (await readDirectoryFacts(unlicensed, BETA)).caPolicies;
    expect(licence).toMatchObject({ ok: false, unlicensed: true });
    expect(licence.ok === false && licence.reason).not.toContain("Security Reader");
  });
});

describe("readDirectoryFacts in a P2 tenant: PIM for Groups eligibility (decision 86)", () => {
  /** As `graphFetch`, but PIM for Groups answers: every group none, except pg2, which fails. */
  const licensedFetch: GraphFetchFn = async (endpoint, options) => {
    if (endpoint !== "/$batch") return graphFetch(endpoint, options);
    const { requests } = JSON.parse(options!.body!) as { requests: { id: string; url: string }[] };
    const eligibility = requests.filter((r) => r.url.startsWith("/identityGovernance/"));
    if (eligibility.length === 0) return graphFetch(endpoint, options);
    const responses = eligibility.map((r) =>
      r.url.includes("'pg2'") ? { id: r.id, status: 503 } : { id: r.id, status: 200, body: { value: [] } },
    );
    return new Response(JSON.stringify({ responses }), { status: 200 });
  };

  it("also reads the role-assignable groups the listed users are in, and marks a failed one unknown", async () => {
    const p2 = await readDirectoryFacts(licensedFetch, BETA);
    const eligibility = value(p2.groupEligibility);
    // rg1–rg3 hold roles; pg and pg2 hold none but are role-assignable groups of u1.
    expect([...eligibility.keys()].sort()).toEqual(["pg", "pg2", "rg1", "rg2", "rg3"]);
    expect(eligibility.get("pg")).toEqual([]);
    expect(eligibility.get("pg2")).toEqual(expect.any(String));
  });
});

describe("readAzureGrants: the table's groups, and beside them the takeover preconditions (ADR 0014)", () => {
  /** Owner, Azure Level 0. */
  const OWNER = "8e3af657-a8ff-443c-a75c-2fe8c4bcb635";
  const PLATFORM = "/providers/Microsoft.Management/managementGroups/platform";
  const atManagementGroups = [
    { principalId: "at-mg", roleDefGuid: OWNER, scope: PLATFORM },
    { principalId: "deleted", roleDefGuid: OWNER, scope: PLATFORM },
  ];
  // What the reach query answers: management groups and subscriptions as they are, everything below collapsed.
  const reach = [
    ...atManagementGroups,
    { principalId: "two-subs", roleDefGuid: OWNER, scope: "/subscriptions/s1" },
    { principalId: "two-subs", roleDefGuid: OWNER, scope: "/subscriptions/s2" },
    { principalId: "one-sub", roleDefGuid: OWNER, scope: "/subscriptions/s1" },
    { principalId: "below", roleDefGuid: OWNER, scope: "/subscriptions/s1/below" },
  ];

  /** Azure Resource Graph by the query it is asked, at the tenant root "t". A number answers that status. */
  function fakeAzure(answers: { table?: unknown[] | number; reach?: unknown[] | number }): { run: ResourceGraphRunner; queries: string[] } {
    const queries: string[] = [];
    const run: ResourceGraphRunner = async (query, managementGroupId) => {
      expect(managementGroupId).toBe("t");
      queries.push(query);
      const names = query.includes("resourcecontainers");
      const answer = names
        ? query.includes("managementgroups")
          ? [{ mgId: "platform", displayName: "Platform" }]
          : [{ subscriptionId: "s1", name: "Prod" }]
        : query.includes("distinct")
          ? (answers.reach ?? [])
          : (answers.table ?? []);
      if (typeof answer === "number") throw new GraphApiError(answer, { error: { code: "AuthorizationFailed", message: "no" } });
      return answer;
    };
    return { run, queries };
  }

  /** Microsoft Graph: the table's groups by id through `$batch`, the preconditions' groups through getByIds. */
  function graph(getByIds: "ok" | Error = "ok"): { fetch: GraphFetchFn; bodies: string[] } {
    const bodies: string[] = [];
    const fetch: GraphFetchFn = async (endpoint, options) => {
      if (endpoint === "/$batch") {
        const { requests } = JSON.parse(options!.body!) as { requests: { id: string; url: string }[] };
        return new Response(
          JSON.stringify({
            responses: requests.map((r) =>
              r.id === "deleted" ? { id: r.id, status: 404 } : { id: r.id, status: 200, body: { id: r.id, displayName: r.id, isAssignableToRole: null } },
            ),
          }),
          { status: 200 },
        );
      }
      if (endpoint !== "/directoryObjects/getByIds") throw new Error(`Unexpected read ${endpoint}`);
      if (getByIds instanceof Error) throw getByIds;
      bodies.push(options!.body!);
      const { ids } = JSON.parse(options!.body!) as { ids: string[] };
      // A deleted group's role assignment outlives it: getByIds answers only what exists.
      return new Response(JSON.stringify({ value: ids.filter((id) => id !== "deleted").map((id) => ({ id, displayName: id, isAssignableToRole: null })) }), { status: 200 });
    };
    return { fetch, bodies };
  }

  it("keeps the table's query as it was, and asks for the reach of every group in a query of its own", async () => {
    const { run, queries } = fakeAzure({ table: atManagementGroups, reach });
    const { fetch, bodies } = graph();
    const facts = value(await readAzureGrants(run, "t", fetch));

    const table = queries.find((q) => q.includes("roleassignments") && !q.includes("distinct"))!;
    expect(table).toContain("scope startswith '/providers/Microsoft.Management/managementGroups/'");
    expect(table).not.toContain("roleDefGuid in (");
    const reachQuery = queries.find((q) => q.includes("distinct"))!;
    expect(reachQuery).toContain(`'${OWNER}'`);
    expect(reachQuery).toContain("'/below'");

    // The table's rows: groups at a management group; a deleted group is left out.
    expect(facts.grants).toEqual([
      { group: { id: "at-mg", displayName: "at-mg", isAssignableToRole: null }, roleDefinitionId: OWNER, managementGroupId: "platform", managementGroupName: "Platform" },
    ]);

    // The preconditions: one bulk read of the groups, typed, so a deleted group drops out …
    expect(bodies.map((b) => JSON.parse(b))).toEqual([{ ids: ["at-mg", "deleted", "two-subs", "one-sub", "below"], types: ["group"] }]);
    const preconditions = value(facts.preconditions);
    // … who reaches more than one subscription, with named scopes …
    expect(preconditions.reaching.map((r) => r.group.id)).toEqual(["at-mg", "two-subs"]);
    expect(preconditions.reaching[1].grants).toEqual([
      { roleDefinitionId: OWNER, level: "subscription", scopeId: "s1", scopeName: "Prod" },
      { roleDefinitionId: OWNER, level: "subscription", scopeId: "s2", scopeName: undefined },
    ]);
    // … and the rest, at one subscription or below.
    expect(preconditions.others.map((g) => g.id)).toEqual(["one-sub", "below"]);
  });

  it("keeps the table when the reach query or the groups read is refused: only the preconditions are unknown", async () => {
    const refusedQuery = value(await readAzureGrants(fakeAzure({ table: atManagementGroups, reach: 400 }).run, "t", graph().fetch));
    expect(refusedQuery.grants).toHaveLength(1);
    expect(refusedQuery.preconditions.ok).toBe(false);

    const refusedGroups = value(await readAzureGrants(fakeAzure({ table: atManagementGroups, reach }).run, "t", graph(new GraphApiError(403, null)).fetch));
    expect(refusedGroups.grants).toHaveLength(1);
    expect(refusedGroups.preconditions.ok).toBe(false);
  });

  it("answers no groups for a tenant without such assignments, without reading any group", async () => {
    const { fetch, bodies } = graph();
    expect(value(await readAzureGrants(fakeAzure({}).run, "t", fetch))).toEqual({ grants: [], preconditions: { ok: true, value: { reaching: [], others: [] } } });
    expect(bodies).toEqual([]);
  });

  it("silent only (the start page, decision 10b): MSAL's need for a sign-in is its own outcome, recognised by name", async () => {
    const signedOut: ResourceGraphRunner = async () => {
      throw new InteractionRequiredAuthError("interaction_required");
    };
    const outcome = await readAzureGrants(signedOut, "t", graph().fetch);
    expect(outcome).toMatchObject({ ok: false, signInRequired: true });
  });

  it("answers a refused table query as unknown, never as no groups", async () => {
    expect(await readAzureGrants(fakeAzure({ table: 403, reach }).run, "t", graph().fetch)).toEqual({
      ok: false,
      reason: "No read access at the tenant root management group: the account reading it (yours on this page, the backend identity in the scheduled job) needs at least Reader there.",
    });
  });
});

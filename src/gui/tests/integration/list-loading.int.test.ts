/**
 * Integration: the Graph shapes behind fast list loading, against the real
 * DEV tenant. Read-only throughout — no fixtures are created.
 *
 * The list pages stop reading one relationship per object. Where the list
 * read is a BASIC query, the relationship rides along via `$expand`; where
 * the list read must stay an advanced query (which rejects `$expand`), the
 * per-object reads go through JSON `$batch`. Several facts that design rests
 * on are documented ambiguously — the known-issues page says nested
 * `$select` inside `$expand` is unsupported while resource pages show it,
 * and nothing documents the page size under `$expand` — so each one the code
 * depends on is pinned here, and the two open design questions are logged
 * visibly rather than guessed.
 */
import { describe, it, expect, beforeAll } from "vitest";
import { fetchAllPages } from "@/lib/graphHelpers";
import type { GraphFetch } from "@/lib/graph/executeGraphFetch";
import { createNodeGraphFetch } from "@/lib/graph/nodeGraphFetch";
import { appTypeOf, thirdPartyFilter } from "@/lib/apps/appType";
import { MICROSOFT_TENANT_IDS } from "@/lib/apps/microsoftTenant";
// @ts-expect-error — plain ESM module shared with standalone node scripts; not type-checked.
import { getToken } from "./auth.mjs";

const BETA = "https://graph.microsoft.com/beta";

/** Microsoft's documented ceiling for an expanded directory relationship. */
const EXPAND_CAP = 20;

let graphFetch: GraphFetch;

interface Row {
  id: string;
  [key: string]: unknown;
}

interface BatchResponse {
  id: string;
  status: number;
  headers?: Record<string, string>;
  body?: Record<string, unknown>;
}

/** Did this request get rejected? Returns the status, or 0 if it succeeded. */
async function statusOf(url: string): Promise<number> {
  try {
    await graphFetch(url);
    return 0;
  } catch (err) {
    const status = (err as { status?: number }).status;
    return typeof status === "number" ? status : -1;
  }
}

/** First page only, plus whether Graph announced more — for page-size checks. */
async function firstPage(url: string): Promise<{ rows: Row[]; hasNext: boolean }> {
  const res = await graphFetch(url);
  const body = await res.json();
  return { rows: body.value ?? [], hasNext: typeof body["@odata.nextLink"] === "string" };
}

/** Every page of a basic (non-advanced) list read. */
function sweep(url: string): Promise<Row[]> {
  return fetchAllPages<Row>(graphFetch, url, []);
}

/** One JSON batch against v1.0; sub-requests carry their own headers. */
async function batch(
  requests: { id: string; url: string; headers?: Record<string, string> }[],
): Promise<Map<string, BatchResponse>> {
  const res = await graphFetch("/$batch", {
    method: "POST",
    body: JSON.stringify({
      requests: requests.map((r) => ({ ...r, method: "GET" })),
    }),
  });
  const body = (await res.json()) as { responses: BatchResponse[] };
  return new Map(body.responses.map((r) => [r.id, r]));
}

/** First expanded user object across all rows, if the tenant has any. */
function firstExpandedUser(rows: Row[], relationship: string): Row | undefined {
  for (const row of rows) {
    const related = (row[relationship] ?? []) as Row[];
    const user = related.find((o) => o["@odata.type"] === "#microsoft.graph.user");
    if (user) return user;
  }
  return undefined;
}

/** Visible verdict for the design decisions this suite exists to inform. */
function logPageSize(label: string, plain: { rows: Row[] }, expanded: { rows: Row[]; hasNext: boolean }) {
  console.log(
    `[list-loading] ${label}: first page ${expanded.rows.length} rows with $expand ` +
      `vs ${plain.rows.length} without (nextLink with $expand: ${expanded.hasNext})`,
  );
}

beforeAll(() => {
  graphFetch = createNodeGraphFetch(() => getToken());
});

describe("service principal paging", () => {
  it("caps a page at 100 service principals even when $top=999 is asked for", async (ctx) => {
    // Microsoft documents 100 as the default AND maximum page size for
    // /servicePrincipals — the reason the Enterprise Apps base read can't
    // get below ~N/100 sequential requests. The hooks still send $top=999.
    const countRes = await graphFetch("/servicePrincipals/$count", {
      headers: { ConsistencyLevel: "eventual" },
    });
    const total = Number(await countRes.text());
    if (!(total > 100)) return ctx.skip(); // cap only observable above 100

    const page = await firstPage("/servicePrincipals?$select=id&$top=999");
    console.log(`[list-loading] servicePrincipals: ${total} total, first page ${page.rows.length}`);
    expect(page.rows.length).toBeLessThanOrEqual(100);
    expect(page.hasNext).toBe(true);
  });
});

describe("relationships via $expand on basic list reads", () => {
  it("devices: registeredOwners rides along without dropping owner-less devices", async (ctx) => {
    // The Devices base read drops its unused $count (and with it the
    // advanced-query pipeline) so $expand becomes legal.
    const plain = await sweep("/devices?$select=id&$top=999");
    if (plain.length === 0) return ctx.skip(); // DEV tenant without devices

    const expanded = await sweep("/devices?$select=id&$expand=registeredOwners&$top=999");
    expect(new Set(expanded.map((d) => d.id))).toEqual(new Set(plain.map((d) => d.id)));
    for (const d of expanded) expect(Array.isArray(d.registeredOwners)).toBe(true);

    logPageSize(
      "devices",
      await firstPage("/devices?$select=id&$top=999"),
      await firstPage("/devices?$select=id&$expand=registeredOwners&$top=999"),
    );
  });

  it("devices: an expanded owner carries the fields the owner column reads", async (ctx) => {
    const rows = await sweep("/devices?$select=id&$expand=registeredOwners&$top=999");
    const owner = firstExpandedUser(rows, "registeredOwners");
    if (!owner) return ctx.skip(); // no device in DEV has a user owner
    // Default projection, no nested $select (documented as unsupported).
    expect(owner).toHaveProperty("displayName");
    expect(owner).toHaveProperty("userPrincipalName");
    expect(owner).toHaveProperty("mail");
  });

  it("service principals: owners ride along under the default servicePrincipalType filter", async () => {
    // `servicePrincipalType eq` is a default filter, so the Enterprise Apps
    // base read needs no ConsistencyLevel — and can therefore expand.
    const filter = "$filter=servicePrincipalType eq 'Application'";
    const plain = await sweep(`/servicePrincipals?${filter}&$select=id&$top=999`);
    const expanded = await sweep(`/servicePrincipals?${filter}&$select=id&$expand=owners&$top=999`);
    expect(plain.length).toBeGreaterThan(0); // every tenant has first-party SPs
    expect(new Set(expanded.map((s) => s.id))).toEqual(new Set(plain.map((s) => s.id)));
    for (const s of expanded) expect(Array.isArray(s.owners)).toBe(true);

    logPageSize(
      "servicePrincipals+owners",
      await firstPage(`/servicePrincipals?${filter}&$select=id&$top=999`),
      await firstPage(`/servicePrincipals?${filter}&$select=id&$expand=owners&$top=999`),
    );
  });

  it("service principals: an expanded owner carries displayName and userPrincipalName", async (ctx) => {
    const rows = await sweep(
      "/servicePrincipals?$filter=servicePrincipalType eq 'Application'&$select=id&$expand=owners&$top=999",
    );
    const owner = firstExpandedUser(rows, "owners");
    if (!owner) return ctx.skip(); // no SP in DEV has a user owner
    expect(owner).toHaveProperty("displayName");
    expect(owner).toHaveProperty("userPrincipalName");
  });

  it("service principals: expanded appRoleAssignments match the per-object read below the cap", async (ctx) => {
    // The Enterprise Apps permission column reads appRoleAssignments via a
    // parallel $expand stream and re-reads in full only at >= 20 items. That
    // is only sound if the expansion is COMPLETE below the cap — a silent
    // truncation under 20 would under-report application permissions.
    const rows = await sweep(
      "/servicePrincipals?$filter=servicePrincipalType eq 'Application'" +
        "&$select=id&$expand=appRoleAssignments&$top=999",
    );
    const holders = rows.filter((s) => ((s.appRoleAssignments ?? []) as Row[]).length > 0);
    if (holders.length === 0) return ctx.skip(); // no SP in DEV holds app roles

    const assignment = (holders[0].appRoleAssignments as Row[])[0];
    // Default projection carries what the permission rows are built from.
    expect(assignment).toHaveProperty("appRoleId");
    expect(assignment).toHaveProperty("resourceId");
    expect(assignment).toHaveProperty("resourceDisplayName");

    const sample = holders.slice(0, 20);
    const full = await batch(
      sample.map((s, i) => ({
        id: String(i),
        url: `/servicePrincipals/${s.id}/appRoleAssignments?$select=id&$top=999`,
      })),
    );
    sample.forEach((s, i) => {
      const expandedCount = (s.appRoleAssignments as Row[]).length;
      const res = full.get(String(i));
      expect(res?.status).toBe(200);
      const fullCount = ((res?.body?.value ?? []) as Row[]).length;
      if (expandedCount < EXPAND_CAP) expect(expandedCount).toBe(fullCount);
      else expect(fullCount).toBeGreaterThanOrEqual(expandedCount);
    });
  });

  it("service principals: an expanded assignment can lack resourceId, the per-object read carries it", async (ctx) => {
    // Tripwire for fetchAppRoleAssignments' re-read of such service principals
    // (agent identities, 2026-11-10): if this goes green-by-skip everywhere,
    // Microsoft may have fixed the expansion and the extra re-read can go.
    const rows = await sweep(
      "/servicePrincipals?$filter=servicePrincipalType eq 'Application'" +
        "&$select=id&$expand=appRoleAssignments&$top=999",
    );
    const broken = rows.filter((s) => ((s.appRoleAssignments ?? []) as Row[]).some((a) => !a.resourceId));
    if (broken.length === 0) return ctx.skip(); // no agent identity with app roles in this tenant

    const full = await batch(
      broken.slice(0, 20).map((s, i) => ({
        id: String(i),
        url: `/servicePrincipals/${s.id}/appRoleAssignments?$select=appRoleId,resourceId&$top=999`,
      })),
    );
    for (const res of full.values()) {
      expect(res.status).toBe(200);
      for (const a of (res.body?.value ?? []) as Row[]) expect(a.resourceId).toBeTruthy();
    }
  });

  it("applications: owners ride along as the App Registrations owner stream", async () => {
    // The exact request fetchAllOwners sends (v1.0, relative): a parallel
    // id-only stream, because the beta base read already expands
    // federatedIdentityCredentials and one request takes one expansion.
    const plain = await sweep("/applications?$select=id&$top=999");
    const expanded = await sweep("/applications?$select=id&$expand=owners&$top=999");
    expect(new Set(expanded.map((a) => a.id))).toEqual(new Set(plain.map((a) => a.id)));
    for (const a of expanded) expect(Array.isArray(a.owners)).toBe(true);

    logPageSize(
      "applications+owners",
      await firstPage("/applications?$select=id&$top=999"),
      await firstPage("/applications?$select=id&$expand=owners&$top=999"),
    );
  });

  it("applications: an expanded owner carries displayName and userPrincipalName", async (ctx) => {
    const rows = await sweep("/applications?$select=id&$expand=owners&$top=999");
    const owner = firstExpandedUser(rows, "owners");
    if (!owner) return ctx.skip(); // no app in DEV has a user owner
    expect(owner).toHaveProperty("displayName");
    expect(owner).toHaveProperty("userPrincipalName");
  });

  it("TRIPWIRE: only one relationship per $expand (applications, service principals)", async () => {
    // Microsoft: "for some APIs, only one relationship can be expanded in a
    // single request". Both base reads hit that (400, verified live
    // 2026-09-24), which is why App Registrations reads owners and Enterprise
    // Apps reads appRoleAssignments as a PARALLEL id-only stream. If this
    // goes red, the second stream can fold into the base read.
    const apps = await statusOf(
      `${BETA}/applications?$select=id&$expand=federatedIdentityCredentials,owners&$top=5`,
    );
    const sps = await statusOf(
      "/servicePrincipals?$filter=servicePrincipalType eq 'Application'" +
        "&$select=id&$expand=owners,appRoleAssignments&$top=5",
    );
    expect(apps).toBe(400);
    expect(sps).toBe(400);
  });

  it("caps an expanded collection at 20 without a nextLink", async (ctx) => {
    // The >= 20 truncation guard is sound for any cap of 20 or more. The
    // known-issues page states that cap for every directory relationship
    // except /users?$expand=registeredDevices. Pinned on the first candidate
    // the tenant has in bulk: group members, then the app roles granted on
    // Microsoft Graph — an appRoleAssignment collection like the one the
    // Enterprise Apps permission column expands.
    const candidate = (await largestGroupMembers()) ?? (await graphAppRoleAssignedTo());
    if (!candidate) {
      console.warn("[list-loading] no relationship with more than 20 items in DEV — expand cap not observable");
      return ctx.skip();
    }

    const res = await graphFetch(candidate.expandUrl);
    const body = await res.json();
    const expanded = (body[candidate.relationship] ?? []) as Row[];
    console.log(
      `[list-loading] expand cap on ${candidate.relationship}: ${expanded.length} of ${candidate.count} returned`,
    );
    expect(expanded.length).toBeGreaterThanOrEqual(EXPAND_CAP);
    expect(expanded.length).toBeLessThan(candidate.count);
    expect(body[`${candidate.relationship}@odata.nextLink`]).toBeUndefined();
  });
});

describe("per-object reads via $batch", () => {
  it("returns a numeric @odata.count per group from a JSON members read", async (ctx) => {
    // Groups' member counts move into $batch. The plain `/members/$count`
    // answers text/plain, so the batch reads `members?$count=true&$top=1`
    // instead and takes @odata.count from JSON. Must equal the plain count.
    const groups = (await firstPage("/groups?$select=id&$top=20")).rows;
    if (groups.length === 0) return ctx.skip();

    const results = await batch(
      groups.map((g) => ({
        id: g.id,
        url: `/groups/${g.id}/members?$count=true&$top=1&$select=id`,
        headers: { ConsistencyLevel: "eventual" },
      })),
    );
    for (const g of groups) {
      const res = results.get(g.id);
      expect(res?.status).toBe(200);
      expect(typeof res?.body?.["@odata.count"]).toBe("number");
    }

    const sample = groups[0].id;
    const plain = await graphFetch(`/groups/${sample}/members/$count`, {
      headers: { ConsistencyLevel: "eventual" },
    });
    expect(results.get(sample)?.body?.["@odata.count"]).toBe(Number(await plain.text()));
  });

  it("answers 404 for a user without a manager — the only status that means 'none'", async (ctx) => {
    // The Users enrichment maps a 404 sub-response to "no manager" (known
    // none) and anything else to unknown. So 200 and 404 must be the only
    // answers a healthy tenant gives, and a 404 must actually occur.
    const results = await managerBatch();
    const statuses = [...results.values()].map((r) => r.status);
    console.log(
      `[list-loading] manager batch: ${statuses.filter((s) => s === 200).length} with, ` +
        `${statuses.filter((s) => s === 404).length} without`,
    );
    for (const s of statuses) expect([200, 404]).toContain(s);
    if (!statuses.includes(404)) return ctx.skip(); // every sampled user has a manager
  });

  it("projects the selected manager fields, including the non-default accountEnabled", async (ctx) => {
    // A TOP-level $select on the navigation read — unlike a $select nested in
    // $expand — is supported, and accountEnabled is not a default user
    // property, so its presence proves the projection is honoured.
    const withManager = [...(await managerBatch()).values()].find((r) => r.status === 200);
    if (!withManager) return ctx.skip(); // no sampled user has a manager
    expect(withManager.body).toHaveProperty("accountEnabled");
    expect(withManager.body).toHaveProperty("userPrincipalName");
  });

  it("reads guest sponsors with the same URL shape the Users enrichment sends", async (ctx) => {
    const guests = (await firstPage("/users?$filter=userType eq 'Guest'&$select=id&$top=20")).rows;
    if (guests.length === 0) return ctx.skip(); // DEV tenant without guests
    const results = await batch(
      guests.map((g) => ({
        id: g.id,
        url: `/users/${g.id}/sponsors?$select=id,displayName,userPrincipalName,accountEnabled`,
      })),
    );
    for (const g of guests) {
      const res = results.get(g.id);
      expect(res?.status).toBe(200);
      expect(Array.isArray(res?.body?.value)).toBe(true);
    }
  });

  it("reads group owners with the same URL shape the Groups enrichment sends", async (ctx) => {
    const groups = (await firstPage("/groups?$select=id&$top=20")).rows;
    if (groups.length === 0) return ctx.skip();
    const results = await batch(
      groups.map((g) => ({
        id: g.id,
        url: `/groups/${g.id}/owners?$select=id,displayName,userPrincipalName,mail&$top=999`,
      })),
    );
    for (const g of groups) {
      const res = results.get(g.id);
      expect(res?.status).toBe(200);
      expect(Array.isArray(res?.body?.value)).toBe(true);
    }
  });
});

interface CapCandidate {
  relationship: string;
  count: number;
  expandUrl: string;
}

/** The group with the most members, if it has more than the expand cap. */
async function largestGroupMembers(): Promise<CapCandidate | undefined> {
  const groups = await sweep("/groups?$select=id&$top=999");
  let largest: { id: string; count: number } | undefined;
  for (let i = 0; i < groups.length; i += 20) {
    const counts = await batch(
      groups.slice(i, i + 20).map((g) => ({
        id: g.id,
        url: `/groups/${g.id}/members?$count=true&$top=1&$select=id`,
        headers: { ConsistencyLevel: "eventual" },
      })),
    );
    for (const [id, res] of counts) {
      const count = Number(res.body?.["@odata.count"] ?? 0);
      if (!largest || count > largest.count) largest = { id, count };
    }
  }
  if (!largest || largest.count <= EXPAND_CAP) return undefined;
  return {
    relationship: "members",
    count: largest.count,
    expandUrl: `/groups/${largest.id}?$select=id&$expand=members`,
  };
}

/** App roles granted on Microsoft Graph's service principal, if more than the cap. */
async function graphAppRoleAssignedTo(): Promise<CapCandidate | undefined> {
  const graphSp = (
    await firstPage("/servicePrincipals?$filter=appId eq '00000003-0000-0000-c000-000000000000'&$select=id")
  ).rows[0];
  if (!graphSp) return undefined;
  const full = await sweep(`/servicePrincipals/${graphSp.id}/appRoleAssignedTo?$select=id&$top=999`);
  if (full.length <= EXPAND_CAP) return undefined;
  return {
    relationship: "appRoleAssignedTo",
    count: full.length,
    expandUrl: `/servicePrincipals/${graphSp.id}?$select=id&$expand=appRoleAssignedTo`,
  };
}

/** Manager reads for the first 20 users, as the Users enrichment batches them. */
async function managerBatch(): Promise<Map<string, BatchResponse>> {
  const users = (await firstPage("/users?$select=id&$top=20")).rows;
  return batch(
    users.map((u) => ({
      id: u.id,
      url: `/users/${u.id}/manager?$select=id,displayName,userPrincipalName,accountEnabled`,
    })),
  );
}

// ── Enterprise Apps app types (spec: enterprise-apps-type-filter, ADR 0006) ──

describe("enterprise apps: third-party read (advanced, appOwnerOrganizationId)", () => {
  let tenantId: string;
  let basic: Row[];

  beforeAll(async () => {
    const org = await firstPage("/organization?$select=id");
    tenantId = org.rows[0].id;
    basic = await sweep(
      "/servicePrincipals?$filter=servicePrincipalType eq 'Application'&$select=id,displayName,appOwnerOrganizationId&$top=999",
    );
  });

  /** Third-party exactly as the app classifies it. */
  function isThirdParty(row: Row): boolean {
    const sp = { servicePrincipalType: "Application", appOwnerOrganizationId: row.appOwnerOrganizationId as string | null };
    return appTypeOf(sp, tenantId) === "thirdParty";
  }

  it("logs how the tenant's applications split by owner tenant", () => {
    const counts = new Map<string, number>();
    for (const row of basic) {
      const owner = (row.appOwnerOrganizationId as string | null) ?? "null";
      const key = owner === tenantId ? "own" : MICROSOFT_TENANT_IDS.includes(owner) ? owner : owner === "null" ? "null" : "other";
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    const nulls = basic.filter((r) => r.appOwnerOrganizationId === null).map((r) => r.displayName);
    console.log(`[app-types] ${basic.length} Application SPs by owner: ${JSON.stringify(Object.fromEntries(counts))}`);
    console.log(`[app-types] null owner: ${JSON.stringify(nulls)}`);
    console.log(
      `[app-types] 72f988bf-… present: ${counts.has(MICROSOFT_TENANT_IDS[1])}` +
        ` (${basic.filter((r) => r.appOwnerOrganizationId === MICROSOFT_TENANT_IDS[1]).map((r) => r.displayName).slice(0, 10).join(", ")})`,
    );
    expect(basic.length).toBeGreaterThan(0);
  });

  it("the negated owner filter is accepted and returns exactly the third-party SPs", async (ctx) => {
    // The app's own filter, so the test cannot drift from what ships.
    const filter = thirdPartyFilter(tenantId);
    const readAdvanced = () =>
      fetchAllPages<Row>(
        graphFetch,
        `/servicePrincipals?$filter=${filter}&$count=true&$select=id,displayName,appOwnerOrganizationId&$top=999`,
        [],
        { ConsistencyLevel: "eventual" },
      );
    const compare = (expected: Row[], advanced: Row[]) => ({
      missing: expected.filter((r) => !advanced.some((a) => a.id === r.id)),
      extra: advanced.filter((r) => !expected.some((e) => e.id === r.id)),
    });

    let expected = basic.filter(isThirdParty);
    if (expected.length === 0) ctx.skip();
    let { missing, extra } = compare(expected, await readAdvanced());
    // The advanced index lags behind recent changes (another suite may just
    // have created or deleted an app): one re-read of both after a pause.
    if (missing.length > 0 || extra.length > 0) {
      await new Promise((resolve) => setTimeout(resolve, 15_000));
      expected = (
        await sweep("/servicePrincipals?$filter=servicePrincipalType eq 'Application'&$select=id,displayName,appOwnerOrganizationId&$top=999")
      ).filter(isThirdParty);
      ({ missing, extra } = compare(expected, await readAdvanced()));
    }
    console.log(
      `[app-types] third-party: ${expected.length} expected; ` +
        `missing ${JSON.stringify(missing.map((r) => [r.displayName, r.appOwnerOrganizationId]))}, ` +
        `extra ${JSON.stringify(extra.map((r) => r.displayName))}`,
    );
    if (missing.some((r) => r.appOwnerOrganizationId === null)) {
      // Documented as unsupported for this property; tried once, logged.
      const orNull = await graphFetch(
        `/servicePrincipals?$filter=(${filter}) or (servicePrincipalType eq 'Application' and appOwnerOrganizationId eq null)` +
          `&$count=true&$select=id&$top=999`,
        { headers: { ConsistencyLevel: "eventual" } },
      ).then(
        () => 200,
        (err) => (err as { status?: number }).status ?? -1,
      );
      console.log(`[app-types] 'or appOwnerOrganizationId eq null' fallback: status ${orNull}`);
    }
    expect(extra).toEqual([]);
    expect(missing).toEqual([]);
  }, 60_000);

  it("the third-party read cannot $expand, so per-app batched reads match the expanded read", async (ctx) => {
    const thirdParty = basic.filter(isThirdParty).slice(0, 20);
    if (thirdParty.length === 0) ctx.skip();
    const ids = new Set(thirdParty.map((r) => r.id));
    const expandedOwners = (
      await sweep("/servicePrincipals?$filter=servicePrincipalType eq 'Application'&$select=id&$expand=owners&$top=999")
    ).filter((r) => ids.has(r.id));
    const expandedRoles = (
      await sweep("/servicePrincipals?$filter=servicePrincipalType eq 'Application'&$select=id&$expand=appRoleAssignments&$top=999")
    ).filter((r) => ids.has(r.id));
    const owners = await batch(
      thirdParty.map((r) => ({ id: r.id, url: `/servicePrincipals/${r.id}/owners?$select=id&$top=999` })),
    );
    const roles = await batch(
      thirdParty.map((r) => ({ id: r.id, url: `/servicePrincipals/${r.id}/appRoleAssignments?$select=id&$top=999` })),
    );
    const idsOf = (list: unknown) => ((list ?? []) as Row[]).map((o) => o.id).sort();
    for (const row of expandedOwners) {
      expect(owners.get(row.id)?.status).toBe(200);
      expect(idsOf(owners.get(row.id)?.body?.value)).toEqual(idsOf(row.owners));
    }
    for (const row of expandedRoles) {
      expect(roles.get(row.id)?.status).toBe(200);
      expect(idsOf(roles.get(row.id)?.body?.value)).toEqual(idsOf(row.appRoleAssignments));
    }
    expect(expandedOwners.length).toBe(thirdParty.length);
  });
});

// ── Enterprise Apps credentials on the service principal (backlog B57) ──

describe("enterprise apps: service principal credentials ride along on the list reads", () => {
  const SELECT = "$select=id,keyCredentials,passwordCredentials";

  /** Both collections on every row, as arrays: a missing one would render as "No credentials". */
  function expectProjected(rows: Row[]) {
    for (const row of rows) {
      expect(Array.isArray(row.keyCredentials), `keyCredentials on ${row.id}`).toBe(true);
      expect(Array.isArray(row.passwordCredentials), `passwordCredentials on ${row.id}`).toBe(true);
    }
  }

  it("the application read with $expand=owners accepts and projects them", async () => {
    const page = await firstPage(
      `/servicePrincipals?$filter=servicePrincipalType eq 'Application'&${SELECT}&$expand=owners&$top=999`,
    );
    expect(page.rows.length).toBeGreaterThan(0);
    expectProjected(page.rows);
    const withCredentials = page.rows.filter(
      (r) => (r.keyCredentials as unknown[]).length + (r.passwordCredentials as unknown[]).length > 0,
    ).length;
    console.log(`[list-loading] service principal credentials: ${withCredentials} of ${page.rows.length} on the first page`);
  });

  it("the managed identity read accepts and projects them", async (ctx) => {
    const page = await firstPage(`/servicePrincipals?$filter=servicePrincipalType eq 'ManagedIdentity'&${SELECT}&$top=999`);
    if (page.rows.length === 0) ctx.skip();
    expectProjected(page.rows);
  });

  it("the advanced third-party read accepts and projects them", async (ctx) => {
    const tenantId = (await firstPage("/organization?$select=id")).rows[0].id;
    // The app's own filter, so the test cannot drift from what ships.
    const res = await graphFetch(
      `/servicePrincipals?$filter=${thirdPartyFilter(tenantId)}&$count=true&${SELECT}&$top=999`,
      { headers: { ConsistencyLevel: "eventual" } },
    );
    const rows = ((await res.json()).value ?? []) as Row[];
    if (rows.length === 0) ctx.skip();
    expectProjected(rows);
  });
});

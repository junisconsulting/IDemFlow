/**
 * Integration: the Graph shapes behind the per-tenant account domain, against
 * the real DEV tenant. Read-only throughout — no fixtures are created.
 *
 * Admin accounts and cloud-only users can now live on any verified domain, so
 * IDemFlow finds them domain-agnostically: the existence check asks for a UPN
 * by its local part (`startsWith(userPrincipalName,'<local>@')`), and the
 * admin-account scope of the T0 job ORs one `endsWith` per suffix × verified
 * domain. How long that `or` chain may grow on `/users` is undocumented, so the
 * largest filter the engine sends is pinned here.
 */
import { describe, it, expect, beforeAll } from "vitest";
import type { GraphFetch } from "@/lib/graph/executeGraphFetch";
import { createNodeGraphFetch } from "@/lib/graph/nodeGraphFetch";
// @ts-expect-error — untyped .cjs backend module (not part of tsc -b).
import { buildAdminAccountSuffixFilters } from "../../automation-engine.cjs";
// @ts-expect-error — plain ESM module shared with standalone node scripts; not type-checked.
import { getToken } from "./auth.mjs";

let graphFetch: GraphFetch;

interface VerifiedDomain {
  name: string;
  type: string;
  isDefault: boolean;
  isInitial: boolean;
}

/** Did this request get rejected? Returns the status, or 0 if it succeeded. */
async function statusOf(url: string, headers?: Record<string, string>): Promise<{ status: number; code?: string }> {
  try {
    await graphFetch(url, { headers });
    return { status: 0 };
  } catch (err) {
    const e = err as { status?: number; body?: { error?: { code?: string } } | null };
    return { status: typeof e.status === "number" ? e.status : -1, code: e.body?.error?.code };
  }
}

let domains: VerifiedDomain[] = [];

beforeAll(async () => {
  graphFetch = createNodeGraphFetch(() => getToken());
  const res = await graphFetch("/organization?$select=verifiedDomains");
  const body = (await res.json()) as { value?: { verifiedDomains?: VerifiedDomain[] }[] };
  domains = body.value?.[0]?.verifiedDomains ?? [];
});

describe("verifiedDomains on /organization", () => {
  it("carries name, type, isDefault and isInitial for every domain", () => {
    // The Settings table and the eligibility rule read exactly these four.
    expect(domains.length).toBeGreaterThan(0);
    for (const d of domains) {
      expect(typeof d.name).toBe("string");
      expect(["Managed", "Federated"]).toContain(d.type);
      expect(typeof d.isDefault).toBe("boolean");
      expect(typeof d.isInitial).toBe("boolean");
    }
    expect(domains.filter((d) => d.isInitial)).toHaveLength(1);
    console.log(
      `[account-domain] DEV verified domains: ${domains
        .map((d) => `${d.name} (${d.type}${d.isInitial ? ", initial" : ""}${d.isDefault ? ", default" : ""})`)
        .join("; ")}`,
    );
  });
});

describe("domain-agnostic existence check", () => {
  it("finds a user by the local part of its UPN, whatever the domain", async (ctx) => {
    const res = await graphFetch("/users?$select=id,userPrincipalName&$top=5");
    const users = ((await res.json()) as { value: { id: string; userPrincipalName: string }[] }).value;
    // A guest UPN carries #EXT#; a member's local part is the plain prefix.
    const member = users.find((u) => !u.userPrincipalName.includes("#EXT#"));
    if (!member) return ctx.skip();
    const local = member.userPrincipalName.split("@")[0];

    const found = await graphFetch(
      `/users?$filter=${encodeURIComponent(`startsWith(userPrincipalName,'${local}@')`)}&$select=id,userPrincipalName`,
    );
    const rows = ((await found.json()) as { value: { id: string }[] }).value;
    expect(rows.map((r) => r.id)).toContain(member.id);
  });
});

describe("admin-account scope filter on /users", () => {
  it("accepts the suffix × domain `or` chain under the advanced-query pipeline", async () => {
    // Real domains first, padded with synthetic ones: Graph does not validate
    // the domain inside endsWith, so the chain length is all that varies.
    const real = domains.map((d) => d.name.toLowerCase());

    // The pin: the engine splits the chain into filters of at most 8,000
    // characters, so its first filter of a chain long enough to be split is
    // the largest it ever sends, and Graph must accept it.
    const padded = [...real];
    for (let i = 0; padded.length < 400; i++) padded.push(`zz-probe-${i}.example.com`);
    const [largest] = buildAdminAccountSuffixFilters(["_admin"], padded) as string[];
    expect(largest.length).toBeGreaterThan(7500);
    expect(largest.length).toBeLessThanOrEqual(8000);
    const outcome = await statusOf(
      `/users?$filter=${encodeURIComponent(largest)}&$select=id,userPrincipalName&$count=true`,
      { ConsistencyLevel: "eventual" },
    );
    expect(outcome).toEqual({ status: 0 });

    // The Settings → Naming Conventions count sends the same filters to the
    // $count segment, one request per filter, summed.
    const counted = await statusOf(`/users/$count?$filter=${encodeURIComponent(largest)}`, {
      ConsistencyLevel: "eventual",
    });
    expect(counted).toEqual({ status: 0 });
  });
});

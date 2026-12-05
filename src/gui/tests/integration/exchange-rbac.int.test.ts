/**
 * Integration: what does Microsoft Graph's Exchange RBAC provider ACTUALLY
 * return, and can a per-USER view be built from it? (feasibility probe +
 * permanent shape check)
 *
 * Project rule: empirical evidence beats documentation. The docs were wrong on
 * two counts, recorded here so the design rests on reality:
 *   1. Every documented example filters principalId on a ServicePrincipal — but
 *      this tenant returns only /RoleGroups/{displayName} principals.
 *   2. The documented `$filter=principalId eq '…'` returns HTTP 400, so there is
 *      NO server-side per-principal filtering: the resolver must page the full
 *      assignment set and match client-side.
 *
 * The open design question this probe answers: the Exchange provider maps
 * ROLE GROUP -> MANAGEMENT ROLE, but never says which USERS are in a role
 * group. So can role groups be resolved to users via Entra group membership
 * (which the Entra plane already fetches as transitiveMemberOf)?
 *
 * Read-only. Exchange RBAC is beta-only, so absolute beta URLs are used
 * (createNodeGraphFetch passes absolute URLs through unchanged).
 */
import { describe, it, expect, beforeAll } from "vitest";
import { fetchAllPages } from "@/lib/graphHelpers";
import { GraphApiError } from "@/lib/errors";
import type { GraphFetch } from "@/lib/graph/executeGraphFetch";
import { createNodeGraphFetch } from "@/lib/graph/nodeGraphFetch";
// @ts-expect-error — plain ESM module shared with standalone node scripts; not type-checked.
import { getToken } from "./auth.mjs";

const BETA = "https://graph.microsoft.com/beta";

interface ExchangeRoleAssignment {
  id: string;
  principalId?: string;
  roleDefinitionId?: string;
  directoryScopeId?: string;
  appScopeId?: string;
}

let graphFetch: GraphFetch;
let assignments: ExchangeRoleAssignment[];
/** Distinct role-group display names extracted from principalId. */
let roleGroupNames: string[];

beforeAll(async () => {
  graphFetch = createNodeGraphFetch(() => getToken());
  assignments = await fetchAllPages<ExchangeRoleAssignment>(
    graphFetch,
    `${BETA}/roleManagement/exchange/roleAssignments`,
    [],
  );
  roleGroupNames = [
    ...new Set(
      assignments
        .map((a) => a.principalId ?? "")
        .filter((p) => p.startsWith("/RoleGroups/"))
        .map((p) => p.slice("/RoleGroups/".length)),
    ),
  ];
});

describe("Graph Exchange RBAC provider (beta) — feasibility", () => {
  it("exposes Exchange management role definitions", async () => {
    const defs = await fetchAllPages<{ displayName?: string }>(
      graphFetch,
      `${BETA}/roleManagement/exchange/roleDefinitions`,
      [],
    );
    expect(defs.length).toBeGreaterThan(0);
    process.stderr.write(
      `\n[exo-probe] roleDefinitions (paged): ${defs.length}\n`,
    );
  });

  it("returns role-group principals, paged in full", async () => {
    expect(assignments.length).toBeGreaterThan(0);

    const kinds = new Map<string, number>();
    for (const a of assignments) {
      const pid = a.principalId ?? "";
      const kind = pid.startsWith("/") ? pid.split("/")[1] : "(no-prefix)";
      kinds.set(kind, (kinds.get(kind) ?? 0) + 1);
    }
    const scoped = assignments.filter(
      (a) => (a.directoryScopeId && a.directoryScopeId !== "/") || a.appScopeId,
    ).length;

    process.stderr.write(
      `[exo-probe] roleAssignments (paged): ${assignments.length}\n` +
        `[exo-probe] principal kinds: ${[...kinds.entries()]
          .map(([k, n]) => `${k}=${n}`)
          .join(", ")}\n` +
        `[exo-probe] distinct role groups: ${roleGroupNames.length}\n` +
        `[exo-probe] non-tenant scopes: ${scoped}\n` +
        `[exo-probe] sample groups: ${roleGroupNames.slice(0, 10).join(" | ")}\n`,
    );
  });

  it("supports $filter on a well-formed role-group principalId", async () => {
    // Recorded reality: filtering DOES work — an earlier 400 came from a
    // made-up ServicePrincipal GUID, not from the filter itself.
    const target = roleGroupNames[0];
    const res = await graphFetch(
      `${BETA}/roleManagement/exchange/roleAssignments?$filter=principalId eq '/RoleGroups/${target.replace(/'/g, "''")}'`,
    );
    const body = await res.json();
    expect(Array.isArray(body.value)).toBe(true);
    expect(body.value.length).toBeGreaterThan(0);
  });

  it("reports whether the provider answers a per-USER principal filter", async () => {
    // If Exchange resolved effective membership for a user principal, the whole
    // membership problem would disappear. Probe both id and UPN forms.
    const me = await (
      await graphFetch("/me?$select=id,userPrincipalName")
    ).json();

    for (const form of [`/Users/${me.id}`, `/Users/${me.userPrincipalName}`]) {
      const outcome = await graphFetch(
        `${BETA}/roleManagement/exchange/roleAssignments?$filter=principalId eq '${form}'`,
      ).then(
        async (r) => `ok, ${((await r.json()).value ?? []).length} rows`,
        (e: unknown) =>
          e instanceof GraphApiError ? `HTTP ${e.status}` : "error",
      );
      process.stderr.write(`[exo-probe] filter ${form} -> ${outcome}\n`);
    }
    expect(me.id).toBeTruthy();
  });

  it("reports whether Exchange role groups resolve as Entra groups (user-mapping path)", async () => {
    // THE design question: if role groups exist as Entra groups, a user's
    // transitiveMemberOf (already fetched for the Entra plane) can be matched
    // against them by displayName — no extra per-user call needed.
    const probeNames = roleGroupNames.slice(0, 8);
    const found: string[] = [];
    const missing: string[] = [];

    for (const name of probeNames) {
      const escaped = name.replace(/'/g, "''");
      const res = await graphFetch(
        `/groups?$filter=displayName eq '${escaped}'&$select=id,displayName,securityEnabled,mailEnabled`,
        { headers: { ConsistencyLevel: "eventual" } },
      );
      const body = await res.json();
      (body.value?.length ? found : missing).push(name);
    }

    process.stderr.write(
      `[exo-probe] role groups resolvable as Entra groups: ${found.length}/${probeNames.length}\n` +
        `[exo-probe]   found:   ${found.join(" | ") || "(none)"}\n` +
        `[exo-probe]   missing: ${missing.join(" | ") || "(none)"}\n`,
    );
    // No assertion on the ratio — this probe exists to report reality.
    expect(probeNames.length).toBeGreaterThan(0);
  });

  it("reports whether the signed-in admin's group membership overlaps role groups", async () => {
    const me = await (await graphFetch("/me?$select=id,displayName")).json();
    const groups = await fetchAllPages<{ displayName?: string }>(
      graphFetch,
      `/users/${me.id}/transitiveMemberOf/microsoft.graph.group?$select=id,displayName&$count=true`,
      [],
      { ConsistencyLevel: "eventual" },
    );
    const myNames = new Set(groups.map((g) => g.displayName).filter(Boolean));
    const overlap = roleGroupNames.filter((n) => myNames.has(n));

    process.stderr.write(
      `[exo-probe] signed-in admin transitive groups: ${groups.length}; ` +
        `overlap with role groups: ${overlap.length} ` +
        `${overlap.length ? `(${overlap.join(" | ")})` : ""}\n`,
    );
    expect(Array.isArray(groups)).toBe(true);
  });
});

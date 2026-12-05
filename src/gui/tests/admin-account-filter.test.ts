/**
 * The admin-account scope of the automation engine (automation-engine.cjs):
 * the `{{__adminAccountSuffixFilter__}}` expansion behind the T0 job "Revoke
 * Inactive Admin Account Sessions".
 * An admin account on a domain the filter leaves out is silently out of
 * scope of a T0 job, so these pin that every suffix × verified domain term
 * reaches Graph, split only by length, and that the reads merge by id.
 */
import { describe, it, expect, vi, afterEach } from "vitest";
// CommonJS import — Vitest handles the CJS interop; tests/ is outside tsc -b.
import { chunkOrFilter } from "@/lib/adminAccounts/accountDomain";
import {
  buildAdminAccountSuffixFilters,
  expandQueryParams,
  mergeById,
  readVerifiedDomainNames,
} from "../automation-engine.cjs";

/** Every endsWith term of a list of filters, in order. */
function termsOf(filters: string[]): string[] {
  return filters.flatMap((f) => f.split(" or "));
}

describe("buildAdminAccountSuffixFilters", () => {
  it("builds one term per suffix × domain, federated domains included", () => {
    // The engine does not classify: a federated domain's name is just a name.
    const filters = buildAdminAccountSuffixFilters(["_eadm", "_tadm"], ["contoso.onmicrosoft.com", "contoso.com", "fed.example.org"]);
    expect(filters).toEqual([
      [
        "endsWith(userPrincipalName,'_eadm@contoso.onmicrosoft.com')",
        "endsWith(userPrincipalName,'_eadm@contoso.com')",
        "endsWith(userPrincipalName,'_eadm@fed.example.org')",
        "endsWith(userPrincipalName,'_tadm@contoso.onmicrosoft.com')",
        "endsWith(userPrincipalName,'_tadm@contoso.com')",
        "endsWith(userPrincipalName,'_tadm@fed.example.org')",
      ].join(" or "),
    ]);
  });

  it("splits a long chain into filters within the limit and keeps every term", () => {
    const suffixes = ["_eadm", "_tadm", "_admin"];
    const domains = Array.from({ length: 120 }, (_, i) => `domain-${i}.example.com`);
    const filters = buildAdminAccountSuffixFilters(suffixes, domains)!;
    expect(filters.length).toBeGreaterThan(1);
    for (const f of filters) expect(f.length).toBeLessThanOrEqual(8000);
    const expected = suffixes.flatMap((s) => domains.map((d) => `endsWith(userPrincipalName,'${s}@${d}')`));
    expect(termsOf(filters)).toEqual(expected);
  });

  it("returns null without suffixes or without domains", () => {
    expect(buildAdminAccountSuffixFilters([], ["contoso.com"])).toBeNull();
    expect(buildAdminAccountSuffixFilters(undefined, ["contoso.com"])).toBeNull();
    expect(buildAdminAccountSuffixFilters(["_eadm"], [])).toBeNull();
    expect(buildAdminAccountSuffixFilters(["_eadm"], null)).toBeNull();
  });
});

describe("expandQueryParams", () => {
  const context = { namingConventions: { adminAccount: { suffixes: ["_eadm"] } } };
  const query = {
    $filter: "{{__adminAccountSuffixFilter__}}",
    $select: "id,userPrincipalName",
    $count: "true",
  };

  it("yields one copy per filter, the other params unchanged", () => {
    const domains = Array.from({ length: 300 }, (_, i) => `domain-${i}.example.com`);
    const expanded = expandQueryParams(query, context, domains);
    expect(expanded.length).toBeGreaterThan(1);
    for (const params of expanded) {
      expect(params.$select).toBe("id,userPrincipalName");
      expect(params.$count).toBe("true");
      expect(params.$filter).not.toContain("{{");
    }
    expect(termsOf(expanded.map((p: { $filter: string }) => p.$filter))).toHaveLength(300);
  });

  it("leaves a query without the placeholder as one unchanged copy", () => {
    const plain = { $select: "id", $top: "999" };
    expect(expandQueryParams(plain, context, null)).toEqual([plain]);
  });

  it("refuses the placeholder without suffixes or without domains", () => {
    expect(() => expandQueryParams(query, context, [])).toThrow(/could not be resolved/);
    expect(() => expandQueryParams(query, {}, ["contoso.com"])).toThrow(/could not be resolved/);
  });
});

describe("mergeById", () => {
  it("keeps the first copy of each id across reads, in order", () => {
    const merged = mergeById([
      [{ id: "a", n: 1 }, { id: "b", n: 1 }],
      [{ id: "b", n: 2 }, { id: "c", n: 2 }],
    ]);
    expect(merged).toEqual([{ id: "a", n: 1 }, { id: "b", n: 1 }, { id: "c", n: 2 }]);
  });

  it("returns a single read unchanged", () => {
    const read = [{ id: "a" }, { id: "b" }];
    expect(mergeById([read])).toEqual(read);
  });
});

describe("readVerifiedDomainNames", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("returns every verified domain lowercased, federated and non-default ones included", async () => {
    // The old reader kept only the default domain (B50); a type or isDefault
    // filter here would silently drop admin accounts from the T0 job's scope.
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        new Response(
          JSON.stringify({
            value: [
              {
                verifiedDomains: [
                  { name: "Contoso.com", type: "Managed", isDefault: true, isInitial: false },
                  { name: "contoso.onmicrosoft.com", type: "Managed", isDefault: false, isInitial: true },
                  { name: "fed.example.org", type: "Federated", isDefault: false, isInitial: false },
                ],
              },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
      ),
    );
    expect(await readVerifiedDomainNames("token")).toEqual([
      "contoso.com",
      "contoso.onmicrosoft.com",
      "fed.example.org",
    ]);
  });
});

describe("parity with the frontend splitter", () => {
  it("splits exactly like chunkOrFilter, which the Settings count uses", () => {
    // The engine copies the rule because a .cjs cannot import TS; this keeps
    // the T0 job and the Settings count from drifting apart.
    const suffixes = ["_admin", "_eadm"];
    const domains = Array.from({ length: 300 }, (_, i) => `brand${i}.example.com`);
    const terms = suffixes.flatMap((s) => domains.map((d) => `endsWith(userPrincipalName,'${s}@${d}')`));
    expect(buildAdminAccountSuffixFilters(suffixes, domains)).toEqual(chunkOrFilter(terms));
  });
});

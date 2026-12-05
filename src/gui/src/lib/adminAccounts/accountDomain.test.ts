import { describe, it, expect } from "vitest";
import {
  chunkOrFilter,
  classifyDomains,
  resolveAccountDomain,
  type AccountDomainSources,
  type VerifiedDomain,
} from "@/lib/adminAccounts/accountDomain";

const domain = (name: string, type = "Managed", extra: Partial<VerifiedDomain> = {}): VerifiedDomain => ({
  name,
  type,
  isDefault: false,
  isInitial: false,
  ...extra,
});

const TENANT: VerifiedDomain[] = [
  domain("Contoso.com", "Federated", { isDefault: true }),
  domain("eu.contoso.com"),
  domain("admin.contoso-it.de"),
  domain("contoso.onmicrosoft.com", "Managed", { isInitial: true }),
  domain("contoso2.onmicrosoft.com"),
];

describe("classifyDomains", () => {
  const rows = classifyDomains(TENANT);
  const reasonOf = (name: string) => rows.find((r) => r.name === name)?.blockedReason;

  it("lists the initial domain first, then by name, lowercased", () => {
    expect(rows.map((r) => r.name)).toEqual([
      "contoso.onmicrosoft.com",
      "admin.contoso-it.de",
      "contoso.com",
      "contoso2.onmicrosoft.com",
      "eu.contoso.com",
    ]);
  });

  it("blocks a federated domain and a managed subdomain of it, naming the parent", () => {
    expect(reasonOf("contoso.com")).toMatch(/^Federated:/);
    expect(reasonOf("eu.contoso.com")).toBe("Subdomain of contoso.com (federated)");
  });

  it("keeps managed custom domains and additional onmicrosoft.com domains selectable", () => {
    expect(reasonOf("admin.contoso-it.de")).toBeNull();
    expect(reasonOf("contoso2.onmicrosoft.com")).toBeNull();
    expect(reasonOf("contoso.onmicrosoft.com")).toBeNull();
  });

  it("does not treat a domain that merely ends with the same letters as a subdomain", () => {
    const [row] = classifyDomains([domain("notcontoso.com"), domain("contoso.com", "Federated")]).filter(
      (r) => r.name === "notcontoso.com",
    );
    expect(row.blockedReason).toBeNull();
  });

  it("blocks an unknown sign-in type and its subdomains instead of guessing", () => {
    const rows = classifyDomains([domain("odd.com", "Something"), domain("a.odd.com")]);
    expect(rows.find((r) => r.name === "odd.com")?.blockedReason).toMatch(/Not a managed domain/);
    expect(rows.find((r) => r.name === "a.odd.com")?.blockedReason).toBe("Subdomain of odd.com (not managed)");
  });
});

describe("resolveAccountDomain", () => {
  const sources = (tenant: AccountDomainSources["tenant"], over: Partial<AccountDomainSources> = {}): AccountDomainSources => ({
    isLoading: false,
    tenant,
    tenantError: null,
    domains: TENANT,
    domainsError: null,
    ...over,
  });
  const domainOf = (kind: "adminAccount" | "cloudUser", tenant: AccountDomainSources["tenant"]) =>
    resolveAccountDomain(kind, sources(tenant)).domain;

  it("uses the initial domain when nothing is configured", () => {
    expect(domainOf("adminAccount", {})).toBe("contoso.onmicrosoft.com");
    expect(domainOf("cloudUser", { cloudUserDomain: "" })).toBe("contoso.onmicrosoft.com");
  });

  it("uses each kind's own configured domain", () => {
    const tenant = { adminAccountDomain: "admin.contoso-it.de", cloudUserDomain: "contoso2.onmicrosoft.com" };
    expect(domainOf("adminAccount", tenant)).toBe("admin.contoso-it.de");
    expect(domainOf("cloudUser", tenant)).toBe("contoso2.onmicrosoft.com");
  });

  it("fails closed for a domain that is federated or a subdomain of one", () => {
    expect(resolveAccountDomain("adminAccount", sources({ adminAccountDomain: "contoso.com" })).error).toBeTruthy();
    expect(resolveAccountDomain("adminAccount", sources({ adminAccountDomain: "eu.contoso.com" })).error).toBeTruthy();
  });

  it("fails closed for a domain the tenant no longer has, naming it and the setting", () => {
    const { domain, error } = resolveAccountDomain("adminAccount", sources({ adminAccountDomain: "gone.example" }));
    expect(domain).toBeNull();
    expect(error).toMatch(/gone\.example.*Settings → Governance → Admin Onboarding/);
  });

  it("fails closed when Graph's answer has no initial domain", () => {
    const result = resolveAccountDomain("adminAccount", sources({}, { domains: [domain("contoso.com")] }));
    expect(result.domain).toBeNull();
    expect(result.error).toBeTruthy();
  });

  it("never falls back to the initial domain while the stored setting is unreadable", () => {
    const { domain, error } = resolveAccountDomain("adminAccount", sources(null, { tenantError: "Backend refused." }));
    expect(domain).toBeNull();
    expect(error).toMatch(/setting could not be read.*Backend refused\./);
  });

  it("fails closed while the domain list is unreadable, naming Graph's reason", () => {
    const { domain, error } = resolveAccountDomain("cloudUser", sources({}, { domains: null, domainsError: "Permission denied." }));
    expect(domain).toBeNull();
    expect(error).toMatch(/verified domains could not be read.*Permission denied\./);
  });

  it("reports loading without an error or a domain", () => {
    expect(resolveAccountDomain("adminAccount", sources(null, { isLoading: true }))).toEqual({
      domain: null,
      error: null,
      isLoading: true,
    });
  });
});

describe("chunkOrFilter", () => {
  const term = (i: number) => `endsWith(userPrincipalName,'_admin@d${i}.example.com')`;

  it("keeps a short chain in one filter", () => {
    expect(chunkOrFilter([term(1), term(2)])).toEqual([`${term(1)} or ${term(2)}`]);
  });

  it("splits a long chain so no filter exceeds the limit and no term is lost", () => {
    const terms = Array.from({ length: 400 }, (_, i) => term(i));
    const chunks = chunkOrFilter(terms, 8000);
    expect(chunks.length).toBeGreaterThan(1);
    for (const c of chunks) expect(c.length).toBeLessThanOrEqual(8000);
    expect(chunks.flatMap((c) => c.split(" or "))).toEqual(terms);
  });

  it("returns no filter for no terms", () => {
    expect(chunkOrFilter([])).toEqual([]);
  });
});

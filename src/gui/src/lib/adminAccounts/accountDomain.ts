// Which verified domain a new admin account or cloud-only user is created on.
// Pure rules shared by the Settings table, the create flows and the suffix
// count, so the three can never disagree about what is selectable.

/** One entry of `/organization.verifiedDomains`, as Graph returns it. */
export interface VerifiedDomain {
  name: string;
  /** "Managed" or "Federated" (Graph documents "Managed" as an example). */
  type: string;
  isDefault: boolean;
  isInitial: boolean;
}

/** A verified domain with the reason it cannot carry new accounts, or null when it can. */
export interface DomainRow extends VerifiedDomain {
  blockedReason: string | null;
}

/** The two account kinds that each have their own configured domain. */
export type AccountDomainKind = "adminAccount" | "cloudUser";

/**
 * Classify every verified domain for new cloud-only accounts. A federated
 * domain sends the sign-in to an identity provider that does not know a
 * cloud-only account, so the account could never sign in; the same holds for
 * a managed subdomain of a federated domain, which Microsoft documents as
 * inheriting its root's authentication. Names are lowercased (UPN convention)
 * and the rows are sorted with the initial domain first, then by name.
 */
export function classifyDomains(domains: VerifiedDomain[]): DomainRow[] {
  const lowered = domains.map((d) => ({ ...d, name: d.name.toLowerCase() }));
  // Nearest parent first, so a reason names the closest blocking domain.
  const unmanaged = lowered
    .filter((d) => d.type !== "Managed")
    .sort((a, b) => b.name.length - a.name.length);
  return lowered
    .map((d): DomainRow => {
      if (d.type === "Federated") {
        return {
          ...d,
          blockedReason:
            "Federated: sign-in goes to the external identity provider, which does not know cloud-only accounts",
        };
      }
      if (d.type !== "Managed") {
        return { ...d, blockedReason: `Not a managed domain (sign-in type ${d.type || "unknown"})` };
      }
      const parent = unmanaged.find((p) => d.name.endsWith(`.${p.name}`));
      return {
        ...d,
        blockedReason: parent
          ? `Subdomain of ${parent.name} (${parent.type === "Federated" ? "federated" : "not managed"})`
          : null,
      };
    })
    .sort((a, b) => Number(b.isInitial) - Number(a.isInitial) || a.name.localeCompare(b.name));
}

/** Everything the account domain is resolved from, as plain values. */
export interface AccountDomainSources {
  isLoading: boolean;
  /** The tenant's record from IDemFlow's backend; null when it could not be read. */
  tenant: { adminAccountDomain?: string; cloudUserDomain?: string } | null;
  tenantError: string | null;
  /** The tenant's verified domains from Graph; null when the read failed. */
  domains: VerifiedDomain[] | null;
  domainsError: string | null;
}

/**
 * The domain a new account of one kind is created on: the configured value,
 * or the initial onmicrosoft.com domain when none is configured. Fails closed
 * — `domain: null` with an `error` naming why, never a fallback — when the
 * tenant's stored setting or its domain list cannot be read, or when the
 * configured domain is not a selectable domain of the tenant (removed, or
 * federated since it was chosen). An unread setting never means "initial".
 */
export function resolveAccountDomain(
  kind: AccountDomainKind,
  src: AccountDomainSources,
): { domain: string | null; error: string | null; isLoading: boolean } {
  const refuse = (error: string) => ({ domain: null, error, isLoading: false });
  if (src.isLoading) return { domain: null, error: null, isLoading: true };
  if (!src.tenant) {
    return refuse(
      `The tenant's account-domain setting could not be read — no account can be created. ${src.tenantError ?? ""}`.trim(),
    );
  }
  if (!src.domains) {
    return refuse(
      `The tenant's verified domains could not be read from Microsoft Graph — no account can be created. ${src.domainsError ?? ""}`.trim(),
    );
  }
  const rows = classifyDomains(src.domains);
  const configured = src.tenant[`${kind}Domain`];
  if (!configured) {
    const initial = rows.find((r) => r.isInitial);
    return initial
      ? { domain: initial.name, error: null, isLoading: false }
      : refuse("The tenant's initial onmicrosoft.com domain is missing from Microsoft Graph's answer — no account can be created.");
  }
  const wanted = configured.toLowerCase();
  const row = rows.find((r) => r.name === wanted);
  if (!row || row.blockedReason) {
    return refuse(
      `The domain ${wanted} is no longer a managed domain of this tenant — no account can be created. Change it in Settings → Governance → Admin Onboarding.`,
    );
  }
  return { domain: row.name, error: null, isLoading: false };
}

/**
 * Join filter terms with `or`, split into as many filters as needed so none
 * exceeds `maxLength` characters. Graph limits a `$filter` by its length, not
 * its number of terms: on `/users` it refused ~10,800 characters with
 * "The $filter is too long" and accepted ~10,500 (verified live 2026-11-02),
 * so 8,000 leaves a margin. The caller runs one request per filter.
 */
export function chunkOrFilter(terms: string[], maxLength = 8000): string[] {
  const chunks: string[] = [];
  let current = "";
  for (const term of terms) {
    const next = current ? `${current} or ${term}` : term;
    if (current && next.length > maxLength) {
      chunks.push(current);
      current = term;
    } else {
      current = next;
    }
  }
  if (current) chunks.push(current);
  return chunks;
}

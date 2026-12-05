import { useQuery } from "@tanstack/react-query";
import { useGraphFetch } from "@/hooks/useGraphFetch";
import { useActiveTenantKey, useTenantContext } from "@/contexts/TenantContext";
import { ORG_READ_SCOPES } from "@/config/authConfig";
import { getErrorMessage } from "@/lib/errors";
import {
  resolveAccountDomain,
  type AccountDomainKind,
  type VerifiedDomain,
} from "@/lib/adminAccounts/accountDomain";

/*
 * The domains new accounts are created on, per tenant and account kind.
 *
 * IDemFlow used to build every UPN on the initial onmicrosoft.com domain. An
 * admin now picks, per tenant, a verified domain for admin accounts and one for
 * cloud-only users (Settings → Governance → Admin Onboarding); absent means the
 * initial domain. Only managed domains can be picked: a federated domain — or a
 * subdomain of one — sends the sign-in to an identity provider that does not
 * know a cloud-only account, a sign-in dead end. The rules live in
 * `lib/adminAccounts/accountDomain.ts`.
 */

/**
 * Every verified domain of the ACTIVE tenant with its sign-in type and the
 * initial/default flags — what the account-domain table in Settings and the
 * create flows classify (`classifyDomains`). `null` while loading or when the
 * read failed; `error` tells the two apart. Re-read when a component using it
 * mounts after the app's 30 s staleTime; a page that stays open keeps its
 * list. That is accepted: Graph itself refuses a UPN on a domain that is no
 * longer verified, and on a federated one without `onPremisesImmutableId`
 * (documented in user-post-users, not verified here).
 */
export function useTenantVerifiedDomains(): {
  domains: VerifiedDomain[] | null;
  error: string | null;
  isLoading: boolean;
} {
  const graphFetch = useGraphFetch();
  const tenantKey = useActiveTenantKey();

  const { data, error, isLoading } = useQuery({
    queryKey: ["tenant-verified-domains-detail", tenantKey],
    queryFn: async () => {
      const response = await graphFetch("/organization?$select=verifiedDomains", { scopes: ORG_READ_SCOPES });
      const body = (await response.json()) as { value?: { verifiedDomains?: VerifiedDomain[] }[] };
      return body.value?.[0]?.verifiedDomains ?? [];
    },
  });

  return {
    domains: data ?? null,
    error: error ? getErrorMessage(error) : null,
    isLoading,
  };
}

/**
 * The domain a new account of `kind` is created on in the active tenant: the
 * value configured in Settings → Governance → Admin Onboarding, or the initial
 * onmicrosoft.com domain when none is. Fails closed — `domain: null` with an
 * `error` naming why — when the tenant's stored settings or its domain list
 * cannot be read, or when the configured domain is no longer selectable. An
 * unread setting never means "initial domain".
 */
export function useAccountDomain(kind: AccountDomainKind): {
  domain: string | null;
  error: string | null;
  isLoading: boolean;
} {
  const { activeTenant, isLoading: tenantsLoading, error: tenantsError } = useTenantContext();
  const { domains, error: domainsError, isLoading: domainsLoading } = useTenantVerifiedDomains();
  return resolveAccountDomain(kind, {
    isLoading: tenantsLoading || domainsLoading,
    // The registry's synthetic home record stands in when the read failed, so
    // a load error means the stored setting is unknown, not "initial".
    tenant: tenantsError ? null : activeTenant,
    tenantError: tenantsError,
    domains,
    domainsError,
  });
}

/**
 * Every verified domain of the HOME tenant, lowercased — for warning when a
 * free-typed recipient of a backend automation lies outside the organisation
 * the mail is sent from. Read only while the home tenant is active: the Graph
 * binding follows the active tenant, and another tenant's domains would warn
 * about the wrong organisation. `null` there, while loading, or when the read
 * fails — callers treat it as "unknown", never as "outside".
 */
export function useVerifiedDomains(): string[] | null {
  const graphFetch = useGraphFetch();
  const { activeTenant } = useTenantContext();
  const inHomeTenant = activeTenant?.isHomeTenant !== false;

  const { data } = useQuery({
    queryKey: ["tenant-verified-domains", activeTenant?.id ?? "home"],
    enabled: inHomeTenant,
    queryFn: async () => {
      const response = await graphFetch("/organization?$select=verifiedDomains", { scopes: ORG_READ_SCOPES });
      const body = (await response.json()) as {
        value?: { verifiedDomains?: VerifiedDomain[] }[];
      };
      return (body.value?.[0]?.verifiedDomains ?? []).map((d) => d.name.toLowerCase());
    },
    staleTime: Infinity,
  });

  return inHomeTenant ? (data ?? null) : null;
}

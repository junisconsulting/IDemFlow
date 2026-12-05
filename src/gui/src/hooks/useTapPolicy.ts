import { useQuery } from "@tanstack/react-query";
import { useGraphFetch } from "@/hooks/useGraphFetch";
import { useTenantContext } from "@/contexts/TenantContext";
import { TAP_POLICY_READ_SCOPES } from "@/config/authConfig";
import { getErrorMessage } from "@/lib/errors";

/** Lifetime bounds of the active tenant's Temporary Access Pass policy. */
export interface TapPolicy {
  /** Whether the TAP authentication method is enabled in the tenant. */
  state: "enabled" | "disabled";
  /** Shortest TAP lifetime (minutes) the tenant policy allows. */
  minimumLifetimeInMinutes: number;
  /** Longest TAP lifetime (minutes) the tenant policy allows. */
  maximumLifetimeInMinutes: number;
}

// Entra platform bounds for a TAP lifetime (10 minutes to 30 days) — used
// when the policy response omits a field, so the Settings card always has a
// usable range to validate against.
const PLATFORM_MIN_MINUTES = 10;
const PLATFORM_MAX_MINUTES = 43200;

/**
 * Reads the active tenant's Temporary Access Pass authentication method
 * policy so Settings → Governance → Admin Onboarding can show and enforce
 * the lifetime range the tenant actually allows.
 *
 * Errors (missing consent, network) are surfaced as a message instead of
 * being thrown — the Settings card degrades to platform bounds; the policy
 * range here is advisory, Entra enforces it authoritatively at TAP creation.
 */
export function useTapPolicy(): {
  policy: TapPolicy | null;
  isLoading: boolean;
  error: string | null;
} {
  const graphFetch = useGraphFetch();
  const { activeTenant } = useTenantContext();

  const { data, isLoading, error } = useQuery({
    // Keyed per tenant so switching the active tenant never shows the
    // previous tenant's policy range.
    queryKey: ["tap-policy", activeTenant?.id ?? "home"],
    // Advisory read: the Settings card degrades to platform bounds and Entra
    // enforces the real range at TAP creation, so a missing consent here is
    // not something the admin needs a popup about. Opted out of the global
    // refusal toast deliberately — see lib/graphErrorToast.ts.
    meta: { silentRefusal: true },
    queryFn: async (): Promise<TapPolicy> => {
      const response = await graphFetch(
        "/policies/authenticationMethodsPolicy/authenticationMethodConfigurations/TemporaryAccessPass",
        { scopes: TAP_POLICY_READ_SCOPES },
      );
      const body = (await response.json()) as {
        state?: string;
        minimumLifetimeInMinutes?: number;
        maximumLifetimeInMinutes?: number;
      };
      return {
        state: body.state === "enabled" ? "enabled" : "disabled",
        minimumLifetimeInMinutes:
          Number(body.minimumLifetimeInMinutes) || PLATFORM_MIN_MINUTES,
        maximumLifetimeInMinutes:
          Number(body.maximumLifetimeInMinutes) || PLATFORM_MAX_MINUTES,
      };
    },
    // The policy is admin-mutable, so re-read after a few minutes.
    staleTime: 5 * 60_000,
  });

  return {
    policy: data ?? null,
    isLoading,
    error: error ? getErrorMessage(error) : null,
  };
}

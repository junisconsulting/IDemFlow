import { TierBadge } from "@/components/tiering/TierBadge";
import { appTier, NO_APP_TIER, type AppPermission } from "@/types/appRegistration";

/**
 * The Tier cell of App Registrations and Enterprise Apps (spec ui-refocus,
 * decisions 7, 8a, 8c): the tier badge of the app's granted application
 * permissions, "—" without any. `undefined` = the grants are still loading
 * ("…"), `null` = their read failed (Unknown) — neither ever reads as "—".
 */
export function AppTierCell({ granted }: { granted: readonly AppPermission[] | null | undefined }) {
  if (granted === undefined) {
    return <span className="animate-pulse text-xs text-muted-foreground">…</span>;
  }
  const tier = granted === null ? undefined : appTier(granted);
  if (tier === "none") {
    return (
      <span className="text-muted-foreground" title="No application permission is granted to this app in this tenant.">
        {NO_APP_TIER}
      </span>
    );
  }
  return <TierBadge tier={tier} />;
}

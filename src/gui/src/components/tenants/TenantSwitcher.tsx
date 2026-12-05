import { Building2 } from "lucide-react";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { DisabledReason } from "@/components/shared/DisabledReason";
import { useTenantContext } from "@/contexts/TenantContext";

/**
 * Active-tenant switcher for the app header.
 *
 * The active tenant determines which tenant every page targets, so the
 * switcher lives in the always-visible header — it doubles as the
 * indicator that tells the admin which tenant a destructive action will
 * hit. Hidden when only the home tenant is connected, so the
 * single-tenant UI is visually unchanged.
 *
 * Switching to an additional delegated tenant that is not signed in yet
 * triggers an interactive popup sign-in.
 *
 * When the tenant registry could not be read, only the home tenant works;
 * the header then says so and why, instead of hiding the switcher as if no
 * other tenant were connected.
 */
export function TenantSwitcher() {
  const {
    tenants,
    activeTenant,
    error,
    setActiveTenantId,
    signInTenant,
    isTenantSignedIn,
  } = useTenantContext();

  if (error && tenants.length <= 1) {
    return (
      <DisabledReason
        reason={`Connected tenants could not be read, so only the home tenant is available. ${error}`}
      >
        <span className="flex h-9 items-center gap-1.5 rounded-md border px-3 text-sm text-muted-foreground">
          <Building2 className="h-4 w-4 shrink-0" />
          Home tenant only
        </span>
      </DisabledReason>
    );
  }

  // Nothing to switch between until a second tenant is connected.
  if (tenants.length <= 1) return null;

  const handleChange = async (id: string) => {
    setActiveTenantId(id);
    const target = tenants.find((t) => t.id === id);
    // Switching to an additional tenant that is not signed in yet
    // triggers an interactive popup sign-in.
    if (target && !target.isHomeTenant && !isTenantSignedIn(id)) {
      try {
        await signInTenant(id);
      } catch {
        // Admin dismissed the sign-in popup — the tenant stays selected
        // but unauthenticated; pages will prompt to connect it.
      }
    }
  };

  return (
    <Select value={activeTenant?.id ?? ""} onValueChange={handleChange}>
      <SelectTrigger className="h-9 w-[210px]" aria-label="Active tenant">
        <Building2 className="mr-1.5 h-4 w-4 shrink-0 text-muted-foreground" />
        <SelectValue placeholder="Select tenant" />
      </SelectTrigger>
      <SelectContent>
        {tenants.map((tenant) => (
          <SelectItem key={tenant.id} value={tenant.id}>
            {tenant.displayName}
            {tenant.isHomeTenant ? " (Home)" : ""}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

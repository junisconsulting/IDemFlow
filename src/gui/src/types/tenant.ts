import type { CloudId } from "@/config/clouds";

/**
 * Domain types for the multi-tenant connector.
 *
 * IDemFlow connects additional Entra ID tenants alongside the original
 * "home" tenant it was installed against. Each connected tenant has its
 * own dedicated single-tenant app registration (created inside that
 * tenant) — there is intentionally no multi-tenant app registration, so
 * the blast radius of any one credential is exactly one tenant.
 *
 * Every tenant is used DELEGATED — the signed-in admin's own Entra role
 * is the authorization boundary. The previous app-only credential layer
 * was removed alongside the self-built drift snapshot engine, so no
 * per-tenant secret is required.
 */

/**
 * A tenant connected to IDemFlow, as exposed to the browser.
 *
 * Pure delegated model — no credential material, no `hasCredential`
 * flag, no `secretRef`. Anything the tool does in this tenant runs with
 * the admin's own delegated sign-in.
 */
export interface ConnectedTenant {
  /** Entra tenant GUID — the primary key. */
  id: string;
  /** Admin-facing display name. */
  displayName: string;
  /** Sovereign cloud this tenant lives in. */
  cloud: CloudId;
  /**
   * Client ID of the app registration created IN THIS TENANT. Every
   * tenant has its own dedicated single-tenant app registration; it
   * serves the delegated browser sign-in.
   */
  clientId: string;
  /** True for the original "Prod" tenant IDemFlow was installed against. */
  isHomeTenant: boolean;
  /** Whether IDemFlow should actively use this tenant. */
  enabled: boolean;
  /** ISO timestamp the tenant was added. */
  createdAt: string;
  /**
   * Verified domain new admin accounts are created on (Settings → Governance →
   * Admin Onboarding). Absent = the tenant's initial onmicrosoft.com domain.
   */
  adminAccountDomain?: string;
  /** Verified domain new cloud-only users are created on. Absent = the initial domain. */
  cloudUserDomain?: string;
}

/** Fields accepted when adding a new tenant connection. */
export interface NewTenantInput {
  id: string;
  displayName: string;
  cloud: CloudId;
  clientId: string;
}

/** Fields accepted when editing an existing tenant connection. */
export interface TenantUpdateInput {
  displayName?: string;
  clientId?: string;
  enabled?: boolean;
  /** "" clears the value, so the initial domain applies again. */
  adminAccountDomain?: string;
  cloudUserDomain?: string;
}

import { createContext, useContext, useState, useEffect, useCallback } from "react";
import type { ReactNode } from "react";
import { adminFetch } from "@/lib/adminApi";
import { readServerConfig, serverConfigHold, type ServerConfigState } from "@/lib/serverConfig";
import type { GroupNamingConvention } from "@/types/group";
import type { CaNamingSchema } from "@/types/caGovernance";

// ── Types ──────────────────────────────────────────────────────────────

/**
 * Possible backend authentication modes for sending notification emails
 * and running automations.
 *
 * - "managed-identity": server-acquired token via Azure Managed Identity
 * - "app-registration": server-acquired token via OAuth2 client credentials
 * - "delegated": frontend forwards the signed-in admin's user token. Test
 *   only — scheduled runs are skipped because there is no token when the
 *   admin is not signed in.
 * - "none": notifications and automation runs are disabled
 */
export type BackendAuthMode = "managed-identity" | "app-registration" | "delegated" | "none";

/** A required tag definition for App Registration creation */
export interface RequiredTag {
  /** Tag key (e.g., "environment", "team", "cost-center") */
  key: string;
  /** Optional list of allowed values — empty means free-text */
  allowedValues: string[];
}

/**
 * Tenant-wide naming conventions configurable by the Identity Admin.
 *
 * Admin-account suffixes are wired end-to-end (creation, detection,
 * search filtering). The security-group and Conditional Access conventions
 * are full override objects, or null for "use the shipped recommendation" —
 * see `lib/naming.ts` and `lib/eam/caNaming.ts` for those defaults.
 */
export interface NamingConventions {
  adminAccount: {
    /**
     * UPN suffix list. The FIRST entry is used when creating new admin
     * accounts. ALL entries are used for detection (Graph endsWith
     * filters, search exclusions, account-category classification), so
     * tenants can migrate from a legacy suffix without orphaning
     * existing accounts.
     */
    suffixes: string[];
  };
  externalAccount: {
    /**
     * UPN prefix marking an account that belongs to an external employee,
     * prepended with a period (e.g. "external" →
     * external.max.mustermann_admin@…). Empty string means the tenant has
     * not opted in — the creation form disables the external toggle.
     */
    prefix: string;
  };
  /**
   * Security-group naming convention, or null to follow
   * DEFAULT_GROUP_NAMING_CONVENTION. Null rather than a stored copy so a
   * tenant that never customised keeps receiving improvements to the
   * shipped recommendation. Read through `useGroupNamingConvention()`.
   */
  securityGroup: GroupNamingConvention | null;
  /**
   * Conditional Access policy-name schema, or null to follow
   * DEFAULT_CA_NAMING_SCHEMA. Instance-wide, not per tenant: MSP is out of
   * scope, and several tenants of one organization share the convention.
   */
  conditionalAccess: CaNamingSchema | null;
}

export interface AppSettings {
  /** Backend notification auth mode — configurable via Settings page */
  backendAuthMode: BackendAuthMode;
  /** Whether the backend supports sending notifications */
  notificationsEnabled: boolean;
  /** Master switch for unattended scheduled automation runs (default off) */
  schedulerEnabled: boolean;
  /** Whether the Groups page also queries on-premises synced groups
   *  (default off — synced groups usually can't be edited from the cloud,
   *  skipping them saves Graph calls). Instance-wide, server-persisted. */
  includeOnPremSyncedGroups: boolean;
  /** Whether the Groups page also queries Microsoft 365 (Unified) groups
   *  (default off — Teams-heavy tenants have thousands, and each one costs
   *  enrichment calls). Instance-wide, server-persisted. */
  includeM365Groups: boolean;
  /** Shared mailbox address for sending notification emails */
  notificationMailbox: string;
  /** App Registration Client ID (only for app-registration mode) */
  backendClientId: string;
  /** Whether a client secret is stored on the server (never expose the actual secret) */
  hasClientSecret: boolean;
  /** The secret comes from the server's BACKEND_CLIENT_SECRET env var, which wins over the Settings field */
  clientSecretFromEnv?: boolean;
  /** The client id comes from BACKEND_CLIENT_ID, which wins over the Settings field */
  clientIdFromEnv?: boolean;
  /** Numeric App ID of the Tenant Documentation job's GitHub App (empty = none) */
  githubAppId: string;
  /** Whether the GitHub App's private key is stored on the server (the key itself never leaves it) */
  hasGithubAppPrivateKey: boolean;
  /** BACKEND_GITHUB_APP_ID / BACKEND_GITHUB_APP_PRIVATE_KEY win over, and lock, their Settings fields */
  githubAppIdFromEnv?: boolean;
  githubAppPrivateKeyFromEnv?: boolean;
  /** Whether the Anthropic API key for the tenant documentation's illustrations is stored (the key itself never leaves the server) */
  hasAnthropicApiKey: boolean;
  /** BACKEND_ANTHROPIC_API_KEY wins over, and locks, the Settings field */
  anthropicApiKeyFromEnv?: boolean;
  /**
   * Optional client/app ID of a user-assigned managed identity attached
   * to the host running IDemFlow. Empty string means "use the
   * system-assigned managed identity" — the default Azure behaviour when
   * no client_id is forwarded to the IDENTITY_ENDPOINT. Setting a value
   * lets the admin disambiguate when several managed identities are
   * bound to the same host (App Service, Container App, VM).
   */
  managedIdentityClientId: string;

  // ── Email signature ────────────────────────────────────────
  // Display name of the team that signs every notification mail's
  // closing ("Thank you for your cooperation, <teamName>") and that
  // {{teamName}} resolves to in every template body. Empty string
  // falls back to "IAM Team" at render time on the server.
  /** Team name shown in the email closing + injected wherever a
   *  template body references {{teamName}}. */
  teamName: string;

  // ── IT Service Contacts ────────────────────────────────────
  // Optional channels rendered into the notification mail footer via the
  // `{{contactBlock}}` template variable. Each is independent — empty
  // fields disappear from the rendered block; all four empty hides the
  // block entirely so the email falls back to the generic "reach out to
  // the IAM team" line.
  /** ITSM portal URL: open an incident */
  itsmIncidentUrl: string;
  /** ITSM portal URL: submit a change request */
  itsmChangeUrl: string;
  /** Microsoft Teams support channel deep-link */
  teamsSupportUrl: string;
  /** Service desk phone number (rendered as tel: link in mails) */
  serviceDeskPhone: string;
  /**
   * Dry-Run Preview recipients — newline/comma/semicolon separated list
   * of mail addresses that receive preview copies of notification mails
   * when an automation executes in Dry Run mode with the per-automation
   * opt-in `sendDryRunPreview` flag set. Used primarily in app-reg /
   * managed-identity modes where the scheduler has no "signed-in admin"
   * to fall back on. Empty string disables the feature globally.
   */
  dryRunPreviewRecipients: string;
  /**
   * IDemFlow URL — the address this instance is reached at (absolute
   * http(s), no trailing slash). The Permission Watch mails build their
   * links back into IDemFlow from it; empty leaves those links out.
   */
  idemflowUrl: string;

  // ── Customer Branding ──────────────────────────────────────
  // Optional white-label assets used by the GUI sidebar/login splash
  // and the notification mail header. Empty values disable branding —
  // the bundled product mark renders instead and mails ship without a
  // logo block.
  /** HTTPS URL to the customer's logo (transparent PNG recommended) */
  customerLogoUrl: string;
  /** Accessible alt text for screen readers and image-blocked mails */
  customerLogoAltText: string;
  /** Render width in px, computed client-side from the image's natural aspect ratio */
  customerLogoWidth: number;
  /** Render height in px, fixed at 40 in the current MVP */
  customerLogoHeight: number;

  // ── Mail Branding ──────────────────────────────────────────
  // Visual tokens admins set in Settings → Mail Branding so notification
  // mails follow corporate identity. Each is optional — empty string
  // means "use the shipped default" (resolved server-side via
  // notification-templates.cjs::buildBrandVariables). `brandResolved`
  // surfaces the effective values (config or default) so the UI can
  // show what colour actually applies without re-deriving the
  // fallback logic on the client.
  /** Primary brand colour (CTA buttons, primary links). Empty = default */
  brandPrimary: string;
  /** Soft tint of primary used as the background of primary callouts */
  brandPrimarySoftBg: string;
  /** Page canvas behind the mail card */
  brandPageBg: string;
  /** Inner card background */
  brandCardBg: string;
  /** CSS font-family stack for h2/h3 (must include mail-safe fallbacks) */
  brandHeadingFont: string;
  /** CSS font-family stack for body text (must include mail-safe fallbacks) */
  brandBodyFont: string;
  /** Corner radius in px (Outlook desktop renders as square) */
  brandCardRadius: number;
  /** Structural table/block background color */
  brandTableBg: string;
  /** Border/divider color for tables, HR, card outline */
  brandBorderColor: string;
  /** Effective brand tokens — config value or shipped default per field.
   *  Populated server-side so the UI can read the actual colour applied
   *  to mails without duplicating the fallback logic. */
  brandResolved: {
    brandPrimary: string;
    brandPrimarySoftBg: string;
    brandPageBg: string;
    brandCardBg: string;
    brandHeadingFont: string;
    brandBodyFont: string;
    brandCardRadius: string;
    brandTableBg: string;
    brandBorderColor: string;
  };

  // ── App Registration Governance ─────────────────────────────────────
  /** Whether the Purpose field is required when creating an App Registration */
  appRegRequirePurpose: boolean;
  /** Whether an Owner is required when creating an App Registration */
  appRegRequireOwner: boolean;
  /** Whether the Description field is required when creating an App Registration */
  appRegRequireDescription: boolean;
  /** Whether the service management reference (CMDB) is required on an App Registration */
  appRegRequireServiceManagementReference: boolean;
  /** Tags that must be filled in during App Registration creation */
  appRegRequiredTags: RequiredTag[];
  /** IDemFlow's own apps (lower-cased appIds, server-derived): the lists block disabling and deleting them.
   *  `null` until the server config is read: unknown, so the lists block those actions on every app. */
  ownAppIds: string[] | null;

  // ── Admin Onboarding ────────────────────────────────────────────────
  /** Lifetime (minutes) of the Temporary Access Pass issued during
   *  admin-account onboarding. Server-persisted; the tenant's TAP policy
   *  is the hard cap enforced by Entra at TAP creation time. */
  tapLifetimeMinutes: number;

  // ── Naming Conventions ──────────────────────────────────────────────
  /** Tenant-wide naming conventions for admin accounts, groups, app registrations. */
  namingConventions: NamingConventions;
}

interface SettingsContextValue {
  settings: AppSettings;
  /** Whether `settings` holds this instance's config yet, or still the shipped defaults. */
  serverConfig: ServerConfigState;
  /** Why a create action that applies the instance's governance must wait; null once loaded. */
  configHold: string | null;
  updateSettings: (patch: Partial<AppSettings>) => void;
  /** Persist naming conventions to the backend server. */
  saveNamingConventions: (conventions: NamingConventions) => Promise<void>;
  /** Save notification config to the backend server */
  saveNotificationConfig: (config: NotificationConfigInput) => Promise<void>;
  /** Persist one or more Groups data-scope toggles. */
  saveGroupsDataScope: (patch: GroupsDataScopePatch) => Promise<void>;
}

/** Which group kinds the Groups page queries — persisted server-side. */
export interface GroupsDataScopePatch {
  includeOnPremSyncedGroups?: boolean;
  includeM365Groups?: boolean;
}

/** Payload accepted by PUT /api/config for the notification settings. */
export interface NotificationConfigInput {
  backendAuthMode: BackendAuthMode;
  notificationMailbox: string;
  backendClientId?: string;
  backendClientSecret?: string;
  githubAppId?: string;
  githubAppPrivateKey?: string;
  /** A new Anthropic API key; null removes the stored one, absent or empty keeps it */
  anthropicApiKey?: string | null;
  managedIdentityClientId?: string;
  schedulerEnabled?: boolean;
  teamName?: string;
  itsmIncidentUrl?: string;
  itsmChangeUrl?: string;
  teamsSupportUrl?: string;
  serviceDeskPhone?: string;
  dryRunPreviewRecipients?: string;
  idemflowUrl?: string;
  customerLogoUrl?: string;
  customerLogoAltText?: string;
  customerLogoWidth?: number;
  customerLogoHeight?: number;
  brandPrimary?: string;
  brandPrimarySoftBg?: string;
  brandPageBg?: string;
  brandCardBg?: string;
  brandHeadingFont?: string;
  brandBodyFont?: string;
  brandCardRadius?: number;
  brandTableBg?: string;
  brandBorderColor?: string;
  tapLifetimeMinutes?: number;
  appRegRequirePurpose?: boolean;
  appRegRequireOwner?: boolean;
  appRegRequireDescription?: boolean;
  appRegRequireServiceManagementReference?: boolean;
  appRegRequiredTags?: RequiredTag[];
}

// ── Defaults ───────────────────────────────────────────────────────────

const defaultSettings: AppSettings = {
  backendAuthMode: "none",
  notificationsEnabled: false,
  schedulerEnabled: false,
  includeOnPremSyncedGroups: false,
  includeM365Groups: false,
  notificationMailbox: "",
  backendClientId: "",
  hasClientSecret: false,
  githubAppId: "",
  hasGithubAppPrivateKey: false,
  hasAnthropicApiKey: false,
  managedIdentityClientId: "",
  teamName: "",
  itsmIncidentUrl: "",
  itsmChangeUrl: "",
  teamsSupportUrl: "",
  serviceDeskPhone: "",
  dryRunPreviewRecipients: "",
  idemflowUrl: "",
  customerLogoUrl: "",
  customerLogoAltText: "",
  customerLogoWidth: 0,
  customerLogoHeight: 0,
  // Mail branding — empty strings mean "use shipped default"; the
  // brandResolved snapshot below is overwritten by the server response
  // on first /api/config load with the actually effective values.
  brandPrimary: "",
  brandPrimarySoftBg: "",
  brandPageBg: "",
  brandCardBg: "",
  brandHeadingFont: "",
  brandBodyFont: "",
  brandCardRadius: 0,
  brandTableBg: "",
  brandBorderColor: "",
  brandResolved: {
    brandPrimary: "#0066cc",
    brandPrimarySoftBg: "#f0f7ff",
    brandPageBg: "#f4f6f8",
    brandCardBg: "#ffffff",
    brandHeadingFont: "'Segoe UI Light',Arial,sans-serif",
    brandBodyFont: "Arial,sans-serif",
    brandCardRadius: "6",
    brandTableBg: "#f1f5f9",
    brandBorderColor: "#cbd5e1",
  },
  appRegRequirePurpose: true,
  appRegRequireOwner: true,
  appRegRequireDescription: true,
  appRegRequireServiceManagementReference: false,
  appRegRequiredTags: [],
  ownAppIds: null,
  // Onboarding TAP lifetime — 480 min (8 h) matches the Entra default
  // TAP policy maximum; overwritten by the server config on load.
  tapLifetimeMinutes: 480,
  namingConventions: {
    // Generic default seed so the app works out of the box. Each customer
    // replaces this with their own suffix(es) in Settings → Naming
    // Conventions on first visit; the configured value is always preferred.
    adminAccount: { suffixes: ["_admin"] },
    // Empty = external marking disabled until the admin configures a prefix.
    externalAccount: { prefix: "" },
    // null = follow the shipped recommendation (lib/naming.ts,
    // lib/eam/caNaming.ts). Only a deliberate customisation stores an object.
    securityGroup: null,
    conditionalAccess: null,
  },
};

// ── Server config response type + merge helper ─────────────────────────
//
// `/api/config` returns the full notification config plus the
// brand-resolved snapshot. The shape is identical for initial-load and
// post-save round-trips, so both call sites use applyServerConfig() to
// project the response onto AppSettings — keeps the field list in one
// place and prevents drift when new server-only fields are added.

interface ServerConfigResponse {
  backendAuthMode: BackendAuthMode;
  notificationsEnabled: boolean;
  schedulerEnabled?: boolean;
  includeOnPremSyncedGroups?: boolean;
  includeM365Groups?: boolean;
  notificationMailbox: string;
  backendClientId: string;
  hasClientSecret: boolean;
  clientSecretFromEnv?: boolean;
  clientIdFromEnv?: boolean;
  githubAppId?: string;
  hasGithubAppPrivateKey?: boolean;
  githubAppIdFromEnv?: boolean;
  githubAppPrivateKeyFromEnv?: boolean;
  hasAnthropicApiKey?: boolean;
  anthropicApiKeyFromEnv?: boolean;
  managedIdentityClientId?: string;
  teamName?: string;
  itsmIncidentUrl?: string;
  itsmChangeUrl?: string;
  teamsSupportUrl?: string;
  serviceDeskPhone?: string;
  dryRunPreviewRecipients?: string;
  idemflowUrl?: string;
  customerLogoUrl?: string;
  customerLogoAltText?: string;
  customerLogoWidth?: number;
  customerLogoHeight?: number;
  brandPrimary?: string;
  brandPrimarySoftBg?: string;
  brandPageBg?: string;
  brandCardBg?: string;
  brandHeadingFont?: string;
  brandBodyFont?: string;
  brandCardRadius?: number;
  brandTableBg?: string;
  brandBorderColor?: string;
  brandResolved: AppSettings["brandResolved"];
  namingConventions: NamingConventions;
  tapLifetimeMinutes?: number;
  appRegRequirePurpose?: boolean;
  appRegRequireOwner?: boolean;
  appRegRequireDescription?: boolean;
  appRegRequireServiceManagementReference?: boolean;
  appRegRequiredTags: RequiredTag[];
  ownAppIds?: string[];
}

/** Server string fields projected verbatim onto AppSettings (empty = unset). */
const SERVER_STRING_KEYS = [
  "notificationMailbox",
  "backendClientId",
  "githubAppId",
  "managedIdentityClientId",
  "teamName",
  "itsmIncidentUrl",
  "itsmChangeUrl",
  "teamsSupportUrl",
  "serviceDeskPhone",
  "dryRunPreviewRecipients",
  "idemflowUrl",
  "customerLogoUrl",
  "customerLogoAltText",
  "brandPrimary",
  "brandPrimarySoftBg",
  "brandPageBg",
  "brandCardBg",
  "brandHeadingFont",
  "brandBodyFont",
  "brandTableBg",
  "brandBorderColor",
] as const;

function applyServerConfig(config: ServerConfigResponse): Partial<AppSettings> {
  const patch: Partial<AppSettings> = {
    backendAuthMode: config.backendAuthMode,
    notificationsEnabled: config.notificationsEnabled,
    schedulerEnabled: config.schedulerEnabled === true,
    includeOnPremSyncedGroups: config.includeOnPremSyncedGroups === true,
    includeM365Groups: config.includeM365Groups === true,
    hasClientSecret: config.hasClientSecret || false,
    clientSecretFromEnv: config.clientSecretFromEnv === true,
    clientIdFromEnv: config.clientIdFromEnv === true,
    hasGithubAppPrivateKey: config.hasGithubAppPrivateKey === true,
    githubAppIdFromEnv: config.githubAppIdFromEnv === true,
    githubAppPrivateKeyFromEnv: config.githubAppPrivateKeyFromEnv === true,
    hasAnthropicApiKey: config.hasAnthropicApiKey === true,
    anthropicApiKeyFromEnv: config.anthropicApiKeyFromEnv === true,
    customerLogoWidth: Number(config.customerLogoWidth) || 0,
    customerLogoHeight: Number(config.customerLogoHeight) || 0,
    brandCardRadius: Number(config.brandCardRadius) || 0,
    // || 480 (not || 0): zero is no valid TAP lifetime.
    tapLifetimeMinutes: Number(config.tapLifetimeMinutes) || 480,
    brandResolved: config.brandResolved,
    namingConventions: config.namingConventions,
    // App Registration governance — the requirement switches default to true.
    appRegRequirePurpose: config.appRegRequirePurpose !== false,
    appRegRequireOwner: config.appRegRequireOwner !== false,
    appRegRequireDescription: config.appRegRequireDescription !== false,
    // Off unless stored on: a tenant without a CMDB must still be able to create apps.
    appRegRequireServiceManagementReference: config.appRegRequireServiceManagementReference === true,
    appRegRequiredTags: config.appRegRequiredTags,
    ownAppIds: config.ownAppIds ?? null,
  };
  for (const key of SERVER_STRING_KEYS) {
    patch[key] = config[key] || "";
  }
  return patch;
}

// ── Context ────────────────────────────────────────────────────────────

const SettingsContext = createContext<SettingsContextValue | null>(null);

export function SettingsProvider({ children }: { children: ReactNode }) {
  const [settings, setSettings] = useState<AppSettings>(defaultSettings);

  const [serverConfig, setServerConfig] = useState<ServerConfigState>({ status: "loading" });
  const configHold = serverConfigHold(serverConfig);

  /** Read this instance's config (GET /api/config, behind the sign-in gate,
   *  hence adminFetch) and apply it only when the backend answered with it.
   *  A refusal leaves the settings as they were and says why. After a save
   *  (`saved` = the fields it sent), a failed re-read applies those fields
   *  and stays loaded: the save succeeded, so they are the instance's values. */
  const loadServerConfig = useCallback(async (saved?: Partial<AppSettings>) => {
    const read = await readServerConfig<ServerConfigResponse>(() => adminFetch("/api/config"));
    if (read.ok) {
      setSettings((prev) => ({ ...prev, ...applyServerConfig(read.config) }));
      setServerConfig({ status: "loaded" });
    } else if (saved) {
      setSettings((prev) => ({ ...prev, ...saved }));
    } else {
      setServerConfig({ status: "unreadable", message: read.message });
    }
  }, []);

  // This provider mounts inside AuthGuard, i.e. once the admin is signed in.
  useEffect(() => {
    void loadServerConfig();
  }, [loadServerConfig]);

  // While unreadable, every governance action holds: re-read every 10 s on its
  // own, so a backend restart or a 502 during start-up needs no full reload.
  // Each failed read sets a new state object, which re-arms this timer.
  useEffect(() => {
    if (serverConfig.status !== "unreadable") return;
    const timer = setTimeout(() => void loadServerConfig(), 10_000);
    return () => clearTimeout(timer);
  }, [serverConfig, loadServerConfig]);

  const updateSettings = useCallback((patch: Partial<AppSettings>) => {
    setSettings((prev) => ({ ...prev, ...patch }));
  }, []);

  /** Persist notification config to the backend server via PUT /api/config */
  const saveNotificationConfig = useCallback(async (config: NotificationConfigInput) => {
    // The Settings forms send unchanged fields back from `settings`; while
    // those are still the shipped defaults, a save would overwrite the real ones.
    if (configHold) throw new Error(configHold);
    const res = await adminFetch("/api/config", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(config),
    });
    if (!res.ok) {
      // Surface server-side validation errors (e.g. non-https logo URL)
      let message = "Failed to save notification config";
      try {
        const data = await res.json();
        if (data?.error) message = data.error;
      } catch {
        // Body wasn't JSON — fall back to generic message
      }
      throw new Error(message);
    }

    // Re-read the config to get the server's canonical state. The fallback is
    // what the backend merged (JSON drops undefined fields), minus the secret,
    // which settings only mirror as hasClientSecret, the GitHub App key,
    // mirrored as hasGithubAppPrivateKey, and the Anthropic key (hasAnthropicApiKey).
    const { backendClientSecret, githubAppPrivateKey, anthropicApiKey, ...fields } = config;
    const sent: Partial<AppSettings> = JSON.parse(JSON.stringify(fields));
    if (backendClientSecret) sent.hasClientSecret = true;
    if (githubAppPrivateKey) sent.hasGithubAppPrivateKey = true;
    if (anthropicApiKey === null) sent.hasAnthropicApiKey = false;
    else if (anthropicApiKey?.trim()) sent.hasAnthropicApiKey = true;
    await loadServerConfig(sent);
  }, [configHold, loadServerConfig]);

  /** Persist naming conventions via PUT /api/config.
   *  Uses the same endpoint as other server-only settings — the backend
   *  merges the partial payload into its persisted config and returns the
   *  canonical state, which is then projected back into AppSettings. */
  const saveNamingConventions = useCallback(async (conventions: NamingConventions) => {
    if (configHold) throw new Error(configHold);
    const res = await adminFetch("/api/config", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ namingConventions: conventions }),
    });
    if (!res.ok) {
      let message = "Failed to save naming conventions";
      try {
        const data = await res.json();
        if (data?.error) message = data.error;
      } catch {
        // body was not JSON
      }
      throw new Error(message);
    }

    await loadServerConfig({ namingConventions: conventions });
  }, [configHold, loadServerConfig]);

  /** Persist the Groups data-scope toggles via PUT /api/config.
   *  Same partial-merge endpoint as the other server-only settings — the
   *  backend keeps every other field and returns the canonical state.
   *  These two keys are the documented exemption from the IDemFlow-Admin
   *  gate (server.cjs::OPERATOR_CONFIG_KEYS) because the Groups page writes
   *  them for every admin — a body of only these needs IDemFlow Operator
   *  instead, so this still goes through adminFetch, which attaches the ID
   *  token. */
  const saveGroupsDataScope = useCallback(async (patch: GroupsDataScopePatch) => {
    if (configHold) throw new Error(configHold);
    const res = await adminFetch("/api/config", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(patch),
    });
    if (!res.ok) {
      let message = "Failed to save the groups data scope";
      try {
        const data = await res.json();
        if (data?.error) message = data.error;
      } catch {
        // body was not JSON
      }
      throw new Error(message);
    }

    await loadServerConfig(patch);
  }, [configHold, loadServerConfig]);

  return (
    <SettingsContext.Provider
      value={{
        settings,
        serverConfig,
        configHold,
        updateSettings,
        saveNamingConventions,
        saveNotificationConfig,
        saveGroupsDataScope,
      }}
    >
      {children}
    </SettingsContext.Provider>
  );
}

export function useSettings() {
  const ctx = useContext(SettingsContext);
  if (!ctx) throw new Error("useSettings must be used within a SettingsProvider");
  return ctx;
}

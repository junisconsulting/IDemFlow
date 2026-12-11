/**
 * Settings export / import — the pure half.
 *
 * Lets an admin carry a fully configured IDemFlow instance over to a new
 * one: mail branding and colours, team name, IT service contacts, naming
 * conventions, App-Registration governance, TAP lifetime, the mail
 * templates they edited, their automations, baseline posture overrides,
 * connected tenants, each tenant's account domains and the customer
 * logo — one JSON file, two buttons.
 *
 * Everything here is pure: build an envelope from already-fetched API
 * responses, parse and validate a file an admin picked. The HTTP calls
 * live in the component, so these rules stay unit-testable.
 *
 * WHAT IS NOT IN THE FILE, and why:
 *  - `backendClientSecret` — never leaves the server. `GET /api/config`
 *    already reduces it to a `hasClientSecret` flag, so an export built
 *    from that response cannot carry it. The admin re-enters it once.
 *  - `githubAppPrivateKey` — the same rule: GET returns only
 *    `hasGithubAppPrivateKey` (GitHub spec 12). The App ID does travel.
 *  - `anthropicApiKey` — the same rule: GET returns only
 *    `hasAnthropicApiKey` (Anthropic key spec 11).
 *  - `foundryApiKey` — the same rule: GET returns only
 *    `hasFoundryApiKey` (Foundry key spec 4).
 *  - Derived fields (`brandResolved`, `notificationsEnabled`,
 *    `clientSecretFromEnv`, `clientIdFromEnv`, `githubAppIdFromEnv`,
 *    `githubAppPrivateKeyFromEnv`, `anthropicApiKeyFromEnv`, `foundryApiKeyFromEnv`,
 *    `ownAppIds`) — the
 *    server recomputes them from the values that ARE exported, or from its
 *    own environment.
 *  - Runtime state (automation ids, run history, last/next run) — that is
 *    what an instance did, not how it is configured.
 *  - Templates the admin never touched — they ship with the code, and
 *    leaving them out lets future template improvements reach the new
 *    instance instead of being pinned to the exporting version.
 *  - The home tenant's record — a fresh instance bootstraps its own. Its
 *    account domains do travel, in `accountDomains`.
 */

import type { Automation } from "@/types/automation";
import type { NotificationTemplate } from "@/types/notificationTemplate";
import type { ConnectedTenant } from "@/types/tenant";

/** File format version. Bump only on a breaking shape change. */
export const BACKUP_VERSION = 1;

/**
 * Config keys that must never reach the file.
 *
 * `backendClientSecret` cannot appear here today — the server strips it
 * before the browser ever sees it — but it is listed anyway so a future
 * change to `GET /api/config` cannot silently turn every export into a
 * credential leak.
 */
const CONFIG_DENY_KEYS = new Set([
  "backendClientSecret",
  "hasClientSecret",
  "clientSecretFromEnv",
  "clientIdFromEnv",
  "githubAppPrivateKey",
  "hasGithubAppPrivateKey",
  "githubAppIdFromEnv",
  "githubAppPrivateKeyFromEnv",
  "anthropicApiKey",
  "hasAnthropicApiKey",
  "anthropicApiKeyFromEnv",
  "foundryApiKey",
  "hasFoundryApiKey",
  "foundryApiKeyFromEnv",
  "notificationsEnabled",
  "brandResolved",
  "ownAppIds",
]);

/** Automation fields that describe a past run, not a configuration. */
const AUTOMATION_RUNTIME_KEYS = new Set([
  "id",
  "createdAt",
  "lastRunAt",
  "lastRunStatus",
  "nextRunAt",
  "statusBeforeRun",
  // What the baseline drift report saw last — an imported copy starts fresh.
  "driftState",
  // Its last result, written by its runs only (spec drift-signal, decision 2a).
  "driftResult",
  // The T0 Rights Watch's record and holder list, written by its runs only (spec t0-rights-watch, decision 11).
  "t0WatchResult",
  "t0WatchHolders",
  // The run in progress when the file was made; an imported job is not running.
  "currentRun",
]);

/** One exported mail template — only the admin-authored parts. */
export interface BackupTemplate {
  key: string;
  subject: string;
  content: NotificationTemplate["content"];
  documentUrl: string;
  faqUrl: string;
}

/** One exported automation. Configuration only, always disabled. */
export type BackupAutomation = Omit<
  Automation,
  "id" | "createdAt" | "lastRunAt" | "lastRunStatus" | "nextRunAt"
>;

/**
 * The posture-overrides store. Both slices are optional: the endpoint
 * replaces only the ones it receives, so an absent slice means "leave the
 * target's alone" — which is what an export with nothing to say must send.
 */
export interface BackupPostureOverrides {
  version?: number;
  overrides?: Record<string, unknown>;
  activePostures?: Record<string, string>;
}

/** One exported tenant connection. No credential material exists to omit. */
export interface BackupTenant {
  id: string;
  displayName: string;
  cloud: ConnectedTenant["cloud"];
  clientId: string;
  enabled: boolean;
}

/** The domains new admin accounts and cloud-only users of one tenant get. */
export type BackupAccountDomains = Pick<ConnectedTenant, "adminAccountDomain" | "cloudUserDomain">;

/** The exported file. */
export interface SettingsBackup {
  idemflow: {
    version: number;
    exportedAt: string;
    appVersion: string;
  };
  config: Record<string, unknown>;
  notificationTemplates: BackupTemplate[];
  automations: BackupAutomation[];
  postureOverrides: BackupPostureOverrides;
  /**
   * Per-tenant Conditional Access governance: approved policy
   * snapshots, declared break-glass accounts, naming schema overrides.
   * Optional so a file written before this section existed still
   * imports.
   */
  caGovernance?: BackupCaGovernance;
  tenants: BackupTenant[];
  /**
   * Per-tenant account domains (Settings → Governance → Admin Onboarding),
   * keyed by tenant id — the home tenant included, unlike `tenants`.
   * Optional so a file written before this section existed still imports.
   */
  accountDomains?: Record<string, BackupAccountDomains>;
  /**
   * The customer logo file, Base64, as GET /api/branding/logo serves it.
   * Unlike every other section, absent does NOT mean "leave the target
   * alone": the import removes the instance's logo, so the instance
   * matches the backup (customer-logo-upload spec, decision 18). A file
   * written before this section existed therefore removes the logo too.
   */
  customerLogo?: string;
}

/** The ca-governance.json envelope, keyed by tenant id. */
export interface BackupCaGovernance {
  version?: number;
  tenants?: Record<string, unknown>;
}

/** Everything the export needs, as the API endpoints return it. */
export interface BackupSources {
  config: Record<string, unknown>;
  templates: Record<string, NotificationTemplate>;
  automations: Automation[];
  postureOverrides: BackupPostureOverrides;
  caGovernance: BackupCaGovernance;
  tenants: ConnectedTenant[];
  /** The stored logo as Base64, or null when the instance has none. */
  customerLogo: string | null;
  appVersion: string;
}

/** Build the export file from already-fetched API responses. */
export function buildBackup(src: BackupSources): SettingsBackup {
  const config: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(src.config)) {
    if (!CONFIG_DENY_KEYS.has(key)) config[key] = value;
  }

  // Export a template when the admin edited it (`isCustomized`, derived
  // server-side by diffing subject + content against the shipped default)
  // or pointed it at a tenant-specific link. The links sit outside that
  // comparison on purpose, so they need their own check — otherwise a
  // template whose only change is a document URL would be dropped.
  const notificationTemplates = Object.values(src.templates)
    .filter((tpl) => tpl.isCustomized || tpl.documentUrl || tpl.faqUrl)
    .map((tpl) => ({
      key: tpl.key,
      subject: tpl.subject,
      content: tpl.content,
      documentUrl: tpl.documentUrl ?? "",
      faqUrl: tpl.faqUrl ?? "",
    }));

  const automations = src.automations.map((automation) => {
    const config: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(automation)) {
      if (!AUTOMATION_RUNTIME_KEYS.has(key)) config[key] = value;
    }
    // Always import disabled — see the automations step of the import in
    // SettingsBackupButtons.
    return { ...config, status: "disabled" } as BackupAutomation;
  });

  const tenants = src.tenants
    .filter((t) => !t.isHomeTenant)
    .map((t) => ({
      id: t.id,
      displayName: t.displayName,
      cloud: t.cloud,
      clientId: t.clientId,
      enabled: t.enabled,
    }));

  // An absent value is left out of the JSON, so the target keeps its own.
  const accountDomains = Object.fromEntries(
    src.tenants
      .filter((t) => t.adminAccountDomain || t.cloudUserDomain)
      .map((t) => [t.id, { adminAccountDomain: t.adminAccountDomain, cloudUserDomain: t.cloudUserDomain }]),
  );

  return {
    idemflow: {
      version: BACKUP_VERSION,
      exportedAt: new Date().toISOString(),
      appVersion: src.appVersion,
    },
    config,
    notificationTemplates,
    automations,
    // Each half is omitted when empty rather than written as `{}`. The
    // endpoint treats a present-but-empty slice as a real value and would
    // overwrite the target's — so exporting an instance that never
    // customized a resource would silently reset the posture SELECTION on
    // every instance it is imported into.
    postureOverrides: {
      version: src.postureOverrides.version ?? 1,
      ...(hasEntries(src.postureOverrides.overrides) && { overrides: src.postureOverrides.overrides }),
      ...(hasEntries(src.postureOverrides.activePostures) && {
        activePostures: src.postureOverrides.activePostures,
      }),
    },
    // Omitted entirely when no tenant has configured anything, for the
    // same reason as the posture slices above: an empty section would
    // overwrite the target instance's real configuration.
    ...(hasEntries(src.caGovernance?.tenants) && {
      caGovernance: {
        version: src.caGovernance.version ?? 1,
        tenants: src.caGovernance.tenants,
      },
    }),
    tenants,
    // Omitted when no tenant has one, for the same reason as caGovernance.
    ...(hasEntries(accountDomains) && { accountDomains }),
    ...(src.customerLogo && { customerLogo: src.customerLogo }),
  };
}

/** True when a record exists and holds at least one key. */
export function hasEntries(value: Record<string, unknown> | undefined): boolean {
  return Boolean(value && Object.keys(value).length > 0);
}

/** Timestamped filename, e.g. "idemflow-settings-2026-08-31.json". */
export function buildBackupFilename(): string {
  return `idemflow-settings-${new Date().toISOString().slice(0, 10)}.json`;
}

/**
 * Parse and validate a file the admin picked.
 *
 * This is a trust boundary — the file could be anything a file picker
 * accepts — so every section is shape-checked before the import loop is
 * allowed to send it anywhere. Missing sections are tolerated (they
 * become empty), wrong-typed ones are rejected outright rather than
 * quietly dropped: an admin who exported 12 automations must not be told
 * "imported 0" because one bracket was wrong.
 */
export function parseBackup(text: string): { backup: SettingsBackup } | { error: string } {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return { error: "This file is not valid JSON." };
  }

  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { error: "This file does not contain an IDemFlow settings export." };
  }
  const obj = raw as Record<string, unknown>;

  const meta = obj.idemflow;
  if (!meta || typeof meta !== "object") {
    return { error: "This file does not contain an IDemFlow settings export." };
  }
  const version = (meta as Record<string, unknown>).version;
  if (version !== BACKUP_VERSION) {
    return {
      error: `This export was written in format version ${String(version)}, which this IDemFlow version cannot read (expected ${BACKUP_VERSION}).`,
    };
  }

  if (obj.config !== undefined && (typeof obj.config !== "object" || obj.config === null || Array.isArray(obj.config))) {
    return { error: "The settings section of this file is damaged." };
  }
  // Each list is checked down to its elements, not just its brackets. The
  // import loop reads properties off every entry, so a null or a bare
  // string in the array would throw mid-run — after earlier sections had
  // already been written.
  for (const [key, label] of [
    ["notificationTemplates", "mail templates"],
    ["automations", "automations"],
    ["tenants", "tenants"],
  ] as const) {
    const value = obj[key];
    if (value === undefined) continue;
    if (!Array.isArray(value) || value.some((entry) => !entry || typeof entry !== "object" || Array.isArray(entry))) {
      return { error: `The ${label} section of this file is damaged.` };
    }
  }
  const postures = obj.postureOverrides;
  if (postures !== undefined && (typeof postures !== "object" || postures === null || Array.isArray(postures))) {
    return { error: "The baseline section of this file is damaged." };
  }
  const caGovernance = obj.caGovernance;
  if (
    caGovernance !== undefined &&
    (typeof caGovernance !== "object" || caGovernance === null || Array.isArray(caGovernance))
  ) {
    return { error: "The Conditional Access section of this file is damaged." };
  }
  // The import sends these values to the tenant update, so each entry must be
  // an object whose two keys, when present, are strings; the backend checks the format.
  const accountDomains = obj.accountDomains;
  if (
    accountDomains !== undefined &&
    (!isPlainObject(accountDomains) ||
      Object.values(accountDomains).some(
        (entry) =>
          !isPlainObject(entry) ||
          ["adminAccountDomain", "cloudUserDomain"].some(
            (key) => entry[key] !== undefined && typeof entry[key] !== "string",
          ),
      ))
  ) {
    return { error: "The account domains section of this file is damaged." };
  }
  // Only the Base64 shape is checked here; the upload route checks format
  // and size, and refuses a file that is not a logo.
  const customerLogo = obj.customerLogo;
  if (
    customerLogo !== undefined &&
    (typeof customerLogo !== "string" ||
      customerLogo.length % 4 !== 0 ||
      !/^[A-Za-z0-9+/]+={0,2}$/.test(customerLogo))
  ) {
    return { error: "The customer logo section of this file is damaged." };
  }

  const metaObj = meta as Record<string, unknown>;
  return {
    backup: {
      idemflow: {
        version: BACKUP_VERSION,
        exportedAt: typeof metaObj.exportedAt === "string" ? metaObj.exportedAt : "",
        appVersion: typeof metaObj.appVersion === "string" ? metaObj.appVersion : "",
      },
      config: (obj.config as Record<string, unknown>) ?? {},
      notificationTemplates: (obj.notificationTemplates as BackupTemplate[]) ?? [],
      automations: (obj.automations as BackupAutomation[]) ?? [],
      postureOverrides: (postures as BackupPostureOverrides) ?? {},
      ...(caGovernance !== undefined && {
        caGovernance: caGovernance as BackupCaGovernance,
      }),
      tenants: (obj.tenants as BackupTenant[]) ?? [],
      ...(accountDomains !== undefined && {
        accountDomains: accountDomains as Record<string, BackupAccountDomains>,
      }),
      ...(customerLogo !== undefined && { customerLogo }),
    },
  };
}

/** True for a JSON object, not null and not an array. */
function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

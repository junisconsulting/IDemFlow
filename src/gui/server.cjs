const express = require("express");
const path = require("path");
const fs = require("fs");
const { getTemplate, getTemplateSummaries } = require("./automation-templates.cjs");
const { executeAutomation, buildInactiveAppVariables, buildDeviceVariables, buildGroupVariables, buildEnterpriseAppVariables, buildUserVariables, commonMailVars, renderPermissionWatchSample, attestationSampleAppList, credentialSampleList, idemflowBaseUrl, driftOverviewHref, graphGet, graphGetAllPages, ownerSignInGap, buildExclusionMatcher, bodyWithoutDeletion } = require("./automation-engine.cjs");
const { computeNextRunAt } = require("./automation-schedule.cjs");
const { createAttestationStore, summarizeCampaign, ownerApps, runsLiveOnSchedule, answerAsOwner, STORE_UNREADABLE } = require("./app-attestation.cjs");
const { createCleanupRecordsStore } = require("./cleanup-records.cjs");
const { readJsonOr, writeJsonAtomic, setReadRefusal } = require("./store.cjs");
const { createInstanceGuard, pausedError, PAUSE_SENTENCE } = require("./instance-guard.cjs");
const { AsyncLocalStorage } = require("node:async_hooks");
const { LogoRefusal, prepareLogoUpload, logoHash, readStoredLogo, writeStoredLogo, removeStoredLogo, buildMailMessage } = require("./customer-logo.cjs");
const { createAdminAppGate, createRoleChecks, createSelfServiceGate, insecureNoAuthActive, GUID_RE } = require("./auth-gate.cjs");
const {
  validateGroupNamingConvention,
  validateCaNamingSchema,
  sanitizeGroupConvention,
  sanitizeCaSchema,
} = require("./naming-config.cjs");
const {
  DEFAULT_ENVELOPE_BODY,
  readTemplates: readNotificationTemplates,
  getNotificationTemplate,
  updateNotificationTemplate,
  resetNotificationTemplate,
  renderTemplate,
  renderNotificationTemplate,
  renderStandardLayout,
  LAYOUT_SAMPLE_VARS,
  buildContactBlockHtml,
  buildLogoHtml,
  buildBrandVariables,
  injectPoweredByFooter,
  resolveTeamName,
  formatTapValidity,
  buildAdminSetupUrl,
} = require("./notification-templates.cjs");

const app = express();
// 3030, not the conventional 3000 — port 3000 frequently collides with
// other local services (Docker desktop, WSL relays, other dev servers).
// Override via the PORT env var if you need a different port.
const PORT = process.env.PORT || 3030;

// Directory for admin-mutable runtime state (config, automations, tenants,
// history, posture/template overrides). Defaults to the app directory so
// local dev is unchanged; set DATA_DIR to a mounted volume in container
// deployments (Docker) so this state survives container recreation.
const DATA_DIR = process.env.DATA_DIR || __dirname;
// A fresh volume may not have it yet (App Service: /home/idemflow-data), and every
// store write is a tmp file plus a rename inside it, which fails without the directory.
fs.mkdirSync(DATA_DIR, { recursive: true });

// ── Sign-in gates and role checks ────────────────────────────
// Two audiences, one app registration each (ADR 0004). IDemFlow, for admins:
// adminAppGate verifies its sign-in once for /api, and each route carries its
// role check — requireIdemflowOperator to read the instance stores,
// requireIdemflowAdmin to change the instance. IDemFlow Self-Service, for app
// owners: selfServiceGate on /api/me. The trust anchor is the env below, never
// tenants.json. Without the ids every gate fails closed (503). See auth-gate.cjs.

/**
 * An Entra id from the env as everything below uses it: trimmed and lower-cased,
 * because tokens carry lower-case ids and the gates compare them exactly — a GUID
 * pasted padded or in upper case just works. A value of only whitespace stays as
 * it is, so it still counts as set: the gates answer 503 and the insecure switch
 * stays ignored.
 */
function normaliseEnvId(raw) {
  return (raw || "").trim().toLowerCase() || raw || "";
}
const ENTRA_TENANT = normaliseEnvId(process.env.ENTRA_TENANT_ID);
const ENTRA_CLIENT = normaliseEnvId(process.env.ENTRA_CLIENT_ID);
// The IDemFlow Self-Service app registration: the audience of /api/me (ADR 0004).
const ENTRA_SELF_SERVICE_CLIENT = normaliseEnvId(process.env.ENTRA_SELF_SERVICE_CLIENT_ID);
// The two role-assignable groups the app roles count through: IDemFlow.Admin and
// IDemFlow.Operator admit only a member of their group, never a role assigned to a
// user directly or to any other group (anyone with User Administrator can do that).
const ENTRA_ADMIN_GROUP = normaliseEnvId(process.env.ENTRA_ADMIN_GROUP_ID);
const ENTRA_OPERATOR_GROUP = normaliseEnvId(process.env.ENTRA_OPERATOR_GROUP_ID);

const INSECURE_NO_AUTH = insecureNoAuthActive({ env: process.env, tenantId: ENTRA_TENANT, clientId: ENTRA_CLIENT });

// Mount gate of every /api route but the public ones and /api/me: the IDemFlow
// (admin app) sign-in. 503 without the env pair, a pass-through only under the
// dev switch.
const adminAppGate = createAdminAppGate({
  tenantId: ENTRA_TENANT,
  clientId: ENTRA_CLIENT,
  insecureNoAuth: INSECURE_NO_AUTH,
});

// The role every route behind adminAppGate asks for, checked on the claims it
// verified: Operator to read the instance stores, Admin to change the instance.
const { requireIdemflowOperator, requireIdemflowAdmin } = createRoleChecks({
  adminGroupId: ENTRA_ADMIN_GROUP,
  operatorGroupId: ENTRA_OPERATOR_GROUP,
  insecureNoAuth: INSECURE_NO_AUTH,
});

// Mount gate of /api/me, the self-service audience: the IDemFlow Self-Service
// ID token, never the admin app's. Fails closed (503) without the tenant id or
// the Self-Service id, or with the admin app's id copied into it, switch or
// not, because an owner's answer must know who gave it.
const selfServiceGate = createSelfServiceGate({
  tenantId: ENTRA_TENANT,
  clientId: ENTRA_CLIENT,
  selfServiceClientId: ENTRA_SELF_SERVICE_CLIENT,
});

// Why the owner page cannot sign anyone in ("" when it can), fixed at boot: a
// Live App Owner Attestation run refuses to start unless it is empty
// (runAutomationWithEngine).
const OWNER_SIGN_IN_GAP = ownerSignInGap(ENTRA_TENANT, ENTRA_CLIENT, ENTRA_SELF_SERVICE_CLIENT);
// adminAppGate's own boot warning names only the settings; the stores open up
// too (docs/setup/local-development.md quotes this log).
if (INSECURE_NO_AUTH) {
  console.warn(
    "[auth] Every instance store (scheduled jobs and their run history, the desired state, " +
      "the PIM activation history, the connected tenants) is readable by anyone who can reach this port.",
  );
} else if (!GUID_RE.test(ENTRA_TENANT) || !GUID_RE.test(ENTRA_CLIENT)) {
  // Unset, or set but not two GUIDs (case and padding are normalised above):
  // every gate answers 503, so say why at boot instead of 503s alone.
  console.error(
    "[auth] ENTRA_TENANT_ID / ENTRA_CLIENT_ID are not set, or not GUIDs — every /api route except " +
      "/api/health, /api/branding, /api/branding/logo and /api/auth-config answers 503. Set them to the app registration's directory (tenant) id " +
      "and application (client) id. For local development without sign-in, leave both unset and set " +
      "IDEMFLOW_INSECURE_NO_AUTH=1.",
  );
}
// The self-service half, said on its own: the pair can be fine while this is not.
if (!GUID_RE.test(ENTRA_SELF_SERVICE_CLIENT) || ENTRA_SELF_SERVICE_CLIENT === ENTRA_CLIENT) {
  // A warning, not an error: only an instance that runs App Owner Attestation needs it.
  console.warn(
    "[auth] ENTRA_SELF_SERVICE_CLIENT_ID is not set, not a GUID, or equal to ENTRA_CLIENT_ID — /api/me answers 503 " +
      "and App Owner Attestation cannot run Live. Set it to the application (client) id of the IDemFlow Self-Service " +
      "app registration.",
  );
}
// The group pins, each said on its own: without one its app role admits no one,
// and nothing else would tell why an assigned admin is refused. Only once the pair
// is set — before that every gated route answers 503 anyway (and the dev
// pass-through needs the pair unset, so this skips it too).
if (GUID_RE.test(ENTRA_TENANT) && GUID_RE.test(ENTRA_CLIENT)) {
  for (const [name, groupId, role, stillIn] of [
    ["ENTRA_ADMIN_GROUP_ID", ENTRA_ADMIN_GROUP, "IDemFlow.Admin", "an active Global Administrator still does"],
    ["ENTRA_OPERATOR_GROUP_ID", ENTRA_OPERATOR_GROUP, "IDemFlow.Operator", "IDemFlow Admins and an active Global Administrator still do"],
  ]) {
    if (!GUID_RE.test(groupId)) {
      console.error(
        `[auth] ${name} is not set, or not a GUID — the ${role} app role admits no one; ${stillIn}. ` +
          "Set it to the object id of the group the setup script printed.",
      );
    }
  }
}

// Instance-wide but not admin-only: the Groups page writes these two data
// scope toggles for whoever is looking at it. Keeping them out of the admin
// role means onboarding a Groups admin does not require making them an
// IDemFlow admin. A PUT /api/config touching ONLY these keys needs IDemFlow
// Operator, any other key IDemFlow Admin.
const OPERATOR_CONFIG_KEYS = new Set([
  "includeOnPremSyncedGroups",
  "includeM365Groups",
]);

// Automations and the mail dispatcher are gated for a different reason than the
// settings endpoints: in app-registration / managed-identity mode they execute with
// the INSTANCE's stored credentials, not with the caller's delegated token. That is
// the one place where reaching this port buys more than the caller's own Entra
// rights, so running one is an instance-admin action even though it targets tenant
// objects rather than IDemFlow's own configuration.

/** The role check of PUT /api/config: Operator for a payload of only the data-scope toggles, Admin for anything else. */
function gateConfigWrite(req, res, next) {
  const keys = Object.keys(req.body || {});
  if (keys.length > 0 && keys.every((k) => OPERATOR_CONFIG_KEYS.has(k))) {
    return requireIdemflowOperator(req, res, next);
  }
  return requireIdemflowAdmin(req, res, next);
}

// ── Persistent notification config ───────────────────────────
// Stored as a JSON file so admins can configure via the GUI
// without touching environment variables or source code.
// Env vars override the file when set (for App Service / CI-CD scenarios).
const CONFIG_PATH = path.join(DATA_DIR, "notification-config.json");

/** Default notification config */
const DEFAULT_CONFIG = {
  backendAuthMode: "none",       // "managed-identity" | "app-registration" | "delegated" | "none"
  notificationMailbox: "",       // e.g. "noreply@domain.com" (ignored in delegated mode)
  backendClientId: "",           // Only for app-registration mode
  backendClientSecret: "",       // Only for app-registration mode
  // GitHub App of the Tenant Documentation job (GitHub spec 12): its numeric
  // App ID and PEM private key, which never leaves the server.
  githubAppId: "",
  githubAppPrivateKey: "",
  // Anthropic API key of the Tenant Documentation's illustrations; never leaves the server (Anthropic key spec 8).
  anthropicApiKey: "",
  // Foundry API key of the same illustrations, the same rules (Foundry key spec 2).
  foundryApiKey: "",
  // Optional client/app ID of a user-assigned managed identity attached
  // to the host. Empty = system-assigned MI (default Azure behaviour when
  // no client_id is sent to the IDENTITY_ENDPOINT). Setting this allows
  // admins to disambiguate when multiple managed identities are bound to
  // the same host (App Service, Container App, VM) and the wrong one
  // would otherwise be picked.
  managedIdentityClientId: "",
  // ── Email signature ────────────────────────────────────────
  // Display name of the team that signs the closing of every notification
  // mail ("Thank you for your cooperation, <teamName>"). It is also the
  // value injected wherever a template body references {{teamName}} —
  // the shipped default templates use it instead of a hardcoded "IAM
  // team" so a single setting keeps signature and body wording in sync.
  // Empty string falls back to "IAM Team" at render time so an
  // unconfigured tenant sees the historical behaviour.
  teamName: "",
  // ── IT Service Contacts ────────────────────────────────────
  // Optional channels rendered into the notification mail footer via the
  // {{contactBlock}} variable. Each is independently optional — the mail
  // shows only the channels that have a value, and the whole block
  // collapses to nothing when all four are empty.
  itsmIncidentUrl: "",           // ITSM portal: open incident
  itsmChangeUrl: "",             // ITSM portal: submit change request
  teamsSupportUrl: "",           // Microsoft Teams support channel deep-link
  serviceDeskPhone: "",          // Service desk phone (rendered as tel: link)
  // ── Dry-Run Preview Recipients ────────────────────────────
  // Newline-separated list of mail addresses that receive preview copies
  // of automation notification mails when a run executes in Dry Run mode
  // AND the per-automation opt-in `sendDryRunPreview` flag is true. Used
  // in app-registration / managed-identity auth modes where there is no
  // "signed-in admin" for the scheduler to target. In delegated mode the
  // backend additionally falls back to the UPN claim of the forwarded
  // user token, so manually running a dry run always reaches the admin
  // who clicked "Run Now" — even if this setting is empty.
  dryRunPreviewRecipients: "",
  // ── IDemFlow URL ──────────────────────────────────────────
  // The address this instance is reached at (absolute http(s), stored
  // without a trailing slash). The Permission Watch mails build their
  // links back into IDemFlow from it; empty leaves those links out.
  idemflowUrl: "",
  // ── Automation Scheduler ──────────────────────────────────
  // Master switch for unattended scheduled runs. Deliberately OFF by
  // default: configuring app-registration/managed-identity credentials
  // (e.g. just for mail sending) must never silently arm the scheduler.
  // The admin enables scheduled runs explicitly in Settings; manual
  // "Run Now" is unaffected by this switch.
  schedulerEnabled: false,
  // ── Groups data scope ─────────────────────────────────────
  // Whether the Groups page also queries on-premises synced groups.
  // OFF by default: synced groups cannot be modified from the cloud in
  // most tenants, so skipping them saves Graph calls. Admin data-scope
  // decision — persisted here, never in browser storage.
  includeOnPremSyncedGroups: false,
  // Whether the Groups page also queries Microsoft 365 (Unified) groups.
  // OFF by default: tenants using Teams heavily have thousands of them,
  // and each one costs member/owner enrichment calls — excluding them
  // keeps the page fast for admins who only govern security groups.
  includeM365Groups: false,
  // ── Customer Branding ─────────────────────────────────────
  // The white-label logo itself is no setting: it is the uploaded file
  // `customer-logo` in DATA_DIR (customer-logo.cjs, ADR 0030), shown in
  // the GUI sidebar/login splash and embedded in every notification mail.
  // No file — the GUI falls back to the bundled product mark and mails
  // render without a logo block.
  customerLogoAltText: "",   // Accessibility text — defaults to "Customer logo" at render time when empty
  // ── Mail Branding Tokens ──────────────────────────────────
  // Visual tokens admins set in Settings → Mail Branding so notification
  // mails follow corporate identity. Empty strings (or invalid values for
  // the numeric radius) fall back to the shipped defaults in
  // notification-templates.cjs::DEFAULT_BRAND_TOKENS — every render site
  // pipes the config through buildBrandVariables() which applies the
  // fallback, so admins who never visit the Branding card see no
  // visual change after the rollout.
  brandPrimary: "",          // CTA / link color (hex, e.g. "#0066cc")
  brandPrimarySoftBg: "",    // Soft tint for primary callouts (hex)
  brandPageBg: "",           // Page canvas behind the mail card (hex)
  brandCardBg: "",           // Mail card background (hex)
  brandHeadingFont: "",      // CSS font-family stack for h2/h3 — must include mail-safe fallback
  brandBodyFont: "",         // CSS font-family stack for body text — must include mail-safe fallback
  brandCardRadius: 0,        // Corner radius in px (Outlook desktop ignores; degrades to square)
  brandTableBg: "",          // Structural table/block background — light tint (hex)
  brandBorderColor: "",      // Border/divider color for tables, HR, card outline (hex)
  // ── Naming Conventions ──────────────────────────────────────
  // Tenant-wide naming rules an Identity Admin sets in Settings →
  // Governance. The admin-account suffix list drives detection (Graph
  // endsWith filters), creation (which suffix to append to new UPNs),
  // and the cloud-user category classifier.
  //
  // securityGroup and conditionalAccess hold FULL convention objects, or
  // null for "use the shipped recommendation". Null rather than a copy of
  // the default on purpose: a stored copy would freeze the convention at
  // the version the admin first opened the page, so later improvements to
  // the shipped default could never reach them again. It also keeps the
  // role reference table out of this file — it lives in lib/naming.ts and
  // lib/eam/caNaming.ts, and duplicating it here would guarantee drift.
  namingConventions: {
    adminAccount: { suffixes: ["_admin"] },
    // UPN prefix marking an account that belongs to an external employee
    // (e.g. "external" → external.max.mustermann_admin@…). Empty string
    // means the tenant has not opted into the marker — the creation form
    // then disables the "external employee" toggle entirely.
    externalAccount: { prefix: "" },
    securityGroup: null,
    conditionalAccess: null,
  },
  // ── Admin Onboarding ────────────────────────────────────────
  // Lifetime (minutes) of the Temporary Access Pass issued during
  // admin-account onboarding (Settings → Governance → Admin Onboarding).
  // Validated against Entra platform bounds (10 min – 30 days) here; the
  // tenant's TAP authentication method policy is the hard cap and is
  // enforced by Entra itself at TAP creation time.
  tapLifetimeMinutes: 480,
  // ── App Registration Governance ─────────────────────────────
  // Creation-form requirements for new App Registrations (Settings →
  // Governance). The three switches default to ON — a fresh install
  // starts strict, the admin relaxes deliberately. The service management
  // reference (CMDB) defaults to OFF: a tenant without a CMDB must still be
  // able to create apps. Required tags:
  // [{ key, allowedValues: [] }] — empty allowedValues = free text.
  appRegRequirePurpose: true,
  appRegRequireOwner: true,
  appRegRequireDescription: true,
  appRegRequireServiceManagementReference: false,
  appRegRequiredTags: [],
};

/** Characters allowed in admin-account UPN suffixes and the external-account
 *  prefix — must be UPN-safe (Microsoft Entra ID restricts the UPN local part
 *  to letters, digits, dash, period, underscore, tilde). Enforced server-side
 *  so a malformed payload from any client cannot poison the config file. */
const UPN_SUFFIX_RE = /^[a-z0-9.\-_~]{2,32}$/;

/**
 * Extract a forwarded delegated bearer token from the Authorization header.
 * In delegated auth mode the frontend acquires a Graph token via MSAL and
 * forwards it on each request, since the backend has no credentials of its
 * own to acquire one — there is no signed-in user during a headless run.
 */
function getDelegatedToken(req) {
  const auth = req.headers.authorization || "";
  if (typeof auth === "string" && auth.startsWith("Bearer ")) {
    return auth.slice("Bearer ".length).trim() || null;
  }
  return null;
}

/**
 * Decode the mail address of the admin behind a forwarded Graph access
 * token without validating the signature. We only use the extracted UPN
 * to pick a Dry-Run-Preview recipient — that decision is not security
 * critical because Microsoft Graph will re-validate the same token on
 * every outbound call the engine makes. A tampered token would simply
 * fail at Graph with 401 and the run would be marked failed.
 *
 * Returns null if the token is missing, malformed, or does not contain
 * any of the well-known user identifier claims. Standard MSAL tokens
 * have both `upn` and `preferred_username` on work/school accounts.
 */
function decodeAdminUpnFromToken(token) {
  if (!token || typeof token !== "string") return null;
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  try {
    const json = Buffer.from(parts[1], "base64url").toString("utf-8");
    const claims = JSON.parse(json);
    return (
      claims.upn ||
      claims.preferred_username ||
      claims.email ||
      claims.unique_name ||
      null
    );
  } catch {
    return null;
  }
}

/**
 * Resolve the address that should appear in the rendered `{{senderMailbox}}`
 * placeholder — i.e. the visible sender in the mail footer. Mirrors the
 * actual mailbox the recipient sees in the From header so test sends and
 * production sends both reflect reality:
 *
 *   - delegated:           the signed-in admin's UPN, decoded from the
 *                          forwarded Mail.Send token. /me/sendMail sends
 *                          from that mailbox. Falls back to "(your
 *                          mailbox)" when the token cannot be decoded.
 *   - app-registration /   the shared mailbox configured in Settings.
 *     managed-identity:    Empty fallback yields "(not configured)" so
 *                          a misconfigured tenant produces an obvious
 *                          footer instead of an empty " from ".
 *
 * Used by every code path that injects `{{senderMailbox}}` into a rendered
 * template — production send endpoints, test-send endpoint, and the
 * automation engine context.
 */
function resolveSenderMailbox(config, delegatedToken) {
  if (config.backendAuthMode === "delegated") {
    return decodeAdminUpnFromToken(delegatedToken) || "(your mailbox)";
  }
  return config.notificationMailbox || "(not configured)";
}

/**
 * Parse the admin-configured `dryRunPreviewRecipients` setting into a
 * clean array of mail addresses. Accepts newline, comma, or semicolon
 * separators so admins can paste lists in any natural format. Empty
 * entries and whitespace are stripped.
 */
function parsePreviewRecipients(raw) {
  if (!raw || typeof raw !== "string") return [];
  return raw
    .split(/[\n,;]/)
    .map((entry) => entry.trim())
    .filter(Boolean);
}

/**
 * Plain string settings persisted 1:1 through the config store and the
 * Settings UI. Shared by readConfig / GET /api/config / PUT /api/config so
 * a new field is added in ONE place. Special cases stay explicit at each
 * site: credentials (env fallback + secret masking), numeric fields
 * (coercion), backendAuthMode/notificationMailbox (own semantics) and
 * namingConventions (validated + merged).
 */
const CONFIG_STRING_KEYS = [
  "teamName",
  "itsmIncidentUrl",
  "itsmChangeUrl",
  "teamsSupportUrl",
  "serviceDeskPhone",
  "dryRunPreviewRecipients",
  "idemflowUrl",
  "customerLogoAltText",
  "brandPrimary",
  "brandPrimarySoftBg",
  "brandPageBg",
  "brandCardBg",
  "brandHeadingFont",
  "brandBodyFont",
  "brandTableBg",
  "brandBorderColor",
];

/** Read notification config — env vars take precedence over the file */
function readConfig() {
  // Layer 1: file over defaults (missing file → defaults; an unreadable one throws, see store.cjs)
  const fileConfig = { ...DEFAULT_CONFIG, ...readJsonOr(CONFIG_PATH, {}) };

  // Layer 2: the app is the single source of truth for notification config.
  // Every field is set via the Settings UI and persisted to the file — there
  // is intentionally NO env-var override for app settings, so a stray env var
  // can never silently clobber a saved value (which is exactly what the
  // BACKEND_AUTH_MODE=none default did, resetting the auth mode to "Disabled").
  // The ONLY exceptions are the app-registration and GitHub App credentials
  // and the Anthropic and Foundry API keys below: they keep an env fallback so a deployment can inject the secrets
  // out-of-band instead of storing them as plaintext in the JSON file on the volume.
  const config = {
    backendAuthMode: fileConfig.backendAuthMode,
    notificationMailbox: fileConfig.notificationMailbox,
    // App-registration credentials — env injection still allowed (secret
    // hygiene); falls back to the file value when the env var is unset.
    backendClientId: process.env.BACKEND_CLIENT_ID || fileConfig.backendClientId,
    backendClientSecret: process.env.BACKEND_CLIENT_SECRET || fileConfig.backendClientSecret,
    // GitHub App of the Tenant Documentation job — same env rule (GitHub spec 14).
    githubAppId: process.env.BACKEND_GITHUB_APP_ID || fileConfig.githubAppId,
    githubAppPrivateKey: process.env.BACKEND_GITHUB_APP_PRIVATE_KEY || fileConfig.githubAppPrivateKey,
    anthropicApiKey: process.env.BACKEND_ANTHROPIC_API_KEY || fileConfig.anthropicApiKey,
    foundryApiKey: process.env.BACKEND_FOUNDRY_API_KEY || fileConfig.foundryApiKey,
    managedIdentityClientId: fileConfig.managedIdentityClientId || "",
    // Strict boolean check: absent (pre-existing config files) = false,
    // so updating never silently arms the scheduler.
    schedulerEnabled: fileConfig.schedulerEnabled === true,
    // Same strict check: absent = false (default data scope stays cloud-only).
    includeOnPremSyncedGroups: fileConfig.includeOnPremSyncedGroups === true,
    includeM365Groups: fileConfig.includeM365Groups === true,
    brandCardRadius: Number(fileConfig.brandCardRadius) || 0,
    // || 480, not || 0 — zero is not a valid TAP lifetime, so a missing or
    // corrupted value falls back to the shipped default.
    tapLifetimeMinutes: Number(fileConfig.tapLifetimeMinutes) || 480,
    // Naming conventions — deep-merged with defaults so a partially
    // persisted file (e.g. only adminAccount.suffixes set) never produces
    // undefined sub-fields at runtime.
    namingConventions: mergeNamingConventions(fileConfig.namingConventions),
    // App Registration governance — the three requirement switches default
    // to ON: an absent key (config file written before the fields existed)
    // must keep the shipped strictness, so only an explicit false relaxes.
    appRegRequirePurpose: fileConfig.appRegRequirePurpose !== false,
    appRegRequireOwner: fileConfig.appRegRequireOwner !== false,
    appRegRequireDescription: fileConfig.appRegRequireDescription !== false,
    // Off unless explicitly on (see DEFAULT_CONFIG).
    appRegRequireServiceManagementReference:
      fileConfig.appRegRequireServiceManagementReference === true,
    appRegRequiredTags: sanitizeAppRegTags(fileConfig.appRegRequiredTags),
  };
  for (const key of CONFIG_STRING_KEYS) {
    config[key] = fileConfig[key] || "";
  }
  return config;
}

/** Merge persisted naming conventions with shipped defaults so the
 *  returned object always has every sub-field populated. */
function mergeNamingConventions(persisted) {
  const defaults = DEFAULT_CONFIG.namingConventions;
  if (!persisted || typeof persisted !== "object") return defaults;
  // Re-validate persisted admin suffixes on READ, not just on write (PUT
  // /api/config). The file can be hand-edited or written by an older version,
  // and a degenerate suffix (e.g. "" or one with invalid characters) would
  // otherwise reach buildAdminAccountSuffixFilters and widen the T0
  // revoke-sessions filter to every user on every verified domain. Drop anything
  // that fails UPN_SUFFIX_RE; if nothing valid survives, fall back to the
  // shipped defaults rather than an empty/degenerate list.
  const validPersistedSuffixes = Array.isArray(persisted.adminAccount?.suffixes)
    ? persisted.adminAccount.suffixes.filter(
        (s) => typeof s === "string" && UPN_SUFFIX_RE.test(s),
      )
    : [];
  // Same fail-safe treatment for the external prefix: anything that is not a
  // valid UPN token degrades to "" (feature off) rather than being handed to
  // the UPN builder.
  const persistedPrefix = persisted.externalAccount?.prefix;
  const validPrefix =
    typeof persistedPrefix === "string" && UPN_SUFFIX_RE.test(persistedPrefix)
      ? persistedPrefix
      : "";

  // Same fail-safe on READ for the two convention objects. A hand-edited or
  // older-version file can hold a structurally broken convention; handing
  // that to the parser would mark every group (or every CA policy) in the
  // tenant as a violation. Anything that fails the shape check degrades to
  // null, which the frontend reads as "use the shipped recommendation".
  const validGroup = sanitizeGroupConvention(persisted.securityGroup);
  const validCa = sanitizeCaSchema(persisted.conditionalAccess);

  return {
    adminAccount: {
      suffixes:
        validPersistedSuffixes.length > 0
          ? validPersistedSuffixes
          : defaults.adminAccount.suffixes,
    },
    externalAccount: { prefix: validPrefix },
    securityGroup: validGroup,
    conditionalAccess: validCa,
  };
}

/**
 * Validate a naming-conventions payload sent to PUT /api/config. Returns
 * null if valid, or an error string describing the first violation. The
 * Settings UI already validates client-side, but the server enforces
 * the same rules so non-UI clients (curl, scripts) cannot poison the
 * persisted config.
 */
function validateNamingConventions(payload) {
  if (!payload || typeof payload !== "object") {
    return "namingConventions must be an object.";
  }

  // Admin account suffixes — required to have at least one entry so
  // detection/creation flows have a deterministic primary suffix.
  const adminSuffixes = payload.adminAccount?.suffixes;
  if (adminSuffixes !== undefined) {
    if (!Array.isArray(adminSuffixes) || adminSuffixes.length === 0) {
      return "namingConventions.adminAccount.suffixes must be a non-empty array.";
    }
    for (const s of adminSuffixes) {
      if (typeof s !== "string" || !UPN_SUFFIX_RE.test(s)) {
        return `Invalid admin account suffix "${s}". Allowed: lowercase letters, digits, ".", "-", "_", "~"; length 2–32.`;
      }
    }
    // Reject duplicates so the detection filter doesn't repeat the same
    // endsWith() clause.
    if (new Set(adminSuffixes).size !== adminSuffixes.length) {
      return "namingConventions.adminAccount.suffixes contains duplicates.";
    }
  }

  // External-account prefix — optional. An empty string is the valid "off"
  // state; any non-empty value must be a UPN-safe token.
  const externalPrefix = payload.externalAccount?.prefix;
  if (externalPrefix !== undefined) {
    if (typeof externalPrefix !== "string") {
      return "namingConventions.externalAccount.prefix must be a string.";
    }
    if (externalPrefix !== "" && !UPN_SUFFIX_RE.test(externalPrefix)) {
      return `Invalid external account prefix "${externalPrefix}". Allowed: lowercase letters, digits, ".", "-", "_", "~"; length 2–32.`;
    }
  }

  // The two convention objects. `undefined` means "not part of this payload"
  // and is left alone; `null` is the explicit "reset to the shipped
  // recommendation" the Settings page sends.
  if (payload.securityGroup !== undefined) {
    const err = validateGroupNamingConvention(payload.securityGroup);
    if (err) return `namingConventions.${err.startsWith("securityGroup") ? "" : "securityGroup: "}${err}`;
  }
  if (payload.conditionalAccess !== undefined) {
    const err = validateCaNamingSchema(payload.conditionalAccess);
    if (err) return `namingConventions.${err.startsWith("conditionalAccess") ? "" : "conditionalAccess: "}${err}`;
  }

  return null;
}

/**
 * Validate an appRegRequiredTags payload sent to PUT /api/config: an array
 * of { key: non-empty string, allowedValues: string[] } objects with unique
 * keys. Returns null if valid, or an error string. Mirrors the UI rules so
 * non-UI clients (curl, scripts) cannot poison the persisted config.
 */
function validateAppRegRequiredTags(tags) {
  if (!Array.isArray(tags)) return "appRegRequiredTags must be an array.";
  for (const tag of tags) {
    if (
      !tag ||
      typeof tag !== "object" ||
      typeof tag.key !== "string" ||
      tag.key.trim() === ""
    ) {
      return "Each required tag needs a non-empty string key.";
    }
    if (
      !Array.isArray(tag.allowedValues) ||
      tag.allowedValues.some((v) => typeof v !== "string")
    ) {
      return "Each required tag needs an allowedValues array of strings.";
    }
  }
  const keys = tags.map((t) => t.key.trim());
  if (new Set(keys).size !== keys.length) {
    return "appRegRequiredTags contains duplicate keys.";
  }
  return null;
}

/** Read-side sanitizer for appRegRequiredTags: the file can be hand-edited,
 *  so malformed entries are dropped instead of reaching the creation form. */
function sanitizeAppRegTags(tags) {
  if (!Array.isArray(tags)) return [];
  return tags
    .filter(
      (t) =>
        t && typeof t === "object" && typeof t.key === "string" && t.key.trim() !== "",
    )
    .map((t) => ({
      key: t.key.trim(),
      allowedValues: Array.isArray(t.allowedValues)
        ? t.allowedValues.filter((v) => typeof v === "string")
        : [],
    }));
}

/** Write notification config to file (atomic — see store.cjs) */
function writeConfig(config) {
  writeJsonAtomic(CONFIG_PATH, config);
}

// ── Health check ──────────────────────────────────────────────
/** Returns a simple health status for container orchestrators and load balancers. */
// The running release and when this process started, so a deployment can wait
// until a NEW process answers: App Service serves the old container until the
// new one has started, after an image change and after a settings change alike.
// The version is public like the web app bundle, which already carries it.
const APP_VERSION = require("./package.json").version;
const STARTED_AT = new Date().toISOString();

// Pauses jobs and saving while a second process shares DATA_DIR (ADR 0029). Created here, started
// when the server listens: until then, and during the boot wait, the process counts as paused.
const instanceGuard = createInstanceGuard({
  dataDir: DATA_DIR,
  onAlone: runBootWorkAlone,
  // Tests wait for this line (decision 35): the boot wait is over, paused or not.
  onReady: (paused) => console.log(`[IDemFlow] ready${paused ? ` (paused: ${instanceGuard.cause()})` : ""}`),
});

/** Answers a refused save or read: 503 with the pause sentence and the `paused` marker (decision 13). */
function sendPaused(res) {
  res.status(503).json({ error: PAUSE_SENTENCE, paused: true });
}

/** Refuses an explicit save while paused or booting; true when it answered (decision 13). */
function refusePaused(res) {
  if (!instanceGuard.isPaused()) return false;
  sendPaused(res);
  return true;
}

/**
 * The stored customer logo for mails, the branding hash and Tenant Documentation: a file read as
 * missing while paused may only be the other process's rename, so it counts as unreadable, never
 * as "no logo" (logo spec 35, ADR 0029).
 */
function readLogo() {
  const logo = readStoredLogo(DATA_DIR);
  if (logo.status !== "absent" || !instanceGuard.isPaused()) return logo;
  return { status: "unreadable", reason: "IDemFlow is paused, and the file may be another process's write in progress" };
}

// `paused` is the ISO time the reported pause began, or null (decision 33); 200 either way, or
// App Service would never finish a container switch (decision 15).
app.get("/api/health", (_req, res) => {
  res.json({
    status: "ok",
    version: APP_VERSION,
    startedAt: STARTED_AT,
    timestamp: new Date().toISOString(),
    paused: instanceGuard.pausedSince(),
  });
});

// ── Branding — read, before sign-in ───────────────────────────
/**
 * The branding the sign-in splash shows, for anyone: a literal allowlist, never
 * CONFIG_STRING_KEYS, so a setting added later stays behind the sign-in of
 * GET /api/config.
 */
app.get("/api/branding", (_req, res) => {
  let config;
  try {
    config = readConfig();
  } catch {
    // Public route: no file name or error code before sign-in; the splash shows without branding.
    return res.status(500).json({ error: "The branding cannot be read right now." });
  }
  const keys = [
    "customerLogoAltText",
    "teamName",
    "brandPrimary",
    "brandPrimarySoftBg",
    "brandPageBg",
    "brandCardBg",
    "brandCardRadius",
    "brandHeadingFont",
    "brandBodyFont",
    "brandTableBg",
    "brandBorderColor",
  ];
  // The logo's short hash, "" when none is stored: the browser loads
  // /api/branding/logo?v=<hash>, so a new upload changes the URL.
  const logo = readLogo();
  res.json({ ...Object.fromEntries(keys.map((key) => [key, config[key]])), customerLogoHash: logo.status === "ok" ? logoHash(logo.bytes) : "" });
});

/**
 * The uploaded customer logo, for anyone (the splash shows it before sign-in):
 * only ever a PNG or JPEG with its own Content-Type, never an SVG (ADR 0030).
 * Cached for good only when ?v names the current file's hash, so a stale or
 * missing v cannot pin an old logo in the browser cache. Absent → 404,
 * unreadable → 500 with the reason, so the settings export never mistakes a
 * broken file for "no logo" (decision 38); missing while paused → 503, like
 * every store (decision 35). Answered here: the request must never fall
 * through to the gates.
 */
app.get("/api/branding/logo", (req, res) => {
  const logo = readStoredLogo(DATA_DIR);
  if (logo.status === "absent" && instanceGuard.isPaused()) return sendPaused(res);
  if (logo.status === "absent") return res.status(404).json({ error: "No customer logo is stored." });
  if (logo.status !== "ok") return res.status(500).json({ error: `The stored customer logo cannot be used: ${logo.reason}.` });
  res.set({
    "Content-Type": logo.contentType,
    "X-Content-Type-Options": "nosniff",
    "Cache-Control": req.query.v === logoHash(logo.bytes) ? "public, max-age=31536000, immutable" : "no-cache",
  });
  res.send(logo.bytes);
});

// ── Sign-in configuration — read, before sign-in ──────────────
/**
 * The ids the SPA builds its sign-in from, for anyone: the tenant, the IDemFlow
 * app and the IDemFlow Self-Service app (the /me shell), normalised. Nothing the
 * bundle does not already carry; the frontend falls back to its VITE_ENTRA_*
 * values for the pair only. An id the gates would refuse — not a GUID, or a
 * self-service id equal to the admin app's — goes out as "", so a typo cannot
 * override a valid build-time fallback or start a client Entra refuses; /me then
 * shows its configuration error instead.
 */
const guidOrEmpty = (id) => (GUID_RE.test(id) ? id : "");
app.get("/api/auth-config", (_req, res) => {
  res.json({
    clientId: guidOrEmpty(ENTRA_CLIENT),
    tenantId: guidOrEmpty(ENTRA_TENANT),
    selfServiceClientId: ENTRA_SELF_SERVICE_CLIENT === ENTRA_CLIENT ? "" : guidOrEmpty(ENTRA_SELF_SERVICE_CLIENT),
  });
});

// ── Self-service audience ─────────────────────────────────────
// Everything under /api/me answers only to an IDemFlow Self-Service ID token,
// checked once here for the whole prefix; its routes act on req.signedInUser.
// Registered after the public routes and BEFORE the body parsers, so no
// unauthenticated body is parsed on /api/me.
app.use("/api/me", selfServiceGate);

// ── Admin audience ────────────────────────────────────────────
// Every other /api route answers only to an IDemFlow (admin app) ID token,
// checked once here, and carries its role check (requireIdemflowOperator /
// requireIdemflowAdmin). A request selfServiceGate admitted passes by its
// marker, never by a path test here. Also before the body parsers.
app.use("/api", adminAppGate);

// ── Customer logo — upload and removal ──────────────────────
// Registered after the mount gates and BEFORE the JSON parsers, so the upload
// is read as raw bytes whatever Content-Type it claims (ADR 0030); its own
// parser runs only after the role check. The 1 MB parser limit lets a
// slightly oversize file reach prepareLogoUpload's own 256 KB sentence.
/**
 * Store an uploaded customer logo (PNG or JPEG) in place
 * of the previous one, for IDemFlow Admins. A refused file answers 400 with
 * the reason in one sentence and leaves the previous logo as it was.
 */
app.put(
  "/api/branding/logo",
  requireIdemflowAdmin,
  express.raw({ type: () => true, limit: "1mb" }),
  (req, res) => {
    if (refusePaused(res)) return;
    let logo;
    try {
      // No body at all leaves req.body undefined: that is an empty file too.
      logo = prepareLogoUpload(Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0));
    } catch (err) {
      if (err instanceof LogoRefusal) return res.status(400).json({ error: err.message });
      throw err;
    }
    writeStoredLogo(DATA_DIR, logo.bytes);
    res.json({ customerLogoHash: logoHash(logo.bytes) });
  },
  // A body over the parser limit: the same plain sentence as any oversize file.
  (err, _req, res, next) => {
    if (err && err.type === "entity.too.large") return res.status(400).json({ error: "The file is larger than 256 KB." });
    next(err);
  },
);

/** Remove the customer logo, for IDemFlow Admins; no logo stored counts as done. */
app.delete("/api/branding/logo", requireIdemflowAdmin, (_req, res) => {
  if (refusePaused(res)) return;
  removeStoredLogo(DATA_DIR);
  res.json({ customerLogoHash: "" });
});

// An approved Conditional Access snapshot is a set of whole policy
// bodies: ~1.8 kB each, so a tenant near the 195-policy ceiling sends
// well over 300 kB and the default 100 kB limit answers 413. Raised
// for this one path only — registered BEFORE the global parser so it
// wins, and the global parser then skips an already-parsed body.
// Settings import restores the same payload, so it needs the headroom
// too.
app.use("/api/ca-governance", express.json({ limit: "2mb" }));

// Parse JSON bodies for API endpoints
app.use(express.json());

// Decision 28 is about what the API answers: a GET past the gates that finds a store missing
// while paused answers 503. A run already going and a mail send read as when alone (decisions
// 12, 16): the other process is new or paused and writes nothing. After the gates, so nothing
// asynchronous sits between this mark and the route.
const apiRead = new AsyncLocalStorage();
app.use("/api", (req, _res, next) => (req.method === "GET" ? apiRead.run(true, next) : next()));

// ── Notification config — read ────────────────────────────────
/** Returns the current notification config to the frontend, for IDemFlow
 *  Operators (the Settings page and the create actions that apply the
 *  instance's governance). Sensitive fields (client secret) are masked. */
app.get("/api/config", requireIdemflowOperator, (_req, res) => {
  const config = readConfig();
  // String settings (contacts, branding tokens, logo alt text, …) are surfaced
  // verbatim via CONFIG_STRING_KEYS so the Settings UI can pre-fill every
  // input with the currently effective value.
  const payload = {
    backendAuthMode: config.backendAuthMode,
    notificationsEnabled: config.backendAuthMode !== "none",
    schedulerEnabled: config.schedulerEnabled,
    includeOnPremSyncedGroups: config.includeOnPremSyncedGroups,
    includeM365Groups: config.includeM365Groups,
    notificationMailbox: config.notificationMailbox,
    // For app-registration mode: show client ID but mask the secret
    backendClientId: config.backendClientId,
    hasClientSecret: !!config.backendClientSecret,
    // The env var wins over the Settings field, which then locks.
    clientSecretFromEnv: Boolean(process.env.BACKEND_CLIENT_SECRET),
    // Same rule for the client id: its field locks too.
    clientIdFromEnv: Boolean(process.env.BACKEND_CLIENT_ID),
    // GitHub App: the id, but only a flag for the key (GitHub spec 12); the
    // env vars lock their fields the same way (GitHub spec 14).
    githubAppId: config.githubAppId,
    hasGithubAppPrivateKey: !!config.githubAppPrivateKey,
    githubAppIdFromEnv: Boolean(process.env.BACKEND_GITHUB_APP_ID),
    githubAppPrivateKeyFromEnv: Boolean(process.env.BACKEND_GITHUB_APP_PRIVATE_KEY),
    // Anthropic API key: a flag only, and the env var locks the field (Anthropic key spec 8).
    hasAnthropicApiKey: !!config.anthropicApiKey,
    anthropicApiKeyFromEnv: Boolean(process.env.BACKEND_ANTHROPIC_API_KEY),
    // Foundry API key: the same (Foundry key spec 2, 3).
    hasFoundryApiKey: !!config.foundryApiKey,
    foundryApiKeyFromEnv: Boolean(process.env.BACKEND_FOUNDRY_API_KEY),
    // Optional user-assigned MI client/app ID — empty means "use the
    // system-assigned MI" which is what Azure picks when no client_id is
    // forwarded to the IDENTITY_ENDPOINT.
    managedIdentityClientId: config.managedIdentityClientId,
    brandCardRadius: config.brandCardRadius,
    tapLifetimeMinutes: config.tapLifetimeMinutes,
    // Effective brand tokens (config value or shipped default).
    // Surfaced separately so the Settings UI can show the actual
    // colour applied to mails without re-implementing the fallback
    // logic on the client.
    brandResolved: buildBrandVariables(config),
    namingConventions: config.namingConventions,
    // App Registration governance — non-string fields, surfaced explicitly.
    appRegRequirePurpose: config.appRegRequirePurpose,
    appRegRequireOwner: config.appRegRequireOwner,
    appRegRequireDescription: config.appRegRequireDescription,
    appRegRequireServiceManagementReference: config.appRegRequireServiceManagementReference,
    appRegRequiredTags: config.appRegRequiredTags,
    // IDemFlow's own app registrations (appIds only), whose disable and delete the lists block.
    // Lower-cased once here, so every list matches the same form as the jobs' matcher.
    ownAppIds: ownAppIds(config).filter(Boolean).map((id) => String(id).trim().toLowerCase()),
  };
  for (const key of CONFIG_STRING_KEYS) {
    payload[key] = config[key];
  }
  res.json(payload);
});

// ── Notification config — write ───────────────────────────────
/** Saves notification config from the GUI. The admin can configure
 *  auth mode, mailbox, app registration credentials, and IT service
 *  contact channels here instead of setting environment variables on
 *  the server. */
app.put("/api/config", gateConfigWrite, (req, res) => {
  if (refusePaused(res)) return;
  // Only the fields with dedicated validation/coercion are destructured —
  // the plain string settings flow through the CONFIG_STRING_KEYS loop below.
  const {
    backendAuthMode,
    notificationMailbox,
    backendClientId,
    backendClientSecret,
    githubAppId,
    githubAppPrivateKey,
    anthropicApiKey,
    foundryApiKey,
    managedIdentityClientId,
    schedulerEnabled,
    includeOnPremSyncedGroups,
    includeM365Groups,
    idemflowUrl,
    brandPrimary,
    brandPrimarySoftBg,
    brandPageBg,
    brandCardBg,
    brandCardRadius,
    brandTableBg,
    brandBorderColor,
    namingConventions,
    tapLifetimeMinutes,
    appRegRequirePurpose,
    appRegRequireOwner,
    appRegRequireDescription,
    appRegRequireServiceManagementReference,
    appRegRequiredTags,
  } = req.body;
  const current = readConfig();
  // `current` carries the env-injected credentials; they merge onto the FILE
  // values instead, so a save never copies one the request did not send.
  const stored = { ...DEFAULT_CONFIG, ...readJsonOr(CONFIG_PATH, {}) };

  // Validate the required-tags list — same rules the Settings UI enforces.
  if (appRegRequiredTags !== undefined) {
    const tagError = validateAppRegRequiredTags(appRegRequiredTags);
    if (tagError) return res.status(400).json({ error: tagError });
  }

  // Validate naming conventions — same rule set as the client uses, so a
  // direct API call (curl, script) cannot bypass UI validation.
  if (namingConventions !== undefined) {
    const ncError = validateNamingConventions(namingConventions);
    if (ncError) return res.status(400).json({ error: ncError });
  }

  // Validate brand colors — must be empty (= "use default") or a valid
  // CSS hex literal. Anything else is rejected so a typo cannot poison
  // the JSON and break every notification mail until manually edited.
  const HEX_RE = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/;
  const colorFields = [
    ["brandPrimary", brandPrimary],
    ["brandPrimarySoftBg", brandPrimarySoftBg],
    ["brandPageBg", brandPageBg],
    ["brandCardBg", brandCardBg],
    ["brandTableBg", brandTableBg],
    ["brandBorderColor", brandBorderColor],
  ];
  for (const [name, value] of colorFields) {
    if (typeof value === "string" && value.length > 0 && !HEX_RE.test(value)) {
      return res.status(400).json({
        error: `${name} must be a 3- or 6-digit hex color (e.g. "#0066cc") or empty to use the default.`,
      });
    }
  }

  // Reject malformed managed-identity client IDs early. An empty string
  // is the explicit signal to fall back to the system-assigned MI, so
  // we only enforce the GUID shape when the admin actually provides a
  // value. The Azure IDENTITY_ENDPOINT expects the appId/clientId of
  // the user-assigned managed identity (objectId would also work via
  // mi_res_id, but we standardise on clientId for symmetry with the
  // app-registration flow).
  if (
    typeof managedIdentityClientId === "string" &&
    managedIdentityClientId.length > 0 &&
    !/^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/.test(
      managedIdentityClientId.trim(),
    )
  ) {
    return res.status(400).json({
      error:
        'Managed Identity Client ID must be a GUID (e.g. "11111111-2222-3333-4444-555555555555") or empty to use the system-assigned managed identity.',
    });
  }

  // GitHub App ID: GitHub's numeric App ID, not its Client ID; empty means
  // "no GitHub App" (GitHub spec 16a).
  if (githubAppId !== undefined && !(typeof githubAppId === "string" && /^\d*$/.test(githubAppId.trim()))) {
    return res.status(400).json({
      error: "GitHub App ID must be the App's numeric ID (digits only, not the Client ID), or empty.",
    });
  }
  // GitHub App private key: an empty field keeps the stored key (GitHub spec
  // 16); a new one must parse as an RSA key before it is stored (spec 15).
  let newGithubKey = "";
  if (typeof githubAppPrivateKey === "string" && githubAppPrivateKey.trim()) {
    const { normalizePrivateKey, privateKeyProblem } = require("./tenant-docs-github.cjs");
    newGithubKey = normalizePrivateKey(githubAppPrivateKey);
    const problem = privateKeyProblem(newGithubKey);
    if (problem) return res.status(400).json({ error: problem });
  }

  // Anthropic API key: a string stores it, null removes it (Anthropic key spec 8).
  if (anthropicApiKey !== undefined && anthropicApiKey !== null && typeof anthropicApiKey !== "string") {
    return res.status(400).json({ error: "The Anthropic API key must be text, or null to remove it." });
  }
  if (foundryApiKey !== undefined && foundryApiKey !== null && typeof foundryApiKey !== "string") {
    return res.status(400).json({ error: "The Foundry API key must be text, or null to remove it." });
  }

  // Validate the TAP lifetime against Entra platform bounds (10 minutes to
  // 30 days) so a direct API call cannot persist a value Entra would always
  // reject. The tenant's TAP policy may narrow this further — that check
  // happens at TAP creation time (Entra returns 400) and in the Settings UI.
  if (tapLifetimeMinutes !== undefined) {
    const tapMinutes = Number(tapLifetimeMinutes);
    if (!Number.isInteger(tapMinutes) || tapMinutes < 10 || tapMinutes > 43200) {
      return res.status(400).json({
        error:
          "TAP lifetime must be a whole number of minutes between 10 and 43200 (30 days).",
      });
    }
  }

  // IDemFlow URL: the mail's rule (idemflowBaseUrl), stored normalised by
  // the string loop below; empty clears it. http stays allowed for a
  // plain-HTTP host.
  if (idemflowUrl !== undefined) {
    const base = typeof idemflowUrl === "string" ? idemflowBaseUrl(idemflowUrl) : null;
    if (base === null) {
      return res.status(400).json({
        error: "IDemFlow URL must be an absolute http:// or https:// address, or empty.",
      });
    }
    req.body.idemflowUrl = base;
  }

  const updated = {
    backendAuthMode: backendAuthMode ?? current.backendAuthMode,
    notificationMailbox: notificationMailbox ?? current.notificationMailbox,
    // A client id set by env wins and locks its field: never copy it (or a body value) into the file.
    backendClientId: process.env.BACKEND_CLIENT_ID
      ? stored.backendClientId
      : backendClientId ?? stored.backendClientId,
    // Only overwrite secret if a new one is provided (not empty string)
    backendClientSecret: backendClientSecret || stored.backendClientSecret,
    // Set by env, a GitHub App field is locked: the file keeps what it had (GitHub spec 14).
    githubAppId: process.env.BACKEND_GITHUB_APP_ID
      ? stored.githubAppId
      : githubAppId?.trim() ?? stored.githubAppId,
    // Saving an empty App ID removes the key too, so an unused App leaves no key at rest (GitHub spec 15).
    githubAppPrivateKey: process.env.BACKEND_GITHUB_APP_PRIVATE_KEY
      ? stored.githubAppPrivateKey
      : !process.env.BACKEND_GITHUB_APP_ID && githubAppId?.trim() === ""
        ? ""
        : newGithubKey || stored.githubAppPrivateKey,
    // Set by env, the field is locked; null removes the key, an empty or absent field keeps it (Anthropic key spec 8).
    anthropicApiKey: process.env.BACKEND_ANTHROPIC_API_KEY
      ? stored.anthropicApiKey
      : anthropicApiKey === null
        ? ""
        : anthropicApiKey?.trim() || stored.anthropicApiKey,
    // The Foundry API key, the same rule (Foundry key spec 2, 3).
    foundryApiKey: process.env.BACKEND_FOUNDRY_API_KEY
      ? stored.foundryApiKey
      : foundryApiKey === null
        ? ""
        : foundryApiKey?.trim() || stored.foundryApiKey,
    // Trim before persisting so a copy-pasted value with leading/trailing
    // whitespace never reaches the IDENTITY_ENDPOINT.
    managedIdentityClientId:
      typeof managedIdentityClientId === "string"
        ? managedIdentityClientId.trim()
        : current.managedIdentityClientId,
    // Strict boolean — anything else keeps the persisted value, so a
    // malformed payload can never flip the scheduler master switch.
    schedulerEnabled:
      typeof schedulerEnabled === "boolean"
        ? schedulerEnabled
        : current.schedulerEnabled,
    includeOnPremSyncedGroups:
      typeof includeOnPremSyncedGroups === "boolean"
        ? includeOnPremSyncedGroups
        : current.includeOnPremSyncedGroups,
    includeM365Groups:
      typeof includeM365Groups === "boolean"
        ? includeM365Groups
        : current.includeM365Groups,
    // Numeric fields are coerced so a missing or invalid payload value
    // falls back to the current persisted value rather than NaN-poisoning
    // the JSON file.
    brandCardRadius: brandCardRadius !== undefined
      ? (Number.isFinite(Number(brandCardRadius)) && Number(brandCardRadius) >= 0
          ? Math.round(Number(brandCardRadius))
          : current.brandCardRadius)
      : current.brandCardRadius,
    // Already validated above — undefined keeps the persisted value.
    tapLifetimeMinutes: tapLifetimeMinutes !== undefined
      ? Number(tapLifetimeMinutes)
      : current.tapLifetimeMinutes,
    // Naming conventions — accept the validated object as-is. The merge
    // helper applied on the next read fills in any sub-fields the client
    // omitted, so a partial save (e.g. only adminAccount) preserves the
    // rest of the structure.
    namingConventions: namingConventions
      ? mergeNamingConventions(namingConventions)
      : current.namingConventions,
    // App Registration governance — strict booleans (same reasoning as the
    // scheduler switch); the tags array was validated above.
    appRegRequirePurpose:
      typeof appRegRequirePurpose === "boolean"
        ? appRegRequirePurpose
        : current.appRegRequirePurpose,
    appRegRequireOwner:
      typeof appRegRequireOwner === "boolean"
        ? appRegRequireOwner
        : current.appRegRequireOwner,
    appRegRequireDescription:
      typeof appRegRequireDescription === "boolean"
        ? appRegRequireDescription
        : current.appRegRequireDescription,
    appRegRequireServiceManagementReference:
      typeof appRegRequireServiceManagementReference === "boolean"
        ? appRegRequireServiceManagementReference
        : current.appRegRequireServiceManagementReference,
    appRegRequiredTags:
      appRegRequiredTags !== undefined
        ? sanitizeAppRegTags(appRegRequiredTags)
        : current.appRegRequiredTags,
  };
  // String fields use ?? so an empty string ("") explicitly clears the
  // value, while undefined (field not in payload) leaves it untouched.
  for (const key of CONFIG_STRING_KEYS) {
    updated[key] = req.body[key] ?? current[key];
  }

  writeConfig(updated);
  res.json({ success: true, backendAuthMode: updated.backendAuthMode });
});

/**
 * Send a single notification email via Microsoft Graph.
 * Used both by the public /api/send-notification endpoint and by the
 * automation engine's notify-owners action.
 *
 * Three send paths:
 *   - delegated  → POST /me/sendMail using the forwarded user token. Sender
 *                  is the signed-in admin; no mailbox config required.
 *   - app-reg/MI → POST /users/{mailbox}/sendMail using a server-acquired
 *                  token + Exchange Online RBAC.
 *
 * Throws on errors — callers should wrap in try/catch and map to
 * user-facing messages.
 */
async function sendNotificationEmail({ to, subject, body, senderMailbox, token }) {
  const config = readConfig();
  if (config.backendAuthMode === "none") {
    throw new Error("Notifications are not configured. Set the auth mode in Settings.");
  }

  // The two paths differ only in URL + token source:
  //   delegated  → /me/sendMail with the forwarded user token (the server
  //                holds no credentials of its own; sender is implicitly /me)
  //   app-reg/MI → /users/{mailbox}/sendMail with a server-acquired token
  //                + the configured shared sender mailbox.
  const isDelegated = config.backendAuthMode === "delegated";
  let url;
  let activeToken;
  if (isDelegated) {
    if (!token) {
      throw new Error(
        "Delegated mode is active but no user token was forwarded. The frontend must acquire a Mail.Send token via MSAL and pass it as the Authorization header."
      );
    }
    url = "https://graph.microsoft.com/v1.0/me/sendMail";
    activeToken = token;
  } else {
    const mailbox = senderMailbox || config.notificationMailbox;
    if (!mailbox) {
      throw new Error("Notification mailbox not configured. Set it in Settings.");
    }
    url = `https://graph.microsoft.com/v1.0/users/${mailbox}/sendMail`;
    activeToken = token || (await acquireBackendToken(config));
  }

  // The customer logo travels as an inline attachment, read at send time
  // (ADR 0030); a body that references it while none can be read loses its
  // <img> and goes out without the logo instead of failing.
  const stored = body.includes("cid:customer-logo") ? readLogo() : null;
  if (stored && stored.status !== "ok") {
    console.warn(`[Notification] Mail sent without the customer logo: ${stored.status === "absent" ? "no logo is stored" : stored.reason}.`);
  }
  const message = buildMailMessage({ to, subject, body }, stored);

  const graphResponse = await fetch(url, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${activeToken}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ message, saveToSentItems: false }),
  });

  if (!graphResponse.ok) {
    const err = await graphResponse.text();
    console.error("[Notification] Graph sendMail error:", graphResponse.status, err);
    throw new Error(
      `Failed to send email via ${isDelegated ? "/me/sendMail" : "Graph API"} (${graphResponse.status}).`
    );
  }
}

// ── Shared mail-dispatch helpers ─────────────────────────────
/**
 * Resolve the token for an interactive mail-send endpoint. In delegated
 * mode the SPA must forward a Mail.Send bearer token — when it is missing
 * this replies 401 and returns ok:false so the handler can simply return.
 * In app-registration / managed-identity modes the send path acquires its
 * own app-only token later, so token stays null here.
 */
function resolveSendToken(req, config, res) {
  const isDelegated = config.backendAuthMode === "delegated";
  if (!isDelegated) return { ok: true, token: null, isDelegated };
  const token = getDelegatedToken(req);
  if (!token) {
    res.status(401).json({
      error:
        "Delegated mode is active. The frontend must forward a Mail.Send access token in the Authorization header.",
    });
    return { ok: false, token: null, isDelegated };
  }
  return { ok: true, token, isDelegated };
}

/**
 * Resolve the shared per-send mail context in one place: brand tokens,
 * the pre-rendered IT Service Contacts block, the customer logo block,
 * the raw contact fields and the visible sender mailbox. Every dispatch
 * site (lifecycle notifications, template test-send/render, onboarding,
 * automation runs) consumes this context so a Settings change propagates
 * everywhere consistently.
 */
function buildMailContext(config, token) {
  // Brand tokens resolved once per request so contact-block link colours
  // and the {{brand*}} placeholders in the template body stay in sync.
  const brandVars = buildBrandVariables(config);
  const logo = readLogo();
  return {
    brandVars,
    // Pre-rendered IT Service Contacts block — empty string when nothing
    // is configured; the {{contactBlock}} placeholder then collapses.
    contactBlock: buildContactBlockHtml({
      itsmIncidentUrl: config.itsmIncidentUrl,
      itsmChangeUrl: config.itsmChangeUrl,
      teamsSupportUrl: config.teamsSupportUrl,
      serviceDeskPhone: config.serviceDeskPhone,
      brandPrimary: brandVars.brandPrimary,
      brandTableBg: brandVars.brandTableBg,
      brandBorderColor: brandVars.brandBorderColor,
    }),
    // Pre-rendered customer logo block, sized from the stored file's header —
    // empty when no readable logo is stored; sendNotificationEmail attaches it.
    logoBlock: buildLogoHtml({ width: logo.width, height: logo.height, altText: config.customerLogoAltText }),
    // Raw contact fields, surfaced verbatim for per-field template use.
    contacts: {
      itsmIncidentUrl: config.itsmIncidentUrl,
      itsmChangeUrl: config.itsmChangeUrl,
      teamsSupportUrl: config.teamsSupportUrl,
      serviceDeskPhone: config.serviceDeskPhone,
    },
    // The address the recipient sees in the From header / mail footer.
    senderMailbox: resolveSenderMailbox(config, token),
  };
}

/**
 * Seed the variable map for preview/test/onboarding renders: each declared
 * variable's sample value, the envelope tokens, today's date, and the real
 * configured HTML blocks + brand tokens so the output matches production.
 * `senderMailbox` keeps its LAYOUT_SAMPLE_VARS placeholder — real-send
 * callers override it with the resolved mailbox from the mail context.
 */
function buildSampleVars(tpl, config, mailCtx) {
  const sampleVars = {};
  for (const v of tpl.variables || []) sampleVars[v.key] = v.sample;
  // Envelope tokens (notificationDate, senderMailbox) are not content
  // variables — supply their preview samples explicitly.
  Object.assign(sampleVars, LAYOUT_SAMPLE_VARS);
  // {{notificationDate}} reflects TODAY so previews and test sends match
  // what a production send would render.
  sampleVars.notificationDate = new Date().toISOString().slice(0, 10);
  // Real configured HTML blocks + brand tokens override the literal
  // sample placeholders so the output shows the actual branding.
  sampleVars.contactBlock = mailCtx.contactBlock;
  sampleVars.logoBlock = mailCtx.logoBlock;
  Object.assign(sampleVars, mailCtx.brandVars);
  // {{teamName}} from live config so the signature matches production.
  sampleVars.teamName = resolveTeamName(config);
  // The document and FAQ links are per-template configuration, not content —
  // a preview must show the real targets (or no button at all), never the
  // sample URLs.
  sampleVars.documentUrl = tpl.documentUrl || "";
  sampleVars.faqUrl = tpl.faqUrl || "";
  // The drift mail's button comes from the IDemFlow URL setting, as in a run.
  if (tpl.key === "baseline-drift-changed") sampleVars.driftOverviewUrl = driftOverviewHref(config.idemflowUrl);
  // The attestation mails' app list comes from the engine's own builders, so
  // the preview shows the table, owners column and deadline sections as sent.
  if (tpl.key?.startsWith("app-attestation-")) sampleVars.appListBlock = attestationSampleAppList(tpl.key);
  // Same for the credential expiry mails' credential table.
  if (tpl.key?.startsWith("app-credentials-")) sampleVars.credentialListBlock = credentialSampleList(tpl.key);
  // {{adminSetupUrl}} is derived, never stored: build it from whatever UPN
  // is in play (the sample here, the real account at send time) so preview
  // and production go through the identical code path.
  if (sampleVars.adminUpn) {
    sampleVars.adminSetupUrl = buildAdminSetupUrl(sampleVars.adminUpn);
  }
  return sampleVars;
}

// ── Send notification email ───────────────────────────────────
/** Sends an arbitrary HTML email to the given recipient(s). Admins use
 *  this endpoint to trigger a test send while editing a template.
 *  In delegated auth mode the request must include an Authorization header
 *  with the user's Mail.Send token — the server has no credentials of its
 *  own in that mode. */
app.post("/api/send-notification", requireIdemflowAdmin, async (req, res) => {
  const { to, subject, body, senderMailbox } = req.body;
  if (!to || !subject || !body) {
    return res
      .status(400)
      .json({ error: "Missing required fields: to, subject, body" });
  }
  // The send function searches the body for the logo reference, so it must be text.
  if (typeof body !== "string") return res.status(400).json({ error: "The body must be HTML text." });

  const config = readConfig();
  const auth = resolveSendToken(req, config, res);
  if (!auth.ok) return;

  try {
    await sendNotificationEmail({ to, subject, body, senderMailbox, token: auth.token });
    res.json({ success: true });
  } catch (err) {
    console.error("[Notification] Error:", err);
    res.status(500).json({ error: err.message || "Internal server error sending notification." });
  }
});

// ── Lifecycle notifications (apps / devices / users) ──────────
/**
 * Shared handler for the three lifecycle-notification endpoints. The
 * frontend has already performed the Graph disable/delete by the time
 * these are called — they only ship the mail, using the exact rendering
 * path of the corresponding automations (same build*Variables + same
 * sendNotificationEmail + same contact block from Settings) so an
 * admin's one-off notification is indistinguishable from an automated
 * one. Per domain only the payload validation, recipient source,
 * template keys and variable builder differ; the pipeline (validate →
 * recipients → template → token → mail context → render + send per
 * recipient) is identical.
 *
 * Request body (all three):
 *   {
 *     actionType: "disable" | "delete",
 *     <app|device|user>: { ...domain fields },
 *     <owners|recipients>: [{ id, displayName, userPrincipalName, mail? }],
 *     recipientOverride?: Array<string | { mail, displayName? }>,
 *                                     // wins over resolved recipients
 *     gracePeriodDays: number,
 *     inactivityThresholdDays?: number   // apps only
 *   }
 *
 * Response (200 even on partial failure — the frontend shows a
 * per-recipient breakdown from `results`):
 *   { results: [{ recipient, ownerName, success, error? }], totalSent, totalFailed, templateKey }
 */
function lifecycleNotifyHandler({
  payloadField,
  recipientsField,
  validatePayload,
  overrideLabel,
  noRecipientsError,
  templateKeys,
  dedupeByMail,
  logLabel,
  buildVars,
  requiresGracePeriod = true,
  // The body to render for an action: the template's own unless a route leaves a part out.
  bodyFor = (tpl) => tpl.body,
}) {
  return async (req, res) => {
    const body = req.body || {};
    const { actionType, recipientOverride, gracePeriodDays } = body;
    const payload = body[payloadField];

    // ── Validate ──────────────────────────────────────────────
    // The descriptor's templateKeys map doubles as the actionType
    // allowlist ("disable"/"delete" for lifecycle routes, "created"
    // for the post-creation owner notification).
    if (!Object.prototype.hasOwnProperty.call(templateKeys, actionType)) {
      return res.status(400).json({
        error: `actionType must be one of: ${Object.keys(templateKeys).join(", ")}`,
      });
    }
    const payloadError = validatePayload(payload);
    if (payloadError) return res.status(400).json({ error: payloadError });
    // Grace period only applies to lifecycle actions with a deletion window.
    if (
      requiresGracePeriod &&
      (typeof gracePeriodDays !== "number" || gracePeriodDays < 0)
    ) {
      return res
        .status(400)
        .json({ error: "gracePeriodDays must be a non-negative number" });
    }

    // Build the recipient list. An admin-supplied override wins over the
    // resolved owners/manager/sponsor — the escape hatch for resources
    // with no mail-enabled contact (the admin picks e.g. a security/IAM
    // inbox directly in the dialog).
    const hasOverride =
      Array.isArray(recipientOverride) && recipientOverride.length > 0;
    let resolvedRecipients = [];
    if (hasOverride) {
      // Entries are either a bare address or { mail, displayName } — the SPA
      // resolves each typed address against the directory before posting, so
      // an address belonging to a real user is greeted by name. Anything it
      // could not resolve (external address, shared mailbox) keeps the
      // generic role label.
      resolvedRecipients = recipientOverride
        .map((entry) => (typeof entry === "string" ? { mail: entry } : entry))
        .filter(
          (entry) =>
            entry && typeof entry.mail === "string" && entry.mail.trim().length > 0
        )
        .map((entry) => ({
          id: "override",
          displayName: entry.displayName || overrideLabel,
          mail: entry.mail.trim(),
          userPrincipalName: entry.mail.trim(),
        }));
    } else if (
      Array.isArray(body[recipientsField]) &&
      body[recipientsField].length > 0
    ) {
      // Normalise records — the frontend often only has the UPN, not mail,
      // so fall back to UPN-as-mail.
      resolvedRecipients = body[recipientsField]
        .map((o) => ({
          id: o.id || "recipient",
          displayName: o.displayName || o.userPrincipalName || "Unknown",
          mail: o.mail || o.userPrincipalName || null,
          userPrincipalName: o.userPrincipalName || null,
        }))
        .filter((o) => o.mail);
    }

    if (dedupeByMail) {
      // De-duplicate by mail address — a person listed as BOTH manager and
      // sponsor of the same account must not receive two identical mails.
      const seen = new Set();
      resolvedRecipients = resolvedRecipients.filter((r) => {
        const key = r.mail.toLowerCase();
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      });
    }

    if (resolvedRecipients.length === 0) {
      return res.status(400).json({ error: noRecipientsError });
    }

    // ── Resolve template based on action type ────────────────
    const templateKey = templateKeys[actionType];
    const tpl = getNotificationTemplate(templateKey);
    if (!tpl) {
      return res
        .status(500)
        .json({ error: `Notification template '${templateKey}' not found` });
    }

    // ── Token + shared mail context ───────────────────────────
    const config = readConfig();
    const auth = resolveSendToken(req, config, res);
    if (!auth.ok) return;
    const ctx = buildMailContext(config, auth.token);

    // ── Render + send per recipient ──────────────────────────
    const results = [];
    for (const recipient of resolvedRecipients) {
      const vars = {
        ...buildVars(payload, recipient, ctx, body),
        // {{teamName}} — fills the envelope footer signature; resolved
        // from config so an unconfigured tenant keeps the default.
        teamName: resolveTeamName(config),
        // {{documentUrl}} / {{faqUrl}} — the links configured on THIS
        // template. Empty when unset; the render path then drops the link
        // (and the whole help strip) instead of emitting a dead one.
        documentUrl: tpl.documentUrl || "",
        faqUrl: tpl.faqUrl || "",
      };
      const subject = renderTemplate(tpl.subject, vars);
      // Inject the vendor attribution AFTER template substitution so the
      // footer appears on every mail regardless of whether the persisted
      // (possibly admin-customised) template body included a placeholder.
      const mailBody = injectPoweredByFooter(
        renderNotificationTemplate(bodyFor(tpl, actionType), DEFAULT_ENVELOPE_BODY, vars)
      );

      try {
        await sendNotificationEmail({
          to: recipient.mail,
          subject,
          body: mailBody,
          token: auth.token,
        });
        results.push({
          recipient: recipient.mail,
          ownerName: recipient.displayName,
          success: true,
        });
      } catch (err) {
        console.error(`[${logLabel}] Failed to send to ${recipient.mail}:`, err.message);
        results.push({
          recipient: recipient.mail,
          ownerName: recipient.displayName,
          success: false,
          error: err.message,
        });
      }
    }

    const totalSent = results.filter((r) => r.success).length;
    const totalFailed = results.length - totalSent;
    res.json({ results, totalSent, totalFailed, templateKey });
  };
}

// App registrations — notified via their mail-enabled owners.
// Template: "disable" → inactive-apps-disabled, "delete" → inactive-apps-deleted.
app.post(
  "/api/apps/notify-lifecycle",
  requireIdemflowAdmin,
  lifecycleNotifyHandler({
    payloadField: "app",
    recipientsField: "owners",
    validatePayload: (app) =>
      app && app.appId && app.displayName
        ? null
        : "app.appId and app.displayName are required",
    overrideLabel: "App stakeholder",
    noRecipientsError:
      "No recipients available. Provide recipientOverride or ensure the app has at least one mail-enabled owner.",
    templateKeys: { disable: "inactive-apps-disabled", delete: "inactive-apps-deleted" },
    // A manual disable records no deletion date and no job deletes the app,
    // so its mail leaves the deletion callout out (spec cleanup-jobs 12a).
    bodyFor: (tpl, actionType) => (actionType === "disable" ? bodyWithoutDeletion(tpl) : tpl.body),
    logLabel: "Notify Lifecycle",
    buildVars: (app, owner, ctx, body) => ({
      // buildInactiveAppVariables reads `app._lastActivity` — make sure the
      // key exists (null = "Never" in the mail).
      ...buildInactiveAppVariables(
        { ...app, _lastActivity: app._lastActivity || null },
        owner,
        ctx.senderMailbox,
        body.gracePeriodDays,
        body.inactivityThresholdDays,
        ctx.contactBlock,
        ctx.contacts,
        ctx.logoBlock
      ),
      // Brand tokens merged last so the resolved values take precedence
      // over anything baked into the variable map.
      ...ctx.brandVars,
    }),
  })
);

// App registrations — owner notification right after interactive creation
// through IDemFlow. Same pipeline as the lifecycle notifications (central
// template, branding, contact block, powered-by footer); the frontend
// performs the Graph create + owner assignment first and then only ships
// the mail through here.
app.post(
  "/api/apps/notify-created",
  requireIdemflowAdmin,
  lifecycleNotifyHandler({
    payloadField: "app",
    recipientsField: "owners",
    validatePayload: (app) =>
      app && app.id && app.appId && app.displayName
        ? null
        : "app.id, app.appId and app.displayName are required",
    overrideLabel: "App stakeholder",
    noRecipientsError:
      "No recipients available. Ensure at least one owner has a mail address.",
    templateKeys: { created: "app-created" },
    requiresGracePeriod: false,
    dedupeByMail: true,
    logLabel: "Notify App Created",
    buildVars: (app, owner, ctx) => ({
      appName: app.displayName,
      appId: app.appId,
      objectId: app.id,
      appDescription: app.description || "—",
      // Key/value tags flattened to one readable line — "—" when none.
      tagsList:
        Array.isArray(app.tags) && app.tags.length > 0
          ? app.tags.join(", ")
          : "—",
      portalLink: `https://entra.microsoft.com/#view/Microsoft_AAD_RegisteredApps/ApplicationMenuBlade/~/Overview/appId/${app.appId}/isMSAApp~/false`,
      ownerName: owner.displayName,
      ownerEmail: owner.mail,
      ...commonMailVars(ctx.senderMailbox, ctx.contactBlock, ctx.contacts, ctx.logoBlock, ctx.brandVars),
    }),
  })
);

// Devices — notified via their registered owners.
// Template: "disable" → device-disabled, "delete" → device-deleted.
app.post(
  "/api/devices/notify-lifecycle",
  requireIdemflowAdmin,
  lifecycleNotifyHandler({
    payloadField: "device",
    recipientsField: "owners",
    validatePayload: (device) =>
      device && device.deviceId && device.displayName
        ? null
        : "device.deviceId and device.displayName are required",
    overrideLabel: "Device stakeholder",
    noRecipientsError:
      "No recipients available. Provide recipientOverride or ensure the device has at least one mail-enabled owner.",
    templateKeys: { disable: "device-disabled", delete: "device-deleted" },
    logLabel: "Notify Device Lifecycle",
    buildVars: (device, owner, ctx, body) =>
      buildDeviceVariables(
        device,
        owner,
        ctx.senderMailbox,
        body.gracePeriodDays,
        ctx.contactBlock,
        ctx.contacts,
        ctx.logoBlock,
        ctx.brandVars
      ),
  })
);

// Groups — notified via their owners.
// Delete only: a group has no enabled state, so there is no "disable"
// template key here and the frontend never sends that actionType.
app.post(
  "/api/groups/notify-lifecycle",
  requireIdemflowAdmin,
  lifecycleNotifyHandler({
    payloadField: "group",
    recipientsField: "owners",
    validatePayload: (group) =>
      group && group.id && group.displayName
        ? null
        : "group.id and group.displayName are required",
    overrideLabel: "Group stakeholder",
    noRecipientsError:
      "No recipients available. Provide recipientOverride or ensure the group has at least one owner with a mail address.",
    templateKeys: { delete: "group-deleted" },
    // One person owning a group twice (directly and via a synced object) is
    // common enough that a duplicate mail would look like a bug.
    dedupeByMail: true,
    logLabel: "Notify Group Lifecycle",
    buildVars: (group, owner, ctx, body) =>
      buildGroupVariables(
        group,
        owner,
        ctx.senderMailbox,
        body.gracePeriodDays,
        ctx.contactBlock,
        ctx.contacts,
        ctx.logoBlock,
        ctx.brandVars
      ),
  })
);

// Enterprise apps (service principals) — notified via their owners.
// Delete only: "Disable & notify" is out of scope, so there is no "disable"
// template key here.
app.post(
  "/api/enterprise-apps/notify-lifecycle",
  requireIdemflowAdmin,
  lifecycleNotifyHandler({
    payloadField: "servicePrincipal",
    recipientsField: "owners",
    validatePayload: (sp) =>
      sp && sp.id && sp.appId && sp.displayName
        ? null
        : "servicePrincipal.id, servicePrincipal.appId and servicePrincipal.displayName are required",
    overrideLabel: "App stakeholder",
    noRecipientsError:
      "No recipients available. Provide recipientOverride or ensure the enterprise app has at least one owner with a mail address.",
    templateKeys: { delete: "enterprise-app-deleted" },
    dedupeByMail: true,
    logLabel: "Notify Enterprise App Lifecycle",
    buildVars: (sp, owner, ctx, body) =>
      buildEnterpriseAppVariables(
        sp,
        owner,
        ctx.senderMailbox,
        body.gracePeriodDays,
        ctx.contactBlock,
        ctx.contacts,
        ctx.logoBlock,
        ctx.brandVars
      ),
  })
);

// Users — notified via the people RESPONSIBLE for the account (manager
// and/or sponsor, resolved by the frontend and passed in `recipients`;
// usually only one is set, both get the mail when present).
// Template: "disable" → user-disabled, "delete" → user-deleted.
app.post(
  "/api/users/notify-lifecycle",
  requireIdemflowAdmin,
  lifecycleNotifyHandler({
    payloadField: "user",
    recipientsField: "recipients",
    validatePayload: (user) =>
      user && user.displayName && user.userPrincipalName
        ? null
        : "user.displayName and user.userPrincipalName are required",
    overrideLabel: "Account stakeholder",
    noRecipientsError:
      "No recipients available. Provide recipientOverride or ensure the account has a manager or sponsor set.",
    templateKeys: { disable: "user-disabled", delete: "user-deleted" },
    dedupeByMail: true,
    logLabel: "Notify User Lifecycle",
    buildVars: (user, recipient, ctx, body) =>
      buildUserVariables(
        user,
        recipient,
        ctx.senderMailbox,
        body.gracePeriodDays,
        ctx.contactBlock,
        ctx.contacts,
        ctx.logoBlock,
        ctx.brandVars
      ),
  })
);

// ── Notification templates — list all ─────────────────────────
/** Returns all notification templates (subject + body + variables). */
app.get("/api/notification-templates", requireIdemflowAdmin, (_req, res) => {
  res.json(readNotificationTemplates());
});

/**
 * Validate a link an admin pasted into a template field.
 *
 * Same rule as the customer logo: mail clients block mixed content, so an
 * http link would silently fail in the recipient's client — the recipient
 * just sees a button that does nothing. Empty clears the field.
 *
 * Returns the trimmed URL, or `null` when the value violates the rule. The
 * caller turns that into a 400 with a field-specific message.
 */
function normalizeMailLink(value) {
  const link = typeof value === "string" ? value.trim() : "";
  if (link.length > 0 && !/^https:\/\//i.test(link)) return null;
  return link;
}

// ── Notification templates — update ──────────────────────────
/**
 * Persists an updated subject + content (+ document and FAQ links) for a
 * template.
 *
 * Under the standardized content model the `content` object is the single
 * source of truth — the HTML `body` is always re-derived from it via the
 * central layout renderer, never edited directly.
 *
 * `documentUrl` and `faqUrl` sit deliberately OUTSIDE `content`: they are
 * per-tenant configuration, not copy. That keeps them out of the isCustomized
 * comparison (which diffs subject + content against the shipped default), so
 * pasting a link never marks a template as admin-edited and never blocks a
 * future content update from reaching this tenant.
 */
app.put("/api/notification-templates/:key", requireIdemflowAdmin, (req, res) => {
  if (refusePaused(res)) return;
  const { subject, content, documentUrl, faqUrl } = req.body;
  if (typeof subject !== "string") {
    return res.status(400).json({ error: "subject must be a string" });
  }
  if (!content || typeof content !== "object") {
    return res.status(400).json({ error: "content must be an object" });
  }
  const link = normalizeMailLink(documentUrl);
  if (link === null) {
    return res.status(400).json({
      error: "Document link must use https:// — http URLs are blocked by mail clients.",
    });
  }
  const faqLink = normalizeMailLink(faqUrl);
  if (faqLink === null) {
    return res.status(400).json({
      error: "FAQ link must use https:// — http URLs are blocked by mail clients.",
    });
  }
  try {
    const updated = updateNotificationTemplate(req.params.key, {
      subject,
      content,
      documentUrl: link,
      faqUrl: faqLink,
      // The body of the returned copy; the store keeps no body. Rendering it
      // here also refuses a content object the layout cannot render.
      body: renderStandardLayout(content),
    });
    res.json(updated);
  } catch (err) {
    if (err.unreadableStore) throw err; // a broken store answers 500 (answerStoreError), not "unknown template"
    res.status(404).json({ error: err.message });
  }
});

// ── Notification templates — reset to default ────────────────
app.post("/api/notification-templates/:key/reset", requireIdemflowAdmin, (req, res) => {
  if (refusePaused(res)) return;
  try {
    const tpl = resetNotificationTemplate(req.params.key);
    res.json(tpl);
  } catch (err) {
    if (err.unreadableStore) throw err; // a broken store answers 500 (answerStoreError), not "unknown template"
    res.status(404).json({ error: err.message });
  }
});

// ── Notification templates — render only (no send) ──────────
/**
 * Render a template to its final HTML using the same substitution path as
 * production sends — including the customer logo block, contact block, and
 * "Powered by IDemFlow" attribution. Returns `{ subject, body }`.
 *
 * Does NOT send any mail — used by the frontend Preview pane and by the
 * delegated "Send test to me" button so the admin sees the actual final
 * output (with real logos and contact channels) instead of the raw
 * placeholder strings declared in the template's variable metadata.
 *
 * The endpoint accepts optional `{ subject, content }` overrides so unsaved
 * editor edits can be previewed without a Save round-trip first. The
 * `content` override is rendered through the standardized layout.
 */
app.post("/api/notification-templates/:key/render", requireIdemflowAdmin, (req, res) => {
  const tpl = getNotificationTemplate(req.params.key);
  if (!tpl) return res.status(404).json({ error: `Template '${req.params.key}' not found` });

  const {
    subject: overrideSubject,
    content: overrideContent,
    documentUrl: overrideDocumentUrl,
    faqUrl: overrideFaqUrl,
  } = req.body || {};
  // The body to render: a preview of unsaved content edits if supplied,
  // otherwise the template's persisted (content-derived) body.
  const bodyToRender =
    overrideContent && typeof overrideContent === "object"
      ? renderStandardLayout(overrideContent)
      : tpl.body;

  // Sample values + real configured branding/contact blocks — the shared
  // preview pipeline. senderMailbox keeps its sample placeholder here (a
  // pure preview has no token to resolve the real sender from).
  const config = readConfig();
  const mailCtx = buildMailContext(config, null);
  const sampleVars = buildSampleVars(tpl, config, mailCtx);
  // Preview unsaved links too, so the admin sees the button and the help
  // strip appear or disappear while typing instead of after a Save
  // round-trip.
  if (typeof overrideDocumentUrl === "string") {
    sampleVars.documentUrl = overrideDocumentUrl.trim();
  }
  if (typeof overrideFaqUrl === "string") {
    sampleVars.faqUrl = overrideFaqUrl.trim();
  }
  // Built per event in code: a sample over the frame being edited, never the
  // stored body or subject.
  if (req.params.key === "permission-watch") {
    const content = overrideContent && typeof overrideContent === "object" ? overrideContent : tpl.content;
    return res.json(renderPermissionWatchSample(content, sampleVars, mailCtx));
  }

  const subject = renderTemplate(overrideSubject || tpl.subject, sampleVars);
  // Inject the vendor attribution AFTER template substitution so the
  // footer appears regardless of placeholder presence — same as the
  // production send paths.
  const body = injectPoweredByFooter(renderNotificationTemplate(bodyToRender, DEFAULT_ENVELOPE_BODY, sampleVars));

  res.json({ subject, body });
});

// ── Notification templates — send test email ─────────────────
/** Renders a template with sample variables and sends it to the given
 *  address. Used by the Settings "Send test to me" button so admins can
 *  preview the rendered output in a real mail client. */
app.post("/api/notification-templates/:key/test-send", requireIdemflowAdmin, async (req, res) => {
  const tpl = getNotificationTemplate(req.params.key);
  if (!tpl) return res.status(404).json({ error: `Template '${req.params.key}' not found` });

  const {
    to,
    subject: overrideSubject,
    content: overrideContent,
    documentUrl: overrideDocumentUrl,
    faqUrl: overrideFaqUrl,
  } = req.body;
  if (!to) return res.status(400).json({ error: "Missing recipient address" });
  // Preview unsaved content edits if supplied, else the persisted body.
  const bodyToRender =
    overrideContent && typeof overrideContent === "object"
      ? renderStandardLayout(overrideContent)
      : tpl.body;

  // Resolve the token early — needed both for the actual send AND for
  // decoding the admin's UPN so the rendered footer shows the real
  // sender mailbox instead of the LAYOUT_SAMPLE_VARS placeholder.
  const config = readConfig();
  const auth = resolveSendToken(req, config, res);
  if (!auth.ok) return;

  // Sample values + real configured branding/contact blocks; override the
  // placeholder {{senderMailbox}} with the address the recipient will
  // actually see in the From header for this auth mode.
  const ctx = buildMailContext(config, auth.token);
  const sampleVars = buildSampleVars(tpl, config, ctx);
  sampleVars.senderMailbox = ctx.senderMailbox;
  // Test the unsaved links too — otherwise the test mail links somewhere
  // else than the editor currently shows.
  if (typeof overrideDocumentUrl === "string") {
    sampleVars.documentUrl = overrideDocumentUrl.trim();
  }
  if (typeof overrideFaqUrl === "string") {
    sampleVars.faqUrl = overrideFaqUrl.trim();
  }

  // Inject the vendor attribution AFTER template substitution so the
  // footer appears on every test send — including admin-customised
  // templates whose persisted body has no placeholder.
  const { subject, body } =
    req.params.key === "permission-watch"
      ? renderPermissionWatchSample(
          overrideContent && typeof overrideContent === "object" ? overrideContent : tpl.content,
          sampleVars,
          ctx,
        )
      : {
          subject: renderTemplate(overrideSubject || tpl.subject, sampleVars),
          body: injectPoweredByFooter(renderNotificationTemplate(bodyToRender, DEFAULT_ENVELOPE_BODY, sampleVars)),
        };

  try {
    await sendNotificationEmail({ to, subject, body, token: auth.token });
    res.json({ success: true });
  } catch (err) {
    console.error("[Notification] Test send error:", err);
    res.status(500).json({ error: err.message });
  }
});

// ── Admin account onboarding — send the TAP self-service mail ──
/**
 * Send the onboarding mail for a newly created admin account. The mail
 * carries the account's sign-in name and a Temporary Access Pass so the
 * owning Office user can complete first sign-in and register their security
 * info themselves (the admin account itself has no mailbox). The TAP is
 * generated by the frontend via a delegated Graph call and forwarded here
 * purely for rendering — same render + send pipeline as the test-send route.
 */
app.post("/api/admin-accounts/send-onboarding", requireIdemflowAdmin, async (req, res) => {
  const { to, recipientName, adminUpn, tapValue, tapValidHours } = req.body || {};
  if (!to || !adminUpn || !tapValue) {
    return res
      .status(400)
      .json({ error: "Missing required fields: to, adminUpn, tapValue" });
  }

  const tpl = getNotificationTemplate("admin-onboarding-tap");
  if (!tpl) {
    return res
      .status(500)
      .json({ error: "Notification template 'admin-onboarding-tap' not found" });
  }

  const config = readConfig();
  const auth = resolveSendToken(req, config, res);
  if (!auth.ok) return;

  // Seed sample values + real branding/contact blocks, then override the
  // content tokens with the real onboarding data — identical pipeline to
  // the test-send endpoint.
  const ctx = buildMailContext(config, auth.token);
  const sampleVars = buildSampleVars(tpl, config, ctx);
  sampleVars.senderMailbox = ctx.senderMailbox;

  // Real onboarding content overrides the template's sample placeholders.
  sampleVars.ownerName = recipientName || "there";
  sampleVars.adminUpn = adminUpn;
  // Rebuild the one-click setup link from the REAL UPN — buildSampleVars
  // seeded it from the placeholder above.
  sampleVars.adminSetupUrl = buildAdminSetupUrl(adminUpn);
  sampleVars.tapValue = tapValue;
  // The request value (what the TAP was actually created with) is
  // authoritative; the configured lifetime only backs a missing field.
  const validHours =
    tapValidHours || Math.round((config.tapLifetimeMinutes / 60) * 10) / 10;
  sampleVars.tapValidHours = String(validHours);
  // Readable variant for mail copy — a 30-day pass would otherwise read
  // as "720 hours".
  sampleVars.tapValidFor = formatTapValidity(validHours);

  const subject = renderTemplate(tpl.subject, sampleVars);
  const body = injectPoweredByFooter(
    renderNotificationTemplate(tpl.body, DEFAULT_ENVELOPE_BODY, sampleVars)
  );

  try {
    await sendNotificationEmail({
      to,
      subject,
      body,
      token: auth.token,
    });
    res.json({ success: true });
  } catch (err) {
    console.error("[Admin Onboarding] Send error:", err);
    res
      .status(500)
      .json({ error: err.message || "Failed to send onboarding email." });
  }
});

/**
 * Acquire an app-only token of the backend identity using the notification
 * config — for Microsoft Graph unless another `resource` is named (the Tenant
 * Documentation job also needs Azure DevOps and Microsoft Foundry).
 * Supports Managed Identity (App Service) and App Registration (client credentials).
 * Authorization for mail sending is handled by Exchange Online RBAC, not Graph permissions.
 */
async function acquireBackendToken(config, resource = "https://graph.microsoft.com") {
  if (config.backendAuthMode === "managed-identity") {
    // Azure Managed Identity token endpoint as App Service, Functions and
    // Container Apps inject it (IDENTITY_ENDPOINT + IDENTITY_HEADER). NOT a
    // VM: that serves managed identity through IMDS (169.254.169.254), which
    // this path does not call — and a self-hosted Docker host has none.
    const endpoint = process.env.IDENTITY_ENDPOINT;
    const header = process.env.IDENTITY_HEADER;

    if (!endpoint || !header) {
      throw new Error(
        "Managed Identity environment variables not available. Is the app running in Azure?"
      );
    }

    // If a user-assigned MI client/app ID was configured in Settings,
    // pass it to the IDENTITY_ENDPOINT so the host picks the requested
    // managed identity. Without `client_id`, Azure falls back to the
    // system-assigned MI — which is the right default when only one
    // identity is bound to the host.
    const params = new URLSearchParams({
      "api-version": "2019-08-01",
      resource,
    });
    if (config.managedIdentityClientId) {
      params.set("client_id", config.managedIdentityClientId);
    }
    const url = `${endpoint}?${params.toString()}`;
    const response = await fetch(url, {
      headers: { "X-IDENTITY-HEADER": header },
    });

    if (!response.ok) {
      throw new Error(`Managed Identity token request failed: ${response.status}`);
    }

    const data = await response.json();
    return data.access_token;
  }

  if (config.backendAuthMode === "app-registration") {
    // OAuth2 client credentials flow, in the home tenant: the backend identity lives
    // there and every job reads only that tenant.
    const { backendClientId, backendClientSecret } = config;

    if (!backendClientId || !backendClientSecret) {
      throw new Error(
        "App Registration credentials incomplete. Configure Client ID and Client Secret in Settings."
      );
    }
    if (!GUID_RE.test(ENTRA_TENANT)) {
      throw new Error("ENTRA_TENANT_ID on the server is not the home tenant's GUID, so the backend identity has no tenant to sign in to.");
    }

    const tokenUrl = `https://login.microsoftonline.com/${ENTRA_TENANT}/oauth2/v2.0/token`;
    const params = new URLSearchParams({
      grant_type: "client_credentials",
      client_id: backendClientId,
      client_secret: backendClientSecret,
      scope: `${resource}/.default`,
    });

    const response = await fetch(tokenUrl, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: params.toString(),
    });

    if (!response.ok) {
      throw new Error(`Client credentials token request failed: ${response.status}`);
    }

    const data = await response.json();
    return data.access_token;
  }

  throw new Error(`Unknown auth mode: ${config.backendAuthMode}`);
}

/**
 * What the backend identity (Notifications & Communication → Sending) can
 * actually do in Microsoft Graph: the application permissions carried by
 * the app-only token it gets right now. Read from the token itself, so it
 * works the same for an app registration and a managed identity, needs no
 * permission of its own, and shows exactly what an automation run holds.
 * The token itself never leaves the server.
 *
 * Behind the admin gate: it acquires a token with the instance's stored
 * credentials, which is the test for gating (see auth-gate.cjs).
 */
app.get("/api/backend-identity", requireIdemflowAdmin, async (_req, res) => {
  const config = readConfig();
  const mode = config.backendAuthMode;
  if (mode !== "app-registration" && mode !== "managed-identity") {
    return res.json({ mode, identity: null });
  }
  try {
    const token = await acquireBackendToken(config);
    const claims = JSON.parse(Buffer.from(token.split(".")[1], "base64url").toString("utf-8"));
    res.json({
      mode,
      identity: {
        appId: claims.appid || claims.azp || null,
        tenantId: claims.tid || null,
        roles: Array.isArray(claims.roles) ? [...claims.roles].sort() : [],
      },
    });
  } catch (err) {
    console.error("[Backend identity] Token check failed:", err.message);
    res.status(502).json({
      mode,
      error: err.message || "Could not acquire a token for the backend identity.",
    });
  }
});

// ── Persistent automation storage ────────────────────────────
// Automations and their execution history are stored in a JSON file
// alongside the notification config. The scheduler reads/writes this
// file to track when automations last ran and when they are due next.
const AUTOMATIONS_PATH = path.join(DATA_DIR, "automations.json");

/** Read automations data from disk — starts empty on first run.
 *  Stored automations carry a singular `operationalCategory` string. */
function readAutomations() {
  const data = readJsonOr(AUTOMATIONS_PATH, null);
  if (data) return data;
  // Never seed while paused: the file may only look missing during the other process's rename (decision 14).
  if (instanceGuard.isPaused()) throw pausedError();
  // First boot — start empty; the admin creates automations themselves.
  const seed = { automations: [], runs: {} };
  writeAutomations(seed);
  return seed;
}

/** Write the full automations state to disk (atomic — see store.cjs) */
function writeAutomations(data) {
  writeJsonAtomic(AUTOMATIONS_PATH, data);
}

// App Owner Attestation campaigns, one per automation: which apps and owners
// a campaign covers and which of its mails Graph accepted. Kept apart from
// automations.json because owners' answers (P2) write to it too.
const attestationStore = createAttestationStore(path.join(DATA_DIR, "app-attestations.json"));

// What the three cleanup jobs disabled and when they may delete it (ADR 0020),
// per automation. Kept apart from automations.json, which the UI rewrites.
const cleanupRecords = createCleanupRecordsStore(path.join(DATA_DIR, "cleanup-records.json"));

/**
 * Runs that finished but could not be recorded yet (a share hiccup), as [id, run]: the next
 * scheduler tick without a pause records them, up to a minute after the pause ends. A process
 * that exits first loses them; the next boot then records the run as interrupted (decision 42).
 */
const pendingCompletions = [];

/** How many runs a job keeps in its history, newest first (spec drift-signal, decision 15). */
const RUN_HISTORY_LIMIT = 200;

/**
 * The next run of an automation. Its template decides whether a stored
 * 15-minute schedule counts; on any other template it runs every 4 hours
 * (spec drift-signal, decision 13).
 */
function nextRunAtOf(automation) {
  return computeNextRunAt(automation.schedule, getTemplate(automation.templateId) ?? {});
}

/**
 * Why a job may not be saved with this schedule, or null: only templates
 * that allow it may run every 15 minutes (spec drift-signal, decision 13).
 */
function quarterHourlyProblem(templateId, schedule) {
  if (schedule?.frequency !== "quarterHourly" || getTemplate(templateId)?.allowQuarterHourly) return null;
  return `${getTemplate(templateId)?.name ?? "This job"} cannot run every 15 minutes. Choose every hour or a longer interval.`;
}

/**
 * Persist a completed run into the run history and restore the
 * automation's status — shared by the manual Run-Now endpoint and the
 * scheduler tick. Re-reads the store first so a long run never clobbers
 * concurrent edits.
 *
 * `restoreTo` applies ONLY while the record still says "running": if the
 * admin changed the status mid-run (e.g. disabled it), that change wins.
 * Scheduled runs also recompute nextRunAt while the automation stays
 * enabled; manual runs leave scheduling untouched. Pass `runNumber` when
 * it was already assigned up front (manual runs respond with it before
 * executing). Returns the recorded run number, or null when the
 * automation no longer exists or the run waits in `pendingCompletions`.
 */
function recordRunCompletion(id, run) {
  const completed = { ...run, completedAt: run.completedAt ?? new Date().toISOString() };
  try {
    return writeRunCompletion(id, completed);
  } catch (err) {
    // The store could not be read or written: keep the result for the next tick, so the job
    // never stays "running" until a restart (decision 42).
    pendingCompletions.push([id, completed]);
    console.warn(`[Engine] The run of ${id} is recorded once IDemFlow can save again: ${err.message}`);
    return null;
  }
}

/** The read-modify-write of `recordRunCompletion`; throws when the store cannot be read or written. */
function writeRunCompletion(id, { trigger, startedAt, engineResult, restoreTo, runNumber, completedAt }) {
  const freshData = readAutomations();
  const freshIndex = freshData.automations.findIndex((a) => a.id === id);
  if (freshIndex === -1) return null;

  if (!freshData.runs) freshData.runs = {};
  if (!freshData.runs[id]) freshData.runs[id] = [];
  const existingRuns = freshData.runs[id];
  const recordedRunNumber =
    runNumber ??
    (existingRuns.length > 0
      ? Math.max(...existingRuns.map((r) => r.runNumber)) + 1
      : 1);

  freshData.runs[id].unshift({
    runNumber: recordedRunNumber,
    startedAt,
    completedAt,
    trigger,
    status: engineResult.status,
    processedCount: engineResult.processedCount,
    actions: engineResult.actions,
  });
  // A job keeps its newest runs only, so a 15-minute job cannot grow the
  // store without bound (spec drift-signal, decision 15).
  freshData.runs[id].splice(RUN_HISTORY_LIMIT);

  const freshStatus = freshData.automations[freshIndex].status;
  const restoredStatus = freshStatus === "running" ? restoreTo : freshStatus;
  freshData.automations[freshIndex] = {
    ...freshData.automations[freshIndex],
    status: restoredStatus,
    lastRunAt: completedAt,
    lastRunStatus: engineResult.status,
    // Scheduled runs keep the cadence going (or clear it when the admin
    // disabled the automation mid-run); manual runs don't touch it.
    ...(trigger === "scheduled"
      ? {
          nextRunAt:
            restoredStatus === "enabled"
              ? nextRunAtOf(freshData.automations[freshIndex])
              : null,
        }
      : {}),
    // Run finished — drop the recovery hint and the progress (JSON.stringify omits undefined).
    statusBeforeRun: undefined,
    currentRun: undefined,
    // The baseline drift report hands back the picture its next run
    // compares against — merged into its own execution-mode slice so a
    // dry run never overwrites what the live runs remember.
    ...(engineResult.driftState
      ? {
          driftState: {
            ...(freshData.automations[freshIndex].driftState || {}),
            [engineResult.driftState.mode]: engineResult.driftState.state,
          },
        }
      : {}),
    // Its last result, one per job and independent of the mail; a failed
    // run returns none and leaves the last one in place.
    ...(engineResult.driftResult ? { driftResult: engineResult.driftResult } : {}),
    // The T0 Rights Watch's record and the holder list its next run compares against, the same way.
    ...(engineResult.t0WatchResult
      ? { t0WatchResult: engineResult.t0WatchResult, t0WatchHolders: engineResult.t0WatchHolders }
      : {}),
  };
  writeAutomations(freshData);
  return recordedRunNumber;
}

// ── Automation templates — metadata ──────────────────────────
/** Returns metadata for all built-in automation templates so the
 *  frontend can display required permissions and parameter definitions. */
app.get("/api/automation-templates", requireIdemflowOperator, (_req, res) => {
  res.json(getTemplateSummaries());
});

/**
 * An automation as the API shows it: the engine's `driftState` snapshot stays
 * on the server except what the UI reads of a Permission Watch — per mode its
 * rights, when it was taken and since when it fails. The holder keys, read gaps
 * and audiences, and the drift report's finding hashes, never leave the server.
 * The drift report's `driftResult` (catalog names, counts, dates) is served
 * for that template only: the start page and the Drift Overview read it.
 * Likewise the T0 Rights Watch's `t0WatchResult` (the start page's new T0
 * holders); its `t0WatchHolders` keys never leave the server.
 */
function projectAutomation(automation) {
  const { driftState, driftResult, t0WatchResult, t0WatchHolders: _serverOnly, ...rest } = automation;
  if (automation.templateId === "baseline-drift-report") return driftResult ? { ...rest, driftResult } : rest;
  if (automation.templateId === "t0-rights-watch") return t0WatchResult ? { ...rest, t0WatchResult } : rest;
  if (automation.templateId !== "permission-watch" || !driftState) return rest;
  const projected = {};
  for (const [mode, state] of Object.entries(driftState)) {
    if (state && typeof state === "object") {
      projected[mode] = { rights: state.rights, takenAt: state.takenAt, failingSince: state.failingSince };
    }
  }
  return { ...rest, driftState: projected };
}

// ── Automations API — read all ───────────────────────────────
/** Returns the full automations state (all automations + run history)
 *  so the frontend can hydrate its views in a single request. */
app.get("/api/automations", requireIdemflowOperator, (req, res) => {
  const data = readAutomations();
  // `?runs=none`: the jobs pages' polling leaves the run history out (run progress spec 14).
  const { runs, ...rest } = data;
  res.json({ ...(req.query.runs === "none" ? rest : data), automations: data.automations.map(projectAutomation) });
});

/**
 * Why an automation may not be saved with this templateId, or null when it
 * names a built-in template. A job without a template could never run.
 */
function templateProblem(templateId) {
  if (!templateId) return "The automation names no template.";
  // A string only: an array like ["tenant-documentation"] would pass the key
  // lookup and then miss every check that compares the id.
  if (typeof templateId !== "string") return "The automation's templateId must be a template name.";
  if (getTemplate(templateId)) return null;
  return `The template '${templateId}' does not exist in this version of IDemFlow.`;
}

/**
 * Why a Tenant Documentation job's parameters may not be saved, or null —
 * also null for every other template. The run re-checks them, because the
 * scheduler and crash recovery bypass these routes. `previous` is the stored
 * job's parameters on an update, null on a create.
 */
function tenantDocParametersProblem(templateId, parameters, previous = null) {
  if (templateId !== "tenant-documentation") return null;
  const publisher = require("./tenant-docs-publisher.cjs");
  const invalid = publisher.validateTenantDocParameters(parameters);
  if (invalid) return invalid;
  // Only when a save chooses Anthropic: a job already set to it keeps saving after Remove key, and its runs show the missing key (Anthropic key spec 7).
  const choosesAnthropic =
    publisher.illustrationProvider(parameters) === "anthropic" && publisher.illustrationProvider(previous ?? {}) !== "anthropic";
  if (choosesAnthropic && !readConfig().anthropicApiKey) {
    return `${publisher.NO_ANTHROPIC_KEY} Claude by Anthropic cannot be chosen until then.`;
  }
  // The same for Foundry with an API key (Foundry key spec 8).
  const usesFoundryKey = (p) => publisher.illustrationProvider(p) === "foundry" && publisher.foundryAuth(p) === "apiKey";
  if (usesFoundryKey(parameters) && !usesFoundryKey(previous ?? {}) && !readConfig().foundryApiKey) {
    return `${publisher.NO_FOUNDRY_KEY} Foundry with an API key cannot be chosen until then.`;
  }
  return null;
}

/**
 * Why an Orphaned App Cleanup job may not be saved, or null — also null for
 * every other template and in Dry Run. The apps it handles have no owner, so
 * in Live only its fallback recipients can be told; without one it could
 * never disable anything (spec decision 16).
 */
function orphanedAppCleanupProblem(templateId, parameters, executionMode) {
  if (templateId !== "orphaned-app-cleanup" || executionMode !== "live") return null;
  const fallback = parameters?.fallbackRecipient;
  if (typeof fallback === "string" && fallback.trim()) return null;
  return "Orphaned App Cleanup needs a fallback owner to run in Live: the apps it disables have no owner to tell. Add one under Fallback owners, or keep the job in Dry Run.";
}

/**
 * Why a Hard Deletion Protection job may not be saved, or null — also null
 * for every other template. With neither tier checked it would protect
 * nothing (spec hard-deletion-protection-job, decision 31); the run refuses
 * it too, because the scheduler bypasses these routes.
 */
function hardDeletionProtectionProblem(templateId, parameters) {
  if (templateId !== "hard-deletion-protection") return null;
  if (parameters?.includeT0 === true || parameters?.includeT1 === true) return null;
  return "Check T0, T1 or both: with no tier selected the Hard Deletion Protection job would protect nothing.";
}

// ── Automations API — create ─────────────────────────────────
/** Creates a new automation from a built-in template. The server generates
 *  the id, timestamps, and computes the initial nextRunAt based on the
 *  schedule. An unknown or missing templateId answers 400 and stores nothing. */
app.post("/api/automations", requireIdemflowAdmin, (req, res) => {
  if (refusePaused(res)) return;
  const body = req.body;
  const unknownTemplate = templateProblem(body.templateId);
  if (unknownTemplate) return res.status(400).json({ error: unknownTemplate });
  // The hosts a bearer token may reach and the folder guard (spec 4a, 16a).
  const invalid =
    tenantDocParametersProblem(body.templateId, body.parameters) ||
    orphanedAppCleanupProblem(body.templateId, body.parameters, body.executionMode) ||
    hardDeletionProtectionProblem(body.templateId, body.parameters) ||
    quarterHourlyProblem(body.templateId, body.schedule);
  if (invalid) return res.status(400).json({ error: invalid });

  const data = readAutomations();
  const now = new Date().toISOString();
  // driftState, driftResult and the T0 Rights Watch's record belong to the engine, as in the PUT below.
  const {
    driftState: _engineOwned,
    driftResult: _engineResult,
    t0WatchResult: _t0Result,
    t0WatchHolders: _t0Holders,
    currentRun: _runOwned,
    ...automationData
  } = body;

  const newAutomation = {
    ...automationData,
    id: `auto-${Date.now()}`,
    createdAt: now,
    lastRunAt: null,
    lastRunStatus: null,
    nextRunAt:
      automationData.status === "enabled" && automationData.schedule && automationData.schedule.frequency !== "manual"
        ? nextRunAtOf(automationData)
        : null,
  };

  data.automations.push(newAutomation);
  if (!data.runs) data.runs = {};
  data.runs[newAutomation.id] = [];
  writeAutomations(data);

  res.status(201).json(newAutomation);
});

// ── Automations API — update ─────────────────────────────────
/** Updates an existing automation's properties. Accepts a partial body
 *  and merges it with the existing record. Recomputes nextRunAt when
 *  the schedule or status changes. */
app.put("/api/automations/:id", requireIdemflowAdmin, (req, res) => {
  if (refusePaused(res)) return;
  const { id } = req.params;
  // driftState belongs to the engine: a body rebuilt from the projected GET must
  // never overwrite its snapshot (re-baselining a watch, or alerting on everything).
  // The drift report's driftResult and the T0 Rights Watch's record and holder list too: only their runs write them.
  const {
    driftState: _engineOwned,
    driftResult: _engineResult,
    t0WatchResult: _t0Result,
    t0WatchHolders: _t0Holders,
    currentRun: _runOwned,
    ...updates
  } = req.body;
  // Only when the body moves the job to another template: a stored job keeps its own.
  const unknownTemplate = "templateId" in updates ? templateProblem(updates.templateId) : null;
  if (unknownTemplate) return res.status(400).json({ error: unknownTemplate });
  const data = readAutomations();

  const index = data.automations.findIndex((a) => a.id === id);
  if (index === -1) {
    return res.status(404).json({ error: `Automation '${id}' not found.` });
  }

  const existing = data.automations[index];
  const updated = { ...existing, ...updates, id: existing.id, createdAt: existing.createdAt };

  // Deep-merge `parameters` rather than replacing the whole map. A partial
  // update (e.g. changing only a threshold) must NOT drop the other stored
  // parameters — losing `excludedApps` / `createdBeforeDate` would silently
  // widen the next run's scope to the engine's broader defaults. Overlay only
  // the keys the caller actually sent; an explicit value is still how you
  // change or clear a single parameter.
  if (updates.parameters && typeof updates.parameters === "object") {
    updated.parameters = { ...(existing.parameters || {}), ...updates.parameters };
  }
  // Checked only when the body touches them: a status toggle must still work
  // after the stored values stopped passing (e.g. git was removed).
  if ("parameters" in updates || "templateId" in updates) {
    const invalid = tenantDocParametersProblem(updated.templateId, updated.parameters, existing.parameters);
    if (invalid) return res.status(400).json({ error: invalid });
  }
  if ("parameters" in updates || "templateId" in updates || "executionMode" in updates) {
    const invalid = orphanedAppCleanupProblem(updated.templateId, updated.parameters, updated.executionMode);
    if (invalid) return res.status(400).json({ error: invalid });
  }
  if ("parameters" in updates || "templateId" in updates) {
    const invalid = hardDeletionProtectionProblem(updated.templateId, updated.parameters);
    if (invalid) return res.status(400).json({ error: invalid });
  }
  if ("schedule" in updates || "templateId" in updates) {
    const invalid = quarterHourlyProblem(updated.templateId, updated.schedule);
    if (invalid) return res.status(400).json({ error: invalid });
  }

  // Recompute nextRunAt if schedule or status changed
  if (updates.schedule || updates.status) {
    if (updated.status === "enabled" && updated.schedule.frequency !== "manual") {
      updated.nextRunAt = nextRunAtOf(updated);
    } else {
      updated.nextRunAt = null;
    }
  }

  data.automations[index] = updated;
  writeAutomations(data);

  // Projected like the GET: the frontend puts this object into its list cache.
  res.json(projectAutomation(updated));
});

// ── Automations API — delete ─────────────────────────────────
/** Removes an automation and its execution history permanently. */
app.delete("/api/automations/:id", requireIdemflowAdmin, (req, res) => {
  if (refusePaused(res)) return;
  const { id } = req.params;
  const data = readAutomations();

  const index = data.automations.findIndex((a) => a.id === id);
  if (index === -1) {
    return res.status(404).json({ error: `Automation '${id}' not found.` });
  }
  // A running job would go on writing cleanup records under the deleted id (spec decision 10b).
  if (data.automations[index].status === "running") {
    return res.status(409).json({
      error: `"${data.automations[index].name}" is running. Delete it once the current run has finished.`,
    });
  }

  data.automations.splice(index, 1);
  delete data.runs[id];
  writeAutomations(data);
  // An App Owner Attestation's campaign goes with it; a no-op for other jobs.
  attestationStore.remove(id);
  // So do a cleanup job's records: what it disabled is never deleted
  // automatically now (spec decision 10). An unreadable store keeps them,
  // but no job runs under this id again.
  try {
    cleanupRecords.dropAll(id);
  } catch (err) {
    console.error(`[cleanup-records] ${err.message}`);
  }

  res.json({ success: true });
});

// ── Automations API — App Owner Attestation campaign ─────────
/** The running campaign of an App Owner Attestation job for its Campaign
 *  tab: dates, counts, and every app with its owners. Gated because it
 *  returns owner data the instance read with its own identity. A store that
 *  cannot be read answers 500 with its reason, never an empty campaign. */
app.get("/api/automations/:id/campaign", requireIdemflowAdmin, (req, res) => {
  try {
    const automation = readAutomations().automations.find((a) => a.id === req.params.id);
    res.json(summarizeCampaign(attestationStore.read(req.params.id), !runsLiveOnSchedule(automation, readConfig())));
  } catch (err) {
    if (err.paused) return sendPaused(res);
    res.status(500).json({ error: err.message });
  }
});

// ── App Owner Attestation — the owner page ───────────────────
// The two endpoints a signed-in owner WITHOUT IDemFlow.Admin may call from
// /me/apps (ADR 0002), under /api/me: selfServiceGate has verified the
// IDemFlow Self-Service sign-in and named the caller on req.signedInUser. The
// one place a non-admin request makes the backend acquire an app-only token —
// the reviewed exception of ADR 0005 — which is why both only READ the
// directory: the owner deactivates or reactivates the app in the browser with
// their own token, and these endpoints record the answer in the campaign
// store. Graph details go to the server log only; the caller gets plain sentences.

/** Both owner endpoints need the instance's headless identity: the ownership check reads with it */
function attestationIdentityMissing(config) {
  return config.backendAuthMode !== "app-registration" && config.backendAuthMode !== "managed-identity";
}
const ATTESTATION_NO_IDENTITY = "Owner answers need the instance's backend identity, which is not set up.";

/** Today as a UTC "YYYY-MM-DD" — the day campaigns count in */
const todayUtc = () => new Date().toISOString().slice(0, 10);

/**
 * IDemFlow's own app registrations, which no app job may ask about or disable
 * and the owner page never offers (buildExclusionMatcher normalises them and
 * drops empty ones): the sign-in app, the Self-Service app registration, the
 * backend identity's app registration while the backend signs in with it (a
 * leftover id after a switch to Managed Identity is an ordinary app again), and
 * IDemFlow's registration in each connected tenant, the home tenant among
 * them. A malformed
 * tenants.json entry is skipped.
 */
function ownAppIds(config) {
  const backendApp = config.backendAuthMode === "app-registration" ? config.backendClientId : "";
  return [ENTRA_CLIENT, ENTRA_SELF_SERVICE_CLIENT, backendApp, ...readTenants().tenants.map((t) => t?.clientId)];
}

/** The caller's apps in every running campaign (by stored owners). No Graph call. */
app.get("/api/me/app-attestation", (req, res) => {
  const config = readConfig();
  if (attestationIdentityMissing(config)) return res.status(503).json({ error: ATTESTATION_NO_IDENTITY });
  try {
    const isOwnApp = buildExclusionMatcher("", ownAppIds(config)).match;
    const automations = readAutomations().automations;
    const isPaused = (id) => !runsLiveOnSchedule(automations.find((a) => a.id === id), config);
    res.json({ campaigns: ownerApps(attestationStore.readAll(), req.signedInUser.oid, todayUtc(), isOwnApp, isPaused) });
  } catch (err) {
    if (err.paused) return sendPaused(res);
    console.error(`[app-attestation] ${err.message}`);
    res.status(500).json({ error: STORE_UNREADABLE });
  }
});

/**
 * Record an owner's answer ("kept" | "not-needed") on an app of a running
 * campaign — the rules and their order live in answerAsOwner. The only Graph
 * access: two app-only v1.0 GETs for the live owners and isDisabled of an
 * app the caller is a stored owner of. Never writes to Graph.
 */
app.post("/api/me/app-attestation/answer", async (req, res) => {
  if (refusePaused(res)) return;
  const config = readConfig();
  if (attestationIdentityMissing(config)) return res.status(503).json({ error: ATTESTATION_NO_IDENTITY });
  const { status, body } = await answerAsOwner({
    store: attestationStore,
    body: req.body,
    user: req.signedInUser,
    today: todayUtc(),
    isOwnApp: buildExclusionMatcher("", ownAppIds(config)).match,
    readLive: async (appObjectId) => {
      const token = await acquireBackendToken(config);
      const appPath = `/applications/${encodeURIComponent(appObjectId)}`;
      const [owners, { isDisabled }] = await Promise.all([
        graphGetAllPages(`${appPath}/owners`, token, { $select: "id" }),
        graphGet(`${appPath}?$select=id,isDisabled`, token),
      ]);
      return { ownerIds: owners.map((o) => o.id), isDisabled };
    },
  });
  res.status(status).json(body);
});

// ── Automations API — trigger manual run ─────────────────────
/** Triggers an immediate (manual) execution using the automation engine.
 *  If backend auth is configured, runs real Graph API queries and
 *  (depending on executionMode) real write actions. Otherwise falls
 *  back to a simulated run with empty results.
 *
 *  In delegated auth mode the request must include an Authorization header
 *  with a Graph access token covering the scopes required by the template
 *  (the backend has no credentials of its own when delegated mode is active). */
app.post("/api/automations/:id/run", requireIdemflowAdmin, async (req, res) => {
  if (refusePaused(res)) return;
  const { id } = req.params;
  const data = readAutomations();

  const index = data.automations.findIndex((a) => a.id === id);
  if (index === -1) {
    return res.status(404).json({ error: `Automation '${id}' not found.` });
  }

  // Reject delegated runs that arrive without a forwarded token before
  // we touch the automation's status — otherwise we'd flip it to "running"
  // and never recover.
  const config = readConfig();
  let delegatedToken = null;
  if (config.backendAuthMode === "delegated") {
    delegatedToken = getDelegatedToken(req);
    if (!delegatedToken) {
      return res.status(401).json({
        error:
          "Delegated mode is active. Manual runs must forward your Graph access token in the Authorization header.",
      });
    }
  }

  const automation = data.automations[index];

  // Guard: don't start a second concurrent run of the same automation (that
  // would double-execute live mutations and race the run-history writes). A
  // disabled automation can still be run manually — Run Now is an explicit action.
  if (automation.status === "running") {
    return res.status(409).json({
      error: `"${automation.name}" is already running. Wait for the current run to finish.`,
    });
  }

  const previousStatus = automation.status;

  // Set status to "running" and persist immediately. Record the status to
  // restore to (statusBeforeRun) so crash recovery at startup can put a
  // manually-run DISABLED automation back to "disabled" instead of silently
  // re-enabling it.
  // The run's start and step live on the job while it runs (run progress spec 6).
  const startedAt = new Date().toISOString();
  data.automations[index] = { ...automation, status: "running", statusBeforeRun: previousStatus, currentRun: { startedAt, stepSince: startedAt, trigger: "manual" } };
  writeAutomations(data);

  // Determine the next run number
  if (!data.runs) data.runs = {};
  const existingRuns = data.runs[id] || [];
  const nextRunNumber = existingRuns.length > 0
    ? Math.max(...existingRuns.map((r) => r.runNumber)) + 1
    : 1;

  // Respond immediately — execution happens async
  res.json({ success: true, runNumber: nextRunNumber });

  // Execute the automation asynchronously
  let engineResult = { status: "success", processedCount: 0, actions: [] };

  try {
    engineResult = await runAutomationWithEngine(automation, delegatedToken);
  } catch (err) {
    console.error(`[Engine] Manual run failed for "${automation.name}":`, err.message);
    engineResult = {
      status: "failed",
      processedCount: 0,
      actions: [{ resourceName: "Engine", resourceIdentifier: "system", action: "Execution failed", result: "failed", error: err.message }],
    };
  }

  // Record the completed run and restore the pre-run status (unless the
  // admin changed it mid-run — recordRunCompletion keeps that change).
  const recorded = recordRunCompletion(id, {
    trigger: "manual",
    startedAt,
    engineResult,
    restoreTo: previousStatus,
    runNumber: nextRunNumber,
  });
  if (recorded === null) return;
  console.log(`[Engine] Manual run completed for "${automation.name}" (run #${nextRunNumber}, ${engineResult.status}, ${engineResult.processedCount} processed)`);
});

/**
 * Store the step a running job reports (run progress spec 3, 6): its text and
 * since when, on the job's `currentRun`. Ignored once the job no longer runs,
 * so a late report cannot bring back a finished run's progress.
 */
function reportRunStep(id, step) {
  try {
    const data = readAutomations();
    const automation = data.automations.find((a) => a.id === id);
    if (!automation || automation.status !== "running" || !automation.currentRun) return;
    automation.currentRun = { ...automation.currentRun, step, stepSince: new Date().toISOString() };
    writeAutomations(data);
  } catch (err) {
    // The step is only shown, so no failure to read or save it ever stops the run.
    console.warn(`[Engine] Could not save the step of ${id}: ${err.message}`);
  }
}

/**
 * The run a restart cut off, as a failed run record (run progress spec 7):
 * started when the run began, completed now, with one row naming the step it
 * was in. Last Run then shows the restart with Failed. Mutates `data`.
 */
function recordInterruptedRun(data, automation) {
  const now = new Date().toISOString();
  const run = automation.currentRun;
  if (!data.runs) data.runs = {};
  const runs = (data.runs[automation.id] = data.runs[automation.id] || []);
  const startedAt = run && run.startedAt ? run.startedAt : now;
  runs.unshift({
    runNumber: runs.length > 0 ? Math.max(...runs.map((r) => r.runNumber)) + 1 : 1,
    startedAt,
    completedAt: now,
    trigger: run && run.trigger === "manual" ? "manual" : "scheduled",
    status: "failed",
    processedCount: 0,
    actions: [{
      resourceName: "System",
      resourceIdentifier: "run",
      action: "Run interrupted",
      result: "failed",
      error: `Interrupted by an IDemFlow restart${run && run.step ? ` during ${run.step}` : ""}, started ${startedAt.slice(0, 16).replace("T", " ")} UTC.`,
    }],
  });
  runs.splice(RUN_HISTORY_LIMIT);
  automation.lastRunAt = now;
  automation.lastRunStatus = "failed";
  delete automation.currentRun;
}

/**
 * Execute an automation using the template engine.
 * Acquires a backend token (if auth is configured), resolves the template,
 * and runs the engine. Falls back gracefully when auth is not set up.
 *
 * In delegated auth mode the caller must pass the user-acquired token via
 * the `delegatedToken` argument — the engine then uses it for both Graph
 * queries and outbound mail (via /me/sendMail).
 */
async function runAutomationWithEngine(automation, delegatedToken = null) {
  const template = getTemplate(automation.templateId);
  if (!template) {
    return {
      status: "failed",
      processedCount: 0,
      actions: [{
        resourceName: "System",
        resourceIdentifier: "template",
        action: "Template lookup",
        result: "failed",
        error: `Unknown template: ${automation.templateId}`,
      }],
    };
  }

  const config = readConfig();
  if (config.backendAuthMode === "none") {
    // No backend auth configured — cannot call Graph API
    return {
      status: "failed",
      processedCount: 0,
      actions: [{
        resourceName: "System",
        resourceIdentifier: "auth",
        action: "Token acquisition",
        result: "failed",
        error: "Backend authentication is not configured. Go to Settings to set up Managed Identity, App Registration, or Delegated mode.",
      }],
    };
  }

  // Determine which token to use. Delegated mode requires the caller to
  // hand us a forwarded user token because the server cannot acquire one
  // headless — there is no signed-in user during a scheduler tick.
  let token;
  const isDelegated = config.backendAuthMode === "delegated";
  if (isDelegated) {
    if (!delegatedToken) {
      return {
        status: "failed",
        processedCount: 0,
        actions: [{
          resourceName: "System",
          resourceIdentifier: "auth",
          action: "Token acquisition",
          result: "failed",
          error:
            "Delegated mode requires a manual run with a forwarded user token. Scheduled runs are not supported in delegated mode.",
        }],
      };
    }
    token = delegatedToken;
  } else {
    token = await acquireBackendToken(config);
  }

  const mode = automation.executionMode || "dry-run";

  // Resolve branding, contact block, logo and sender mailbox once per run
  // so every owner mail in the run shows the same values — even if an
  // admin changes Settings mid-run.
  const mailCtx = buildMailContext(config, token);
  // ── Dry-Run Preview recipients ─────────────────────────────────
  // When an automation is configured with `sendDryRunPreview: true` and
  // the run is executing in Dry Run mode, the engine redirects every
  // notification mail it would normally send in Live mode to a list of
  // preview addresses — prefixed with "[DRY RUN PREVIEW]" and wrapped in
  // a warning banner so nobody mistakes the mail for a real production
  // notification if it gets forwarded.
  //
  // Recipient resolution order:
  //   1. Admins configured via Settings → Dry-Run preview recipients
  //      (used in every auth mode, primary path for app-registration /
  //      managed-identity because the scheduler has no "signed-in admin")
  //   2. In delegated mode, additionally the UPN claim of the forwarded
  //      user token — so clicking "Run Now" as an admin always delivers
  //      the preview to that admin even if the global setting is empty
  //
  // Both lists are concatenated and de-duplicated. An empty final list
  // means "no preview mails" — the engine will fall back to the
  // historic Dry Run behaviour (log-only rows, no actual Send).
  const previewRecipients = parsePreviewRecipients(config.dryRunPreviewRecipients);
  if (isDelegated) {
    const adminUpn = decodeAdminUpnFromToken(delegatedToken);
    if (adminUpn && !previewRecipients.includes(adminUpn)) {
      previewRecipients.push(adminUpn);
    }
  }
  const sendDryRunPreview =
    mode === "dry-run" &&
    automation.sendDryRunPreview === true &&
    previewRecipients.length > 0;

  // Build context for actions that need to send mail (notify-owners).
  // testRecipient redirects all owner mails to a single admin address in
  // test mode; senderMailbox is embedded in the rendered template footer.
  // In delegated mode, sendMail forces /me/sendMail so the signed-in admin
  // is the visible sender — resolveSenderMailbox decodes the forwarded
  // token to surface the admin's actual UPN in the footer instead of an
  // opaque "(your mailbox)" literal.
  // contacts are surfaced verbatim so the engine can pass individual
  // fields to the template renderer for power-user customisation.
  const context = {
    // Shared mail context: senderMailbox, contactBlock, logoBlock, the
    // brand tokens (spread into every {{brand*}}-aware variables map) and
    // the raw contact fields for per-field template use.
    ...mailCtx,
    testRecipient: automation.testRecipient || null,
    // Resolved team name — the automation engine reads context.teamName
    // and merges it into every vars map so the envelope footer signature
    // and any {{teamName}} body reference stay in sync with Settings.
    teamName: resolveTeamName(config),
    // Dry-Run preview plumbing — consumed by the engine's mail-sending
    // branches. When `sendDryRunPreview` is true the engine rewrites
    // recipient/subject/body and hits `sendMail` even in Dry Run mode.
    sendDryRunPreview,
    previewRecipients,
    sendMail: async ({ to, subject, body }) => {
      await sendNotificationEmail({ to, subject, body, token });
    },
    // Naming conventions threaded through so the engine can expand
    // placeholders like {{__adminAccountSuffixFilter__}} at execute time.
    // Read fresh from config on every run so a suffix change in Settings
    // is picked up immediately by the next scheduled or manual execution.
    namingConventions: config.namingConventions,
    // Baseline drift report plumbing (runBaselineDriftReport in the
    // engine): the auth mode, because the report refuses delegated runs;
    // the state its previous runs left, one slice per execution mode; and
    // the desired state it verifies against — read only by that report.
    authMode: config.backendAuthMode,
    driftState: automation.driftState || {},
    // Its last result, one per job: "drifted since" carries across runs and modes.
    driftResult: automation.driftResult ?? null,
    // The T0 Rights Watch's last record and holder list: "new" is judged against them (spec t0-rights-watch, 10a).
    t0WatchResult: automation.t0WatchResult ?? null,
    t0WatchHolders: automation.t0WatchHolders ?? null,
    readBaselineInputs: (tenantId) => readBaselineInputs(tenantId, config),
    // Permission Watch plumbing (runPermissionWatch): it keeps its snapshot
    // in the same per-mode `driftState` slice, names itself in its mail, and
    // refuses a tenant outside the global cloud.
    automationName: automation.name,
    readTenantInfo: (tenantId) => readTenantInfo(tenantId),
    // Links back into IDemFlow in the watch's and the drift report's mail: its id and the
    // "IDemFlow URL" setting (empty leaves those links out).
    automationId: automation.id,
    idemflowUrl: config.idemflowUrl || "",
    // App Owner Attestation keeps its campaigns in their own store, and
    // refuses a Live run while its owner page cannot sign anyone in.
    attestationStore,
    ownerSignInGap: OWNER_SIGN_IN_GAP,
    // The three cleanup jobs record what they disabled, to delete it later.
    cleanupRecords,
    // IDemFlow's own app registrations, which no app job may ask about or disable.
    ownAppIds: ownAppIds(config),
    // Tenant Documentation: tokens of the backend identity for Azure DevOps
    // and Foundry, and the version its home page names.
    acquireToken: (resource) => acquireBackendToken(config, resource),
    // ... and on GitHub an installation token of the GitHub App from Settings
    // (GitHub spec 10); the env vars win, as readConfig resolved them.
    acquireGithubToken: ({ owner, repo }) =>
      require("./tenant-docs-github.cjs").installationToken({ appId: config.githubAppId, privateKey: config.githubAppPrivateKey, owner, repo }),
    // ... and the Anthropic API key from Settings when Claude by Anthropic draws the illustrations (Anthropic key spec 8).
    anthropicApiKey: config.anthropicApiKey || "",
    // ... and the Foundry API key when a Foundry job signs in with it (Foundry key spec 6).
    foundryApiKey: config.foundryApiKey || "",
    // A long job names its current step for the jobs pages (run progress spec 2, 3).
    reportStep: (step) => reportRunStep(automation.id, step),
    appVersion: APP_VERSION,
    // ... and the uploaded customer logo for its start page (start page spec 16, 20; logo spec 17).
    customerLogo: { read: readLogo, altText: config.customerLogoAltText || "" },
  };

  return executeAutomation(template, automation.parameters, token, mode, context);
}

/**
 * Name and cloud of the tenant a backend token was issued for, from
 * tenants.json. An unknown tenant counts as global: the home tenant is
 * bootstrapped as global, and the backend authenticates nowhere else.
 */
function readTenantInfo(tenantId) {
  const wanted = String(tenantId).toLowerCase();
  const tenant = readTenants().tenants.find((t) => String(t.id).toLowerCase() === wanted);
  return { label: tenant?.displayName || "", cloud: tenant?.cloud || "global" };
}

/**
 * The desired state the baseline drift report verifies, for the tenant
 * its token was issued for. Same composition as the Drift Overview in the
 * browser (useCaGovernance.forTenant): posture choices and overrides are
 * instance-wide, the CA governance entry is per tenant, and the CA naming
 * schema is instance-wide again — `null` lets the check use the shipped
 * one. Keys are matched case-insensitively because `tid` is lowercase and
 * a hand-edited store may not be. No other tenant's entry is ever used:
 * one tenant's approved snapshot against another's policies would report
 * every policy as changed.
 */
function readBaselineInputs(tenantId, config) {
  const wanted = String(tenantId).toLowerCase();
  const { overrides, activePostures } = readPostureOverrides();
  const caTenants = readCaGovernance().tenants;
  const caKey = Object.keys(caTenants).find((key) => key.toLowerCase() === wanted);
  const tenant = readTenants().tenants.find((t) => String(t.id).toLowerCase() === wanted);
  return {
    activePostures,
    overrides,
    caConfig: {
      ...(caKey ? caTenants[caKey] : {}),
      namingSchema: config.namingConventions?.conditionalAccess ?? null,
    },
    tenantLabel: tenant?.displayName || `Tenant ${tenantId}`,
  };
}

// ── Posture overrides — persisted desired-state customisations ─
// Identity admins parameterise the opinionated postures shipped in
// src/gui/src/lib/baselines/postureCatalog.ts. Each override is a
// sparse object that gets deep-merged on top of the recommended
// `desired` body before the verify/apply runs against Microsoft Graph.
//
// File shape (intentionally tenant-shared so multi-admin tenants see
// the same effective state):
//   {
//     "version": 1,
//     "overrides": {
//       "<categoryId>": {
//         "<postureId>": {
//           "<graphEndpoint>": { ...sparse override... }
//         }
//       }
//     }
//   }
//
// We never merge env vars here — overrides are admin-curated runtime
// state, not deployment config. Loss of this file = back to recommended
// defaults (no data loss beyond the customisations themselves).
const POSTURE_OVERRIDES_PATH = path.join(DATA_DIR, "posture-overrides.json");

/** Read overrides from disk. Returns the empty shape on first start or a file of another shape; an unreadable file throws. */
function readPostureOverrides() {
  const parsed = readJsonOr(POSTURE_OVERRIDES_PATH, null);
  if (parsed && typeof parsed === "object" && parsed.overrides) return parsed;
  return { version: 1, overrides: {}, activePostures: {} };
}

/** Persist the full overrides map (atomic). Admin always PUTs the whole tree. */
function writePostureOverrides(data) {
  writeJsonAtomic(POSTURE_OVERRIDES_PATH, data);
}

// GET — return the full override map. Frontend caches it client-side.
app.get("/api/posture-overrides", requireIdemflowOperator, (_req, res) => {
  res.json(readPostureOverrides());
});

// PUT — replace the full override map. We accept the whole tree (rather
// than per-category PATCH) because the UI mutates client-side and saves
// in one shot. Validation is intentionally minimal: we trust that the
// frontend has built a sparse desired-shaped object. The verify engine
// will silently ignore stale categoryIds / postureIds / endpoints,
// which is the safe failure mode (over-cautious admins won't see weird
// "drift" coming from leftover overrides).
// Gated: this store IS the desired state. It decides what "Fix all" writes
// into the tenant and what the drift report checks, for every admin and
// every tenant of the instance — so an ungated write would let anyone who
// can reach the port choose the values the next admin applies.
app.put("/api/posture-overrides", requireIdemflowAdmin, (req, res) => {
  if (refusePaused(res)) return;
  const body = req.body;
  // Two independent writers share this store: the overrides editor PUTs
  // { overrides }, the active-posture selector PUTs { activePostures }.
  // Each slice replaces only itself; the omitted slice keeps its persisted
  // value — so neither writer can clobber the other's state.
  const hasOverrides = body && typeof body === "object" && typeof body.overrides === "object";
  const hasActivePostures =
    body &&
    typeof body === "object" &&
    body.activePostures &&
    typeof body.activePostures === "object" &&
    !Array.isArray(body.activePostures) &&
    Object.values(body.activePostures).every((v) => typeof v === "string");
  if (!hasOverrides && !hasActivePostures) {
    return res.status(400).json({
      error:
        "Invalid body. Expected { version: 1, overrides: {...} } and/or { activePostures: { categoryId: postureId } }.",
    });
  }
  const current = readPostureOverrides();
  const next = {
    version: typeof body.version === "number" ? body.version : 1,
    overrides: hasOverrides ? body.overrides : current.overrides,
    activePostures: hasActivePostures ? body.activePostures : current.activePostures,
  };
  try {
    writePostureOverrides(next);
    res.json(next);
  } catch (err) {
    res
      .status(500)
      .json({ error: `Could not persist overrides: ${err.message}` });
  }
});

// ── Conditional Access governance — per-tenant desired state ────
// Conditional Access is the one baseline category with no product-wide
// recommendation: policy bodies embed tenant-specific group, location
// and application ids, and splitting protections across one policy or
// ten are equally valid designs. So the desired state comes from the
// admin, and this store holds it.
//
// Unlike posture-overrides, this store is keyed BY TENANT. The snapshot
// is a set of real policy bodies full of GUIDs that exist in exactly one
// directory; applying tenant A's snapshot to tenant B would report every
// policy as drifted. The break-glass account ids are tenant-specific for
// the same reason.
//
// File shape:
//   {
//     "version": 1,
//     "tenants": {
//       "<tenantId>": {
//         "breakGlassUserIds": ["<objectId>", ...],
//         "snapshot": { "capturedAt": "<ISO>", "policies": [ ... ] }
//       }
//     }
//   }
//
// Every key is optional: a tenant that only declared break-glass
// accounts has no snapshot, and the checks that lack their input report
// "missing" rather than failing. Loss of this file means the CA checks
// go back to reporting "not configured" — no tenant state is affected,
// because nothing here is ever written to Microsoft Graph.
const CA_GOVERNANCE_PATH = path.join(DATA_DIR, "ca-governance.json");

/** Read CA governance config. Returns the empty shape on first start or a file of another shape; an unreadable file throws. */
function readCaGovernance() {
  const parsed = readJsonOr(CA_GOVERNANCE_PATH, null);
  if (
    parsed &&
    typeof parsed === "object" &&
    parsed.tenants &&
    typeof parsed.tenants === "object" &&
    !Array.isArray(parsed.tenants)
  ) {
    return { version: 1, tenants: parsed.tenants };
  }
  return { version: 1, tenants: {} };
}

/** Persist the full CA governance tree (atomic). */
function writeCaGovernance(data) {
  writeJsonAtomic(CA_GOVERNANCE_PATH, data);
}

// GET — the full tenant-keyed tree. The frontend slices it by the
// active tenant, and the settings export saves the whole tree.
app.get("/api/ca-governance", requireIdemflowOperator, (_req, res) => {
  res.json(readCaGovernance());
});

// PUT — merge one tenant's config. Three independent writers share this
// store (break-glass declaration, naming schema, snapshot upload), so
// the body carries only the keys it owns and the rest of that tenant's
// entry is preserved. Other tenants are never touched.
// Gated for the same reason as the posture overrides: the declared
// break-glass accounts and the approved snapshot are the desired state the
// CA checks and the drift report verify against.
app.put("/api/ca-governance/:tenantId", requireIdemflowAdmin, (req, res) => {
  if (refusePaused(res)) return;
  const tenantId = req.params.tenantId;
  if (!GUID_RE.test(tenantId)) {
    return res
      .status(400)
      .json({ error: "Tenant id must be a GUID." });
  }
  const body = req.body;
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return res.status(400).json({
      error:
        "Invalid body. Expected an object with any of: breakGlassUserIds, snapshot.",
    });
  }
  if (
    body.breakGlassUserIds !== undefined &&
    (!Array.isArray(body.breakGlassUserIds) ||
      !body.breakGlassUserIds.every((id) => typeof id === "string"))
  ) {
    return res
      .status(400)
      .json({ error: "breakGlassUserIds must be an array of object ids." });
  }
  if (
    body.snapshot !== undefined &&
    body.snapshot !== null &&
    (typeof body.snapshot !== "object" || !Array.isArray(body.snapshot.policies))
  ) {
    return res.status(400).json({
      error: "snapshot must be an object with a policies array.",
    });
  }

  const current = readCaGovernance();
  const existing = current.tenants[tenantId] || {};
  const next = { ...existing };
  // Per-key merge: `undefined` keeps the stored value, explicit null
  // clears it (how an admin removes a snapshot or schema override).
  // The naming schema is not accepted here: it moved to the instance-wide
  // config (PUT /api/config).
  for (const key of ["breakGlassUserIds", "snapshot"]) {
    if (body[key] === undefined) continue;
    if (body[key] === null) delete next[key];
    else next[key] = body[key];
  }

  const tree = {
    version: 1,
    tenants: { ...current.tenants, [tenantId]: next },
  };
  try {
    writeCaGovernance(tree);
    res.json(tree);
  } catch (err) {
    res.status(500).json({
      error: `Could not persist Conditional Access governance config: ${err.message}`,
    });
  }
});

// ── PIM activation history (durable, beyond Graph's ~30-day window) ──
//
// Microsoft Graph only retains `roleAssignmentScheduleRequests` for
// roughly 30–40 days — once a self-activation request ages out, Graph
// can no longer tell us "when did this admin last activate this role".
// That makes the 90/180-day staleness signal impossible from Graph
// alone.
//
// To bridge that gap the frontend periodically reads the last ~30 days
// of self-activations from Graph and POSTs them here. We merge each
// observation into a durable JSON store, always keeping the MAX date.
// Over time this accumulates true long-term history: a role activated
// 200 days ago and never since stays recorded as 200 days old, even
// though Graph forgot about it months ago.
//
// File shape (keyed by tenant: the PIM Overview page syncs whichever
// tenant is active, and a record must stay attributable to its tenant):
//   {
//     "version": 1,
//     "tenants": {
//       "<tenantId>": {
//         "<principalId>|<roleDefinitionId>|<directoryScopeId>": {
//           "principalId": "...", "roleDefinitionId": "...",
//           "directoryScopeId": "/", "lastActivationDateTime": "<ISO>",
//           "observedAt": "<ISO>"
//         }
//       }
//     }
//   }
//
// Loss of this file = history resets to whatever Graph still has (the
// last ~30 days); it rebuilds itself from that point forward.
const PIM_ACTIVATION_HISTORY_PATH = path.join(
  DATA_DIR,
  "pim-activation-history.json",
);

/** Read the activation history of every tenant. Returns the empty shape on
 *  first start or a file of another shape; an unreadable file throws, so
 *  the next sync never writes over history older than Graph's ~30 days. */
function readPimActivationHistory() {
  const parsed = readJsonOr(PIM_ACTIVATION_HISTORY_PATH, null);
  if (
    parsed &&
    typeof parsed === "object" &&
    parsed.tenants &&
    typeof parsed.tenants === "object" &&
    !Array.isArray(parsed.tenants)
  ) {
    return { version: 1, tenants: parsed.tenants };
  }
  return { version: 1, tenants: {} };
}

/** Persist the full activation history tree (atomic — see store.cjs).
 *  This store holds long-term PIM history Graph can no longer provide
 *  (requests drop out after ~30 days), so a truncated write would
 *  silently lose everything older than Graph's window. */
function writePimActivationHistory(data) {
  writeJsonAtomic(PIM_ACTIVATION_HISTORY_PATH, data);
}

// GET — return one tenant's durable activation history. The frontend uses
// this to render the "Last Activation" column even before (or instead
// of) a fresh Graph sync.
app.get("/api/pim-activation-history/:tenantId", requireIdemflowOperator, (req, res) => {
  const tenantId = req.params.tenantId;
  if (!GUID_RE.test(tenantId)) {
    return res.status(400).json({ error: "Tenant id must be a GUID." });
  }
  res.json({
    version: 1,
    activations: readPimActivationHistory().tenants[tenantId] || {},
  });
});

// POST — merge a batch of observed self-activations into one tenant's
// history and answer that tenant's merged history.
// Body: { observations: [{ principalId, roleDefinitionId,
//          directoryScopeId, lastActivationDateTime }] }
// Each observation only ever moves a record's date FORWARD — the store
// is a high-water mark, never overwritten with an older or missing date.
// Admin-gated for exactly that reason: one forged date would stay for good
// and make a stale eligibility look recently used. Without the admin role the
// hook keeps what Graph showed it in the browser and writes nothing here.
app.post("/api/pim-activation-history/:tenantId/sync", requireIdemflowAdmin, (req, res) => {
  if (refusePaused(res)) return;
  const tenantId = req.params.tenantId;
  if (!GUID_RE.test(tenantId)) {
    return res.status(400).json({ error: "Tenant id must be a GUID." });
  }
  const body = req.body;
  if (!body || !Array.isArray(body.observations)) {
    return res.status(400).json({
      error: "Invalid body. Expected { observations: [...] }.",
    });
  }

  const store = readPimActivationHistory();
  const activations = { ...store.tenants[tenantId] };
  const now = new Date().toISOString();
  let updated = 0;

  for (const obs of body.observations) {
    // Skip malformed entries rather than failing the whole sync — a
    // single bad row must not block recording the others.
    if (
      !obs ||
      typeof obs.principalId !== "string" ||
      typeof obs.roleDefinitionId !== "string" ||
      typeof obs.lastActivationDateTime !== "string"
    ) {
      continue;
    }
    const scope =
      typeof obs.directoryScopeId === "string" && obs.directoryScopeId
        ? obs.directoryScopeId
        : "/";
    const observed = new Date(obs.lastActivationDateTime);
    if (isNaN(observed.getTime())) continue;
    // Graph sets these timestamps, so a real one is never ahead of now by
    // more than clock skew; a future date would pin the high-water mark.
    if (observed.getTime() > Date.now() + 5 * 60 * 1000) continue;

    const key = `${obs.principalId}|${obs.roleDefinitionId}|${scope}`;
    const existing = activations[key];
    // High-water mark: only record if this observation is newer than
    // what we already have. Graph's 30-day window may stop reporting an
    // old activation entirely — the durable store must never regress.
    if (
      !existing ||
      new Date(existing.lastActivationDateTime).getTime() < observed.getTime()
    ) {
      activations[key] = {
        principalId: obs.principalId,
        roleDefinitionId: obs.roleDefinitionId,
        directoryScopeId: scope,
        lastActivationDateTime: observed.toISOString(),
        observedAt: now,
      };
      updated++;
    }
  }

  try {
    // Only touch the disk when something actually changed — most syncs
    // re-observe the same recent activations and change nothing.
    if (updated > 0) {
      writePimActivationHistory({
        version: 1,
        tenants: { ...store.tenants, [tenantId]: activations },
      });
    }
    res.json({ version: 1, activations, updated });
  } catch (err) {
    res.status(500).json({
      error: `Could not persist activation history: ${err.message}`,
    });
  }
});

// ── Multi-tenant connector: tenant registry ──────────────────
//
// IDemFlow can connect additional Entra ID tenants alongside the
// original "home" tenant it was installed against. Each connected
// tenant has its OWN dedicated single-tenant app registration, created
// inside that tenant — there is intentionally no multi-tenant app
// registration, so the blast radius of any one credential is exactly
// one tenant.
//
// File shape (tenants.json):
//   {
//     "version": 1,
//     "tenants": [
//       {
//         "id": "<tenant GUID>",
//         "displayName": "Contoso Production",
//         "cloud": "global",                // "global" | "china"
//         "clientId": "<app reg client id in THIS tenant>",
//         "isHomeTenant": true,
//         "enabled": true,
//         "createdAt": "<ISO>",
//         "adminAccountDomain": "contoso.com",  // optional, absent = initial domain
//         "cloudUserDomain": "contoso.com"      // optional, absent = initial domain
//       }
//     ]
//   }
const TENANTS_PATH = path.join(DATA_DIR, "tenants.json");

/** Sovereign clouds a tenant can live in (mirrors src/config/clouds.ts). */
const VALID_CLOUDS = ["global", "china"];

/**
 * A lowercase domain name, as a verified domain is used in a UPN: dot-separated
 * labels of a-z, 0-9 and inner hyphens, at least two labels, 253 characters at most.
 */
const DOMAIN_RE = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

/** The per-tenant account domains PUT accepts, with the words its refusal uses. */
const ACCOUNT_DOMAIN_FIELDS = { adminAccountDomain: "admin accounts", cloudUserDomain: "cloud-only users" };

/** Read the tenant registry. Returns the empty shape on first start or a file of another shape; an unreadable file throws. */
function readTenants() {
  const parsed = readJsonOr(TENANTS_PATH, null);
  if (parsed && typeof parsed === "object" && Array.isArray(parsed.tenants)) {
    return { version: 1, tenants: parsed.tenants };
  }
  return { version: 1, tenants: [] };
}

/** Persist the tenant registry (atomic — see store.cjs). */
function writeTenants(data) {
  writeJsonAtomic(TENANTS_PATH, data);
}

/**
 * Project a stored tenant record to the shape returned to the browser: an
 * allowlist, so a field someone added to the file by hand never leaves the
 * backend.
 */
function projectTenant(t) {
  return {
    id: t.id,
    displayName: t.displayName,
    cloud: t.cloud,
    clientId: t.clientId || "",
    isHomeTenant: !!t.isHomeTenant,
    enabled: t.enabled !== false,
    createdAt: t.createdAt || null,
    // Only when set: absent means the initial onmicrosoft.com domain.
    ...(t.adminAccountDomain && { adminAccountDomain: t.adminAccountDomain }),
    ...(t.cloudUserDomain && { cloudUserDomain: t.cloudUserDomain }),
  };
}

/**
 * Validate a POST /api/tenants payload. Returns null when valid, or a
 * user-facing error string. The Tenants UI validates client-side too,
 * but the server enforces the same rules so a direct API call (curl,
 * script) cannot poison the registry.
 */
function validateNewTenant(body) {
  if (!body || typeof body !== "object") return "Request body must be an object.";
  if (typeof body.id !== "string" || !GUID_RE.test(body.id)) {
    return "Tenant id must be a valid GUID.";
  }
  if (typeof body.displayName !== "string" || body.displayName.trim().length === 0) {
    return "Display name is required.";
  }
  if (body.displayName.length > 128) {
    return "Display name must be 128 characters or fewer.";
  }
  if (!VALID_CLOUDS.includes(body.cloud)) {
    return `Cloud must be one of: ${VALID_CLOUDS.join(", ")}.`;
  }
  if (typeof body.clientId !== "string" || !GUID_RE.test(body.clientId)) {
    return "App registration client id must be a valid GUID.";
  }
  return null;
}

/**
 * Guarantee that tenants.json holds a record for the home tenant, the Entra
 * tenant this instance signs its admins in to. Idempotent: safe to call on
 * every boot and on every frontend bootstrap. It only adds a record or fills
 * in the home flag and a missing client id; every other field an admin set
 * (the account domains among them) stays as stored.
 */
function ensureHomeTenant(homeTenantId, homeClientId, homeDisplayName) {
  if (!homeTenantId || !GUID_RE.test(homeTenantId)) return;
  const data = readTenants();

  const existingHome = data.tenants.find((t) => t.isHomeTenant);
  if (existingHome) {
    // Backfill the client id if an earlier boot recorded the home tenant
    // before the client id was known (env-var boot vs. frontend boot).
    if (!existingHome.clientId && homeClientId) {
      existingHome.clientId = homeClientId;
      writeTenants(data);
    }
    return;
  }

  // Defensive: a non-home record with the same id already exists (e.g.
  // the admin added their own tenant before bootstrap ran) — promote it.
  const collision = data.tenants.find((t) => t.id === homeTenantId);
  if (collision) {
    collision.isHomeTenant = true;
    if (!collision.clientId && homeClientId) collision.clientId = homeClientId;
    writeTenants(data);
    return;
  }

  data.tenants.push(newHomeTenant(homeTenantId, homeClientId, homeDisplayName));
  writeTenants(data);
}

/** The record ensureHomeTenant adds for a home tenant the registry does not hold yet. */
function newHomeTenant(homeTenantId, homeClientId, homeDisplayName) {
  return {
    id: homeTenantId,
    displayName: homeDisplayName || "Home tenant",
    cloud: "global",
    clientId: homeClientId || "",
    isHomeTenant: true,
    enabled: true,
    createdAt: new Date().toISOString(),
  };
}

/**
 * What ensure-home answers while paused (decision 14): the stored list, with the home tenant
 * added in memory only when no record holds it; nothing is written and no client id backfilled.
 */
function tenantsWithHomeInMemory(homeTenantId, homeClientId, homeDisplayName) {
  const { tenants } = readTenants();
  if (tenants.some((t) => t.isHomeTenant || t.id === homeTenantId)) return tenants;
  return [...tenants, newHomeTenant(homeTenantId, homeClientId, homeDisplayName)];
}

/**
 * Exchange Online Admin API proxy — the ONLY reason this route exists is CORS:
 * https://outlook.office365.com sends no CORS headers, so the SPA cannot call
 * the Admin API directly the way it calls Graph and ARM. The browser acquires
 * the delegated Exchange token itself (audience outlook.office365.com, scope
 * Exchange.Manage) and forwards it here; this backend holds NO credentials
 * of its own and never acquires a token for Exchange — it only relays.
 *
 * Behind adminAppGate and requireIdemflowOperator: the caller's ID token
 * travels on X-IdemFlow-Id-Token, the Exchange token stays on Authorization.
 * The gates answer before the tenant check, so the relay tells no one without
 * IDemFlow Operator which tenants this instance manages.
 *
 * Read-only by construction: only the cmdlets in EXO_READONLY_CMDLETS may be
 * invoked. Without that allowlist this endpoint would be an arbitrary-Exchange-
 * command execution hole for anything that can reach the backend, which is
 * exactly the confused-deputy risk a token-relaying proxy invites.
 *
 * STABILITY RISK — adminapi/beta/{tenant}/InvokeCommand is undocumented and
 * unsupported by Microsoft. It can change or disappear without notice. It is
 * used anyway because the supported Admin API (adminapi/v2.0) exposes only six
 * endpoints — AcceptedDomain, DistributionGroupMember,
 * DynamicDistributionGroupMember, Mailbox, MailboxFolderPermission,
 * OrganizationConfig — and none of them expose Exchange RBAC. There is
 * currently no supported way to read Exchange role assignments.
 * See docs/engineering-backlog.md.
 */
const EXO_READONLY_CMDLETS = new Set([
  "Get-ManagementRoleAssignment",
  "Get-RoleGroup",
  "Get-RoleGroupMember",
  "Get-ManagementRole",
  "Get-ManagementScope",
  // Names the recipient a management scope filters on. A scope narrowed to one
  // mailbox stores an EXCHANGE recipient id, and a mailbox carries three
  // different GUIDs with only ExternalDirectoryObjectId known to Entra — so
  // Microsoft Graph cannot translate it and this is the only way to show a name
  // instead of a GUID. Get-Recipient, not Get-Mailbox: a scope can target any
  // recipient type.
  "Get-Recipient",
]);

app.post("/api/exo/invoke", requireIdemflowOperator, async (req, res) => {
  const token = getDelegatedToken(req);
  if (!token) {
    return res.status(401).json({
      error:
        "The frontend must forward a delegated Exchange access token (audience outlook.office365.com) in the Authorization header.",
    });
  }

  const { tenantId, cmdlet, parameters, anchorMailbox } = req.body || {};
  if (!tenantId || typeof tenantId !== "string" || !GUID_RE.test(tenantId)) {
    return res.status(400).json({ error: "A valid tenant id (GUID) is required." });
  }
  // Even for a signed-in caller the relay serves only the tenants this instance
  // manages — it must not become a free Exchange proxy for any tenant.
  const wantedTenant = tenantId.toLowerCase();
  if (!readTenants().tenants.some((t) => String(t.id).toLowerCase() === wantedTenant)) {
    return res.status(400).json({ error: "This tenant is not connected to IDemFlow." });
  }
  if (typeof cmdlet !== "string" || !EXO_READONLY_CMDLETS.has(cmdlet)) {
    return res.status(400).json({
      error: `Cmdlet not allowed. This proxy is read-only and accepts: ${[...EXO_READONLY_CMDLETS].join(", ")}.`,
    });
  }
  if (parameters !== undefined && (typeof parameters !== "object" || parameters === null || Array.isArray(parameters))) {
    return res.status(400).json({ error: "Parameters must be an object." });
  }

  try {
    const response = await fetch(
      `https://outlook.office365.com/adminapi/beta/${tenantId}/InvokeCommand`,
      {
        method: "POST",
        // Header set matches what existing Exchange admin REST clients send and
        // what Vasil Michev's public write-up describes, because this endpoint
        // is undocumented (see the note above the route). None of the headers
        // fixed the 403 this feature originally failed with — that was the
        // missing Exchange.Manage permission (see authConfig.ts). They are kept
        // because they match what working clients send.
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
          Accept: "application/json",
          // Without this the service answers in CLIXML — a body that decodes to
          // NUL padding under UTF-8 and looks empty.
          "X-ResponseFormat": "json",
          "X-CmdletName": cmdlet,
          "X-SerializationLevel": "Partial",
          Prefer: "odata.maxpagesize=1000",
          // Mandatory routing hint: the UPN of the signed-in admin, with the
          // "UPN:" prefix — a bare value is read as an SMTP address instead.
          ...(anchorMailbox
            ? { "X-AnchorMailbox": `UPN:${String(anchorMailbox)}` }
            : {}),
        },
        body: JSON.stringify({
          CmdletInput: { CmdletName: cmdlet, Parameters: parameters || {} },
        }),
      },
    );

    const raw = Buffer.from(await response.arrayBuffer());
    const text = raw.toString("utf8");
    if (!response.ok) {
      // Surface status + Exchange's message, never the forwarded token.
      // Exchange often answers with no body and no x-ms-diagnostics at all, so
      // the response headers are the only diagnosis material. See the
      // "Exchange Online Admin API" section in src/gui/CLAUDE.md for how to
      // read them.
      let body = text.replace(/\0/g, "").trim();
      // Exchange declares application/json with a non-zero content-length yet
      // the UTF-8 decode comes out blank. Try UTF-16 before concluding the
      // bytes are meaningless, then fall back to a hex dump of the head — that
      // distinguishes "we decode it wrong" from "there is nothing to read".
      if (!body && raw.length) {
        const utf16 = raw.toString("utf16le").replace(/\0/g, "").trim();
        body = utf16 || `<${raw.length} undecodable bytes: ${raw.subarray(0, 48).toString("hex")}>`;
      }
      const diagnostics = response.headers.get("x-ms-diagnostics");
      // Neither a body nor x-ms-diagnostics means the rejection did not come
      // from Exchange's API layer at all (it always sets that header). Fall
      // back to the response headers — server/request-id/www-authenticate
      // identify who actually answered. They carry no credentials of ours;
      // set-cookie is dropped anyway as noise.
      const detail =
        [body, diagnostics].filter(Boolean).join(" | ") ||
        `Exchange returned no error detail. Response headers: ${JSON.stringify(
          Object.fromEntries(
            [...response.headers].filter(([k]) => k !== "set-cookie"),
          ),
        )}`;
      return res.status(response.status).json({
        error: `Exchange Admin API returned HTTP ${response.status}.`,
        detail: detail.slice(0, 2000),
      });
    }
    return res.json(text ? JSON.parse(text) : { value: [] });
  } catch (err) {
    return res
      .status(502)
      .json({ error: `Exchange Admin API request failed: ${err.message}` });
  }
});

// POST — bootstrap the home tenant. The frontend calls this once on
// startup with the auth config it resolved (client/tenant id from
// /api/auth-config, or the VITE_ENTRA_* .env while the backend has no pair).
// In local dev the backend cannot see the frontend's tenant id, so the
// frontend bootstraps it here. Idempotent.
//
// Behind requireIdemflowOperator, deliberately NOT requireIdemflowAdmin: every
// Operator calls it on startup to load the tenant list, and the Admin role would
// leave Operators without a tenant switcher. The role keeps the list — an MSP's
// customers — away from every other signed-in user.
//
// What makes the seed acceptable is the ORDER, not the idempotency: adminAppGate
// admits a request only with ENTRA_TENANT_ID / ENTRA_CLIENT_ID set, and then the
// boot-time bootstrap below has already seeded the home tenant before this endpoint
// can be reached, so there it only returns the list. Without the pair it answers
// 503, except under IDEMFLOW_INSECURE_NO_AUTH=1, where it is the local seed. A seed that did land wrongly is permanent — `id` is immutable on PUT, the
// home tenant cannot be deleted, and this function never repoints an existing home
// record — so recovery means editing tenants.json by hand. The gate itself is
// unaffected either way: it trusts the environment pair, never this file.
app.post("/api/tenants/ensure-home", requireIdemflowOperator, (req, res) => {
  const { id, clientId, displayName } = req.body || {};
  if (!id || typeof id !== "string" || !GUID_RE.test(id)) {
    return res.status(400).json({ error: "A valid tenant id (GUID) is required." });
  }
  const homeClientId = typeof clientId === "string" ? clientId : "";
  const homeDisplayName = typeof displayName === "string" ? displayName : "";
  try {
    if (instanceGuard.isPaused()) {
      return res.json({ tenants: tenantsWithHomeInMemory(id, homeClientId, homeDisplayName).map(projectTenant) });
    }
    ensureHomeTenant(id, homeClientId, homeDisplayName);
    res.json({ tenants: readTenants().tenants.map(projectTenant) });
  } catch (err) {
    if (err.paused) return sendPaused(res);
    res.status(500).json({
      error: `Could not initialise the tenant registry: ${err.message}`,
    });
  }
});

// GET — the connected-tenant list, secret-free.
app.get("/api/tenants", requireIdemflowOperator, (_req, res) => {
  res.json({ tenants: readTenants().tenants.map(projectTenant) });
});

// POST — add a connected tenant. Records the tenant + its app
// registration client id. Drift reads and baseline apply
// all run with the admin's own delegated token — no stored
// credential is required.
app.post("/api/tenants", requireIdemflowAdmin, (req, res) => {
  if (refusePaused(res)) return;
  const error = validateNewTenant(req.body);
  if (error) return res.status(400).json({ error });

  const data = readTenants();
  if (data.tenants.some((t) => t.id === req.body.id)) {
    return res.status(409).json({ error: "This tenant is already connected." });
  }

  const tenant = {
    id: req.body.id,
    displayName: req.body.displayName.trim(),
    cloud: req.body.cloud,
    clientId: req.body.clientId,
    isHomeTenant: false,
    enabled: true,
    createdAt: new Date().toISOString(),
  };
  data.tenants.push(tenant);
  try {
    writeTenants(data);
    res.status(201).json({ tenant: projectTenant(tenant) });
  } catch (err) {
    res.status(500).json({ error: `Could not persist the tenant: ${err.message}` });
  }
});

// PUT — update a connected tenant. `id` and `cloud` are immutable; the
// home tenant cannot be disabled.
app.put("/api/tenants/:id", requireIdemflowAdmin, (req, res) => {
  if (refusePaused(res)) return;
  const data = readTenants();
  const tenant = data.tenants.find((t) => t.id === req.params.id);
  if (!tenant) return res.status(404).json({ error: "Tenant not found." });

  const body = req.body || {};

  if (body.displayName !== undefined) {
    if (typeof body.displayName !== "string" || body.displayName.trim().length === 0) {
      return res.status(400).json({ error: "Display name cannot be empty." });
    }
    tenant.displayName = body.displayName.trim().slice(0, 128);
  }

  if (body.clientId !== undefined) {
    if (typeof body.clientId !== "string" || !GUID_RE.test(body.clientId)) {
      return res.status(400).json({ error: "App registration client id must be a valid GUID." });
    }
    tenant.clientId = body.clientId;
  }

  if (body.enabled !== undefined) {
    if (typeof body.enabled !== "boolean") {
      return res.status(400).json({ error: "enabled must be a boolean." });
    }
    if (tenant.isHomeTenant && body.enabled === false) {
      return res.status(400).json({ error: "The home tenant cannot be disabled." });
    }
    tenant.enabled = body.enabled;
  }

  // The domain new admin accounts and cloud-only users are created on. ""
  // deletes the key, so the initial domain applies again. Whether the domain is
  // verified and managed is the frontend's check: in delegated mode this backend
  // holds no token to read the tenant's domains.
  for (const [key, label] of Object.entries(ACCOUNT_DOMAIN_FIELDS)) {
    if (body[key] === undefined) continue;
    if (body[key] === "") {
      delete tenant[key];
    } else if (typeof body[key] === "string" && DOMAIN_RE.test(body[key])) {
      tenant[key] = body[key];
    } else {
      return res.status(400).json({
        error: `The domain for ${label} must be a lowercase domain name such as contoso.com, or empty.`,
      });
    }
  }

  try {
    writeTenants(data);
    res.json({ tenant: projectTenant(tenant) });
  } catch (err) {
    res.status(500).json({ error: `Could not persist the tenant: ${err.message}` });
  }
});

// DELETE — remove a connected tenant. The home tenant cannot be removed.
app.delete("/api/tenants/:id", requireIdemflowAdmin, async (req, res) => {
  if (refusePaused(res)) return;
  const data = readTenants();
  const tenant = data.tenants.find((t) => t.id === req.params.id);
  if (!tenant) return res.status(404).json({ error: "Tenant not found." });
  if (tenant.isHomeTenant) {
    return res.status(400).json({ error: "The home tenant cannot be removed." });
  }
  data.tenants = data.tenants.filter((t) => t.id !== req.params.id);
  try {
    writeTenants(data);
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: `Could not remove the tenant: ${err.message}` });
  }
});

// ── Serve the SPA static files ────────────────────────────────
// This must come AFTER API routes so they take priority
app.use(express.static(path.join(__dirname, "dist")));

// SPA fallback: serve index.html for all non-API routes so client-side
// routing works correctly (e.g. refreshing on /users still loads the app)
app.get("/{*path}", (_req, res) => {
  res.sendFile(path.join(__dirname, "dist", "index.html"));
});

// ── In-process automation scheduler ──────────────────────────
// Runs every 60 seconds and checks if any active automation has
// passed its nextRunAt time. When due, it executes the automation
// using the template engine (real Graph API calls if auth is configured).
// The scheduler starts automatically when the server boots.

const SCHEDULER_INTERVAL_MS = 60_000;

/** Tracks whether a scheduler tick is currently running to prevent overlap */
let schedulerRunning = false;

/**
 * Check all active automations and execute any that are overdue.
 * Uses the automation engine for real Graph API execution.
 * Runs sequentially to avoid concurrent token/state issues.
 */
/** Runs one tick and logs a failure: a rejected tick would otherwise end the process (Node exits on an unhandled rejection). */
function startSchedulerTick() {
  runSchedulerTick().catch((err) => console.error("[Scheduler] Tick failed:", err.message));
}

async function runSchedulerTick() {
  // Paused: no job starts and nothing is rescheduled, so a job that fell due runs once afterwards (decisions 9, 20).
  if (instanceGuard.isPaused()) {
    console.log(`[Scheduler] Paused, no job starts: ${instanceGuard.cause()}.`);
    return;
  }
  // Runs that could not be recorded come first; one that fails again stays for the next tick.
  while (pendingCompletions.length > 0 && !instanceGuard.isPaused()) {
    try {
      writeRunCompletion(...pendingCompletions[0]);
    } catch (err) {
      console.error(`[Scheduler] Could not record the run of ${pendingCompletions[0][0]} yet: ${err.message}`);
      break;
    }
    pendingCompletions.shift();
  }
  if (schedulerRunning) return;
  schedulerRunning = true;

  try {
    const data = readAutomations();
    const now = new Date();
    const dueAutomations = [];

    for (const automation of data.automations) {
      if (automation.status !== "enabled") continue;
      if (!automation.nextRunAt) continue;
      if (new Date(automation.nextRunAt) > now) continue;
      dueAutomations.push(automation);
    }

    if (dueAutomations.length === 0) return;

    // Two hard gates before anything runs unattended:
    //  - schedulerEnabled: the explicit master switch in Settings. Having
    //    backend credentials (e.g. app registration for mail sending)
    //    must never be enough on its own to start executing automations.
    //  - delegated auth mode: the backend has no token of its own and
    //    there is no signed-in user during a scheduler tick.
    // In both cases skip and push out nextRunAt to the next cycle so we
    // do not log every minute and nothing piles up for a burst later.
    const tickConfig = readConfig();
    if (!tickConfig.schedulerEnabled || tickConfig.backendAuthMode === "delegated") {
      const reason = !tickConfig.schedulerEnabled
        ? "scheduled runs are disabled in Settings (manual trigger only)"
        : "backend is in delegated auth mode (manual trigger only)";
      const freshData = readAutomations();
      for (const due of dueAutomations) {
        const idx = freshData.automations.findIndex((a) => a.id === due.id);
        if (idx === -1) continue;
        const next = nextRunAtOf(freshData.automations[idx]);
        freshData.automations[idx].nextRunAt = next;
        console.log(
          `[Scheduler] Skipped "${due.name}" — ${reason}. Next attempt rescheduled to ${next}`
        );
      }
      writeAutomations(freshData);
      return;
    }

    for (const automation of dueAutomations) {
      // A pause that began during an earlier job of this tick stops the rest (decision 9).
      if (instanceGuard.isPaused()) {
        console.log(`[Scheduler] Paused, the remaining due jobs wait: ${instanceGuard.cause()}.`);
        break;
      }
      // Re-read the record right before running so edits made during a long
      // earlier run in this same tick take effect (a snapshot from tick start
      // could run with an outdated executionMode/parameters, or run one the
      // admin just disabled). Skip if it's no longer enabled, or already
      // running because a manual Run Now grabbed it first.
      const preData = readAutomations();
      const preIdx = preData.automations.findIndex((a) => a.id === automation.id);
      if (preIdx === -1) continue;
      const current = preData.automations[preIdx];
      if (current.status !== "enabled") continue;

      // Mark "running" so a concurrent manual Run Now is rejected with 409 and
      // the two paths can't double-execute the same automation live. Record
      // statusBeforeRun: "enabled" (guaranteed by the guard above) so crash
      // recovery restores it correctly.
      const startedAt = new Date().toISOString();
      preData.automations[preIdx] = { ...current, status: "running", statusBeforeRun: "enabled", currentRun: { startedAt, stepSince: startedAt, trigger: "scheduled" } };
      writeAutomations(preData);

      let engineResult = { status: "success", processedCount: 0, actions: [] };

      try {
        engineResult = await runAutomationWithEngine(current);
      } catch (err) {
        console.error(`[Scheduler] Execution failed for "${automation.name}":`, err.message);
        engineResult = {
          status: "failed",
          processedCount: 0,
          actions: [{ resourceName: "Engine", resourceIdentifier: "system", action: "Execution failed", result: "failed", error: err.message }],
        };
      }

      // Record the run and restore "enabled" (or keep an admin's mid-run
      // status change — recordRunCompletion handles both, plus nextRunAt).
      const recordedRun = recordRunCompletion(automation.id, {
        trigger: "scheduled",
        startedAt,
        engineResult,
        restoreTo: "enabled",
      });
      if (recordedRun === null) continue;
      console.log(`[Scheduler] Executed "${automation.name}" (run #${recordedRun}, ${engineResult.status}, ${engineResult.processedCount} processed)`);
    }
  } finally {
    schedulerRunning = false;
  }
}

/**
 * The boot work that writes, run once the first time this process knows it is alone (decisions
 * 11, 14): the home-tenant seed, the stuck-run recovery, then the first scheduler tick. Waiting
 * for that keeps a new container from marking a run as interrupted that the old one still does.
 */
function runBootWorkAlone() {
  // Bootstrap the multi-tenant registry from env vars when available
  // (Azure App Service sets ENTRA_TENANT_ID / ENTRA_CLIENT_ID). In local
  // dev these live in the frontend's VITE_ENTRA_* .env, invisible to the
  // backend — there the frontend bootstraps the home tenant on startup
  // via POST /api/tenants/ensure-home instead.
  try {
    ensureHomeTenant(ENTRA_TENANT, ENTRA_CLIENT, "");
  } catch (err) {
    console.error("[Tenants] Home-tenant bootstrap failed:", err.message);
  }

  // Recover any automation left in "running" by a crash mid-run (the process
  // that set the flag never got to restore it). Nothing is actually running
  // right after boot, so flip stragglers back to "enabled" and recompute their
  // next run — otherwise they'd be stuck forever (the scheduler skips
  // non-enabled records and a manual Run Now would return 409).
  try {
    const recovered = readAutomations();
    let changed = false;
    for (const a of recovered.automations) {
      // A job whose status was changed during the run keeps that status, but its cut-off run is recorded too (run progress spec 14).
      if (a.status !== "running" && a.currentRun) {
        recordInterruptedRun(recovered, a);
        changed = true;
      }
      if (a.status === "running") {
        recordInterruptedRun(recovered, a);
        // Restore the status the automation had before the crashed run
        // (persisted as statusBeforeRun when the run began). Never auto-enable
        // one the admin had disabled and triggered manually.
        const restore = a.statusBeforeRun === "disabled" ? "disabled" : "enabled";
        a.status = restore;
        delete a.statusBeforeRun;
        a.nextRunAt =
          restore === "enabled" && a.schedule && a.schedule.frequency !== "manual"
            ? nextRunAtOf(a)
            : null;
        changed = true;
      }
    }
    if (changed) writeAutomations(recovered);
  } catch (err) {
    console.error("[Scheduler] Stuck-run recovery failed:", err.message);
  }

  startSchedulerTick();
}

// A paused process's read that finds a store missing answers 503, never defaults (decision 28).
/** A store error that escaped its route: a pause answers 503 with its marker, an unreadable file 500 with its sentence. */
function answerStoreError(err, _req, res, next) {
  if (!err || res.headersSent || !(err.paused || err.unreadableStore)) return next(err);
  if (err.paused) return sendPaused(res);
  res.status(500).json({ error: err.message });
}
app.use(answerStoreError);

// Under the dev switch every store is open, so only this machine may reach it.
const HOST = INSECURE_NO_AUTH ? "127.0.0.1" : undefined;
const server = app.listen(PORT, HOST, () => {
  // The bound port, not PORT: the tests pass PORT=0 and read the port the OS picked from this
  // line. They wait for the "ready" line before they read a store (decision 35).
  console.log(`[IDemFlow] Server listening on ${HOST || "all interfaces"}, port ${server.address().port}`);

  // From here on a GET that finds a store missing while paused answers 503 (decision 28).
  setReadRefusal(() => (apiRead.getStore() && instanceGuard.isPaused() ? pausedError() : null));
  instanceGuard.start();

  // The tick checks the pause itself; the first one runs with the boot work, once alone.
  setInterval(startSchedulerTick, SCHEDULER_INTERVAL_MS);
  console.log(`[Scheduler] Started — checking automations every ${SCHEDULER_INTERVAL_MS / 1000}s`);
});

// SIGTERM (docker stop, App Service) and SIGINT delete this process's heartbeat file, so the
// other process resumes, and end it at once; a running job is not waited for (decisions 7, 36).
for (const signal of ["SIGTERM", "SIGINT"]) {
  process.on(signal, () => {
    instanceGuard.stop();
    process.exit(0);
  });
}

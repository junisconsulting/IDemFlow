/**
 * Automation execution engine.
 *
 * Takes a declarative template + parameter values + Graph API token
 * and executes the query → filter → action pipeline against Microsoft Graph.
 *
 * Supports two execution modes:
 *   "dry-run"  — queries real data, applies filters, but does NOT execute
 *                write actions. Logs what WOULD happen. Safe for testing.
 *   "live"     — queries real data, applies filters, and executes write
 *                actions against the tenant. Use with caution.
 *
 * Returns an array of action results that map directly to the
 * AutomationRunAction type consumed by the frontend.
 */

const fs = require("fs");
const path = require("path");
const {
  DEFAULT_ENVELOPE_BODY,
  DEFAULT_TEMPLATES,
  getNotificationTemplate,
  renderTemplate,
  renderNotificationTemplate,
  renderStandardLayout,
  injectPoweredByFooter,
  DEFAULT_TEAM_NAME,
  escapeHtml,
} = require("./notification-templates.cjs");
const {
  validateAttestationParams,
  buildCampaign,
  addDays,
  campaignDates,
  isCampaignDue,
  pendingStartPairs,
  dueReminder,
  reminderOwed,
  inFinalPhase,
  finalOwed,
  isDeactivationDue,
  deactivationDue,
  deadlineReportDue,
  deadlineSummary,
  unreportedUnreachable,
  retryDigests,
  waitingDigests,
  deactivatedDigests,
  parseReminderDays,
  classifyOwner,
} = require("./app-attestation.cjs");
const {
  checkWindow,
  formatExpiry,
  selectCredentials,
  recipientsFor,
  appLabel,
} = require("./app-credential-expiry.cjs");
const { deleteOnFor, deletionVerdict } = require("./cleanup-records.cjs");

const GRAPH_BASE = "https://graph.microsoft.com/v1.0";

// ── Placeholder substitution ─────────────────────────────────
// Templates declare placeholders like `{{__adminAccountSuffixFilter__}}`
// in their queryParams so a single template adapts to tenant-specific
// naming conventions without per-tenant template copies. The engine
// expands these placeholders at execution time using values threaded
// in via the `context` argument (which `server.cjs` populates from
// `readConfig()` before invoking executeAutomation).
//
// Why placeholders instead of dynamic queryParams: the persisted
// automation record carries the template's queryParams verbatim, so a
// rendered filter would freeze the suffix list at save time. Keeping
// the placeholder means a later change to the admin's suffix
// configuration takes effect on the next run without re-saving.

/**
 * Build the Graph `$filter` clauses that match users whose UPN ends with
 * any configured admin-account suffix on any verified domain of the
 * tenant: one `endsWith` term per suffix × domain, joined with `or`.
 * Graph limits a `$filter` on `/users` by its length (it refused ~10,800
 * characters with "The $filter is too long", verified live 2026-11-02),
 * so the chain is split into filters of at most 8,000 characters
 * (about 150 terms each). Every term lands in exactly one
 * filter; none is dropped. Returns null when either list is empty, so
 * the caller refuses instead of sending an empty `or` chain.
 *
 * The domains are read per run from Graph (`/organization`) by
 * `readVerifiedDomainNames` and threaded in by the caller — no hardcoded
 * domain literal lives in this module.
 */
function buildAdminAccountSuffixFilters(suffixes, domains) {
  if (!Array.isArray(suffixes) || suffixes.length === 0) return null;
  if (!Array.isArray(domains) || domains.length === 0) return null;
  const terms = suffixes.flatMap((s) => domains.map((d) => `endsWith(userPrincipalName,'${s}@${d}')`));
  // Same greedy rule as chunkOrFilter in src/lib/adminAccounts/accountDomain.ts (a .cjs cannot import TS).
  const filters = [];
  let current = "";
  for (const term of terms) {
    const next = current ? `${current} or ${term}` : term;
    if (current && next.length > 8000) {
      filters.push(current);
      current = term;
    } else {
      current = next;
    }
  }
  filters.push(current);
  return filters;
}

/**
 * Decode the claims of a JWT access token, unverified: the backend acquired
 * the token itself, so this only reads what it holds. Returns null if the
 * token cannot be parsed.
 */
function decodeTokenClaims(token) {
  try {
    const [, payloadB64] = token.split(".");
    if (!payloadB64) return null;
    return JSON.parse(Buffer.from(payloadB64, "base64url").toString("utf-8"));
  } catch {
    return null;
  }
}

/**
 * Decode the `tid` (tenant id) claim from a JWT access token, so the
 * headless reports can match the tenant's stored configuration. Returns
 * null if the token cannot be parsed.
 */
function decodeTenantIdFromToken(token) {
  return decodeTokenClaims(token)?.tid || null;
}

/**
 * Read the name of every verified domain of the token's tenant from Graph
 * `GET /organization?$select=verifiedDomains`, lowercased. Federated
 * domains are kept on purpose: an admin account on a domain that was
 * federated after it was placed there still exists and must stay in scope
 * of the jobs that look for admin accounts. Read on every run, never
 * cached, so a domain verified since the backend started is covered by
 * the next run. A failed read throws and fails the run.
 */
async function readVerifiedDomainNames(token) {
  const data = await graphGet("/organization?$select=verifiedDomains", token);
  const orgs = Array.isArray(data.value) ? data.value : [];
  // One organization per tenant, but Graph still returns a value[] envelope.
  return orgs
    .flatMap((org) => (Array.isArray(org.verifiedDomains) ? org.verifiedDomains : []))
    .filter((d) => d && d.name)
    .map((d) => d.name.toLowerCase());
}

/**
 * Expand engine placeholders in a queryParams object, returning one fresh
 * copy per request the query step must make. The admin-account suffix
 * filter can be split into several filters (see
 * buildAdminAccountSuffixFilters), so a query that references it yields
 * one copy per filter, identical except for the substituted filter; any
 * other query yields exactly one copy. Non-string values pass through
 * untouched. Unknown placeholders are left in place so a future schema
 * bump doesn't silently swallow them — the resulting Graph request will
 * fail loudly with a clear error message instead.
 *
 * `domains` is pre-read by the caller (see executeAutomation) so this
 * function stays synchronous.
 */
function expandQueryParams(queryParams, context, domains) {
  const placeholder = "{{__adminAccountSuffixFilter__}}";
  const entries = Object.entries(queryParams);
  if (!entries.some(([, value]) => typeof value === "string" && value.includes(placeholder))) {
    return [{ ...queryParams }];
  }
  const suffixes = context?.namingConventions?.adminAccount?.suffixes;
  const filters = buildAdminAccountSuffixFilters(suffixes, domains);
  if (!filters) {
    throw new Error(
      "Automation references {{__adminAccountSuffixFilter__}} but the admin account suffix list or the tenant's verified domains could not be resolved. Verify Settings → Governance → Naming Conventions and that the backend can reach Microsoft Graph.",
    );
  }
  return filters.map((filter) =>
    Object.fromEntries(
      entries.map(([key, value]) => [key, typeof value === "string" ? value.split(placeholder).join(filter) : value]),
    ),
  );
}

/**
 * Merge the results of the query step's reads into one list, keeping the
 * first copy of each object id: a user whose UPN matches terms in two
 * filters (overlapping suffixes such as `admin` and `_admin`) must be
 * acted on once. Objects without an id pass through unchanged.
 */
function mergeById(lists) {
  const seen = new Set();
  const merged = [];
  for (const item of lists.flat()) {
    if (item && item.id !== undefined) {
      if (seen.has(item.id)) continue;
      seen.add(item.id);
    }
    merged.push(item);
  }
  return merged;
}

// ── Graph API helpers ───────────────────────────────────────

/**
 * Fetch a single page from Microsoft Graph.
 * Returns the parsed JSON response.
 */
async function graphGet(url, token, extraHeaders = {}) {
  const fullUrl = url.startsWith("http") ? url : `${GRAPH_BASE}${url}`;
  // A throttled read is retried up to three times (Retry-After, else 1/2/4 s): Microsoft
  // documents a 429 as not processed. Long report sweeps (sign-in activity) hit it.
  for (let attempt = 0; ; attempt++) {
    const res = await fetch(fullUrl, {
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
        ...extraHeaders,
      },
    });
    if (res.status === 429 && attempt < 3) {
      const retryAfter = Number(res.headers.get("Retry-After"));
      const waitMs = Number.isFinite(retryAfter) && retryAfter >= 0 ? Math.min(retryAfter, 60) * 1000 : 1000 * 2 ** attempt;
      await new Promise((resolve) => setTimeout(resolve, waitMs));
      continue;
    }
    if (!res.ok) {
      const text = await res.text();
      // The status travels with the error, so a caller can tell a 404 ("gone") from a failed read.
      throw Object.assign(new Error(`Graph GET ${fullUrl} → ${res.status}: ${text}`), { status: res.status });
    }
    return res.json();
  }
}

/**
 * Fetch all pages from a Graph API collection endpoint.
 * Follows @odata.nextLink until exhausted.
 */
async function graphGetAllPages(endpoint, token, queryParams = {}, extraHeaders = {}) {
  const params = new URLSearchParams(queryParams);
  let url = `${GRAPH_BASE}${endpoint}?${params}`;
  const allItems = [];

  while (url) {
    const data = await graphGet(url, token, extraHeaders);
    if (Array.isArray(data.value)) {
      allItems.push(...data.value);
    }
    url = data["@odata.nextLink"] || null;
  }

  return allItems;
}

/**
 * Execute a Graph API mutation (PATCH, POST, DELETE).
 * Returns { ok, status, body }.
 */
async function graphMutate(method, endpoint, token, body = null) {
  const fullUrl = endpoint.startsWith("http") ? endpoint : `${GRAPH_BASE}${endpoint}`;
  const options = {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    },
  };
  if (body !== null && body !== undefined) {
    options.body = JSON.stringify(body);
  }
  const res = await fetch(fullUrl, options);
  const text = await res.text();
  return {
    ok: res.ok,
    status: res.status,
    body: text ? tryParseJson(text) : null,
  };
}

function tryParseJson(text) {
  try { return JSON.parse(text); } catch { return text; }
}

// ── Filter helpers ──────────────────────────────────────────

/**
 * Resolve a dotted field path on an object (e.g. "signInActivity.lastSignInDateTime").
 */
function getNestedField(obj, path) {
  const parts = path.split(".");
  let current = obj;
  for (const part of parts) {
    if (current == null) return undefined;
    current = current[part];
  }
  return current;
}

/**
 * Evaluate a single filter condition against a resource.
 * Returns true if the resource MATCHES (should be kept).
 */
function evaluateCondition(resource, condition, parameters) {
  const fieldValue = getNestedField(resource, condition.field);

  // Resolve the comparison value — either a literal or a parameter reference
  let compareValue = condition.value;
  if (condition.paramRef !== undefined) {
    compareValue = parameters[condition.paramRef];
  }

  switch (condition.operator) {
    case "equals":
      return fieldValue === compareValue;

    case "olderThanDays": {
      // Fail closed on a missing/unparseable date. Returning true here used to
      // mean "no date → infinitely old → match", which disabled/deleted objects
      // that simply have no timestamp yet — e.g. a guest invited hours ago that
      // has never signed in, or a record with a malformed date. For a
      // destructive automation, "we don't know how old this is" must NOT count
      // as a match. Catching never-signed-in-but-genuinely-old accounts should
      // be an explicit createdDateTime-based rule, not a side effect of a null
      // sign-in date.
      if (!fieldValue) return false;
      const date = new Date(fieldValue);
      if (isNaN(date.getTime())) return false;
      const daysAgo = (Date.now() - date.getTime()) / (1000 * 60 * 60 * 24);
      return daysAgo > Number(compareValue);
    }

    default:
      console.warn(`[Engine] Unknown filter operator: ${condition.operator}`);
      return false;
  }
}

// ── User sign-in enrichment ─────────────────────────────────

/**
 * For each user in `users`, compute the most recent sign-in timestamp
 * across both interactive and non-interactive activity and stamp it on
 * the resource as the synthetic field `_effectiveLastSignIn`. Automation
 * filters then reference this one field instead of having to know about
 * the two underlying Graph fields.
 *
 * This is the server-side mirror of getEffectiveLastSignIn() in
 * src/lib/dateUtils.ts — both must agree on semantics so a row the admin
 * sees as "active" in the UI isn't treated as "inactive" by an automation.
 *
 * Mutates the input array in place for performance (these user lists can
 * be tens of thousands of entries on large tenants) and returns nothing.
 */
function enrichUsersWithEffectiveSignIn(users) {
  if (!Array.isArray(users)) return;
  for (const user of users) {
    const activity = user && user.signInActivity;
    if (!activity) {
      user._effectiveLastSignIn = null;
      continue;
    }
    const interactive = activity.lastSignInDateTime || null;
    const nonInteractive = activity.lastNonInteractiveSignInDateTime || null;
    if (!interactive && !nonInteractive) {
      user._effectiveLastSignIn = null;
      continue;
    }
    if (!interactive) {
      user._effectiveLastSignIn = nonInteractive;
      continue;
    }
    if (!nonInteractive) {
      user._effectiveLastSignIn = interactive;
      continue;
    }
    const iTime = new Date(interactive).getTime();
    const nTime = new Date(nonInteractive).getTime();
    if (isNaN(iTime)) {
      user._effectiveLastSignIn = nonInteractive;
    } else if (isNaN(nTime)) {
      user._effectiveLastSignIn = interactive;
    } else {
      user._effectiveLastSignIn = iTime >= nTime ? interactive : nonInteractive;
    }
  }
}

// ── Owner lookup + notification helpers ────────────────────

/**
 * Disable an app registration by setting its `isDisabled` flag to true at
 * `url` — the soft-disable of an Entra ID App Registration, the same switch
 * as the Deactivate button on an app registration in the Microsoft Entra
 * admin center, which the app's owners can use too.
 *
 * The older app jobs pass the beta object-id URL, App Owner Attestation the
 * v1.0 one (pinned live). Both forms are what Application.ReadUpdate.All was
 * verified with (2026-10-21).
 *
 * Returns { ok: boolean, error?: string } so callers can record the
 * outcome in the automation run log without throwing.
 */
async function disableAppRegistration(url, token) {
  try {
    const result = await graphMutate("PATCH", url, token, { isDisabled: true });
    if (!result.ok) {
      const msg = typeof result.body === "string"
        ? result.body
        : JSON.stringify(result.body);
      return { ok: false, error: `Graph API ${result.status}: ${msg}` };
    }
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err.message };
  }
}

/**
 * Every owner of an app registration, classified as App Credential Expiry
 * Notifications does it (`classifyOwner`: `{ id, displayName, reachable,
 * reason, address }`, reachable only when enabled with a mail address, never
 * by its UPN) — service principal owners included (v1.0 returns them), never
 * reachable. Whether an app has an owner decides which app job handles it,
 * so a failed read throws: it must never read as "no owner".
 */
async function fetchAppOwners(appObjectId, token) {
  const owners = await graphGetAllPages(`/applications/${appObjectId}/owners`, token, {
    $select: ATTESTATION_OWNER_SELECT,
  });
  return owners.map(classifyOwner);
}

/**
 * Enrich each app object with a `_lastActivity` field from Graph API.
 * Reads beta servicePrincipalSignInActivities (app-only and delegated with
 * AuditLog.Read.All) and takes the newest of its five per-flow dates, as the
 * App Registrations page does. Not applicationSignInDetailedSummary: it is
 * delegated-only and carries no last-sign-in date, so every app looked
 * "never signed in" (fixed 2026-10-22, verified live).
 *
 * IMPORTANT — fails closed: if the report cannot be fetched this THROWS
 * instead of stamping every app with a null activity. A swallowed failure
 * here used to make every app look "never signed in", which — combined with
 * `includeNeverSignedIn` and a live orphaned-app-cleanup — would disable the
 * ENTIRE tenant's app registrations on a single transient error or a missing
 * report permission. The caller (notify-owners handler) turns a throw into a
 * failed run so nothing is disabled without reliable activity data.
 *
 * Note the deliberate asymmetry: a *successful* report that simply omits an
 * app still yields `_lastActivity = null` — that is a legitimate "no recorded
 * sign-in", not an error. Only a failed fetch (throw) aborts the run.
 */
async function enrichAppsWithSignInActivity(apps, token) {
  if (!apps || apps.length === 0) return;

  const url = "https://graph.microsoft.com/beta/reports/servicePrincipalSignInActivities?$top=999";
  const activityFields = [
    "lastSignInActivity",
    "applicationAuthenticationClientSignInActivity",
    "applicationAuthenticationResourceSignInActivity",
    "delegatedClientSignInActivity",
    "delegatedResourceSignInActivity",
  ];
  const activityByAppId = new Map();

  // No try/catch: a fetch failure MUST propagate so the caller can abort.
  // Do NOT reintroduce a fall-back that marks every app inactive.
  let nextUrl = url;
  while (nextUrl) {
    const data = await graphGet(nextUrl, token);
    if (Array.isArray(data.value)) {
      for (const item of data.value) {
        // Aggregate: keep the most recent date per appId across all flows
        for (const field of activityFields) {
          const current = item[field]?.lastSignInDateTime || null;
          // 0001-01-01 is the report's row without a date: never signed in, so includeNeverSignedIn decides.
          if (current?.startsWith("0001-01-01")) continue;
          const existing = activityByAppId.get(item.appId);
          if (current && (!existing || new Date(current) > new Date(existing))) {
            activityByAppId.set(item.appId, current);
          }
        }
      }
    }
    nextUrl = data["@odata.nextLink"] || null;
  }

  for (const app of apps) {
    app._lastActivity = activityByAppId.get(app.appId) || null;
  }
}

const GUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The reason buildExclusionMatcher gives for one of IDemFlow's own app registrations */
const OWN_APP_REASON = "IDemFlow's own app registration";

/** The run-history action of an app a job left alone, worded by why: IDemFlow's own app, or the exclusion list */
const protectedAction = (reason) =>
  reason === OWN_APP_REASON ? `Protected — ${reason}` : `Protected — matched exclusion list (${reason})`;

/**
 * The "Excluded apps" parameter of the app jobs as a matcher: one appId GUID
 * per line, matched exactly against app.appId (the picker writes this shape).
 *
 * Any other present value, or a line that is not a GUID, fails closed
 * (`ok: false`): we cannot tell what the admin meant to protect, and
 * continuing without it would act on the very apps the list was meant to
 * protect. An absent/empty value means "no exclusions".
 *
 * `ownAppIds` are IDemFlow's own app registrations (server.cjs collects them
 * into the run context): the sign-in app, the Self-Service app, the backend
 * identity's app registration and IDemFlow's registration in each connected tenant. They
 * match first, whatever the admin's list says, so no app job ever asks about
 * or disables the app IDemFlow itself signs in with — that would lock every
 * admin out, or stop the scheduled jobs, until one of its owners or an
 * application administrator reactivates it in Microsoft Entra.
 * `match(app)` returns the matching entry as a reason, or null.
 */
function buildExclusionMatcher(excludedRaw, ownAppIds = []) {
  /** The refusal, naming what could not be read and where to fix it. */
  const unrecognized = (what) => ({
    ok: false,
    error:
      `The 'Excluded apps' setting holds ${what}, which is not an appId, so the exclusion list ` +
      "could not be applied. Refusing to run rather than risk disabling apps you meant to " +
      "protect — remove it from Excluded apps on the job's page and pick the app again.",
  });
  if (excludedRaw != null && typeof excludedRaw !== "string") return unrecognized("a value in an unrecognized format");
  const excludedAppIds = new Set();
  for (const line of (excludedRaw || "").split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    if (!GUID_REGEX.test(trimmed)) return unrecognized(`"${trimmed}"`);
    excludedAppIds.add(trimmed.toLowerCase());
  }
  const ownIds = new Set(ownAppIds.map((id) => String(id || "").trim().toLowerCase()).filter(Boolean));
  return {
    ok: true,
    match(app) {
      if (app.appId && ownIds.has(String(app.appId).toLowerCase())) return OWN_APP_REASON;
      if (app.appId && excludedAppIds.has(String(app.appId).toLowerCase())) {
        return `appId ${app.appId}`;
      }
      return null;
    },
  };
}

/** Owner fields the attestation's reachability rule needs (pinned live in app-owner-attestation.int.test.ts) */
const ATTESTATION_OWNER_SELECT = "id,displayName,mail,otherMails,accountEnabled,userPrincipalName";

/** The app fields the attestation reads */
const ATTESTATION_APP_SELECT = "id,appId,displayName,signInAudience,createdDateTime,isDisabled";

/**
 * Every app registration (the fields in `select`) with its complete owners,
 * on v1.0 (which, unlike group reads, returns service principal owners).
 * `$expand` truncates a relationship without a nextLink at ~20, so an app
 * expanded with 20 or more owners is re-read through /owners, paged. Errors
 * propagate: the app jobs fail closed rather than act on an incomplete picture.
 */
async function readApplicationsWithOwners(token, select = ATTESTATION_APP_SELECT) {
  const apps = await graphGetAllPages("/applications", token, {
    $select: select,
    $expand: `owners($select=${ATTESTATION_OWNER_SELECT})`,
    $top: "999",
  });
  for (const app of apps) {
    if (Array.isArray(app.owners) && app.owners.length >= 20) {
      app.owners = await graphGetAllPages(`/applications/${app.id}/owners`, token, {
        $select: ATTESTATION_OWNER_SELECT,
      });
    }
  }
  return apps;
}

// ── Dry-Run preview mail wrapping ───────────────────────────
//
// When an automation runs in Dry Run mode with sendDryRunPreview=true,
// the engine still triggers context.sendMail() — but the subject and
// body are rewritten so whoever receives the preview cannot mistake it
// for a real production notification, and the real recipient is
// recorded prominently as "what-would-have-been" context.
//
// Design constraints (from the UX review):
//   • Subject prefix that survives forwarding: "[DRY RUN PREVIEW] "
//   • Red banner BEFORE the original HTML body so even the Outlook
//     preview pane shows it immediately.
//   • Original recipient surfaced in the banner so the admin reviewing
//     the preview sees which sponsor/owner would have been targeted.
//   • Body modification is content-only — no template variable changes
//     — so every template is automatically preview-capable without
//     per-template opt-in.

/**
 * Build the red warning banner that is prepended to every preview mail.
 * Uses inline styles because a growing minority of mail clients strip
 * <style> blocks — inline CSS is the most portable option.
 */
function buildDryRunPreviewBanner(originalRecipient) {
  const recipientLabel = originalRecipient
    ? escapeHtml(originalRecipient)
    : "(not resolved)";
  return (
    `<div style="max-width:680px;margin:0 auto 16px auto;padding:16px 20px;` +
    `background-color:#fee2e2;border:2px solid #b91c1c;border-radius:6px;` +
    `font-family:Arial,sans-serif;color:#7f1d1d;">` +
    `<p style="margin:0 0 6px 0;font-size:14px;font-weight:bold;color:#b91c1c;">` +
    `⚠ DRY RUN PREVIEW — Nothing has actually happened</p>` +
    `<p style="margin:0 0 8px 0;font-size:13px;line-height:1.5;">` +
    `This is a <b>preview copy</b> of a notification that an automation in ` +
    `<b>Dry Run mode</b> would have sent in Live mode. No resource has been ` +
    `modified and no notification has been delivered to the real recipient.` +
    `</p>` +
    `<p style="margin:0;font-size:12px;">` +
    `<b>Original recipient (not notified):</b> ` +
    `<span style="font-family:Consolas,monospace;">${recipientLabel}</span>` +
    `</p>` +
    `</div>`
  );
}

/**
 * Wrap a rendered subject/body pair with the preview markers and return
 * the modified values. Idempotent — calling it twice is safe but the
 * prefix will appear twice, so callers should invoke it exactly once
 * per mail dispatch.
 */
function wrapMailAsDryRunPreview(subject, body, originalRecipient) {
  const wrappedSubject = `[DRY RUN PREVIEW] ${subject}`;
  const banner = buildDryRunPreviewBanner(originalRecipient);
  // Insert the banner right after <body ...> if present, otherwise
  // prepend it. This keeps the admin's template header visually intact
  // while still showing the banner above all content.
  const bodyMatch = body.match(/<body[^>]*>/i);
  let wrappedBody;
  if (bodyMatch) {
    const idx = bodyMatch.index + bodyMatch[0].length;
    wrappedBody = body.slice(0, idx) + banner + body.slice(idx);
  } else {
    wrappedBody = banner + body;
  }
  return { subject: wrappedSubject, body: wrappedBody };
}

/**
 * Dispatch a notification mail honouring both live sends and the
 * Dry-Run preview feature. Returns an array of child action entries
 * describing what happened — one entry per real or preview recipient,
 * so the run history stays transparent about where each mail went.
 *
 * @param {object} params
 * @param {string}           params.ownerLabel  Display name of the original target (owner/sponsor)
 * @param {string|string[]}  params.originalRecipient  The address the mail would go to in live mode, or several together in "To"
 * @param {string}           params.subject     Rendered subject
 * @param {string}           params.body        Rendered HTML body
 * @param {"live"|"dry-run"} params.mode        Current execution mode
 * @param {object}           params.context     The engine execution context
 * @param {string}           [params.verb="Send mail to"]  Prefix used in the action label
 */
async function dispatchNotificationMail({
  ownerLabel,
  originalRecipient,
  subject,
  body,
  mode,
  context,
  verb = "Send mail to",
}) {
  const testRecipient = context.testRecipient || null;
  const children = [];
  // Several recipients share one mail and are named together everywhere it is logged.
  const shown = Array.isArray(originalRecipient) ? originalRecipient.join(", ") : originalRecipient;

  // ── Live mode: unchanged historical path ─────────────────
  if (mode === "live") {
    const actualRecipient = testRecipient || originalRecipient;
    const recipientLabel = testRecipient
      ? `${shown} → ${testRecipient} (test mode)`
      : shown;
    const child = {
      resourceName: ownerLabel,
      resourceIdentifier: recipientLabel,
      action: `${verb} ${recipientLabel}`,
      result: "success",
    };
    try {
      await context.sendMail({ to: actualRecipient, subject, body });
    } catch (err) {
      child.result = "failed";
      child.error = err.message;
    }
    children.push(child);
    return children;
  }

  // ── Dry Run without preview feature: historical log-only path ───
  // The row says it was NOT sent, and which of the two switches is missing:
  // "Send mail to … [DRY RUN] Success" alone read like a delivered mail.
  // Judged by the recipients, not the flag — server.cjs already turns the
  // flag off when the list is empty, so with recipients present a false
  // flag can only be the automation's own switch.
  if (!context.sendDryRunPreview || !Array.isArray(context.previewRecipients) || context.previewRecipients.length === 0) {
    const missing = context.previewRecipients?.length
      ? "Dry-Run preview is off for this automation"
      : "no Dry-Run preview recipients in Settings";
    children.push({
      resourceName: ownerLabel,
      resourceIdentifier: shown,
      action: `[DRY RUN] ${verb} ${shown} — not sent: ${missing}`,
      result: "success",
    });
    return children;
  }

  // ── Dry Run with preview feature: actually send, but rewritten ──
  // One mail per preview recipient so each admin gets their own copy
  // (rather than the whole list on the To: line, which would leak
  // every reviewer's address to every other reviewer).
  const { subject: previewSubject, body: previewBody } = wrapMailAsDryRunPreview(
    subject,
    body,
    shown
  );

  for (const previewTo of context.previewRecipients) {
    const child = {
      resourceName: ownerLabel,
      resourceIdentifier: `${previewTo} (preview of → ${shown})`,
      action: `[DRY RUN PREVIEW] ${verb} ${previewTo} (would go to ${shown})`,
      result: "success",
    };
    try {
      await context.sendMail({
        to: previewTo,
        subject: previewSubject,
        body: previewBody,
      });
    } catch (err) {
      child.result = "failed";
      child.error = err.message;
    }
    children.push(child);
  }
  return children;
}

/** Format an ISO date as "YYYY-MM-DD" or "Never" if null */
function formatMailDate(iso) {
  if (!iso) return "Never";
  const d = new Date(iso);
  if (isNaN(d.getTime())) return "Never";
  return d.toISOString().slice(0, 10);
}

/** Days between now and an ISO timestamp (returns null for missing dates) */
function daysSince(iso) {
  if (!iso) return null;
  const d = new Date(iso);
  if (isNaN(d.getTime())) return null;
  return Math.floor((Date.now() - d.getTime()) / (1000 * 60 * 60 * 24));
}

/**
 * How long ago an ISO timestamp was, as mail text ("today", "1 day ago",
 * "157 days ago"), or "" when there is no date: the date beside it already
 * says "Never", and renderNotificationTemplate drops the empty "()".
 * Counted in UTC calendar days, the days formatMailDate prints beside it.
 */
function timeAgo(iso) {
  const day = formatMailDate(iso);
  if (day === "Never") return "";
  const days = Math.round((Date.parse(new Date().toISOString().slice(0, 10)) - Date.parse(day)) / 86_400_000);
  if (days <= 0) return "today";
  return days === 1 ? "1 day ago" : `${days} days ago`;
}

/**
 * Roll a run's per-resource entries (and any notification children) up into
 * the overall run summary shown in the history badge: everything succeeded →
 * "success", everything failed → "failed", mixed → "partial". Children count
 * toward the verdict so a notification failure bubbles up even when the
 * mutation itself succeeded.
 */
function summarizeRun(results) {
  // A note row (a count of apps not considered) is no action: it neither keeps an all-failed run
  // from reading "failed" nor counts as processed.
  const actions = results.filter((entry) => !entry.note);
  const allChecks = [];
  for (const entry of actions) {
    allChecks.push(entry.result);
    if (Array.isArray(entry.children)) {
      for (const c of entry.children) allChecks.push(c.result);
    }
  }
  const hasFailures = allChecks.some((r) => r === "failed");
  const allFailed = allChecks.length > 0 && allChecks.every((r) => r === "failed");
  return {
    status: allFailed ? "failed" : hasFailures ? "partial" : "success",
    processedCount: actions.length,
    actions: results,
  };
}

// ── Cleanup records: delete what a job disabled (ADR 0020) ──

/** The run row of a disable whose record could not be written (spec decision 7) */
const NOT_RECORDED = "Disabled, deletion date not recorded — will not be deleted automatically";

/**
 * The job's cleanup records, or the failed run that stops it: an unreadable
 * store must stop every disable and deletion, in Dry Run too (spec decision 10).
 */
function readCleanupRecords(context) {
  try {
    return { records: context.cleanupRecords.read(context.automationId) };
  } catch (err) {
    return { failed: failedDriftRun("cleanup-records", "Read cleanup records", err.message) };
  }
}

/**
 * After a disable: the deletion date its mail names, written to the job's
 * records first in Live (spec decisions 2, 7). Returns `{ deleteOn }`, null
 * with a grace period of 0 (no deletion, no record — decision 6), or
 * `{ deleteOn: null, error }` when the record could not be written: then the
 * mail names no date, because nothing would carry it out. Dry Run computes
 * the date for its preview and writes nothing (decision 11).
 */
function recordDisable({ context, mode, kind, objectId, displayName, graceDays }) {
  const disabledAt = new Date().toISOString();
  const deleteOn = deleteOnFor(disabledAt, graceDays);
  if (!deleteOn || mode !== "live") return { deleteOn };
  try {
    context.cleanupRecords.add(context.automationId, { kind, objectId, displayName, disabledAt, deleteOn });
    return { deleteOn };
  } catch (err) {
    return { deleteOn: null, error: err.message };
  }
}

/**
 * The records whose deletion date has come (UTC, the date itself included);
 * none with a grace period of 0, which turns deletion off for the records
 * already written too (spec decision 6).
 */
function dueRecords(records, graceDays) {
  if (!(Number(graceDays) > 0)) return [];
  const today = new Date().toISOString().slice(0, 10);
  return Object.values(records).filter((r) => r.deleteOn <= today);
}

/**
 * The fresh reads before a deletion (spec decision 8), one path per object
 * kind; exported so the integration suite pins the exact request shape.
 */
const freshGuestPath = (id) => `/users/${encodeURIComponent(id)}?$select=id,accountEnabled,signInActivity`;
const freshAppPath = (id) => `/applications/${encodeURIComponent(id)}?$select=id,appId,displayName,isDisabled`;

/** One object read fresh before its deletion: `{ exists, object }`, `{ exists: false }` on a 404, or `{ error }` */
async function readFresh(url, token) {
  try {
    return { exists: true, object: await graphGet(url, token) };
  } catch (err) {
    return err.status === 404 ? { exists: false } : { error: err.message };
  }
}

/**
 * A due record's fresh state (spec decision 8d): the object as the run's own
 * query returned it (`queried`, a Map by id) when it is there, else one GET of
 * `path(objectId)` — so a large batch of due records does not hit the
 * sign-in throttling with one read each.
 */
function freshFor(record, queried, path, token) {
  const object = queried.get(record.objectId);
  return object ? { exists: true, object } : readFresh(path(record.objectId), token);
}

/**
 * The run-history sentence for a delete that failed, in plain language and
 * never the raw response, but with Graph's own message (spec decision 8). A
 * 403 says what to check, not a definite cause: a guest who still holds an
 * admin role needs more than the permission.
 */
function deleteFailureText(res, noun, permission) {
  const message = res.body?.error?.message;
  const details = message ? ` Details: ${message}` : "";
  const stays = "The record stays, the next run tries again.";
  if (res.status === 403) {
    return `Not allowed to delete ${noun}s (403). Check that the backend identity holds the application permission ${permission}, or, when an admin runs the job, a directory role that may delete them.${details} ${stays}`;
  }
  return `The delete failed (${res.status}).${details} ${stays}`;
}

/**
 * The deletion stage of a cleanup job, before its disables (spec decision 4):
 * each due record with its fresh read (`{ record, fresh }`, see
 * deletionVerdict) is deleted, kept or forgotten, one row each. Live deletes
 * through `deletePath(objectId)` and forgets the record afterwards; a failed
 * delete keeps it for the next run (decision 8). Dry Run reads but neither
 * deletes nor writes a record (decision 11). The run has read the sign-in
 * activity by now, or it would have failed: the guests' query selects it,
 * and the app jobs stop when the report cannot be read (decision 9), though
 * a due app's deletion does not look at it (decision 3b).
 */
async function runDueDeletions({ due, context, mode, token, graceDays, noun, permission, deletePath, results }) {
  const store = context.cleanupRecords;
  const dry = mode !== "live";
  for (const { record, fresh } of due) {
    const verdict = deletionVerdict(record, fresh, { now: new Date(), graceDays, signInReadable: true });
    const row = { resourceName: record.displayName, resourceIdentifier: record.objectId, result: "success" };
    if (verdict.action === "keep") {
      row.action = `Not deleted yet — ${verdict.reason}`;
      if (fresh.error || fresh.ownersError) row.result = "failed";
    } else if (dry) {
      row.action = verdict.action === "delete"
        ? `[DRY RUN] Would delete ${noun} — ${verdict.reason}`
        : `[DRY RUN] Would not delete, and would forget the record — ${verdict.reason}`;
    } else {
      if (verdict.action === "delete") {
        let res;
        try {
          res = await graphMutate("DELETE", deletePath(encodeURIComponent(record.objectId)), token);
        } catch (err) {
          res = { ok: false, status: "no answer", body: { error: { message: err.message } } };
        }
        if (!res.ok) {
          results.push({ ...row, action: `Delete ${noun}`, result: "failed", error: deleteFailureText(res, noun, permission) });
          continue;
        }
      }
      row.action = verdict.action === "delete"
        ? `Deleted ${noun} (restorable for 30 days) — ${verdict.reason}`
        : `Not deleted, record forgotten — ${verdict.reason}`;
      try {
        store.drop(context.automationId, record.objectId);
      } catch (err) {
        row.result = "failed";
        row.error = err.message;
      }
    }
    results.push(row);
  }
}

/**
 * A disable mail's body without its deletion callout, for a disable no
 * deletion follows: grace period 0, or a record that could not be written
 * (spec decisions 7, 12). The callout is the template's key message.
 */
function bodyWithoutDeletion(tpl) {
  return renderStandardLayout({ ...tpl.content, keyMessage: null });
}

/**
 * A fallback recipient owns or sponsors nothing, so the template's greeting by name
 * ("Hello Fallback recipient,"), its lede ("Your app registration …", "… which you sponsor") and
 * a "Your …" title or subject would be wrong. This wording says why the mail reaches them
 * instead; facts, callout and action stay the template's own. A template not listed here keeps
 * its wording and only loses the greeting by name. A field the admin edited (a translation, say)
 * stays the admin's: only wording still as shipped is replaced.
 */
const FALLBACK_WORDING = {
  "inactive-apps-disabled": {
    subject: '[Notice] App registration "{{appName}}" without a reachable owner has been disabled',
    title: "App registration disabled",
    summary:
      "The app registration <b>{{appName}}</b> has no owner who can be reached by mail, so this notice goes to you as a fallback recipient. It was disabled because nobody has used it recently, and an administrator can reactivate it at any time.",
  },
  "guest-deactivated": {
    summary:
      "The guest account <b>{{guestName}}</b> has no sponsor who can be reached by mail, so this notice goes to you as a fallback recipient. It was disabled because it has not signed in recently.",
  },
  "guest-pending-removed": {
    summary:
      "The guest invitation for <b>{{guestName}}</b> has no sponsor who can be reached by mail, so this notice goes to you as a fallback recipient. It was deleted because it was never accepted within the {{pendingThresholdDays}}-day acceptance window.",
  },
};

/** One field of a mail to a fallback recipient: the fallback wording while the template's own is as shipped. */
function fallbackField(templateKey, field, own) {
  const shipped = DEFAULT_TEMPLATES[templateKey];
  const asShipped = field === "subject" ? shipped?.subject : shipped?.content?.[field];
  const wording = { greeting: "Hello,", ...FALLBACK_WORDING[templateKey] }[field];
  return wording !== undefined && own === asShipped ? wording : own;
}

/** The subject of a mail to a fallback recipient. */
function subjectForFallback(tpl, templateKey) {
  return fallbackField(templateKey, "subject", tpl.subject);
}

/** The body of a mail to a fallback recipient, with or without the deletion callout. */
function bodyForFallback(tpl, templateKey, withDeletion) {
  return renderStandardLayout({
    ...tpl.content,
    ...(withDeletion ? {} : { keyMessage: null }),
    greeting: fallbackField(templateKey, "greeting", tpl.content.greeting),
    title: fallbackField(templateKey, "title", tpl.content.title),
    summary: fallbackField(templateKey, "summary", tpl.content.summary),
  });
}

/**
 * Shared execution path for the two guest-lifecycle sponsor-notification
 * actions (delete-pending-guest-notify-sponsor, disable-and-notify-sponsor).
 * Per guest: resolve the sponsor FIRST (the /sponsors navigation property
 * 404s once the user is deleted), run the live-mode mutation, then notify
 * the sponsor — falling back to the admin-configured recipients — via the
 * shared mail dispatcher. Only the mutation, the row labels and the
 * template-specific variables differ between the two actions.
 *
 * Options:
 * - templateKey    resolved notification template key
 * - notifySponsor  false ⇒ mutate only, send no mail (admin opt-out)
 * - actionLabels   { live, dryRun } parent-row labels
 * - mutate(guest)  the live-mode Graph mutation, returns graphMutate result
 * - buildVars(guest, deleteOn) action-specific template variables (merged
 *                  with the shared guest/sponsor/branding set)
 * - scheduleDeletion(guest) optional, Inactive Guest Cleanup only: after the
 *                  mutation, the result of recordDisable — `{ deleteOn, error? }`;
 *                  without a deleteOn the mail leaves the deletion callout out
 */
async function runGuestSponsorAction({
  filtered,
  results,
  mode,
  token,
  context,
  fallbackRecipient,
  templateKey,
  notifySponsor,
  actionLabels,
  mutate,
  buildVars,
  scheduleDeletion,
}) {
  const tpl = notifySponsor ? getNotificationTemplate(templateKey) : null;
  if (notifySponsor && !tpl) {
    return {
      status: "failed",
      processedCount: 0,
      actions: [{
        resourceName: "System",
        resourceIdentifier: "template",
        action: "Template lookup",
        result: "failed",
        error: `Notification template "${templateKey}" not found`,
      }],
    };
  }

  const senderMailbox = context.senderMailbox || "";
  // testRecipient / preview redirection are handled inside
  // dispatchNotificationMail so the dry-run + live + test-recipient
  // matrix lives in one place. No local copy needed here.
  // fallbackRecipient may be a single address or newline-separated list.
  const fallbackRecipients = typeof fallbackRecipient === "string"
    ? fallbackRecipient.split(/\r?\n/).map((r) => r.trim()).filter(Boolean)
    : [];

  for (const guest of filtered) {
    const guestLabel = guest.displayName || guest.userPrincipalName || guest.id;
    const guestEmail = guest.mail || guest.userPrincipalName || "";

    const guestEntry = {
      resourceName: guestLabel,
      resourceIdentifier: guestEmail || guest.id,
      action: mode === "live" ? actionLabels.live : actionLabels.dryRun,
      result: "success",
      children: [],
    };

    // Step 1: Resolve the sponsor BEFORE the mutation. In Live mode the
    // user object may be about to be gone, and Graph returns 404 on the
    // /sponsors navigation property of a deleted user — fetching after
    // the mutation would always fail even when the sponsor was set.
    //
    // The /sponsors endpoint returns a collection; we only notify the
    // first entry to mirror the guest table's display in the Users page.
    //
    // We distinguish three outcomes and record each one visibly in the
    // run history so the admin can tell "no sponsor" apart from "lookup
    // failed" without having to tail the server log:
    //   - fetch error       → sponsorLookupError set, child row fails
    //   - empty collection  → sponsor null, child row reports "no sponsor"
    //   - populated         → sponsor extracted, normal dispatch path
    let sponsor = null;
    let sponsorLookupError = null;
    if (notifySponsor) {
      try {
        const sponsorData = await graphGet(
          `/users/${guest.id}/sponsors?$select=id,displayName,mail,userPrincipalName&$top=1`,
          token
        );
        const list = Array.isArray(sponsorData.value) ? sponsorData.value : [];
        if (list.length > 0) {
          const s = list[0];
          const mail = s.mail || s.userPrincipalName || null;
          if (mail) {
            sponsor = {
              id: s.id,
              displayName: s.displayName || s.userPrincipalName || "Unknown sponsor",
              mail,
            };
          } else {
            // Pathological: sponsor object exists but has neither mail
            // nor UPN — surface it so the admin notices the data issue.
            sponsorLookupError =
              "Sponsor was found but has no mail address or UPN — cannot notify.";
          }
        }
      } catch (err) {
        sponsorLookupError = err.message || "Unknown Graph API error";
        console.warn(
          `[Engine] Could not fetch sponsor for guest ${guest.id}: ${sponsorLookupError}`
        );
      }
    }

    // Step 2: Run the mutation (live mode only). If it fails we skip the
    // sponsor mail — telling a sponsor "we handled the guest" when in
    // fact nothing changed in the tenant would be misleading.
    if (mode === "live") {
      try {
        const mutResult = await mutate(guest);
        if (!mutResult.ok) {
          const msg = typeof mutResult.body === "string"
            ? mutResult.body
            : JSON.stringify(mutResult.body);
          guestEntry.result = "failed";
          guestEntry.error = `Graph API ${mutResult.status}: ${msg}`;
          results.push(guestEntry);
          continue;
        }
      } catch (err) {
        guestEntry.result = "failed";
        guestEntry.error = err.message;
        results.push(guestEntry);
        continue;
      }
    }

    // The deletion date, recorded before any mail names it (spec decision 7).
    const scheduled = scheduleDeletion ? scheduleDeletion(guest) : null;
    if (scheduled?.error) {
      guestEntry.action = NOT_RECORDED;
      guestEntry.result = "failed";
      guestEntry.error = scheduled.error;
    }

    // notifySponsor disabled → mutation done, no mail, done.
    if (!notifySponsor) {
      results.push(guestEntry);
      continue;
    }

    // Step 3: Decide who receives the notification. If the guest has a
    // sponsor, they get the mail. Otherwise, fall back to the admin-
    // configured recipients so at least one human is informed. When
    // neither is set we skip the mail and note it — with a distinct
    // label depending on whether the lookup failed or the guest
    // genuinely has no sponsor set.
    const recipients = [];
    let usedFallback = false;
    if (sponsor) {
      recipients.push(sponsor);
    } else if (fallbackRecipients.length > 0) {
      for (const fbMail of fallbackRecipients) {
        recipients.push({
          id: "fallback",
          displayName: "Fallback recipient",
          mail: fbMail,
        });
      }
      usedFallback = true;
    }

    if (recipients.length === 0) {
      let action;
      let result = "success";
      if (sponsorLookupError) {
        action = `Sponsor lookup failed — ${sponsorLookupError}`;
        result = "failed";
        guestEntry.result = "failed";
      } else {
        action =
          "Skipped — guest has no sponsor assigned and no fallback recipient is configured";
      }
      guestEntry.children.push({
        resourceName: "Sponsor",
        resourceIdentifier: "(none)",
        action,
        result,
        ...(sponsorLookupError ? { error: sponsorLookupError } : {}),
      });
      results.push(guestEntry);
      continue;
    }

    // Step 4: Render + send the sponsor notification to each recipient.
    // Variables mirror the template's documented variable set plus the
    // pre-rendered IT Service Contacts block from the run context.
    let anyDispatchFailed = false;
    for (const recipient of recipients) {
      const vars = {
        guestName: guestLabel,
        guestEmail: guestEmail || "(unknown)",
        sponsorName: recipient.displayName,
        sponsorEmail: recipient.mail,
        notificationDate: new Date().toISOString().slice(0, 10),
        senderMailbox: senderMailbox || "",
        contactBlock: context.contactBlock || "",
        logoBlock: context.logoBlock || "",
        // {{teamName}} — same delivery as contactBlock/logoBlock so the
        // envelope footer signature resolves consistently; brand tokens
        // ({{brandPrimary}} etc.) resolve to Settings → Mail Branding.
        teamName: context.teamName || DEFAULT_TEAM_NAME,
        // {{documentUrl}} / {{faqUrl}} — the links configured on THIS
        // template (guest policy, usage policy, ...). Empty when unset; the
        // render path drops the link — and the whole help strip — in that
        // case.
        documentUrl: tpl.documentUrl || "",
        faqUrl: tpl.faqUrl || "",
        ...(context.brandVars || {}),
        ...buildVars(guest, scheduled?.deleteOn),
      };

      const subject = renderTemplate(usedFallback ? subjectForFallback(tpl, templateKey) : tpl.subject, vars);
      // Inject the vendor attribution AFTER template substitution so
      // every dispatched mail carries the footer regardless of whether
      // the persisted template body contains a placeholder.
      const body = injectPoweredByFooter(
        renderNotificationTemplate(
          usedFallback
            ? bodyForFallback(tpl, templateKey, !(scheduled && !scheduled.deleteOn))
            : scheduled && !scheduled.deleteOn ? bodyWithoutDeletion(tpl) : tpl.body,
          DEFAULT_ENVELOPE_BODY,
          vars,
        )
      );

      // Delegate to the shared dispatcher so live sends, test-mode
      // redirects and Dry-Run previews all flow through one code path.
      const dispatchedChildren = await dispatchNotificationMail({
        ownerLabel: recipient.displayName,
        originalRecipient: recipient.mail,
        subject,
        body,
        mode,
        context,
        verb: usedFallback ? "Send mail to fallback" : "Send mail to sponsor",
      });
      for (const child of dispatchedChildren) guestEntry.children.push(child);
      if (dispatchedChildren.some((c) => c.result === "failed")) {
        anyDispatchFailed = true;
      }
    }

    // Roll child failures into the parent so the per-guest row reflects
    // "something needs attention" without the admin having to expand it.
    if (anyDispatchFailed) guestEntry.result = "failed";
    results.push(guestEntry);
  }

  return summarizeRun(results);
}

/**
 * Common tail of every mail-variable map: today's date, sender mailbox,
 * the pre-rendered IT-Service-Contacts block plus its individual channel
 * fields, the pre-rendered customer logo block, and the mail-branding
 * tokens (spread last so the resolved Settings values win over anything
 * earlier in the map).
 */
function commonMailVars(senderMailbox, contactBlock, contacts, logoBlock, brandVars) {
  const safeContacts = contacts || {};
  return {
    notificationDate: new Date().toISOString().slice(0, 10),
    senderMailbox: senderMailbox || "",
    contactBlock: contactBlock || "",
    itsmIncidentUrl: safeContacts.itsmIncidentUrl || "",
    itsmChangeUrl: safeContacts.itsmChangeUrl || "",
    teamsSupportUrl: safeContacts.teamsSupportUrl || "",
    serviceDeskPhone: safeContacts.serviceDeskPhone || "",
    logoBlock: logoBlock || "",
    ...(brandVars || {}),
  };
}

/**
 * Build the variable substitution map for the inactive-apps template.
 *
 * `gracePeriodDays` and `inactivityThresholdDays` come from the automation
 * parameters so the email's lifecycle policy section reflects the EXACT
 * thresholds the admin configured (instead of a hardcoded "3 months /
 * 6 months" claim that may not match reality).
 *
 * `contactBlock` is a pre-rendered HTML snippet built from the IT Service
 * Contacts configured in Settings — empty string when nothing is set, in
 * which case the {{contactBlock}} placeholder collapses to nothing.
 *
 * `logoBlock` is the pre-rendered customer logo HTML — empty when no
 * logo is uploaded in Settings → Notifications & Communication → Appearance. The placeholder
 * {{logoBlock}} sits at the top of every default template so the brand
 * appears above the colored severity header.
 */
function buildInactiveAppVariables(
  app,
  owner,
  senderMailbox,
  gracePeriodDays,
  inactivityThresholdDays,
  contactBlock,
  contacts,
  logoBlock,
  // Brand tokens resolved from Settings → Mail Branding. Optional so
  // tests can omit them — the function spreads `brandVars || {}` so the
  // template falls back to the {{brand*}} placeholders' shipped
  // defaults via the central buildBrandVariables() helper.
  brandVars
) {
  const created = app.createdDateTime;
  const lastActivity = app._lastActivity || null;
  const graceDays = Number(gracePeriodDays) || 90;
  const thresholdDays = Number(inactivityThresholdDays) || 90;

  // Compute the scheduled deletion date: today + grace period
  const deletionDate = new Date();
  deletionDate.setUTCDate(deletionDate.getUTCDate() + graceDays);
  const deletionDateStr = deletionDate.toISOString().slice(0, 10);

  return {
    appName: app.displayName || "(unnamed app)",
    appId: app.appId,
    ownerName: owner.displayName,
    ownerEmail: owner.mail,
    deletionDate: deletionDateStr,
    deletionGracePeriodDays: String(graceDays),
    inactivityThresholdDays: String(thresholdDays),
    createdDate: formatMailDate(created),
    daysSinceCreation: daysSince(created) ?? "unknown",
    lastActivityDate: formatMailDate(lastActivity),
    daysInactive: timeAgo(lastActivity),
    signInAudience: app.signInAudience || "AzureADMyOrg",
    portalLink: `https://entra.microsoft.com/#view/Microsoft_AAD_RegisteredApps/ApplicationMenuBlade/~/Overview/appId/${app.appId}/isMSAApp~/false`,
    ...commonMailVars(senderMailbox, contactBlock, contacts, logoBlock, brandVars),
  };
}

/** Frontend group categories → the wording an owner reads in the mail.
 *  A Map, not an object literal: the key arrives over HTTP, and a bare index
 *  would resolve "toString" to a function that survives the `||` fallback and
 *  gets stringified into the mail. */
const GROUP_TYPE_LABEL = new Map([
  ["security", "Security"],
  ["m365", "Microsoft 365"],
  ["distribution", "Distribution"],
]);

function buildDeviceVariables(
  device,
  owner,
  senderMailbox,
  gracePeriodDays,
  contactBlock,
  contacts,
  logoBlock,
  brandVars
) {
  const lastSeen = device.approximateLastSignInDateTime || null;
  const graceDays = Number(gracePeriodDays) || 30;

  const deletionDate = new Date();
  deletionDate.setUTCDate(deletionDate.getUTCDate() + graceDays);
  const deletionDateStr = deletionDate.toISOString().slice(0, 10);

  return {
    deviceName: device.displayName || "(unnamed device)",
    deviceId: device.deviceId,
    ownerName: owner.displayName,
    ownerEmail: owner.mail || owner.userPrincipalName,
    operatingSystem: device.operatingSystem || "Unknown",
    lastSeenDate: formatMailDate(lastSeen),
    daysSinceLastSeen: timeAgo(lastSeen),
    gracePeriodDays: String(graceDays),
    deletionDate: deletionDateStr,
    portalLink: `https://entra.microsoft.com/#view/Microsoft_AAD_Devices/DeviceDetailsMenuBlade/~/Overview/objectId/${device.id}`,
    ...commonMailVars(senderMailbox, contactBlock, contacts, logoBlock, brandVars),
  };
}

/**
 * Build the template variable map for a group lifecycle notification.
 * Delete only — a group has no enabled state to disable.
 *
 * @param {object} group     - { id, displayName, description?, category?, memberCount? }
 * @param {object} owner     - The group owner receiving the mail: { displayName, mail, userPrincipalName }
 * @param {string} senderMailbox
 * @param {number} gracePeriodDays - Soft-delete recovery window (Entra: 30 days)
 * @param {string} contactBlock - Pre-rendered IT Service contact block HTML
 * @param {object} contacts     - Raw contact channels for individual placeholders
 * @param {string} logoBlock    - Pre-rendered customer logo HTML
 * @param {object} brandVars    - Mail-branding tokens
 */
function buildGroupVariables(
  group,
  owner,
  senderMailbox,
  gracePeriodDays,
  contactBlock,
  contacts,
  logoBlock,
  brandVars
) {
  // Entra's group recycle bin is 30 days; the caller may narrow it but the
  // default must match the platform, not the 90 used for app registrations.
  const graceDays = Number(gracePeriodDays) || 30;

  const deletionDate = new Date();
  deletionDate.setUTCDate(deletionDate.getUTCDate() + graceDays);

  return {
    groupName: group.displayName || "(unnamed group)",
    groupId: group.id,
    groupType: GROUP_TYPE_LABEL.get(group.category) || "Security",
    groupDescription: group.description || "—",
    // A group legitimately has zero members, so only a missing count is
    // "unknown" — never collapse 0 into a falsy fallback.
    memberCount:
      typeof group.memberCount === "number" ? String(group.memberCount) : "unknown",
    ownerName: owner.displayName,
    ownerEmail: owner.mail || owner.userPrincipalName,
    gracePeriodDays: String(graceDays),
    deletionDate: deletionDate.toISOString().slice(0, 10),
    portalLink: `https://entra.microsoft.com/#view/Microsoft_AAD_IAM/GroupDetailsMenuBlade/~/Overview/groupId/${group.id}`,
    ...commonMailVars(senderMailbox, contactBlock, contacts, logoBlock, brandVars),
  };
}

/**
 * Build the template variable map for the mail to an enterprise app's owners
 * after an admin deleted its service principal from the Enterprise Apps page.
 * Delete only — the "Disable & notify" counterpart is out of scope.
 *
 * @param {object} sp        - The service principal: { id, appId, displayName, publisherName? }
 * @param {object} owner     - The owner receiving the mail: { displayName, mail, userPrincipalName }
 * @param {string} senderMailbox
 * @param {number} gracePeriodDays - Soft-delete recovery window (Entra: 30 days)
 * @param {string} contactBlock - Pre-rendered IT Service contact block HTML
 * @param {object} contacts     - Raw contact channels for individual placeholders
 * @param {string} logoBlock    - Pre-rendered customer logo HTML
 * @param {object} brandVars    - Mail-branding tokens
 */
function buildEnterpriseAppVariables(
  sp,
  owner,
  senderMailbox,
  gracePeriodDays,
  contactBlock,
  contacts,
  logoBlock,
  brandVars
) {
  // Deleted service principals stay 30 days in the recycle bin, like groups.
  const graceDays = Number(gracePeriodDays) || 30;

  const deletionDate = new Date();
  deletionDate.setUTCDate(deletionDate.getUTCDate() + graceDays);

  return {
    appName: sp.displayName,
    appId: sp.appId,
    publisherName: sp.publisherName || "—",
    ownerName: owner.displayName,
    ownerEmail: owner.mail || owner.userPrincipalName,
    gracePeriodDays: String(graceDays),
    deletionDate: deletionDate.toISOString().slice(0, 10),
    ...commonMailVars(senderMailbox, contactBlock, contacts, logoBlock, brandVars),
  };
}

/**
 * Build the template variable map for a user lifecycle notification
 * (disable / delete). Mirrors buildInactiveAppVariables / buildDeviceVariables
 * but maps the fields of a directory user.
 *
 * @param {object} user       - { displayName, userPrincipalName, jobTitle?, department?, lastSignInDateTime? }
 * @param {object} recipient  - The manager or sponsor receiving the mail: { displayName, mail, userPrincipalName }
 * @param {string} senderMailbox
 * @param {number} gracePeriodDays - Days until permanent deletion (disable) or
 *                                   soft-delete recovery window (delete).
 * @param {string} contactBlock - Pre-rendered IT Service contact block HTML
 * @param {object} contacts     - Raw contact channels for individual placeholders
 * @param {string} logoBlock    - Pre-rendered customer logo HTML
 * @param {object} brandVars    - Mail-branding tokens
 */
function buildUserVariables(
  user,
  recipient,
  senderMailbox,
  gracePeriodDays,
  contactBlock,
  contacts,
  logoBlock,
  brandVars
) {
  const lastSignIn = user.lastSignInDateTime || null;
  const graceDays = Number(gracePeriodDays) || 30;

  // Scheduled deletion / end-of-recovery date: today + grace period.
  const deletionDate = new Date();
  deletionDate.setUTCDate(deletionDate.getUTCDate() + graceDays);
  const deletionDateStr = deletionDate.toISOString().slice(0, 10);

  return {
    userName: user.displayName || "(unnamed account)",
    userPrincipalName: user.userPrincipalName || "(unknown)",
    // The recipient is the manager or sponsor, not the account holder.
    recipientName: recipient.displayName || "there",
    recipientEmail: recipient.mail || recipient.userPrincipalName,
    jobTitle: user.jobTitle || "—",
    department: user.department || "—",
    // lastSignInUnknown: the SPA could not read the sign-in activity.
    lastSignInDate: user.lastSignInUnknown ? "Unknown" : formatMailDate(lastSignIn),
    daysInactive: user.lastSignInUnknown ? "" : timeAgo(lastSignIn),
    gracePeriodDays: String(graceDays),
    deletionDate: deletionDateStr,
    portalLink: `https://entra.microsoft.com/#view/Microsoft_AAD_UsersAndTenants/UserProfileMenuBlade/~/overview/userId/${user.id}`,
    ...commonMailVars(senderMailbox, contactBlock, contacts, logoBlock, brandVars),
  };
}

// ── Baseline drift report ────────────────────────────────────
// A report, not a per-object action: it runs the desired-state verify of
// every baseline category against the tenant and mails a fixed recipient
// list when the result changed since the previous run. The verify itself
// is the frontend's TypeScript engine, bundled by `npm run build:server`
// — one engine, so the mail and the Drift Overview cannot disagree. The
// bundle cannot write to the tenant (build-server.mjs refuses apply code),
// so Dry Run and Live differ only in where the mail goes.

/**
 * Where `npm run build:server` writes the bundled engine. Resolved next to
 * this file, which holds in both layouts: src/gui/ in development, /app/
 * in the container (the Dockerfile copies dist-server/ beside the *.cjs).
 */
const BASELINE_BUNDLE_PATH = path.join(__dirname, "dist-server", "baselines.cjs");

/** Load the bundled baselines engine; null when it has not been built */
function loadBaselineEngine() {
  return fs.existsSync(BASELINE_BUNDLE_PATH) ? require(BASELINE_BUNDLE_PATH) : null;
}

/** A report that stopped before checking anything — one failed System row */
function failedDriftRun(resourceIdentifier, action, error) {
  return {
    status: "failed",
    processedCount: 0,
    actions: [{ resourceName: "System", resourceIdentifier, action, result: "failed", error }],
  };
}

/** "1 open finding" / "3 open findings" */
function countOf(n, noun) {
  return `${n} ${noun}${n === 1 ? "" : "s"}`;
}

/**
 * One-line result for the subject and the Result fact. Built only from
 * counts and fixed words: the subject is not HTML, and the same value is
 * rendered into the body, so nothing here may ever need escaping. Counts
 * only, never a verdict: "no open findings" is true even when a resource
 * went missing or a check is not configured, which the body lists.
 */
function driftHeadline(report) {
  const parts = [];
  if (report.totals.drifts > 0) parts.push(countOf(report.totals.drifts, "open finding"));
  if (report.totals.errors > 0) parts.push(countOf(report.totals.errors, "failed check"));
  if (parts.length === 0) parts.push("No open findings");
  if (!report.initial && report.totals.newFindings > 0) parts.push(`${report.totals.newFindings} new`);
  if (!report.initial && report.totals.resolvedFindings > 0) {
    parts.push(`${report.totals.resolvedFindings} resolved`);
  }
  return parts.join(" · ");
}

/**
 * Plain-text result of one category for the run-history row (the mail
 * builds its own cards, buildDriftCategoriesHtml). Catalog names and counts only. Row labels avoid "disable" and a
 * leading "Protected": the history view picks icons by those substrings.
 * "No drift" only when every check actually ran: a failed check says
 * nothing about drift. On a first run everything is new, so new/resolved
 * counts would only repeat the totals.
 */
function describeDriftCategory(category, initial) {
  if (category.status === "error" && category.errorMessage) return "Check failed";
  const parts = [];
  if (category.driftCount > 0) {
    parts.push(`${countOf(category.driftCount, "open finding")} (${category.worstSeverity})`);
  }
  if (category.errorCount > 0) parts.push(countOf(category.errorCount, "failed check"));
  if (parts.length === 0) parts.push("No drift");
  if (!initial && category.newCount > 0) parts.push(`${category.newCount} new`);
  if (!initial && category.resolvedCount > 0) parts.push(`${category.resolvedCount} resolved`);
  const missing = category.resources.filter((r) => r.status === "missing");
  if (missing.length > 0) {
    parts.push(`not configured or missing: ${missing.map((r) => r.name).join(", ")}`);
  }
  if (category.postureChanged) parts.push("posture changed");
  return parts.join(", ");
}

/** Why a category row failed: the category's own error or its failed checks */
function driftFailureDetail(category) {
  if (category.errorMessage) return category.errorMessage;
  return category.resources
    .filter((r) => r.status === "error" && !r.licenseRequired)
    .map((r) => `${r.name}: ${r.message || "check failed"}`)
    .join("; ");
}

/** Drift severities, worst first, in the colours of the app's severity badge (inline for mail clients) */
const DRIFT_SEVERITY_ORDER = ["critical", "high", "medium", "low"];
const DRIFT_SEVERITY_MAIL = {
  critical: { edge: "#dc2626", bg: "#fee2e2", fg: "#991b1b" },
  high: { edge: "#ea580c", bg: "#ffedd5", fg: "#9a3412" },
  medium: { edge: "#d97706", bg: "#fef3c7", fg: "#92400e" },
  low: { edge: "#71717a", bg: "#f4f4f5", fg: "#3f3f46" },
};
const DRIFT_NEUTRAL_EDGE = "#94a3b8";
const DRIFT_COMPLIANT_MAIL = { edge: "#16a34a", bg: "#dcfce7", fg: "#166534" };

/** A small upper-case badge; `text` is a fixed word or a number, never tenant data */
function driftBadgeHtml(text, { bg, fg }) {
  return (
    `<span style="background:${bg};color:${fg};border-radius:3px;padding:1px 6px;font-size:11px;` +
    `font-weight:bold;letter-spacing:0.4px;text-transform:uppercase;white-space:nowrap;">${text}</span>`
  );
}

/** One category card: a coloured left edge, a header line, the posture, then one line per check */
function driftCardHtml(edge, header, subtitle, rows) {
  return (
    `<div style="border:1px solid #e5e7eb;border-left:4px solid ${edge};border-radius:0 4px 4px 0;` +
    `padding:10px 14px;margin:0 0 10px 0;font-size:13px;">` +
    `<p style="margin:0;">${header}</p>` +
    (subtitle ? `<p style="margin:2px 0 0 0;color:#6b7280;font-size:12px;">${subtitle}</p>` : "") +
    rows.map((r) => `<p style="margin:8px 0 0 0;">${r}</p>`).join("") +
    `</div>`
  );
}

/** A group heading above its cards, with an optional one-line explanation */
function driftGroupHtml(title, note, cards) {
  if (cards.length === 0) return "";
  return (
    `<p style="margin:18px 0 8px 0;font-size:12px;font-weight:bold;letter-spacing:0.6px;color:#374151;text-transform:uppercase;">${title}</p>` +
    (note ? `<p style="margin:-4px 0 8px 0;font-size:12px;color:#6b7280;">${note}</p>` : "") +
    cards.join("")
  );
}

/**
 * The per-category block below the facts, in three groups so the admin
 * sees at once what to fix first: "Needs action" (categories with drift or
 * a check that is not configured, worst severity first, one line per check
 * with its severity, findings and since when it drifts, from the stored
 * result, spec drift-signal decision 20), "Check failed" (with the mapped
 * reason, which is not drift) and "Matches baseline" (every check of the
 * category matched, a green card each). A category with
 * both drift and a failed check shows in both groups. Catalog names,
 * counts and mapped messages only, never a setting value or a policy name;
 * every dynamic string is escaped. Fixed colours: variable values are not
 * re-scanned, so a {{brand…}} token would stay literal.
 */
function buildDriftCategoriesHtml(report, driftResult) {
  const since = new Map(driftResult.checks.map((check) => [`${check.categoryId}|${check.resourceKey}`, check.since]));
  const changes = (c) =>
    [
      !report.initial && c.newCount > 0 ? driftBadgeHtml(`${c.newCount} new`, { bg: "#dbeafe", fg: "#1e40af" }) : "",
      !report.initial && c.resolvedCount > 0
        ? `<span style="color:#047857;font-size:12px;white-space:nowrap;">${c.resolvedCount} resolved</span>`
        : "",
    ].filter(Boolean);
  const subtitle = (c) => `Posture: ${escapeHtml(c.postureName)}${c.postureChanged ? " · posture changed" : ""}`;

  const action = [];
  const failed = [];
  const clean = [];
  const rank = (severity) => (severity ? DRIFT_SEVERITY_ORDER.indexOf(severity) : DRIFT_SEVERITY_ORDER.length);
  for (const c of [...report.categories].sort((a, b) => rank(a.worstSeverity) - rank(b.worstSeverity))) {
    const name = `<b>${escapeHtml(c.categoryName)}</b>`;
    const drifting = c.resources.filter((r) => r.status === "drifts").sort((a, b) => rank(a.severity) - rank(b.severity));
    const missing = c.resources.filter((r) => r.status === "missing");
    // A check the tenant's licence makes unavailable is no failure: never listed as "could not be read".
    const errors = c.resources.filter((r) => r.status === "error" && !r.licenseRequired);

    const needsAction = drifting.length > 0 || missing.length > 0;
    if (needsAction) {
      const style = DRIFT_SEVERITY_MAIL[c.worstSeverity];
      const header = [name, style ? driftBadgeHtml(c.worstSeverity, style) : "", ...changes(c)].filter(Boolean).join(" ");
      const rows = [
        ...drifting.map((r) => {
          const at = since.get(`${c.categoryId}|${r.resourceKey}`);
          const detail = [
            r.severity ? `<span style="color:${DRIFT_SEVERITY_MAIL[r.severity].fg};font-weight:bold;">${r.severity}</span>` : "",
            countOf(r.driftCount, "finding"),
            !report.initial && r.newCount > 0 ? "<b>new</b>" : "",
            at ? `since ${escapeHtml(formatWatchTime(at))}` : "",
          ].filter(Boolean);
          return `${escapeHtml(r.name)}<br><span style="color:#6b7280;font-size:12px;">${detail.join(" · ")}</span>`;
        }),
        ...missing.map(
          (r) => `${escapeHtml(r.name)}<br><span style="color:#6b7280;font-size:12px;">Not configured or missing</span>`,
        ),
      ];
      action.push(driftCardHtml(style ? style.edge : DRIFT_NEUTRAL_EDGE, header, subtitle(c), rows));
    }

    // Changes and a switched posture are shown once: on the Needs action card,
    // else on the Check failed card, which has no posture line, or the Matches baseline card.
    const notes = needsAction
      ? []
      : [...changes(c), c.postureChanged ? `<span style="color:#6b7280;font-size:12px;">posture changed</span>` : ""].filter(Boolean);

    if (c.status === "error") {
      // A check that drifted before it failed keeps that result (the stored result's since).
      const wasDrifting = (key) => {
        const at = since.get(`${c.categoryId}|${key}`);
        return at ? `<br><span style="color:#6b7280;font-size:12px;">drifting since ${escapeHtml(formatWatchTime(at))} at the last successful check</span>` : "";
      };
      const reason = (text) => `<span style="color:#6b7280;font-size:12px;">${escapeHtml(text || "Check failed")}</span>`;
      const whole = c.resources.length === 0;
      const rows = whole
        ? [
            reason(c.errorMessage),
            ...driftResult.checks
              .filter((check) => check.categoryId === c.categoryId && check.since)
              .map((check) => `${escapeHtml(check.name)}${wasDrifting(check.resourceKey)}`),
          ]
        : errors.map((r) => `${escapeHtml(r.name)}<br>${reason(r.message)}${wasDrifting(r.resourceKey)}`);
      const count = whole ? "the whole category" : countOf(errors.length, "check");
      const header = [name, `<span style="color:#6b7280;">· ${count} could not be read</span>`, ...notes].join(" ");
      failed.push(driftCardHtml(DRIFT_NEUTRAL_EDGE, header, null, rows));
    } else if (!needsAction) {
      // The subtitle names a switched posture, so only the changes go in the header.
      const header = [name, driftBadgeHtml("compliant", DRIFT_COMPLIANT_MAIL), ...changes(c)].join(" ");
      clean.push(driftCardHtml(DRIFT_COMPLIANT_MAIL.edge, header, subtitle(c), []));
    }
  }

  return [
    driftGroupHtml("Needs action", null, action),
    driftGroupHtml(
      "Check failed — not drift",
      "A check fails when the backend identity lacks a permission or the tenant a licence. Drift it found before stays in place until the check succeeds again.",
      failed,
    ),
    driftGroupHtml("Matches baseline", null, clean),
  ].join("");
}

/**
 * The drift mail's button target: the Drift Overview under the "IDemFlow URL"
 * setting, escaped for an href; "" while that setting is empty or unusable,
 * and the mail then leaves the button out. Shared with the preview and test send.
 */
function driftOverviewHref(idemflowUrl) {
  const base = idemflowBaseUrl(idemflowUrl);
  return base ? escapeHtml(`${base}/configuration`) : "";
}

/** Variable map of the drift report mail */
function buildDriftReportVariables(report, driftResult, tenantLabel, tenantId, context, tpl) {
  return {
    driftHeadline: driftHeadline(report),
    driftCategoriesBlock: buildDriftCategoriesHtml(report, driftResult),
    tenantLabel: escapeHtml(tenantLabel),
    tenantId: escapeHtml(tenantId),
    teamName: context.teamName || DEFAULT_TEAM_NAME,
    driftOverviewUrl: driftOverviewHref(context.idemflowUrl),
    faqUrl: tpl.faqUrl || "",
    ...commonMailVars(
      context.senderMailbox,
      context.contactBlock,
      context.contacts,
      context.logoBlock,
      context.brandVars,
    ),
  };
}

/** Recipients of a report automation — stored one per line, blanks dropped */
function parseRecipientList(value) {
  return String(value || "")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
}

/**
 * Who a report run tells: the recipients in Live, the preview copies in Dry
 * Run (nobody while previews are off) — sorted, lowercase, comma-joined. A
 * report remembers it, so a new audience gets the current picture instead of
 * waiting for the next change.
 */
function reportAudience(mode, recipients, context) {
  return (mode === "live" ? recipients : context.sendDryRunPreview ? context.previewRecipients || [] : [])
    .map((address) => address.toLowerCase())
    .sort()
    .join(",");
}

/**
 * Send one rendered report. Live: one mail per recipient, so nobody sees the
 * others' addresses. Dry run: ONE dispatch for the whole list — the
 * dispatcher already sends one preview per preview recipient, and repeating
 * that per real recipient would mail every reviewer the same preview K times.
 * `anyoneReached` tells the caller whether its state may move on.
 */
async function mailReportToRecipients({ ownerLabel, recipients, subject, body, mode, context }) {
  const rows = [];
  let anyoneReached = false;
  const targets = mode === "live" ? recipients : [recipients.join(", ")];
  for (const to of targets) {
    const sent = await dispatchNotificationMail({ ownerLabel, originalRecipient: to, subject, body, mode, context });
    rows.push(...sent);
    if (sent.some((row) => row.result === "success")) anyoneReached = true;
  }
  return { rows, anyoneReached };
}

/**
 * Run the baseline drift report.
 *
 * Returns the usual run summary plus `driftState: { mode, state }`, where
 * `state` is `{ drift, audience }`: the picture the next run compares
 * against and who it was sent to. It is returned only when somebody was
 * reached (or nothing had to be sent), so a run that reached nobody is
 * retried on the next one. Dry Run and Live keep separate states: a dry
 * run must neither swallow the first live report nor re-send its own
 * preview on every run.
 *
 * Every run that checked the tenant also returns `driftResult` (spec
 * drift-signal): the drifted and unreadable checks with "drifted since",
 * one per job and independent of the mail, built on `context.driftResult`.
 *
 * `loadEngine` is injectable because a require() inside CommonJS cannot
 * be intercepted by the test runner.
 */
async function runBaselineDriftReport({
  actionStep,
  parameters,
  token,
  mode,
  context,
  loadEngine = loadBaselineEngine,
}) {
  if (context.authMode === "delegated") {
    return failedDriftRun(
      "auth",
      "Backend identity check",
      "The baseline drift report runs with the backend's own identity (Managed Identity or App Registration). In delegated mode there is no identity the report could be scheduled with.",
    );
  }
  const tenantId = decodeTenantIdFromToken(token);
  if (!tenantId) {
    return failedDriftRun(
      "tenant",
      "Tenant lookup",
      "The backend token names no tenant, so the tenant's Conditional Access configuration cannot be matched. Nothing was checked.",
    );
  }
  const recipients = parseRecipientList(parameters.recipients);
  if (recipients.length === 0) {
    return failedDriftRun(
      "recipients",
      "Recipient check",
      "No recipients are configured. Add a team mailbox or the office addresses of the admins to notify — dedicated admin accounts have no mailbox.",
    );
  }
  const templateKey = actionStep.templateKey || "baseline-drift-changed";
  const tpl = getNotificationTemplate(templateKey);
  if (!tpl) {
    return failedDriftRun("template", "Template lookup", `Notification template "${templateKey}" not found`);
  }
  const engine = loadEngine();
  if (!engine) {
    return failedDriftRun(
      "bundle",
      "Load baselines engine",
      "The backend bundle dist-server/baselines.cjs is missing. Run `npm run build` (or `npm run build:server`) and restart the backend.",
    );
  }

  const { tenantLabel, ...baselineInputs } = context.readBaselineInputs(tenantId);
  const previous = context.driftState?.[mode] ?? null;
  const report = await engine.runHeadlessDriftCheck({
    token,
    tenantId,
    ...baselineInputs,
    previousState: previous?.drift ?? null,
  });
  // The stored result: one per job, not per mode, so Dry Run and Live carry
  // the same "drifted since"; written whether or not a mail goes out.
  const driftResult = engine.buildDriftResult(report, context.driftResult ?? null, new Date().toISOString());
  // A new audience gets the current picture even when the tenant did not
  // change — previews switched on, a recipient added.
  const audience = reportAudience(mode, recipients, context);
  const mustSend = report.changed || previous?.audience !== audience;

  const rows = report.categories.map((c) => ({
    resourceName: c.categoryName,
    resourceIdentifier: c.postureName,
    action: describeDriftCategory(c, report.initial),
    result: c.status === "error" ? "failed" : "success",
    ...(c.status === "error" ? { error: driftFailureDetail(c) } : {}),
  }));

  // Nothing to send counts as reached: everyone who needed the picture has it.
  let anyoneReached = !mustSend;
  if (!mustSend) {
    rows.push({
      resourceName: "Notification",
      resourceIdentifier: recipients.join(", "),
      action: "No change since the last check — no mail sent",
      result: "success",
    });
  } else {
    // The tenant as Entra names it, else IDemFlow's label; the mail adds its ID,
    // since the bootstrap labels the home tenant just "Home tenant".
    const vars = buildDriftReportVariables(report, driftResult, report.tenantName || tenantLabel, tenantId, context, tpl);
    const subject = renderTemplate(tpl.subject, vars);
    const body = injectPoweredByFooter(renderNotificationTemplate(tpl.body, DEFAULT_ENVELOPE_BODY, vars));
    const sent = await mailReportToRecipients({ ownerLabel: "Drift report", recipients, subject, body, mode, context });
    rows.push(...sent.rows);
    anyoneReached = sent.anyoneReached;
  }

  // The state moves on once ANYONE was reached: the report did its job,
  // and one permanently failing address (the run shows it as partial) must
  // not re-mail everybody else on every run. Reached nobody → it stays, so
  // the next run tries again. A test redirect reached nobody real.
  const redirected = mode === "live" && !!context.testRecipient;
  return {
    ...summarizeRun(rows),
    // One row per category plus the mail rows — count what was checked.
    processedCount: report.categories.length,
    driftResult,
    ...(anyoneReached && !redirected
      ? { driftState: { mode, state: { drift: report.nextState, audience } } }
      : {}),
  };
}

// ── Permission Watch ────────────────────────────────────────

/** Why an alert has no actor, in the words of the mail */
function missingActorText(audit) {
  if (audit === "truncated") return "not looked up — too many audit events since the previous check";
  if (audit === "unreadable") {
    return "not looked up — the audit log could not be read (the backend identity needs AuditLog.Read.All)";
  }
  return "not found in the audit log";
}

/** "2026-09-30 10:00 UTC" from an ISO timestamp — readable in every mail client, no locale guessing */
function formatWatchTime(iso) {
  return `${String(iso).slice(0, 16).replace("T", " ")} UTC`;
}

/**
 * What could not be read this run — stated, because unknown is never
 * "none": a recipient must not read a quiet mail as "nobody else holds it".
 * The objects are named in an alert, which names holders anyway, and only
 * counted in the inventory, which never maps who holds the watched rights.
 */
function watchGapsHtml(result) {
  const lines = [];
  if (result.unreadable.length > 0) {
    lines.push(
      result.mail === "inventory"
        ? `${countOf(result.unreadable.length, "object")} could not be read this time, so the count may be too low.`
        : `Could not be read this time, so holders through them may be missing: ${result.unreadable.map(escapeHtml).join(", ")}`,
    );
  }
  if (result.pimStatus === "unreadable") lines.push("PIM could not be read, so eligible assignments may be missing.");
  if (result.pimStatus === "unlicensed") lines.push("PIM was not read: the tenant has no Microsoft Entra ID P2.");
  return lines.map((l) => `<i>${l}</i>`).join("<br>");
}

/** Tier colours of the design system (docs/design-system.md), inline for mail clients */
const TIER_MAIL_STYLE = {
  T0: "background:#fee2e2;color:#991b1b;border:1px solid #fca5a5",
  T1: "background:#fef3c7;color:#78350f;border:1px solid #fcd34d",
  T2: "background:#dbeafe;color:#1e40af;border:1px solid #93c5fd",
};

/** A tier label as the coloured badge the app shows; "Unclassified" stays plain text */
function tierBadgeHtml(tier) {
  const style = TIER_MAIL_STYLE[tier];
  if (!style) return escapeHtml(tier);
  return `<span style="${style};border-radius:4px;padding:0 5px;font-size:12px;font-weight:bold;">${tier}</span>`;
}

/** Holder cards per mail; the run history lists every grant. */
const WATCH_MAIL_CARDS = 25;

/**
 * One holder of the New-holder mail: who it is, with the Entra page that
 * shows the grant, then per new grant what it got, how, and who granted it.
 * Every dynamic string is escaped here — the card reaches the mail as a
 * variable value. Fixed colours: variable values are not re-scanned, so a
 * {{brand…}} token would stay literal.
 *
 * Alerts name who got what: the recipients may have no IDemFlow access and
 * must be able to judge a grant from the mail.
 */
function watchCardHtml(card, audit) {
  const who = [
    `<b>${escapeHtml(card.holder)}</b>`,
    escapeHtml(card.holderType),
    escapeHtml(card.holderDetail),
    card.entraUrl ? `<a href="${escapeHtml(card.entraUrl)}">Open in Entra</a>` : "",
  ]
    .filter(Boolean)
    .join(" · ");
  const grants = card.grants.map((a) => {
    // viaUrl is set for a group or an application only.
    const via = a.viaUrl
      ? ` (<a href="${escapeHtml(a.viaUrl)}">${a.row.via.kind === "group" ? "open the group in Entra" : "open the app registration in Entra"}</a>)`
      : "";
    const how = [`${escapeHtml(a.path)}${via}${a.pathNote ? ` — ${escapeHtml(a.pathNote)}` : ""}`, a.assignment, escapeHtml(a.scope)]
      .filter(Boolean)
      .join(" · ");
    const through = a.actorThrough ? ` — with the grant to ${escapeHtml(a.actorThrough)}` : "";
    const by = a.actor
      ? `${escapeHtml(a.actor.actor)} on ${escapeHtml(formatWatchTime(a.actor.at))}${through}`
      : missingActorText(audit);
    const older = a.mayBeOlder
      ? "<br><i>This path could not be read at the previous check — the grant may be older.</i>"
      : "";
    return (
      `<p style="margin:10px 0 0 0;padding-top:10px;border-top:1px solid #e5e7eb;">` +
      `<b>Got:</b> ${escapeHtml(a.right)} ${tierBadgeHtml(a.tier)} <span style="color:#6b7280;">${escapeHtml(a.rightType)}</span><br>` +
      // A custom role the T0 Rights Watch judged in the tenant (ADR 0025): the tier data cannot explain it.
      (a.whyT0 ? `<b>Why T0:</b> ${escapeHtml(a.whyT0)}<br>` : "") +
      `<b>How:</b> ${how}<br>` +
      `<b>Granted by:</b> ${by}${older}</p>`
    );
  });
  return (
    `<div style="border:1px solid #d1d5db;border-radius:4px;padding:12px 14px;margin:0 0 12px 0;font-size:13px;">` +
    `<p style="margin:0;"><b>Who:</b> ${who}</p>${grants.join("")}</div>`
  );
}

/**
 * The block below the facts: an alert's holder cards — at most
 * WATCH_MAIL_CARDS, then a line pointing at the run history, which lists
 * every grant — and what could not be read. "" when there is nothing.
 */
function watchDetailsHtml(result, links) {
  const parts = result.cards.slice(0, WATCH_MAIL_CARDS).map((card) => watchCardHtml(card, result.audit));
  const more = result.cards.length - WATCH_MAIL_CARDS;
  if (more > 0) {
    const where = links.history
      ? `<a href="${escapeHtml(links.history)}">Show all in IDemFlow</a>`
      : "see the watch's execution history in IDemFlow";
    parts.push(`<p style="margin:0 0 12px 0;">and ${countOf(more, "more holder")} — ${where}</p>`);
  }
  const gaps = watchGapsHtml(result);
  if (gaps) parts.push(`<p style="margin:0;">${gaps}</p>`);
  return parts.join("\n");
}

/** "3 permissions", "1 role", "4 permissions and roles" — what a watch covers */
function watchedRightsPhrase(count, selection) {
  const roles = selection.some((entry) => entry.category === "entraRoles");
  if (roles && selection.some((entry) => entry.category === "apiPermissions")) return `${count} permissions and roles`;
  return countOf(count, roles ? "role" : "permission");
}

/**
 * The "IDemFlow URL" setting as the mails use it: trimmed, without trailing
 * slashes. "" when empty or not a string, null when it is not an absolute
 * http(s) address — the settings save refuses that, and a mail treats a
 * stored one as unset.
 */
function idemflowBaseUrl(value) {
  const base = typeof value === "string" ? value.trim().replace(/\/+$/, "") : "";
  if (base === "") return "";
  // Paths are appended to it: a query or fragment (even an empty "?" or "#")
  // would swallow them, and credentials do not belong in a mail.
  if (!/^https?:\/\//i.test(base) || /[?#]/.test(base) || !URL.canParse(base)) return null;
  const { username, password } = new URL(base);
  return username || password ? null : base;
}

/**
 * Links back into IDemFlow — all "" without a usable IDemFlow URL, and the
 * mail then leaves them out. The T0 Rights Watch's page and holder buttons
 * both open T0 Protection (`toProtection`).
 */
function watchLinks(context, toProtection) {
  const base = idemflowBaseUrl(context.idemflowUrl);
  if (!base || !context.automationId) return { page: "", holders: "", history: "" };
  const id = encodeURIComponent(context.automationId);
  return {
    page: toProtection ? `${base}/tiering/protection` : `${base}/permission-watch`,
    holders: toProtection ? `${base}/tiering/protection` : `${base}/permission-check?watch=${id}`,
    history: `${base}/automations/${id}?tab=history`,
  };
}

/**
 * The content of one event's mail, laid over the stored template: greeting,
 * category and context line come from the template; badge, title, summary,
 * facts, action and buttons are set here.
 *
 * Only fixed words, counts and {{tokens}} go into it — renderTemplate
 * re-scans content, so tenant-derived text travels in the variables. A
 * button whose URL variable is "" is dropped with its row (dropEmptyLinks).
 */
function watchMailContent(result, frame, hasDetails) {
  const again = result.recovered ? " The watch works again." : "";
  const open = { label: "Open IDemFlow", href: "{{watchPageUrl}}" };
  const content = {
    category: frame.category,
    greeting: frame.greeting,
    facts: [
      { label: "Tenant", value: "{{tenantLabel}}" },
      { label: "Watch", value: "{{watchName}}" },
    ],
    detailsHtml: hasDetails ? "{{watchBlock}}" : null,
    keyMessage: null,
    action: { cta: open },
    context: frame.context,
  };

  if (result.mail === "alert") {
    const n = result.cards.length;
    return {
      ...content,
      badge: { severity: "critical", label: "New permission grant" },
      title: n === 1 ? "New holder of a watched permission" : `${n} new holders of watched permissions`,
      summary:
        "Your watch <b>{{watchName}}</b> found a new holder of a permission it covers in <b>{{tenantLabel}}</b>. " +
        `Check below whether the grant was requested and approved.${again}`,
      facts: result.comparedAt
        ? [...content.facts, { label: "Compared with", value: "{{watchComparedWith}}" }]
        : content.facts,
      action: {
        body:
          "Check each grant: was it requested and approved? If not, remove it in Microsoft Entra — every card links there — and find out who made it in the audit log under Monitoring &amp; health → Audit logs.",
        cta: open,
      },
    };
  }
  if (result.mail === "failing") {
    return {
      ...content,
      badge: { severity: "warning", label: "Watch not working" },
      title: "Your Permission Watch cannot check the tenant",
      summary:
        `Since ${escapeHtml(formatWatchTime(result.failingSince))} the watch cannot read {{tenantLabel}}, so new holders are not reported. ` +
        "It keeps trying and then reports every grant made in the meantime.",
      action: {
        body:
          "The backend identity usually lacks a permission: Settings → Connection → Application API Permissions shows which. The watch mails once when it works again, with every grant made in the meantime.",
        cta: open,
      },
    };
  }
  if (result.mail === "recovered") {
    return {
      ...content,
      badge: { severity: "neutral", label: "Watch working again" },
      title: "Your Permission Watch works again",
      summary: "No permission got a new holder while it was failing.",
    };
  }
  // The inventory: the watch started, or its watched rights or recipients changed.
  const h = result.holderCount;
  return {
    ...content,
    badge: { severity: "info", label: "Watch active" },
    title: "Your Permission Watch is active",
    summary:
      `From now on you get a mail whenever someone new gets one of the <b>${result.rightsPhrase}</b> this watch covers in <b>{{tenantLabel}}</b>. ` +
      `Today <b>${h === 1 ? "1 user, group or app</b> holds" : `${h} users, groups or apps</b> hold`} at least one of them — ` +
      `that is the starting point the watch compares against.${again}`,
    // The holder list itself stays in IDemFlow, one click away.
    action: { cta: { label: `Show the ${countOf(h, "holder")} in IDemFlow`, href: "{{watchHoldersUrl}}" }, ctaSecondary: open },
  };
}

/**
 * Subject and body of a Permission Watch mail. `result` is the bundle's run
 * result plus watchName, tenantLabel, rightsPhrase, comparedAt and, for the
 * T0 Rights Watch, linksToProtection; its subject is the bundle's plain-text one. `tpl` supplies the frame and the
 * FAQ link. Shared by the run and the template sample.
 */
function renderWatchMail(result, context, tpl) {
  const links = watchLinks(context, result.linksToProtection === true);
  const details = watchDetailsHtml(result, links);
  const content = watchMailContent(result, tpl.content || {}, details !== "");
  const vars = {
    // Supplied for stored templates that still name these tokens.
    watchHeadline: content.title,
    watchBlock: details,
    watchName: escapeHtml(result.watchName),
    tenantLabel: escapeHtml(result.tenantLabel),
    watchComparedWith: result.comparedAt ? escapeHtml(`the check on ${formatWatchTime(result.comparedAt)}`) : "",
    watchHoldersUrl: escapeHtml(links.holders),
    watchPageUrl: escapeHtml(links.page),
    teamName: context.teamName || DEFAULT_TEAM_NAME,
    // Unused by the watch's own buttons, but a customized frame may name it.
    documentUrl: tpl.documentUrl || "",
    faqUrl: tpl.faqUrl || "",
    ...commonMailVars(
      context.senderMailbox,
      context.contactBlock,
      context.contacts,
      context.logoBlock,
      context.brandVars,
    ),
  };
  return {
    subject: result.subject,
    body: injectPoweredByFooter(renderNotificationTemplate(renderStandardLayout(content), DEFAULT_ENVELOPE_BODY, vars)),
  };
}

/**
 * The template preview and test send: a one-card New-holder sample over the
 * frame being edited (`content`). `sampleVars` supplies the FAQ link, sender
 * and team name, `mailCtx` the branding and contacts. A sample has no
 * automation id, so it carries no IDemFlow links.
 */
function renderPermissionWatchSample(content, sampleVars, mailCtx) {
  const watchName = "Graph T0 → Security Team";
  const right = "RoleManagement.ReadWrite.Directory";
  return renderWatchMail(
    {
      mail: "alert",
      unreadable: [],
      watchName,
      tenantLabel: "Contoso (contoso.onmicrosoft.com)",
      comparedAt: "2026-09-30T08:00:00Z",
      subject: `[T0] New holder of ${right} – ${watchName}`,
      cards: [
        {
          holder: "Deploy Pipeline",
          holderType: "Application",
          holderDetail: "1a2b3c4d-0000-4000-8000-000000000001",
          // A sample has no real holder page to open.
          entraUrl: "https://entra.microsoft.com",
          grants: [
            {
              right,
              rightType: "Application permission",
              tier: "T0",
              path: "Direct",
              assignment: "Active",
              actor: { actor: "admin@contoso.com", at: "2026-09-30T10:00:00Z" },
            },
          ],
        },
      ],
    },
    { ...mailCtx, senderMailbox: sampleVars.senderMailbox, teamName: sampleVars.teamName },
    { content, documentUrl: sampleVars.documentUrl, faqUrl: sampleVars.faqUrl },
  );
}

/**
 * Run one Permission Watch.
 *
 * Same contract as the drift report: returns the run summary plus
 * `driftState: { mode, state }` — the snapshot the next run compares
 * against, stored in the automation's per-mode state slice — only when
 * somebody was reached or nothing had to be sent, so a mail that reached
 * nobody is tried again next run. Unlike the drift report, a failed read
 * is not a failed start: the bundle returns it as a "failing" result that
 * is mailed once.
 *
 * `loadEngine` is injectable for the same reason as there.
 */
async function runPermissionWatch(args) {
  return runWatchJob(args, false);
}

/**
 * Run the T0 Rights Watch (spec t0-rights-watch): Permission Watch's run and
 * mail over every T0 right of the tier data, which the bundle builds on every
 * run — no rights parameter. On top of Permission Watch's contract it returns
 * `t0WatchResult` and `t0WatchHolders` after every run that read the tenant,
 * whatever its mail and mode (decision 10); a failed tenant read makes the
 * run "failed" and returns neither, so the last record stays (decision 6a).
 * Both mail buttons open T0 Protection (decision 5).
 */
async function runT0RightsWatch(args) {
  return runWatchJob(args, true);
}

/**
 * The run of both watches; `t0` picks the T0 Rights Watch's differences.
 * A custom watch runs exactly as it always did.
 */
async function runWatchJob({ actionStep, parameters, token, mode, context, loadEngine = loadBaselineEngine }, t0) {
  const label = t0 ? "T0 Rights Watch" : "Permission Watch";
  const subject = t0 ? "The T0 Rights Watch" : "Permission Watch";
  if (context.authMode === "delegated") {
    return failedDriftRun(
      "auth",
      "Backend identity check",
      `${subject} runs with the backend's own identity (Managed Identity or App Registration). In delegated mode there is no identity it could be scheduled with.`,
    );
  }
  const tenantId = decodeTenantIdFromToken(token);
  if (!tenantId) {
    return failedDriftRun("tenant", "Tenant lookup", "The backend token names no tenant. Nothing was checked.");
  }
  const tenant = context.readTenantInfo ? context.readTenantInfo(tenantId) : {};
  if (tenant.cloud && tenant.cloud !== "global") {
    return failedDriftRun(
      "cloud",
      "Cloud check",
      `${subject} is available in the global Microsoft cloud only. This tenant is in a national cloud, so nothing was read rather than reading the wrong endpoints.`,
    );
  }
  const recipients = parseRecipientList(parameters.recipients);
  if (recipients.length === 0) {
    return failedDriftRun(
      "recipients",
      "Recipient check",
      t0
        ? "No recipients are configured. Add a team mailbox or the office addresses of the admins to notify — dedicated admin accounts have no mailbox."
        : "No recipients are configured. Add a team mailbox or the office addresses of the people responsible — dedicated admin accounts have no mailbox.",
    );
  }
  const templateKey = actionStep.templateKey || "permission-watch";
  const tpl = getNotificationTemplate(templateKey);
  if (!tpl) {
    return failedDriftRun("template", "Template lookup", `Notification template "${templateKey}" not found`);
  }
  const engine = loadEngine();
  if (!engine) {
    return failedDriftRun(
      "bundle",
      `Load ${label} engine`,
      "The backend bundle dist-server/baselines.cjs is missing. Run `npm run build` (or `npm run build:server`) and restart the backend.",
    );
  }
  // The T0 Rights Watch's rights come from the tier data inside the bundle.
  const custom = t0 ? null : engine.parseWatchSelection(parameters.rights);
  if (custom && custom.length === 0) {
    return failedDriftRun("rights", "Watched rights", "No rights are selected. Pick the API permissions or Entra roles to watch.");
  }

  // Part of the snapshot: a new audience gets the inventory.
  const audience = reportAudience(mode, recipients, context);
  const previous = context.driftState?.[mode] ?? null;
  const watchName = context.automationName || label;
  const result = t0
    ? await engine.runHeadlessT0RightsWatch({
        token,
        audience,
        previousState: previous,
        previousHolders: context.t0WatchHolders ?? null,
        previousResult: context.t0WatchResult ?? null,
        watchName,
      })
    : await engine.runHeadlessPermissionWatch({
        token,
        rights: parameters.rights,
        audience,
        previousState: previous,
        watchName,
      });
  const selection = custom || result.selection;

  // Run history: one row per new grant, so the detail page shows who got
  // what. Labels avoid "disable" and a leading "Protected" (icon keywords).
  const rows = [];
  if (result.error) {
    rows.push({
      resourceName: label,
      resourceIdentifier: "read",
      action: "Read the watched rights",
      result: "failed",
      error: result.error,
    });
  } else {
    for (const a of result.alerts) {
      rows.push({
        resourceName: a.holder,
        resourceIdentifier: a.right,
        action: `New grant — ${a.path}`,
        result: "success",
      });
    }
    if (result.unreadable.length > 0 || result.pimStatus === "unreadable") {
      rows.push({
        resourceName: label,
        resourceIdentifier: "gaps",
        action: "Read every path",
        result: "failed",
        error: [
          result.unreadable.length > 0 ? `Could not read: ${result.unreadable.join(", ")}` : "",
          result.pimStatus === "unreadable" ? "PIM could not be read" : "",
        ]
          .filter(Boolean)
          .join("; "),
      });
    }
    if (result.mail === "inventory") {
      rows.push({
        resourceName: label,
        resourceIdentifier: countOf(result.watchedRights, "watched right"),
        action: `Holder count mailed — ${countOf(result.holderCount, "holder")}`,
        result: "success",
      });
    }
  }

  let anyoneReached = result.mail === null;
  if (result.mail === null) {
    rows.push({
      resourceName: "Notification",
      resourceIdentifier: recipients.join(", "),
      action: result.error ? "Still failing — already reported, no mail sent" : "No new grants since the last check — no mail sent",
      result: "success",
    });
  } else {
    const { subject, body } = renderWatchMail(
      {
        ...result,
        watchName,
        // The tenant as Entra names it; IDemFlow's own label when that read failed.
        tenantLabel: result.tenantName || tenant.label || `Tenant ${tenantId}`,
        rightsPhrase: watchedRightsPhrase(result.watchedRights, selection),
        // The snapshot this run compared with — an alert always has one.
        comparedAt: previous && previous.takenAt,
        // The Permission Watch page and Permission Check's watch view do not know this job.
        linksToProtection: t0,
      },
      context,
      tpl,
    );
    const sent = await mailReportToRecipients({ ownerLabel: "Permission Watch", recipients, subject, body, mode, context });
    rows.push(...sent.rows);
    anyoneReached = sent.anyoneReached;
  }

  const redirected = mode === "live" && !!context.testRecipient;
  return {
    ...summarizeRun(rows),
    // A T0 Rights Watch that could not read the tenant failed, even when its "failing" mail went out (decision 6a).
    ...(t0 && result.error ? { status: "failed" } : {}),
    processedCount: result.holderCount,
    ...(anyoneReached && !redirected ? { driftState: { mode, state: result.nextState } } : {}),
    // Its record, independent of the mail and the mode; absent after a failed read.
    ...(result.t0WatchResult ? { t0WatchResult: result.t0WatchResult, t0WatchHolders: result.t0WatchHolders } : {}),
  };
}

// ── Tenant Documentation ────────────────────────────────────
// Renders the home tenant's baseline snapshot as wiki pages and commits them
// to the customer's Azure DevOps or GitHub repository (spec
// .scratch/tenant-documentation and .scratch/tenant-documentation-github,
// ADRs 0015, 0016). The tenant is only read; Live means "push the commit".

/** Token resources of the backend identity: Azure DevOps and Microsoft Foundry */
const AZURE_DEVOPS_RESOURCE = "499b84ac-1321-427f-aa17-267ca6975798";
const FOUNDRY_RESOURCE = "https://ai.azure.com";

/** Name of the PDF inside the job's folder (spec 16b) */
const TENANT_DOCS_PDF = "tenant-documentation.pdf";

/** The two mails of the job (spec 37): fixed words only, they also form the subject */
const TENANT_DOCS_MAIL = {
  failed: {
    title: "The tenant documentation could not be updated",
    summary:
      "The last run of the Tenant Documentation job failed, so the repository still holds the documentation of the last successful run. You get one more mail when a run succeeds again.",
  },
  recovered: {
    title: "The tenant documentation is up to date again",
    summary: "A run of the Tenant Documentation job succeeded after failing, and the repository holds the current documentation again.",
  },
};

/**
 * A file of the clone as a Buffer, or null when it is missing. Only a regular
 * file inside the clone is read: a symlink planted in the repository must not
 * make the backend commit a file of the server.
 */
function readCloneFile(dir, rel) {
  const target = path.join(dir, rel);
  try {
    const real = fs.realpathSync(target);
    if (!real.startsWith(fs.realpathSync(dir) + path.sep) || !fs.lstatSync(real).isFile()) return null;
    return fs.readFileSync(real);
  } catch {
    return null;
  }
}

/** One failed run-history row of the documentation job */
function docsFailedRow(resourceName, resourceIdentifier, action, error) {
  return { resourceName, resourceIdentifier, action, result: "failed", error };
}

/** The first eight bytes of every PNG file */
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/**
 * Pictures of every page (spec 19–28). Keeps a picture whose input hash is in
 * the manifest and that still is a PNG (a Git LFS pointer or a hand-replaced
 * file would break the PDF on every run, so it is redrawn); draws the others one after another in Live; in Dry Run keeps
 * what exists and only counts what Live would draw. A failed drawing leaves
 * the placeholder and no hash, so the next run tries again.
 * Returns { states, files, hashes, pngs, rows, failed, toDraw, via }; `via`
 * names the provider and its deployment or model for the Dry Run row.
 */
async function documentPictures({ model, folder, dir, manifest, parameters, mode, context, pictures, publisher }) {
  const result = { states: {}, files: {}, hashes: {}, pngs: {}, rows: [], failed: false, toDraw: [], via: "" };
  const provider = publisher.illustrationProvider(parameters);
  // LLM off: no picture, and the old ones go with the folder rewrite.
  if (provider !== "foundry" && provider !== "anthropic") return result;
  const anthropic = provider === "anthropic";
  // Anthropic always takes its key; Foundry its key or the backend identity's token, as the job says (Foundry key spec 6).
  const apiKey = anthropic || publisher.foundryAuth(parameters) === "apiKey";
  const storedKey = anthropic ? context.anthropicApiKey : context.foundryApiKey;
  const endpoint = String(parameters.foundryEndpoint || "").trim();
  const llmModel = String((anthropic ? parameters.anthropicModel : parameters.foundryDeployment) || "").trim();
  result.via = `${publisher.ILLUSTRATION_LABELS[provider]} (${llmModel})`;
  // Loaded only now: its native renderer must not fail a run that draws nothing.
  pictures = pictures ?? require("./tenant-docs-pictures.cjs");

  let foundryToken; // acquired once, on the first drawing
  // How many pictures Live draws, so each drawing can say "i of n" on the jobs pages (run progress spec 3).
  const isDue = ({ pageId, input }) =>
    !(readCloneFile(dir, `${folder}/.attachments/${pageId}.png`)?.subarray(0, 8).equals(PNG_SIGNATURE) &&
      manifest?.pictures?.[pageId] === pictures.pictureHash(input));
  const due = mode === "live" ? model.pictureInputs.filter(isDue).length : 0;
  let drawing = 0;
  for (const { pageId, title, input } of model.pictureInputs) {
    const pngPath = `${folder}/.attachments/${pageId}.png`;
    const svgPath = `${folder}/.attachments/${pageId}.svg`;
    const stored = readCloneFile(dir, pngPath);
    const oldPng = stored?.subarray(0, 8).equals(PNG_SIGNATURE) ? stored : null;
    const oldSvg = readCloneFile(dir, svgPath);
    const oldHash = manifest?.pictures?.[pageId];
    const hash = pictures.pictureHash(input);
    const keep = () => {
      result.states[pageId] = "image";
      result.files[pngPath] = oldPng;
      if (oldSvg) result.files[svgPath] = oldSvg;
      if (oldHash) result.hashes[pageId] = oldHash;
      result.pngs[pageId] = oldPng;
    };
    if (oldPng && oldHash === hash) {
      keep();
      continue;
    }
    if (mode !== "live") {
      // Dry Run calls no LLM (spec 33): what exists stays, what is due is listed.
      result.toDraw.push(title);
      if (oldPng) keep();
      continue;
    }
    context.reportStep?.(`Drawing illustration ${++drawing} of ${due}: ${title}`);
    try {
      // A failed token is kept as the error with its cause, so every picture names it and none asks again.
      if (!apiKey && foundryToken === undefined) {
        foundryToken = await context
          .acquireToken(FOUNDRY_RESOURCE)
          .catch((err) => new pictures.PictureError(`No token for Foundry: the backend identity could not get one (${err.message}); see the setup page, section Tenant documentation.`));
      }
      if (foundryToken instanceof Error) throw foundryToken;
      // A missing API key fails each drawing with its sentence (Anthropic key spec 7, Foundry key spec 9).
      const credential = apiKey ? storedKey : foundryToken;
      const svg = await pictures.drawPicture({ provider, apiKey, endpoint, model: llmModel, credential, title, input });
      const png = pictures.svgToPng(svg);
      result.states[pageId] = "image";
      result.files[pngPath] = png;
      result.files[svgPath] = svg;
      result.hashes[pageId] = hash;
      result.pngs[pageId] = png;
      result.rows.push({ resourceName: title, resourceIdentifier: "illustration", action: "Illustration drawn", result: "success" });
    } catch (err) {
      // Spec 28: the old picture goes, the placeholder says so, the run is partial.
      result.states[pageId] = "placeholder";
      result.failed = true;
      const message = err instanceof pictures.PictureError ? err.message : `The illustration could not be converted: ${err.message}`;
      result.rows.push(docsFailedRow(title, "illustration", "Draw the illustration", message));
    }
  }
  // Dry Run shows what Live would do without a stored key: fail every picture due (Anthropic key spec 7, 23; Foundry key spec 9).
  if (mode !== "live" && apiKey && !storedKey && result.toDraw.length > 0) {
    result.rows.push(docsFailedRow("Illustrations", publisher.ILLUSTRATION_LABELS[provider], `Draw ${countOf(result.toDraw.length, "illustration")}`, anthropic ? publisher.NO_ANTHROPIC_KEY : publisher.NO_FOUNDRY_KEY));
    result.failed = true;
    result.toDraw = [];
  }
  return result;
}

/**
 * The job's work from reading the tenant to the push (spec 6a, 33–36),
 * with the start page's logo, badges, root README.md and version stamp
 * (.scratch/tenant-documentation-start-page).
 * Returns { status, processedCount, rows }; a TargetError or any other
 * exception is the caller's to turn into a failed run.
 */
async function documentTenant({ parameters, token, mode, context, tenantId, tenantLabel, baselineInputs, engine, publisher, pictures, pdf, now }) {
  const invalid = publisher.validateTenantDocParameters(parameters);
  if (invalid) return { status: "failed", processedCount: 0, rows: [docsFailedRow("System", "settings", "Job settings", invalid)] };

  // Each phase names itself on the jobs pages while the run goes (run progress spec 3).
  const step = (text) => context.reportStep?.(text);
  // Read and render everything first: a failed read fails the run before
  // the repository is contacted (spec 6a, 34).
  step("Reading the tenant");
  const model = await engine.readTenantDocumentation({
    token,
    tenantId,
    tenantLabel,
    version: context.appVersion || "unknown",
    ...baselineInputs,
  });
  const processedCount = model.pages.length + 1;
  if (model.readErrors.length > 0) {
    return {
      status: "failed",
      processedCount,
      rows: model.readErrors.map((e) => docsFailedRow(e.category, e.resource, "Read the tenant configuration", e.message)),
    };
  }

  const { repositoryUrl, folder } = parameters;
  // The URL's host decides the platform and so which token is asked for (GitHub spec 3, 5).
  const remote = publisher.repositoryTarget(repositoryUrl);
  const { platform } = remote;
  // Asked twice, for the clone and right before the push (GitHub spec 10). A
  // GitHub TargetError carries its own hint (GitHub spec 17–19); any other
  // failure is named as the App's.
  const repoToken =
    platform === "github"
      ? () =>
          context.acquireGithubToken({ owner: remote.owner, repo: remote.repo }).catch((err) => {
            throw err instanceof publisher.TargetError ? err : new publisher.TargetError(`The GitHub App could not get a token: ${err.message}`);
          })
      : () => context.acquireToken(AZURE_DEVOPS_RESOURCE);
  let cloneToken;
  try {
    cloneToken = await repoToken();
  } catch (err) {
    const row =
      platform === "github"
        ? docsFailedRow("Repository", repositoryUrl, "GitHub token", err.message)
        : docsFailedRow("Repository", repositoryUrl, "Azure DevOps token", `The backend identity could not get a token for Azure DevOps: ${err.message}`);
    return { status: "failed", processedCount, rows: [row] };
  }
  // The 401 hint names the tenant as the home page does (visuals spec 24).
  step("Cloning the repository");
  const target = await publisher.openTarget({ repoUrl: repositoryUrl, branch: parameters.branch, token: cloneToken, tenantLabel: model.tenantName, platform });
  try {
    // `branch` is the one cloned: the default branch when the job names none (GitHub spec 7).
    const { dir, branch } = target;
    const manifest = publisher.readManifest(dir, folder, platform);
    const pics = await documentPictures({ model, folder, dir, manifest, parameters, mode, context, pictures, publisher });
    // Drawn from code in Live and Dry Run alike (visuals spec 36); same tenant, same bytes.
    step("Drawing diagrams");
    const diags = await require("./tenant-docs-diagrams.cjs").drawDiagrams({ model, engine, folder, pictures });

    // The uploaded customer logo, read in every run: absent means none, an unreadable
    // file keeps the one the folder holds and warns (customer logo spec 17, 26).
    const storedLogo = context.customerLogo?.read?.() ?? { status: "absent" };
    const logo = { file: null, warning: null };
    if (storedLogo.status === "ok") logo.file = { name: `logo.${storedLogo.kind}`, bytes: storedLogo.bytes };
    else if (storedLogo.status === "unreadable") {
      const logoFile = ["logo.png", "logo.jpg"].map((name) => ({ name, bytes: readCloneFile(dir, `${folder}/.attachments/${name}`) })).find((f) => f.bytes);
      logo.file = logoFile ?? null;
      const kept = logoFile ? "the logo committed earlier stays" : "the pages show no logo";
      logo.warning = `The customer logo could not be read: ${storedLogo.reason}; ${kept}.`;
    }
    // One badge per distinct status of the start page; one that cannot be drawn shows its emoji and word (spec 21–23).
    const badges = await require("./tenant-docs-diagrams.cjs").drawBadges({
      engine,
      statusTexts: [model.home, ...model.pages].map((p) => p.status).filter(Boolean),
    });
    // Files named within the folder's attachments directory, keyed by their repository path.
    const attachments = (named) => Object.fromEntries(Object.entries(named).map(([name, bytes]) => [`${folder}/.attachments/${name}`, bytes]));
    // The root README.md: only when switched on, never for an Azure DevOps project wiki (spec 2–4).
    const startPage = parameters.startPage === true && !(platform === "azure-devops" && publisher.isProjectWiki(repositoryUrl));

    const pdfPath = `${folder}/${TENANT_DOCS_PDF}`;
    const oldPdf = parameters.generatePdf === true ? readCloneFile(dir, pdfPath) : null;
    /** Every file of the run stamped with `stamp` ({ version, changedOn }): the folder's files and the root README.md, if any. */
    const render = (stamp) => {
      const { [publisher.ROOT_README]: readme, ...pages } = engine.renderTenantDocumentation(model, {
        folder,
        pictures: pics.states,
        diagrams: diags.states,
        platform,
        idemflowUrl: idemflowBaseUrl(context.idemflowUrl) || undefined,
        ...stamp,
        logo: logo.file ? { fileName: logo.file.name, alt: context.customerLogo?.altText || undefined } : undefined,
        badges: badges.names,
        pdf: parameters.generatePdf === true,
        contacts: context.contacts,
        startPage,
      });
      const manifestFile = { generator: "IDemFlow", layoutVersion: engine.TENANT_DOC_LAYOUT_VERSION, version: stamp.version, changedOn: stamp.changedOn, pictures: pics.hashes };
      const folderFiles = {
        ...pages,
        ...pics.files,
        ...diags.files,
        ...attachments(badges.files),
        ...(logo.file ? attachments({ [logo.file.name]: logo.file.bytes }) : {}),
        [`${folder}/${publisher.MANIFEST_FILE}`]: `${JSON.stringify(manifestFile, null, 2)}\n`,
        // The PDF stays as it is unless something else changed (spec 30); switched off, it goes.
        ...(oldPdf ? { [pdfPath]: oldPdf } : {}),
      };
      return { folderFiles, readme };
    };
    /** Writes a render into the clone and returns the repository's changed paths. */
    const write = async ({ folderFiles, readme }) => {
      publisher.writeFolder(dir, folder, folderFiles, platform);
      if (readme !== undefined) publisher.writeRootReadme(dir, readme);
      return publisher.changedFiles(dir);
    };

    // Rendered with the committed version first: only when that changes the repository, or a PDF
    // is due, is the next version stamped with the run's date (start page spec 24–26).
    step("Writing pages");
    const runDate = now.toISOString().slice(0, 10);
    const committed = manifest?.version ? { version: manifest.version, changedOn: manifest.changedOn } : null;
    const contentChanged = await write(render(committed ?? { version: 1, changedOn: runDate }));
    const pdfDue = parameters.generatePdf === true && (contentChanged.length > 0 || !oldPdf);
    const bump = contentChanged.length > 0 || pdfDue;
    const stamp = bump ? { version: committed ? committed.version + 1 : 1, changedOn: runDate } : committed;
    let files = bump ? render(stamp) : null;
    let changed = bump ? await write(files) : contentChanged;

    const rows = [...pics.rows, ...diags.rows];
    if (logo.warning) rows.push(docsFailedRow("Customer logo", "Settings → Notifications & Communication → Appearance", "Read the customer logo", logo.warning));
    if (pdfDue && mode === "live") {
      // Loaded only when a PDF is due, inside the run's error handling.
      step("Building the PDF");
      const pdfBuilder = pdf ?? require("./tenant-docs-pdf.cjs");
      const pdfFile = await pdfBuilder.buildTenantDocPdf(model, {
        ...stamp,
        customerName: engine.customerNameOf(model),
        facts: engine.startPageFacts(model, stamp),
        statusBadge: badges.files[badges.names[model.home.status]] ?? null,
        logo: logo.file?.bytes ?? null,
        pictures: pics.pngs,
        diagrams: diags.pngs,
      });
      files = { ...files, folderFiles: { ...files.folderFiles, [pdfPath]: pdfFile } };
      changed = await write(files);
    }

    // Changed pages in catalog order, each subpage after its page: a page
    // counts when its text, its picture or one of its diagrams changed.
    const pagePaths = engine.tenantDocPagePaths(model, { folder, platform });
    // Whether repository file `f` is a part of diagram `id`: `<id>.png`, `<id>-2.png`, …
    const diagramFile = (id, f) => {
      const base = `${folder}/.attachments/${id}`;
      return f === `${base}.png` || (f.startsWith(`${base}-`) && /^\d+\.png$/.test(f.slice(base.length + 1)));
    };
    // Whether `f` belongs to the start page only: the root README.md (start page spec 31), the logo and the badges.
    const startPageFile = (f) =>
      f === publisher.ROOT_README ||
      (f.startsWith(`${folder}/.attachments/`) && /^(logo\.(png|jpg)|status-[a-z0-9-]+\.png)$/.test(f.slice(`${folder}/.attachments/`.length)));
    // Judged on the render with the committed version, so a new version number alone names no page.
    const titles = [model.home, ...model.pages]
      .flatMap((p) => [p, ...(p.subpages ?? [])])
      .filter((p) =>
        contentChanged.some(
          (f) =>
            f === pagePaths[p.id] ||
            f.startsWith(`${folder}/.attachments/${p.id}.`) ||
            (p === model.home && startPageFile(f)) ||
            model.diagrams.some((d) => d.pageId === p.id && diagramFile(d.id, f)),
        ),
      )
      .map((p) => p.title);
    // At most 10 titles, then how many more, so a large tenant's first run keeps a short message (visuals spec 57).
    const titleList = titles.length > 10 ? `${titles.slice(0, 10).join(", ")}, +${titles.length - 10} more` : titles.join(", ");
    const pagesPhrase = titles.length > 0 ? `${countOf(titles.length, "page")}: ${titleList}` : "only the PDF or the folder's bookkeeping files";

    if (mode !== "live") {
      rows.push({
        resourceName: "Repository",
        resourceIdentifier: branch,
        // Spec 32: which version a Live run would commit.
        action: changed.length === 0 ? "No change since the last run" : `Would commit version ${stamp.version}, changing ${pagesPhrase}`,
        result: "success",
      });
      if (pics.toDraw.length > 0) {
        rows.push({
          resourceName: "Illustrations",
          resourceIdentifier: publisher.ILLUSTRATION_LABELS[publisher.illustrationProvider(parameters)],
          action: `Would draw ${countOf(pics.toDraw.length, "illustration")} with ${pics.via}: ${pics.toDraw.join(", ")}`,
          result: "success",
        });
      }
      if (pdfDue) rows.push({ resourceName: "PDF", resourceIdentifier: pdfPath, action: "Would build the PDF", result: "success" });
    } else if (changed.length === 0) {
      rows.push({ resourceName: "Repository", resourceIdentifier: branch, action: "No change since the last run", result: "success" });
    } else {
      // A new page layout rewrites every page, so the message says that instead of
      // listing them (visuals spec 23, 35); a first run keeps the usual message.
      // A commit that changes no page touched only the PDF or the bookkeeping files (spec 42).
      const message =
        manifest && manifest.layoutVersion !== engine.TENANT_DOC_LAYOUT_VERSION
          ? `Tenant documentation: new page layout (IDemFlow ${model.version})`
          : titles.length > 0
            ? `Tenant documentation: ${countOf(titles.length, "page")} changed (${titleList})`
            : "Tenant documentation: updated";
      // A fresh token: drawing can outlast a cached one (up to 300 s per picture).
      step("Pushing the commit");
      await publisher.commitAndPush({ dir, branch, message, token: await repoToken(), tenantLabel: model.tenantName, platform });
      rows.push({ resourceName: "Repository", resourceIdentifier: branch, action: `Committed — ${message}`, result: "success" });
    }
    // A failed picture or diagram leaves its placeholder and ends the run partial (spec 28, visuals spec 26).
    return { status: pics.failed || diags.failed ? "partial" : "success", processedCount, rows };
  } finally {
    target.cleanup();
  }
}

/**
 * Run the Tenant Documentation job.
 *
 * Status comes from the job (spec 35a): any failed read or target error →
 * failed, a failed picture → partial, otherwise success. Mail (spec 37):
 * once when the job starts failing and once when a run (partial included)
 * succeeds again; the failing state is `driftState[mode].failingSince`,
 * moved on only when a mail could go out (Live, or Dry Run with previews on,
 * spec 48), reached someone and was not redirected. The publisher, picture and PDF modules and the
 * bundle loader are injectable for tests; the picture and PDF modules load
 * only when a run needs them.
 */
async function runTenantDocumentation({
  actionStep,
  parameters,
  token,
  mode,
  context,
  loadEngine = loadBaselineEngine,
  publisher = require("./tenant-docs-publisher.cjs"),
  pictures, // default: required where a picture is drawn
  pdf, // default: required where a PDF is built
  now = new Date(),
}) {
  if (context.authMode === "delegated") {
    return failedDriftRun(
      "auth",
      "Backend identity check",
      "The tenant documentation runs with the backend's own identity (Managed Identity or App Registration): the Azure DevOps and Foundry tokens are that identity's. In delegated mode there is no identity it could run with.",
    );
  }
  const tenantId = decodeTenantIdFromToken(token);
  if (!tenantId) {
    return failedDriftRun("tenant", "Tenant lookup", "The backend token names no tenant. Nothing was documented.");
  }
  const recipients = parseRecipientList(parameters.recipients);
  if (recipients.length === 0) {
    return failedDriftRun(
      "recipients",
      "Recipient check",
      "No recipients are configured. Add a team mailbox or the office addresses of the admins to tell when a run fails — dedicated admin accounts have no mailbox.",
    );
  }
  const templateKey = actionStep.templateKey || "tenant-documentation-status";
  const tpl = getNotificationTemplate(templateKey);
  if (!tpl) {
    return failedDriftRun("template", "Template lookup", `Notification template "${templateKey}" not found`);
  }

  const { tenantLabel, ...baselineInputs } = context.readBaselineInputs(tenantId);
  let job;
  const engine = loadEngine();
  if (!engine) {
    job = {
      status: "failed",
      processedCount: 0,
      rows: [docsFailedRow("System", "bundle", "Load baselines engine", "The backend bundle dist-server/baselines.cjs is missing. Run `npm run build` (or `npm run build:server`) and restart the backend.")],
    };
  } else {
    try {
      job = await documentTenant({ parameters, token, mode, context, tenantId, tenantLabel, baselineInputs, engine, publisher, pictures, pdf, now });
    } catch (err) {
      const isTarget = err instanceof publisher.TargetError;
      job = {
        status: "failed",
        processedCount: 0,
        rows: [docsFailedRow(isTarget ? "Repository" : "System", isTarget ? parameters.repositoryUrl : "run", isTarget ? "Publish the documentation" : "Document the tenant", err.message)],
      };
    }
  }

  // Spec 37: one mail when the job starts failing, one when it works again.
  const previous = context.driftState?.[mode] ?? null;
  const failing = job.status === "failed";
  const event = failing && !previous?.failingSince ? "failed" : !failing && previous?.failingSince ? "recovered" : null;
  const rows = [...job.rows];
  let nextState = null;
  if (event) {
    const vars = {
      docsStatusTitle: TENANT_DOCS_MAIL[event].title,
      docsStatusSummary: TENANT_DOCS_MAIL[event].summary,
      tenantLabel: escapeHtml(tenantLabel || tenantId),
      teamName: context.teamName || DEFAULT_TEAM_NAME,
      documentUrl: tpl.documentUrl || "",
      faqUrl: tpl.faqUrl || "",
      ...commonMailVars(context.senderMailbox, context.contactBlock, context.contacts, context.logoBlock, context.brandVars),
    };
    const subject = renderTemplate(tpl.subject, vars);
    const body = injectPoweredByFooter(renderNotificationTemplate(tpl.body, DEFAULT_ENVELOPE_BODY, vars));
    const sent = await mailReportToRecipients({ ownerLabel: "Tenant documentation", recipients, subject, body, mode, context });
    rows.push(...sent.rows);
    // A test redirect reached nobody real; reached nobody → the next run mails again.
    // A Dry Run without previews only logs "not sent", so it keeps no state (spec 48).
    const redirected = mode === "live" && !!context.testRecipient;
    if (sent.anyoneReached && !redirected && (mode === "live" || context.sendDryRunPreview)) nextState = { failingSince: failing ? now.toISOString() : null };
  }

  return {
    status: job.status,
    processedCount: job.processedCount,
    actions: rows,
    ...(nextState ? { driftState: { mode, state: nextState } } : {}),
  };
}

// ── Hard Deletion Protection ────────────────────────────────

/** Graph collection and words per object type of the job (spec hard-deletion-protection-job, decision 4) */
const HDP_KINDS = {
  user: { path: "users", one: "user", many: "users" },
  group: { path: "groups", one: "group", many: "groups" },
  application: { path: "applications", one: "app registration", many: "app registrations" },
  servicePrincipal: { path: "servicePrincipals", one: "service principal", many: "service principals" },
};

/** Run-history text of a skipped object; never starts with "Protected" (decision 30) */
const HDP_SKIP_TEXT = {
  synced: "Skipped — synced from on-premises, so Hard Deletion Protection does not apply",
  microsoft: "Skipped — Microsoft's own app",
  roleAssignable:
    "Skipped — role-assignable: needs Privileged Role Administrator, which the backend identity does not get. Protect it in the Microsoft Entra admin center",
  unreadable: "Skipped — source not readable",
};

/** "3 users, 1 app registration" — the non-zero counts per object type; "" when all are zero */
function hdpCountsText(counts) {
  return Object.entries(HDP_KINDS)
    .filter(([kind]) => counts[kind] > 0)
    .map(([kind, words]) => `${counts[kind]} ${counts[kind] === 1 ? words.one : words.many}`)
    .join(", ");
}

/** Why a run wrote nothing at all (decision 40): the mail headline and the line below the counts */
const HDP_STOP = {
  read: {
    headline: "Run failed before any write: the objects could not be read",
    text: "The objects T0 Protection lists could not be read, so nothing was protected. The run history names the error.",
  },
  permission: {
    headline: "Run stopped before any write: HardDeletionSetting.ReadWrite.Enable is missing",
    text: "The backend identity lacks the application permission HardDeletionSetting.ReadWrite.Enable, so nothing was protected. Grant it with admin consent.",
  },
};

/**
 * The job's mail variables (decision 19): counts per object type only, never
 * a name — the names stay in the run history. The headline is built from
 * counts and fixed words, because the subject is plain text. `stop` names
 * why a run wrote nothing (a key of HDP_STOP), null otherwise.
 */
function buildHdpVariables({ protectedCounts, failedCounts, stop, mode, tenantLabel, context, tpl }) {
  const done = Object.values(protectedCounts).reduce((a, b) => a + b, 0);
  const failed = Object.values(failedCounts).reduce((a, b) => a + b, 0);
  const verb = mode === "live" ? "protected" : "would be protected";
  const parts = [stop ? HDP_STOP[stop].headline : `${countOf(done, "object")} ${verb}`];
  if (failed > 0) parts.push(`${countOf(failed, "failure")}`);
  const cell = "padding:4px 12px 4px 0;border-bottom:1px solid #e5e7eb;";
  const rows = Object.entries(HDP_KINDS)
    .filter(([kind]) => protectedCounts[kind] > 0 || failedCounts[kind] > 0)
    .map(
      ([kind, words]) =>
        `<tr><td style="${cell}">${words.many[0].toUpperCase()}${words.many.slice(1)}</td>` +
        `<td style="${cell}text-align:right;">${protectedCounts[kind]}</td><td style="${cell}text-align:right;">${failedCounts[kind]}</td></tr>`,
    );
  const table = rows.length
    ? `<table style="border-collapse:collapse;font-size:13px;margin:0 0 12px 0;"><tr><th style="${cell}text-align:left;">Object type</th>` +
      `<th style="${cell}text-align:right;">${mode === "live" ? "Protected" : "Would protect"}</th><th style="${cell}text-align:right;">Failed</th></tr>${rows.join("")}</table>`
    : "";
  const stopped = stop ? `<p style="margin:0;">${HDP_STOP[stop].text}</p>` : "";
  return {
    hdpHeadline: parts.join(" · "),
    hdpCountsBlock: table + stopped,
    tenantLabel: escapeHtml(tenantLabel),
    jobHistoryUrl: escapeHtml(watchLinks(context, false).history),
    teamName: context.teamName || DEFAULT_TEAM_NAME,
    faqUrl: tpl.faqUrl || "",
    ...commonMailVars(context.senderMailbox, context.contactBlock, context.contacts, context.logoBlock, context.brandVars),
  };
}

/**
 * Run the Hard Deletion Protection job (spec hard-deletion-protection-job, ADR 0031).
 *
 * The bundle reads the objects T0 Protection lists and selects, read only,
 * which of them to protect; this function writes. In Live it PATCHes
 * `isHardDeleteProtectionEnabled: true` on each selected object, one after
 * another; Dry Run writes nothing and lists "would set". Before the first
 * write it checks the token's `roles` claim and stops without writing when
 * HardDeletionSetting.ReadWrite.Enable is missing; a failed write, a 403
 * included, is named and the run goes on (decision 17). Skipped objects, the
 * already-protected count and the gaps are note rows (decisions 28, 30).
 * The mail counts per object type, only when something was protected or
 * failed (decision 19).
 *
 * `loadEngine` and `mutate` are injectable because a require() inside
 * CommonJS cannot be intercepted by the test runner.
 */
async function runHardDeletionProtection(parameters, token, mode, context, { loadEngine = loadBaselineEngine, mutate = graphMutate } = {}) {
  if (context.authMode === "delegated") {
    return failedDriftRun(
      "auth",
      "Backend identity check",
      "The Hard Deletion Protection job runs with the backend's own identity (Managed Identity or App Registration). In delegated mode there is no identity it could be scheduled with.",
    );
  }
  const tenantId = decodeTenantIdFromToken(token);
  if (!tenantId) {
    return failedDriftRun("tenant", "Tenant lookup", "The backend token names no tenant. Nothing was read or protected.");
  }
  const tenant = context.readTenantInfo ? context.readTenantInfo(tenantId) : {};
  if (tenant.cloud && tenant.cloud !== "global") {
    return failedDriftRun(
      "cloud",
      "Cloud check",
      "The Hard Deletion Protection job is available in the global Microsoft cloud only. This tenant is in a national cloud, so nothing was read rather than reading the wrong endpoints.",
    );
  }
  const options = {
    tiers: { t0: parameters.includeT0 === true, t1: parameters.includeT1 === true },
    kinds: {
      user: parameters.users === true,
      group: parameters.groups === true,
      application: parameters.applications === true,
      servicePrincipal: parameters.servicePrincipals === true,
    },
  };
  if (!options.tiers.t0 && !options.tiers.t1) {
    return failedDriftRun("tiers", "Tier check", "No tier is selected. Check T0, T1 or both.");
  }
  const tpl = getNotificationTemplate("hard-deletion-protection");
  if (!tpl) {
    return failedDriftRun("template", "Template lookup", 'Notification template "hard-deletion-protection" not found');
  }
  const engine = loadEngine();
  if (!engine) {
    return failedDriftRun(
      "bundle",
      "Load T0 Protection engine",
      "The backend bundle dist-server/baselines.cjs is missing. Run `npm run build` (or `npm run build:server`) and restart the backend.",
    );
  }

  const rows = [];
  const protectedCounts = { user: 0, group: 0, application: 0, servicePrincipal: 0 };
  const failedCounts = { user: 0, group: 0, application: 0, servicePrincipal: 0 };
  let stop = null;
  let selection = null;
  try {
    selection = await engine.runHeadlessHdpSelection({
      token,
      tenantId,
      armToken: context.acquireToken ? () => context.acquireToken("https://management.azure.com") : null,
      namingConvention: context.namingConventions?.securityGroup ?? null,
      options,
    });
  } catch (err) {
    rows.push({ resourceName: "System", resourceIdentifier: "read", action: "Read the objects T0 Protection lists", result: "failed", error: err.message });
    stop = "read";
  }

  if (selection) {
    // Decision 28: one row per source the run could not read — the objects it would list are unknown, so not protected.
    for (const gap of selection.gaps) {
      rows.push({ resourceName: gap.label, resourceIdentifier: "not read", action: "Not read — the objects this source lists were left out", result: "failed", error: gap.reason, note: true });
    }
    if (selection.activeOnly) {
      rows.push({
        resourceName: "Admin accounts",
        resourceIdentifier: "active only",
        action: "Read from active role assignments only — without Microsoft Entra ID P2, eligible roles cannot be read",
        result: "success",
        note: true,
      });
    }
    for (const s of selection.skipped) {
      rows.push({
        resourceName: s.displayName,
        resourceIdentifier: s.id,
        action: `${HDP_SKIP_TEXT[s.reason]}${s.detail ? `: ${s.detail}` : ""} (${s.tier.toUpperCase()} ${HDP_KINDS[s.kind].one})`,
        result: "success",
        note: true,
      });
    }
    const already = hdpCountsText(selection.alreadyProtected);
    if (already) {
      rows.push({ resourceName: "Already protected", resourceIdentifier: "summary", action: `Already had Hard Deletion Protection: ${already}`, result: "success", note: true });
    }

    // Decision 17: without the permission every write would be refused, so check the token before the first one.
    // Dry Run writes nothing and stays the preview of what would be protected.
    const roles = decodeTokenClaims(token)?.roles;
    if (mode === "live" && selection.toProtect.length > 0 && !(Array.isArray(roles) && roles.includes("HardDeletionSetting.ReadWrite.Enable"))) {
      stop = "permission";
      rows.push({
        resourceName: "Backend identity",
        resourceIdentifier: "roles",
        action: "Check the permission to set Hard Deletion Protection",
        result: "failed",
        error: `The backend identity's token lacks the application permission HardDeletionSetting.ReadWrite.Enable. Grant it with admin consent. Nothing was written: ${countOf(selection.toProtect.length, "object")} not attempted.`,
      });
    }
    for (const target of stop ? [] : selection.toProtect) {
      const what = `(${target.tier.toUpperCase()} ${HDP_KINDS[target.kind].one})`;
      const row = { resourceName: target.displayName, resourceIdentifier: target.id };
      if (mode !== "live") {
        rows.push({ ...row, action: `[DRY RUN] Would set Hard Deletion Protection ${what}`, result: "success" });
        protectedCounts[target.kind] += 1;
        continue;
      }
      let res;
      try {
        res = await mutate(
          "PATCH",
          `https://graph.microsoft.com/beta/${HDP_KINDS[target.kind].path}/${encodeURIComponent(target.id)}`,
          token,
          { isHardDeleteProtectionEnabled: true },
        );
      } catch (err) {
        res = { ok: false, status: 0, body: { error: { message: err.message } } };
      }
      if (res.ok) {
        rows.push({ ...row, action: `Set Hard Deletion Protection ${what}`, result: "success" });
        protectedCounts[target.kind] += 1;
        continue;
      }
      const graphMessage = res.body?.error?.message || `HTTP ${res.status}`;
      rows.push({ ...row, action: `Set Hard Deletion Protection ${what}`, result: "failed", error: graphMessage });
      failedCounts[target.kind] += 1;
    }
  }

  // Decision 19: mail only when something was (or, in Dry Run, would be) protected or something failed.
  const failedRun = rows.some((r) => r.result === "failed" && !r.note);
  const anyProtected = Object.values(protectedCounts).some((n) => n > 0);
  const recipients = parseRecipientList(parameters.recipients);
  if ((anyProtected || failedRun) && recipients.length === 0) {
    rows.push({ resourceName: "Notification", resourceIdentifier: "recipients", action: "No recipients configured — no mail sent", result: "success", note: true });
  } else if (anyProtected || failedRun) {
    const vars = buildHdpVariables({ protectedCounts, failedCounts, stop, mode, tenantLabel: tenant.label || tenantId, context, tpl });
    const subject = renderTemplate(tpl.subject, vars);
    const body = injectPoweredByFooter(renderNotificationTemplate(tpl.body, DEFAULT_ENVELOPE_BODY, vars));
    const sent = await mailReportToRecipients({ ownerLabel: "Hard Deletion Protection", recipients, subject, body, mode, context });
    rows.push(...sent.rows);
  }
  // A stopped run protected nothing, whatever its mail did: failed, not partial.
  const summary = summarizeRun(rows);
  return stop ? { ...summary, status: "failed" } : summary;
}

// ── App Owner Attestation ───────────────────────────────────

/** A page of an app registration in the Entra admin center (same blade as lib/urls.ts), its overview by default */
function entraAppUrl(appId, section = "Overview") {
  return `https://entra.microsoft.com/#view/Microsoft_AAD_RegisteredApps/ApplicationMenuBlade/~/${section}/appId/${encodeURIComponent(appId)}/isMSAApp~/false`;
}

/** "Jane (disabled) · Build Pipeline (service principal)", or "No owner" */
function ownersLine(owners) {
  if (owners.length === 0) return "No owner";
  return owners.map((o) => `${o.displayName}${o.reason ? ` (${o.reason})` : ""}`).join(" · ");
}

/**
 * The app list of an attestation mail as a table, one row per app: the name
 * with its appId muted below and the multi-tenant warning where it applies,
 * the owners for the identity team, and a link to the app in Entra. Every
 * field is escaped here — the block reaches the mail as a variable value,
 * which is not re-scanned, so fixed colours rather than {{brand…}} tokens.
 */
function attestationAppListHtml(apps, withOwners) {
  // Backgrounds on the cells, not the row: Outlook's Word engine ignores row backgrounds.
  const head = "padding:8px 12px;text-align:left;font-weight:bold;color:#374151;background-color:#f3f4f6;";
  const cell = "padding:10px 12px;border-top:1px solid #e5e7eb;vertical-align:top;word-break:break-word;overflow-wrap:break-word;";
  const rows = apps.map((app) => {
    const name = [
      `<b>${escapeHtml(app.displayName)}</b>`,
      `<span style="color:#6b7280;font-family:Consolas,Menlo,monospace;font-size:12px;">${escapeHtml(app.appId)}</span>`,
      app.multiTenant ? `<span style="color:#b45309;">Multi-tenant: deactivating affects every tenant</span>` : "",
    ].filter(Boolean).join("<br>");
    return (
      `<tr><td style="${cell}">${name}</td>` +
      (withOwners ? `<td style="${cell}">${escapeHtml(ownersLine(app.owners))}</td>` : "") +
      `<td style="${cell}"><a href="${escapeHtml(entraAppUrl(app.appId))}">Open in Microsoft Entra</a></td></tr>`
    );
  });
  return (
    `<table cellpadding="0" cellspacing="0" style="width:100%;border-collapse:collapse;border:1px solid #e5e7eb;font-size:13px;margin:8px 0;">\n` +
    `<tr><th style="${head}">App registration</th>` +
    (withOwners ? `<th style="${head}">Owners</th>` : "") +
    `<th style="${head}">Link</th></tr>\n${rows.join("\n")}\n</table>`
  );
}

/** The deadline report's app list: one titled table per section that has apps */
function deadlineAppListHtml(report) {
  // The still-open note sits with its list, so a report with nothing open carries neither.
  const openNote =
    "These were not deactivated: nobody could be asked about them, deactivation is off, or deactivating them failed. The job tries again, and its run history shows why.";
  return [
    ["Deactivated, no answer", report.deactivated, ""],
    ["Still open", report.open, openNote],
  ]
    .filter(([, list]) => list.length > 0)
    .map(
      ([title, list, note]) =>
        `<p style="margin:18px 0 4px 0;font-weight:bold;">${title}</p>\n` +
        (note ? `<p style="margin:0 0 6px 0;font-size:13px;">${note}</p>\n` : "") +
        attestationAppListHtml(list, true),
    )
    .join("\n");
}

/**
 * The app list an attestation template's preview and test mail show: the
 * mails' own builders over two sample apps, so the editor shows the table,
 * the owners column and the deadline sections exactly as sent.
 */
function attestationSampleAppList(templateKey) {
  const apps = [
    { appId: "3f4c9b2e-1234-5678-abcd-ef0123456789", displayName: "HR Portal API", multiTenant: false, owners: [{ displayName: "Jane Doe", reason: "disabled" }] },
    { appId: "9a8b7c6d-1234-5678-abcd-ef0123456789", displayName: "Partner Sync", multiTenant: true, owners: [] },
  ];
  if (templateKey === "app-attestation-deadline") return deadlineAppListHtml({ deactivated: [apps[0]], open: [apps[1]] });
  return attestationAppListHtml(apps, templateKey === "app-attestation-unreachable");
}

/**
 * Subject and body of one attestation mail from a stored template and its
 * variables. `subjectVars` replace values in the subject only: the subject is
 * plain text, so a value escaped for the HTML body would show its entities there.
 */
function renderAttestationMail(tpl, vars, context, subjectVars = {}) {
  const all = {
    ...vars,
    teamName: context.teamName || DEFAULT_TEAM_NAME,
    // Unused by the shipped content; a customized template may name them.
    documentUrl: tpl.documentUrl || "",
    faqUrl: tpl.faqUrl || "",
    ...commonMailVars(context.senderMailbox, context.contactBlock, context.contacts, context.logoBlock, context.brandVars),
  };
  return {
    subject: renderTemplate(tpl.subject, { ...all, ...subjectVars }),
    body: injectPoweredByFooter(renderNotificationTemplate(tpl.body, DEFAULT_ENVELOPE_BODY, all)),
  };
}

/** An owner's reason as the run history words it: "disabled" would give the row the history's disable icon. */
const rowReason = (owner) => (owner.reason === "disabled" ? "sign-in blocked" : owner.reason);

/**
 * Why the owner page at /me/apps cannot sign anyone in, or "" when it can:
 * ENTRA_TENANT_ID, ENTRA_CLIENT_ID and ENTRA_SELF_SERVICE_CLIENT_ID must hold
 * GUIDs, and the last two must differ. The self-service gate signs owners in
 * against the tenant and the Self-Service id (503 otherwise), and with the
 * IDemFlow pair set the insecure dev switch is off, so owners are never mailed
 * to an open instance. server.cjs trims and lower-cases all three at boot
 * before it calls this, and passes the result to the run context as
 * `ownerSignInGap`.
 */
function ownerSignInGap(tenantId, clientId, selfServiceClientId) {
  const isGuid = (v) => typeof v === "string" && GUID_REGEX.test(v);
  const missing = Object.entries({
    ENTRA_TENANT_ID: tenantId,
    ENTRA_CLIENT_ID: clientId,
    ENTRA_SELF_SERVICE_CLIENT_ID: selfServiceClientId,
  })
    .filter(([, value]) => !isGuid(value))
    .map(([name]) => name);
  if (missing.length) return `not set, or not a GUID: ${missing.join(", ")}`;
  if (clientId === selfServiceClientId) return "ENTRA_SELF_SERVICE_CLIENT_ID equals ENTRA_CLIENT_ID";
  return "";
}

/**
 * Run App Owner Attestation: campaign start, mails, deactivation and the
 * identity team's deadline report.
 *
 * Live starts a campaign when none runs or the running one's interval is
 * over: it stores the campaign BEFORE the first send, mails every reachable
 * owner one digest of all their apps and the identity team the apps nobody
 * can be asked about, and records each send Graph accepted at once, per app.
 * A later run of the same campaign re-reads the owners of the apps that
 * still wait. Before the deadline day it reminds today's reachable owners of
 * every unanswered app on a reminder day (only the latest reminder due, never
 * the missed ones in a row) and otherwise mails the start mail to the owners
 * it did not reach yet. From the deadline day on, the final notice replaces
 * both. From the day after, the job deactivates every app isDeactivationDue
 * selects (all four conditions of decision 80), mails those apps' owners, and
 * sends the identity team the deadline report once. Either way an app that
 * lost its last reachable owner before anyone was asked goes to the identity
 * team, and with nothing due a run reads nothing. Answered apps get no mail.
 * A Dry Run plans the start, stores nothing and previews one sample digest
 * plus the identity-team list.
 * The one directory write is the app-only `isDisabled: true` PATCH on v1.0:
 * Live only, never under a test redirect, never in a Dry Run.
 *
 * `readApps` is injectable for the tests.
 */
async function runAppOwnerAttestation({
  actionStep,
  parameters,
  token,
  mode,
  context,
  readApps = readApplicationsWithOwners,
}) {
  const checked = validateAttestationParams(parameters);
  if (!checked.ok) return failedDriftRun("parameters", "Check parameters", checked.error);
  const params = checked.params;
  const exclusions = buildExclusionMatcher(parameters.excludedApps, context.ownAppIds);
  if (!exclusions.ok) return failedDriftRun("excluded-apps", "Parse exclusion list", exclusions.error);
  if (mode === "live" && context.authMode === "delegated") {
    return failedDriftRun(
      "auth",
      "Backend identity check",
      "A Live campaign runs with the backend's own identity (Managed Identity or App Registration). In delegated mode the scheduler skips every job, so a campaign could start but never move on. A Dry Run works in delegated mode. Nothing was sent.",
    );
  }
  const base = idemflowBaseUrl(context.idemflowUrl);
  if (!base && mode === "live") {
    return failedDriftRun(
      "idemflow-url",
      "IDemFlow URL check",
      "Set the IDemFlow URL under Settings → Notifications & Communication → Content first; without it the mails carry no button and owners could not answer. Nothing was sent.",
    );
  }
  // The owner page signs owners in through IDemFlow Self-Service and cannot sign
  // anyone in without its env values, so the mails would lead nowhere. A context
  // without the check's result counts as not configured.
  const signInGap = context.ownerSignInGap ?? "the owner sign-in was not checked";
  if (mode === "live" && signInGap) {
    return failedDriftRun(
      "owner-sign-in",
      "Owner sign-in check",
      `Owners cannot sign in to answer (${signInGap}). Set the backend's environment variables ENTRA_TENANT_ID and ENTRA_CLIENT_ID to the IDemFlow app registration's tenant and client ids, and ENTRA_SELF_SERVICE_CLIENT_ID to the IDemFlow Self-Service app registration's client id (all GUIDs) first. Nothing was sent.`,
    );
  }
  const keys = [
    actionStep.templateKey || "app-attestation-start",
    "app-attestation-reminder",
    "app-attestation-unreachable",
    "app-attestation-final",
    "app-attestation-deactivated",
    "app-attestation-deadline",
  ];
  const tpls = keys.map(getNotificationTemplate);
  const missing = keys.find((_, i) => !tpls[i]);
  if (missing) return failedDriftRun("template", "Template lookup", `Notification template "${missing}" not found`);
  const [startTpl, reminderTpl, teamTpl, finalTpl, deactivatedTpl, deadlineTpl] = tpls;

  const label = context.automationName || "App Owner Attestation";
  const automationId = context.automationId;
  const store = context.attestationStore;
  const today = new Date().toISOString().slice(0, 10);
  // A test redirect: the owners never see the mail, so nothing counts as asked (and nothing is deactivated).
  const redirected = mode === "live" && !!context.testRecipient;
  /** The run-history row of an app the exclusion list, or the rule for IDemFlow's own apps, protects */
  const protectedRow = ({ app, reason }) => ({
    resourceName: app.displayName || app.appId,
    resourceIdentifier: app.appId,
    action: protectedAction(reason),
    result: "success",
  });
  let entry = null;
  if (mode === "live") {
    try {
      entry = store.read(automationId);
    } catch (err) {
      return failedDriftRun("store", "Read the campaign", err.message);
    }
  }
  const starting = mode !== "live" || isCampaignDue(entry, today);
  let excluded = [];
  // The reminder day due today, or null (a running Live campaign only).
  let day = null;
  // From the deadline day on (a running Live campaign only): final notice, deactivation, deadline report.
  let finalPhase = false;
  if (!starting) {
    // An app added to the exclusion list during the campaign leaves it now.
    const leaving = Object.entries(entry.campaign.apps)
      .map(([id, app]) => ({ id, app, reason: exclusions.match(app) }))
      .filter((x) => x.reason);
    store.dropApps(automationId, leaving.map((x) => x.id));
    excluded = leaving.map(({ app, reason }) => ({ app, reason }));
    // "Deactivate when nobody answers" switched off on the job acts at once
    // (decision 79): the campaign forgets its deactivation date, so the mails,
    // the Campaign tab and the owner page stop announcing one.
    if (!params.deactivateWhenNoAnswer) store.switchOffDeactivation(automationId);
    const running = store.read(automationId).campaign;
    finalPhase = inFinalPhase(running, today);
    day = dueReminder(running, today);
    const due =
      reminderOwed(running, day) ||
      pendingStartPairs(running).length > 0 ||
      finalOwed(running, today) ||
      (!redirected && deactivationDue(running, today).length > 0) ||
      deadlineReportDue(running, today) ||
      unreportedUnreachable(running).length > 0;
    if (!due) {
      const idle = {
        resourceName: label,
        resourceIdentifier: `campaign ${running.startedOn}`,
        action: `Campaign of ${running.startedOn} is running; next campaign starts ${running.nextCampaignOn}. Nothing due today.`,
        result: "success",
      };
      return { ...summarizeRun([idle, ...excluded.map(protectedRow)]), processedCount: 0 };
    }
  }

  // Fail closed: without a complete read nobody is asked anything, and nothing is deactivated.
  let apps;
  try {
    apps = await readApps(token);
  } catch (err) {
    return failedDriftRun(
      "read",
      "Read app registrations and owners",
      `The app registrations and their owners could not be read, so nothing was sent. ${err.message}`,
    );
  }

  let campaign;
  let digests;
  let tooYoung = [];
  let deactivated = [];
  let gone = [];
  let switchedOff = [];
  // Whether this run sends the reminder of `day` (instead of start-mail retries).
  let reminding = false;
  if (starting) {
    const built = buildCampaign({ apps, params, today, isExcluded: exclusions.match });
    if (built.invalid) return failedDriftRun("parameters", "Check parameters", built.invalid);
    ({ campaign, digests, excluded, tooYoung, deactivated } = built);
    // Stored before the first send: a crash mid-run must not start it twice.
    if (mode === "live") store.startCampaign(automationId, campaign);
  } else {
    // Re-read after the tenant read: nothing read before an await is trusted.
    const current = store.read(automationId)?.campaign;
    if (!current) {
      return failedDriftRun("store", "Read the campaign", "The campaign is gone — was the job deleted during the run? Nothing was sent.");
    }
    let owed;
    if (finalPhase) {
      // The final notice's read: every app still waiting gets today's owners.
      owed = waitingDigests(current, apps, "final");
    } else {
      // On a reminder day the reminder replaces the start-mail retries: it
      // reaches every owner of an unanswered app, and any mail counts as asked.
      reminding = reminderOwed(current, day);
      owed = reminding ? waitingDigests(current, apps, `reminder-${day}`) : retryDigests(current, apps);
    }
    digests = owed.digests;
    // Today's owners replace the stored ones of the apps still waiting, so an
    // app that lost its last reachable owner is reported below; an app gone
    // from the tenant, or deactivated outside the campaign, leaves it.
    store.refreshOwners(automationId, owed.refreshed);
    // A deactivation due today that already shows in the tenant is the job's
    // own (a PATCH that landed but timed out, a crash before the record) —
    // not "outside": the PATCH below repeats it (idempotent) and records it.
    const ours = new Set(finalPhase ? deactivationDue(current, today) : []);
    const outside = owed.deactivated.filter((appObjectId) => !ours.has(appObjectId));
    store.dropApps(automationId, [...owed.gone, ...outside]);
    gone = owed.gone.map((id) => current.apps[id]);
    switchedOff = outside.map((id) => current.apps[id]);
    // The day's final notice has read the tenant: from now on only failed sends are owed.
    if (finalPhase && !redirected) store.recordFinalRun(automationId, new Date().toISOString());
    campaign = store.read(automationId).campaign;
  }

  // The campaign's switch already holds the job's "off" (switchOffDeactivation
  // above, decisions 79 and 92), so `dates.deactivationOn` is the effective switch.
  const dates = campaignDates(campaign);
  const id = encodeURIComponent(automationId || "");
  const rows = [];

  // ── Deactivation: the job's one directory write, Live only ──
  const deactivationRows = [];
  const deactivatedNow = [];
  if (finalPhase && mode === "live" && !redirected) {
    for (const appObjectId of deactivationDue(campaign, today)) {
      // Re-read right before the write: an owner may have answered since.
      const latest = store.read(automationId)?.campaign;
      if (!latest || !isDeactivationDue(latest, appObjectId, today)) continue;
      const app = latest.apps[appObjectId];
      // App-only, v1.0 (pinned live in app-owner-attestation.int.test.ts).
      const appUrl = `${GRAPH_BASE}/applications/${encodeURIComponent(appObjectId)}`;
      const { error } = await disableAppRegistration(appUrl, token);
      const row = { resourceName: app.displayName, resourceIdentifier: app.appId };
      if (error) {
        // Nothing recorded: the next run tries again.
        deactivationRows.push({ ...row, action: "Deactivation failed — retried on the next run", result: "failed", error });
        continue;
      }
      // An owner who answered "Still needed" while the PATCH was on its way wins: undo it.
      if (store.read(automationId)?.campaign?.apps?.[appObjectId]?.answer?.value === "kept") {
        const undo = await graphMutate("PATCH", appUrl, token, { isDisabled: false });
        deactivationRows.push({
          ...row,
          action: "Deactivation undone — an owner confirmed the app meanwhile",
          result: undo.ok ? "success" : "failed",
          ...(undo.ok ? {} : { error: `Graph API ${undo.status}: the app stays deactivated; reactivate it in Microsoft Entra.` }),
        });
        continue;
      }
      store.recordDeactivation(automationId, appObjectId, new Date().toISOString());
      deactivatedNow.push(appObjectId);
      deactivationRows.push({ ...row, action: `Deactivated — nobody confirmed it by ${dates.deadlineOn}`, result: "success" });
    }
  }

  let deactivatedMails = [];
  if (finalPhase) {
    const fresh = store.read(automationId)?.campaign;
    if (!fresh) {
      const missing = { resourceName: label, resourceIdentifier: "store", action: "Read the campaign", result: "failed", error: "The campaign is gone — was the job deleted during the run? Nothing more was sent." };
      return { ...summarizeRun([...deactivationRows, missing]), processedCount: deactivatedNow.length };
    }
    campaign = fresh;
    // Owners from today's read, taken before the write.
    deactivatedMails = deactivatedDigests(campaign, apps, deactivatedNow);
    // The final notice lists the apps still waiting — not those deactivated a
    // moment ago. Their owners were refreshed from this read above, so this
    // is empty exactly when no final notice is owed.
    digests = waitingDigests(campaign, apps, "final").digests;
  }

  const appCount = Object.keys(campaign.apps).length;
  // A Dry Run reports every app without a reachable owner; Live only those not reported yet.
  const unreachable = unreportedUnreachable(campaign);

  let summary;
  if (starting) {
    summary =
      `${mode === "live" ? `Campaign started ${today}` : "[DRY RUN] Would start a campaign"}: ` +
      `${countOf(appCount, "app")}, ${countOf(digests.length, "owner")} to mail, ` +
      `${countOf(unreachable.length, "app")} without a reachable owner; answers due ${dates.deadlineOn}`;
  } else if (finalPhase) {
    const failed = deactivationRows.filter((r) => r.result === "failed").length;
    const parts = [
      deactivatedNow.length > 0 ? `deactivated ${countOf(deactivatedNow.length, "app")} nobody confirmed` : "",
      failed > 0 ? `${countOf(failed, "deactivation")} failed` : "",
      digests.length > 0 ? `final notice to ${countOf(digests.length, "owner")}` : "",
      unreachable.length > 0 ? `${countOf(unreachable.length, "app")} without a reachable owner for the identity team` : "",
    ].filter(Boolean);
    summary = `Campaign of ${campaign.startedOn} is running, answers were due ${dates.deadlineOn} — ${parts.join("; ") || "nothing left to send today"}`;
  } else {
    const teamPart = unreachable.length > 0 ? `; ${countOf(unreachable.length, "app")} without a reachable owner for the identity team` : "";
    summary = reminding
      ? `Campaign of ${campaign.startedOn} is running — reminder of day ${day} to ${countOf(digests.length, "owner")} of apps still waiting for an answer${teamPart}`
      : `Campaign of ${campaign.startedOn} is running — sending the campaign mail to ${countOf(digests.length, "owner")} it did not reach yet${teamPart}`;
  }
  rows.push({ resourceName: label, resourceIdentifier: `campaign ${campaign.startedOn}`, action: summary, result: "success" });
  if (!base) {
    rows.push({
      resourceName: label,
      resourceIdentifier: "IDemFlow URL",
      action: "No IDemFlow URL is set, so the preview mails carry no button. A Live run refuses to start until it is set.",
      result: "success",
    });
  }
  rows.push(...deactivationRows);

  /**
   * Mail each owner digest of `list` with `tpl`, record every send Graph
   * accepted as `event` on the apps it named (at once, so a crash later in
   * the run never re-sends it), and add one history row per owner, named
   * `label` in a Live run.
   */
  const mailOwners = async (list, tpl, event, consequenceText, label) => {
    for (const [i, digest] of list.entries()) {
      const n = countOf(digest.appIds.length, "app");
      // Dry Run previews ONE sample digest; the other owners are only listed.
      if (mode !== "live" && i > 0) {
        rows.push({
          resourceName: digest.displayName,
          resourceIdentifier: digest.address,
          action: `[DRY RUN] Would send the campaign mail (${n}) to ${digest.displayName}`,
          result: "success",
        });
        continue;
      }
      const { subject, body } = renderAttestationMail(
        tpl,
        {
          ownerName: escapeHtml(digest.displayName),
          appCount: String(digest.appIds.length),
          deadlineDate: dates.deadlineOn,
          appListBlock: attestationAppListHtml(digest.appIds.map((appObjectId) => campaign.apps[appObjectId]), false),
          consequenceText,
          attestationUrl: base ? escapeHtml(`${base}/me/apps`) : "",
          intervalMonths: String(params.intervalMonths),
        },
        context,
      );
      const children = await dispatchNotificationMail({
        ownerLabel: digest.displayName,
        originalRecipient: digest.address,
        subject,
        body,
        mode,
        context,
      });
      if (mode === "live" && !redirected && children.some((c) => c.result === "success")) {
        store.recordMail(automationId, digest.ownerId, digest.appIds, event, new Date().toISOString());
      }
      rows.push({
        resourceName: digest.displayName,
        resourceIdentifier: digest.address,
        action: mode === "live" ? `${label} (${n})` : `[DRY RUN] Would send the campaign mail (${n}) — sample preview`,
        result: children.some((c) => c.result === "failed") ? "failed" : "success",
        children,
      });
    }
  };

  // ── Owner digests: what was deactivated, then the final notice, a reminder or the start mail ──
  await mailOwners(deactivatedMails, deactivatedTpl, "deactivated", "", "Deactivated mail");
  if (finalPhase) {
    // After a pause the final notice goes out late: apps are deactivated the day after it at the earliest.
    const tomorrow = addDays(today, 1);
    const deactivationDay = dates.deactivationOn > tomorrow ? dates.deactivationOn : tomorrow;
    const consequenceText = dates.deactivationOn
      ? `Apps that no owner confirms today are deactivated on ${deactivationDay}. Any owner can reactivate a deactivated app in Microsoft Entra.`
      : "Apps that no owner confirms today are reported to the identity team.";
    await mailOwners(digests, finalTpl, "final", consequenceText, "Final notice");
  } else {
    // The day's reminder has read the tenant: from now on only failed sends are owed.
    if (reminding && mode === "live" && !redirected) store.recordReminderRun(automationId, day, new Date().toISOString());
    const consequenceText = dates.deactivationOn
      ? `Apps that no owner confirms by ${dates.deadlineOn} are deactivated on ${dates.deactivationOn}. Any owner can reactivate a deactivated app in Microsoft Entra.`
      : `Apps that no owner confirms by ${dates.deadlineOn} are reported to the identity team.`;
    await mailOwners(
      digests,
      reminding ? reminderTpl : startTpl,
      reminding ? `reminder-${day}` : "start",
      consequenceText,
      reminding ? `Reminder of day ${day}` : "Campaign mail",
    );
  }

  const teamRecipients = parseRecipientList(parameters.fallbackRecipient);
  const campaignUrl = base && id ? escapeHtml(`${base}/automations/${id}?tab=campaign`) : "";
  /**
   * Mail the identity team one report from `tpl` with `vars` and add its
   * history row (`action`); without recipients a failed row (`failedAction`,
   * `nobodyError`) instead of silence. Returns whether a Live send reached
   * someone outside a test redirect — only then may the caller record it.
   */
  const mailTeam = async (tpl, vars, action, failedAction, nobodyError) => {
    if (teamRecipients.length === 0) {
      rows.push({ resourceName: "Identity team", resourceIdentifier: "recipients", action: failedAction, result: "failed", error: nobodyError });
      return false;
    }
    const { subject, body } = renderAttestationMail(tpl, vars, context);
    const sent = await mailReportToRecipients({ ownerLabel: "Identity team", recipients: teamRecipients, subject, body, mode, context });
    rows.push({
      resourceName: "Identity team",
      resourceIdentifier: teamRecipients.join(", "),
      action,
      result: sent.rows.some((r) => r.result === "failed") ? "failed" : "success",
      children: sent.rows,
    });
    return mode === "live" && sent.anyoneReached && !redirected;
  };

  // ── Identity team: the apps nobody can be asked about ──
  if (unreachable.length > 0) {
    const reached = await mailTeam(
      teamTpl,
      {
        unreachableCount: String(unreachable.length),
        campaignStart: campaign.startedOn,
        appListBlock: attestationAppListHtml(unreachable, true),
        campaignUrl,
      },
      `${mode === "live" ? "List" : "[DRY RUN] Would send the list"} of ${countOf(unreachable.length, "app")} without a reachable owner`,
      "Report the apps without a reachable owner",
      `No identity-team recipients are set, so ${countOf(unreachable.length, "app")} without a reachable owner ${unreachable.length === 1 ? "was" : "were"} reported to nobody.`,
    );
    if (reached) store.recordIdentityTeamReport(automationId, unreachable.map((app) => app.id), new Date().toISOString());
  }

  // ── Identity team: the deadline report, once, after this run's deactivations ──
  // Judged on the store as this run left it: a final notice first accepted a
  // moment ago holds the report back until tomorrow's deactivation.
  const reportCampaign = finalPhase ? (store.read(automationId)?.campaign ?? campaign) : null;
  if (reportCampaign && deadlineReportDue(reportCampaign, today)) {
    const report = deadlineSummary(reportCampaign);
    const c = report.counts;
    const reached = await mailTeam(
      deadlineTpl,
      {
        deadlineDate: dates.deadlineOn,
        campaignStart: campaign.startedOn,
        keptCount: String(c.kept),
        deactivatedByOwnerCount: String(c.deactivatedByOwner),
        deactivatedNoAnswerCount: String(c.deactivatedNoAnswer),
        openCount: String(c.open),
        appListBlock: deadlineAppListHtml(report),
        campaignUrl,
        intervalMonths: String(params.intervalMonths),
      },
      `Deadline report: ${c.kept} still needed, ${c.deactivatedByOwner} deactivated by their owner, ${c.deactivatedNoAnswer} deactivated with no answer, ${c.open} still open`,
      "Send the deadline report",
      "No identity-team recipients are set, so the deadline report reached nobody.",
    );
    if (reached) store.recordDeadlineReport(automationId, new Date().toISOString());
  }

  // ── What the campaign leaves out, and why ──
  rows.push(...excluded.map(protectedRow));
  for (const app of gone) {
    rows.push({
      resourceName: app.displayName,
      resourceIdentifier: app.appId,
      action: "No longer in the tenant — left the campaign",
      result: "success",
    });
  }
  for (const app of switchedOff) {
    rows.push({
      resourceName: app.displayName,
      resourceIdentifier: app.appId,
      action: "Deactivated outside the campaign — left the campaign",
      result: "success",
    });
  }
  for (const app of unreachable) {
    const owners = app.owners.length
      ? app.owners.map((o) => `${o.displayName} (${rowReason(o)})`).join(" · ")
      : "none";
    rows.push({
      resourceName: app.displayName,
      resourceIdentifier: app.appId,
      action: `No reachable owner — listed for the identity team. Owners: ${owners}`,
      result: "success",
    });
  }
  if (tooYoung.length > 0) {
    rows.push({
      resourceName: label,
      resourceIdentifier: "younger than 30 days",
      action: `${countOf(tooYoung.length, "app")} younger than 30 days ${tooYoung.length === 1 ? "joins" : "join"} the next campaign`,
      result: "success",
    });
  }
  if (deactivated.length > 0) {
    // Counted, not ignored: an admin sees why these apps were not asked about.
    rows.push({
      resourceName: label,
      resourceIdentifier: "already deactivated",
      action: `${countOf(deactivated.length, "app")} already deactivated ${deactivated.length === 1 ? "is" : "are"} not part of the campaign`,
      result: "success",
    });
  }

  return { ...summarizeRun(rows), processedCount: appCount };
}

// ── App Credential Expiry Notifications ─────────────────────

/** What `{{appName}}` names in the mail to the fallback recipients, which lists several apps */
const FALLBACK_APP_NAME = "apps without a reachable owner";

/** The app fields the expiry job reads; owners come expanded as for the attestation */
const CREDENTIAL_APP_SELECT = "id,appId,displayName,isDisabled,passwordCredentials,keyCredentials";

/** "Jane Doe (sign-in blocked) · Build Pipeline (service principal)", or "No owner" */
function unreachableOwnersLine(owners) {
  return owners.length === 0 ? "No owner" : owners.map((o) => `${o.displayName} (${rowReason(o)})`).join(" · ");
}

/** The owners of an app a mail could not reach: "Jane Doe (sign-in blocked), Build Pipeline (service principal)" */
function notMailedLine(owners) {
  return owners.map((o) => `${o.displayName} (${rowReason(o)})`).join(", ");
}

/**
 * The credential list of an expiry mail as a table, one row per credential:
 * the app with its appId muted below, the kind and description, the expiry
 * (with the days left in the reminder mail), the owners and why nobody can be
 * reached in the fallback mail, and a link to the app's Certificates &
 * secrets page. Below the table, the owners of the app the mail could not
 * reach (`notMailed`), so the recipients know who else owns it — part of the
 * block rather than a variable of its own, so it also reaches a template
 * whose content an admin edited. Every field is escaped here — the block
 * reaches the mail as a variable value, which is not re-scanned. Never the
 * secret's hint or keyId.
 */
function credentialListHtml(items, withOwners, notMailed = []) {
  // Backgrounds on the cells, not the row: Outlook's Word engine ignores row backgrounds.
  const head = "padding:8px 12px;text-align:left;font-weight:bold;color:#374151;background-color:#f3f4f6;";
  const cell = "padding:10px 12px;border-top:1px solid #e5e7eb;vertical-align:top;word-break:break-word;overflow-wrap:break-word;";
  const rows = items.map((item) => {
    const app =
      `<b>${escapeHtml(appLabel(item.app))}</b><br>` +
      `<span style="color:#6b7280;font-family:Consolas,Menlo,monospace;font-size:12px;">${escapeHtml(item.app.appId)}</span>`;
    const credential = `${item.credential.type}<br>${escapeHtml(item.label)}`;
    const expiry =
      escapeHtml(item.expiry) +
      (item.kind === "expiring" ? `<br>in ${countOf(item.daysLeft, "day")}` : "");
    return (
      `<tr><td style="${cell}">${app}</td><td style="${cell}">${credential}</td><td style="${cell}">${expiry}</td>` +
      (withOwners ? `<td style="${cell}">${escapeHtml(unreachableOwnersLine(item.owners))}</td>` : "") +
      `<td style="${cell}"><a href="${escapeHtml(entraAppUrl(item.app.appId, "Credentials"))}">Certificates &amp; secrets</a></td></tr>`
    );
  });
  return (
    `<table cellpadding="0" cellspacing="0" style="width:100%;border-collapse:collapse;border:1px solid #e5e7eb;font-size:13px;margin:8px 0;">\n` +
    `<tr><th style="${head}">App registration</th><th style="${head}">Credential</th><th style="${head}">Expires</th>` +
    (withOwners ? `<th style="${head}">Owners</th>` : "") +
    `<th style="${head}">Link</th></tr>\n${rows.join("\n")}\n</table>` +
    (notMailed.length > 0
      ? `\n<p style="margin:8px 0;font-size:13px;color:#374151;">Also owners, not mailed: ${escapeHtml(notMailedLine(notMailed))}</p>`
      : "")
  );
}

/**
 * The credential list an expiry template's preview and test mail show: the
 * mail's own builder over two sample credentials, so the editor shows the
 * table as an owner receives it.
 */
function credentialSampleList(templateKey) {
  const kind = templateKey === "app-credentials-expired" ? "expired" : "expiring";
  const app = { appId: "3f4c9b2e-1234-5678-abcd-ef0123456789", displayName: "HR Portal API" };
  const items = [
    { app, credential: { type: "Secret" }, label: "Build pipeline", expiry: "2026-12-10 14:32 UTC", daysLeft: 14, kind },
    { app, credential: { type: "Certificate" }, label: "CN=hr-portal-api", expiry: "2026-12-12 09:00 UTC", daysLeft: 16, kind },
  ];
  return credentialListHtml(items, false, [{ displayName: "Jane Doe", reason: "disabled" }]);
}

/** A credential's history row under the mail that named it */
function credentialRow(item, result, error) {
  return {
    resourceName: appLabel(item.app),
    resourceIdentifier: `${item.credential.type} "${item.label}"`,
    action: item.kind === "expiring" ? `Expires ${item.expiry} (in ${countOf(item.daysLeft, "day")})` : `Expired ${item.expiry}`,
    result,
    ...(error ? { error } : {}),
  };
}

/**
 * Run App Credential Expiry Notifications (template "app-credential-expiry").
 * Reads every app registration with its owners — never writes — and mails
 * the credentials that crossed a reminder day or expired since the previous
 * run of the same mode: one mail per app and kind, to all its reachable owners
 * together in "To"; the apps nobody can be reached for in one mail to all
 * fallback recipients together.
 *
 * Returns the usual run summary plus `driftState: { mode, state: { checkedAt } }`:
 * the end of the window this run checked when nothing was due or somebody was
 * reached, else its start, so a run that reached nobody is covered again by
 * the next one; nothing under a test redirect. `now` and `readApps` are
 * injectable for tests.
 */
async function runAppCredentialExpiry({
  actionStep,
  parameters,
  token,
  mode,
  context,
  now = new Date(),
  readApps = (t) => readApplicationsWithOwners(t, CREDENTIAL_APP_SELECT),
}) {
  // An empty or missing value means expired mails only.
  const reminders = parseReminderDays(parameters.reminderDays);
  if (!reminders.ok) return failedDriftRun("parameters", "Check parameters", reminders.error);
  if (mode === "live" && context.authMode === "delegated") {
    return failedDriftRun(
      "auth",
      "Backend identity check",
      "A Live run mails app owners with the backend's own identity (Managed Identity or App Registration). In delegated mode the scheduler skips every job, and a Run Now would mail the owners from your own mailbox. A Dry Run works in delegated mode. Nothing was sent.",
    );
  }
  const keys = [actionStep.templateKey || "app-credentials-expiring", "app-credentials-expired"];
  const tpls = keys.map(getNotificationTemplate);
  const missing = keys.find((_, i) => !tpls[i]);
  if (missing) return failedDriftRun("template", "Template lookup", `Notification template "${missing}" not found`);

  const label = context.automationName || "App Credential Expiry Notifications";
  const window = checkWindow(context.driftState?.[mode]?.checkedAt, now);
  // Fail closed: without a complete read nobody is told anything, and the window stays open.
  let apps;
  try {
    apps = await readApps(token);
  } catch (err) {
    return failedDriftRun(
      "read",
      "Read app registrations and owners",
      `The app registrations and their owners could not be read, so nothing was sent. ${err.message}`,
    );
  }
  const items = selectCredentials({ apps, window, reminderDays: reminders.days });
  const fallback = parseRecipientList(parameters.fallbackRecipient);
  // A Dry Run without previews only logs "not sent": nobody was reached.
  const sends = mode === "live" || !!context.sendDryRunPreview;
  let anyoneReached = false;
  const rows = [];

  for (const [kind, tpl, mailName] of [
    ["expiring", tpls[0], "Expire-soon mail"],
    ["expired", tpls[1], "Expired mail"],
  ]) {
    const { mails, orphans } = recipientsFor(items.filter((item) => item.kind === kind));
    // Dry Run previews ONE sample mail per kind, preferably one that goes to several
    // owners, so the preview shows the shared "To"; the other apps are only listed.
    const sample = Math.max(0, mails.findIndex((mail) => mail.addresses.length > 1));
    for (const [i, mail] of mails.entries()) {
      const n = countOf(mail.items.length, "credential");
      const label = appLabel(mail.app);
      const notMailed = mail.notMailed.length > 0 ? `. Not mailed: ${notMailedLine(mail.notMailed)}` : "";
      if (mode !== "live" && i !== sample) {
        rows.push({
          resourceName: label,
          resourceIdentifier: mail.app.appId,
          action: `[DRY RUN] ${mailName} (${n}) to ${mail.addresses.join(", ")} — not previewed, one sample per mail${notMailed}`,
          result: "success",
          children: mail.items.map((item) => credentialRow(item, "success")),
        });
        continue;
      }
      const { subject, body } = renderAttestationMail(
        tpl,
        {
          appName: escapeHtml(label),
          credentialCount: String(mail.items.length),
          credentialListBlock: credentialListHtml(mail.items, false, mail.notMailed),
        },
        context,
        { appName: label },
      );
      const sent = await dispatchNotificationMail({ ownerLabel: label, originalRecipient: mail.addresses, subject, body, mode, context });
      if (sends && sent.some((c) => c.result === "success")) anyoneReached = true;
      const failed = sent.find((c) => c.result === "failed");
      rows.push({
        resourceName: label,
        resourceIdentifier: mail.app.appId,
        action: (mode === "live" ? `${mailName} (${n})` : `[DRY RUN] ${mailName} (${n}) — sample preview`) + notMailed,
        result: failed ? "failed" : "success",
        ...(failed ? { error: failed.error } : {}),
        children: [...sent, ...mail.items.map((item) => credentialRow(item, failed ? "failed" : "success", failed?.error))],
      });
    }
    if (orphans.length === 0) continue;
    const orphanItems = orphans.flatMap((o) => o.items.map((item) => ({ ...item, owners: o.owners })));
    if (fallback.length === 0) {
      for (const orphan of orphans) {
        rows.push({
          resourceName: appLabel(orphan.app),
          resourceIdentifier: orphan.app.appId,
          action: `${mailName} not sent: no reachable owner and no fallback recipients. Owners: ${unreachableOwnersLine(orphan.owners)}`,
          result: "failed",
          error: "not notified (no reachable owner)",
          children: orphan.items.map((item) => credentialRow(item, "failed", "not notified (no reachable owner)")),
        });
      }
      continue;
    }
    const { subject, body } = renderAttestationMail(
      tpl,
      {
        appName: FALLBACK_APP_NAME,
        credentialCount: String(orphanItems.length),
        credentialListBlock: credentialListHtml(orphanItems, true),
      },
      context,
    );
    // All fallback recipients together in "To", so they too can agree who acts.
    const sent = await dispatchNotificationMail({ ownerLabel: "Fallback recipients", originalRecipient: fallback, subject, body, mode, context });
    if (sends && sent.some((c) => c.result === "success")) anyoneReached = true;
    const failed = sent.find((r) => r.result === "failed");
    const n = countOf(orphanItems.length, "credential");
    rows.push({
      resourceName: "Fallback recipients",
      resourceIdentifier: fallback.join(", "),
      action: mode === "live" ? `${mailName} for apps without a reachable owner (${n})` : `[DRY RUN] ${mailName} for apps without a reachable owner (${n}) — sample preview`,
      result: failed ? "failed" : "success",
      ...(failed ? { error: failed.error } : {}),
      children: [...sent, ...orphanItems.map((item) => credentialRow(item, failed ? "failed" : "success", failed?.error))],
    });
  }

  const expiringCount = items.filter((item) => item.kind === "expiring").length;
  const nobodyReached = sends && items.length > 0 && !anyoneReached;
  const summary = {
    resourceName: label,
    resourceIdentifier: "checked window",
    action: `Checked ${formatExpiry(window.start)} to ${formatExpiry(window.end)}: ${countOf(expiringCount, "credential")} expiring soon, ${items.length - expiringCount} expired`,
    result: nobodyReached ? "failed" : "success",
    ...(nobodyReached ? { error: "Nobody was reached, so the next run checks this window again." } : {}),
  };
  // Reached nobody while something was due → store the window's start, so the
  // next run covers this window again (a first run included). A test redirect
  // reached nobody real and stores nothing.
  const redirected = mode === "live" && !!context.testRecipient;
  const advance = items.length === 0 || anyoneReached;
  return {
    ...summarizeRun([summary, ...rows]),
    processedCount: items.length,
    ...(redirected ? {} : { driftState: { mode, state: { checkedAt: new Date(advance ? window.end : window.start).toISOString() } } }),
  };
}

// ── Main execution pipeline ─────────────────────────────────

/**
 * Execute a full automation pipeline.
 *
 * @param {object}  template      - The template definition from automation-templates.cjs
 * @param {object}  parameters    - User-configured parameter values
 * @param {string}  token         - A valid Microsoft Graph access token
 * @param {"dry-run"|"live"} mode - Execution mode
 * @param {object}  context       - Additional context: { sendMail, senderMailbox, testRecipient }
 * @returns {Promise<{ status: string, processedCount: number, actions: object[] }>}
 */
async function executeAutomation(template, parameters, token, mode = "dry-run", context = {}) {
  const results = [];
  let queryResults = [];

  // ── Step 1: Query ─────────────────────────────────────────
  const queryStep = template.steps.find((s) => s.type === "query");
  if (queryStep) {
    // Read the tenant's verified domains on every run from Graph
    // /organization, so admin accounts on any of them are in scope.
    // Skipped when the query has no placeholders to expand — keeps the
    // engine cheap for templates that don't reference admin accounts at all.
    const queryParamsRaw = queryStep.queryParams || {};
    const needsDomains = Object.values(queryParamsRaw).some(
      (v) => typeof v === "string" && v.includes("{{__adminAccountSuffixFilter__}}"),
    );
    const domains = needsDomains ? await readVerifiedDomainNames(token) : null;
    // Expand engine placeholders (e.g. {{__adminAccountSuffixFilter__}})
    // before issuing the request, so persisted automations adapt to the
    // tenant's current naming-convention settings on every run.
    const expandedQueryParams = expandQueryParams(queryParamsRaw, context, domains);
    console.log(`[Engine] Querying ${queryStep.endpoint}...`);
    // One paged read per filter, one after another (they share the tenant's
    // throttling budget). A failed read throws, so no filter is ever dropped.
    const pages = [];
    for (const params of expandedQueryParams) {
      pages.push(await graphGetAllPages(queryStep.endpoint, token, params, queryStep.headers || {}));
    }
    queryResults = mergeById(pages);
    console.log(`[Engine] Query returned ${queryResults.length} resources`);

    // ── User enrichment: _effectiveLastSignIn ──────────────
    // Automations that target /users filter on "last sign-in" for inactivity
    // detection. The raw Graph field `signInActivity.lastSignInDateTime`
    // only tracks INTERACTIVE logins and produces false positives for
    // guests whose only recent signal is a background Teams/Outlook token
    // refresh (non-interactive). We compute the effective last sign-in as
    // the MAX of both signals and stamp it on each resource so filter
    // conditions can reference `_effectiveLastSignIn` as a single field —
    // analogous to `_lastActivity` for app registrations.
    //
    // Runs for any query that hits /users, regardless of whether the
    // filter actually uses the field, so every user-targeting template gets
    // the enriched field without declaring it.
    if (queryStep.endpoint === "/users" || /^\/users(\?|\/)/.test(queryStep.endpoint)) {
      enrichUsersWithEffectiveSignIn(queryResults);
      // Inactivity GATE field: the LATER of the effective last sign-in and the
      // last change of the guest's invitation state (the acceptance), else the
      // account's creation date. Automations that disable/clean up "inactive"
      // users must filter on THIS (via olderThanDays), not on
      // _effectiveLastSignIn:
      //   - The acceptance counts because Microsoft writes a sign-in up to 24
      //     hours late. A guest invited long ago who accepted yesterday has no
      //     sign-in yet, and one whose redemption was reset and who accepted
      //     again still shows its old sign-in: without the acceptance both
      //     would be disabled the day after they came (backlog B60).
      //   - The creation date counts for an account with neither date, so a
      //     guest invited a year ago but never used is caught while one invited
      //     moments ago is not.
      // Members, and queries that do not select the invitation state, carry no
      // externalUserStateChangeDateTime and count from the sign-in as before.
      // _effectiveLastSignIn deliberately stays null for never-signed-in users
      // so notification mails still read "never signed in" (neither the
      // acceptance nor createdDateTime is a real sign-in).
      for (const u of queryResults) {
        let latest = u._effectiveLastSignIn || null;
        const accepted = u.externalUserStateChangeDateTime;
        const aTime = accepted ? new Date(accepted).getTime() : NaN;
        // The later date wins, by time as in enrichUsersWithEffectiveSignIn; an unreadable acceptance never wins.
        if (!isNaN(aTime) && !(new Date(latest).getTime() >= aTime)) latest = accepted;
        u._inactiveSince = latest || u.createdDateTime || null;
        // Pending-invitation GATE field: the last change of externalUserState,
        // else the creation date. A reset redemption puts an accepted guest back
        // to PendingAcceptance with its old createdDateTime, so createdDateTime
        // alone would delete it on the next run (backlog B58). The property has
        // no ge/le $filter, hence a client-side field like _inactiveSince.
        u._pendingSince = u.externalUserStateChangeDateTime || u.createdDateTime || null;
      }
    }
  }

  // ── Step 2: Filter ────────────────────────────────────────
  const filterStep = template.steps.find((s) => s.type === "filter");
  let filtered = queryResults;

  if (filterStep) {
    if (filterStep.conditions) {
      // Standard condition-based filter (AND logic)
      filtered = queryResults.filter((resource) =>
        filterStep.conditions.every((cond) => evaluateCondition(resource, cond, parameters))
      );
      console.log(`[Engine] Filter matched ${filtered.length} of ${queryResults.length} resources`);
    }
  }

  // ── Step 3: Actions ───────────────────────────────────────
  const actionStep = template.steps.find((s) => s.type === "action");
  if (!actionStep) {
    return { status: "success", processedCount: 0, actions: [] };
  }

  // Baseline drift report: a verify-only report with fixed recipients.
  // Its template has no query or filter step, and it never reaches the
  // unfiltered-mutation guard below because it mutates nothing.
  if (actionStep.actionId === "baseline-drift-report") {
    return runBaselineDriftReport({ actionStep, parameters, token, mode, context });
  }

  // Permission Watch: a read-only snapshot diff with fixed recipients, same
  // shape as the drift report — no query or filter step, never mutates.
  if (actionStep.actionId === "permission-watch") {
    return runPermissionWatch({ actionStep, parameters, token, mode, context });
  }

  // T0 Rights Watch: the same run over every T0 right of the tier data.
  if (actionStep.actionId === "t0-rights-watch") {
    return runT0RightsWatch({ actionStep, parameters, token, mode, context });
  }

  // Tenant Documentation: reads the tenant, commits to the customer's
  // repository in Live only — no query or filter step, never mutates.
  if (actionStep.actionId === "tenant-documentation") {
    return runTenantDocumentation({ actionStep, parameters, token, mode, context });
  }

  // App Owner Attestation: reads every app registration with its owners and
  // mails them — no query or filter step. Its one write (isDisabled on apps
  // nobody confirmed) is selected app by app by isDeactivationDue and sits
  // behind its own Live check, so it never reaches the unfiltered-mutation
  // guard below, which stays as it is.
  if (actionStep.actionId === "app-owner-attestation") {
    return runAppOwnerAttestation({ actionStep, parameters, token, mode, context });
  }

  // App Credential Expiry Notifications: reads every app registration with its
  // owners and mails them about expiring credentials — no query or filter step,
  // never writes to the tenant.
  if (actionStep.actionId === "app-credential-expiry") {
    return runAppCredentialExpiry({ actionStep, parameters, token, mode, context });
  }

  // Hard Deletion Protection: the bundle reads and selects, read only; the
  // one write per object sits behind its own Live check in the runner, so it
  // never reaches the unfiltered-mutation guard below.
  if (actionStep.actionId === "hard-deletion-protection") {
    return runHardDeletionProtection(parameters, token, mode, context);
  }

  // Handle pending-guest cleanup + sponsor notification.
  // Used by the "pending-guest-cleanup" built-in template: for each guest
  // whose invitation has been stuck in PendingAcceptance longer than the
  // configured window the engine deletes the user, looks up their sponsor
  // (first entry on the /sponsors navigation property), and mails the
  // "guest-pending-removed" template to that sponsor so they know they
  // need to re-invite the user if the collaboration is still required.
  //
  // Structure mirrors the notify-owners handler: one parent entry per
  // guest with the sponsor notification attached as a child, so the run
  // history stays scannable and processedCount reflects unique guests.
  if (actionStep.actionId === "delete-pending-guest-notify-sponsor") {
    const pendingThresholdDays = Number(parameters.pendingThresholdDays ?? 28);
    return runGuestSponsorAction({
      filtered,
      results,
      mode,
      token,
      context,
      fallbackRecipient: parameters.fallbackRecipient,
      templateKey: actionStep.templateKey || "guest-pending-removed",
      notifySponsor: true,
      actionLabels: {
        live: "Deleted pending guest account",
        dryRun: "[DRY RUN] Would delete pending guest account",
      },
      mutate: (guest) => graphMutate("DELETE", `/users/${guest.id}`, token),
      buildVars: (guest) => ({
        // The date the job counted from: for a guest whose redemption was
        // reset, that is when its current invitation went out, not its creation.
        createdDate: formatMailDate(guest._pendingSince),
        daysPending: daysSince(guest._pendingSince) ?? "unknown",
        pendingThresholdDays: String(pendingThresholdDays),
      }),
    });
  }

  // Handle inactive-guest disable + sponsor notification.
  // Used by "inactive-guest-cleanup": first delete the guests this job
  // disabled whose deletion date has come (ADR 0020), then for each guest past
  // the inactivity threshold disable the account (accountEnabled=false),
  // record the deletion date and — unless the admin turned notifySponsor off —
  // notify the guest's sponsor (first /sponsors entry) with the
  // "guest-deactivated" template so they know the account was disabled and
  // by when it will be deleted. Mirrors the delete-pending-guest handler's
  // structure so the run history reads the same.
  if (actionStep.actionId === "disable-and-notify-sponsor") {
    const graceDays = Number(parameters.deletionGracePeriodDays);
    const { records, failed } = readCleanupRecords(context);
    if (failed) return failed;

    // First the due deletions (spec decision 4): each guest as the run's query
    // read it — every guest, disabled ones included, with its signInActivity —
    // or read fresh when it is not there (decision 8d). Only a
    // successful sign-in keeps it (decision 3b): the interactive and
    // non-interactive dates the inactivity selection uses count failed
    // attempts too, such as tries against the disabled account.
    const queried = new Map(queryResults.map((u) => [u.id, u]));
    const due = [];
    for (const record of dueRecords(records, graceDays)) {
      const fresh = await freshFor(record, queried, freshGuestPath, token);
      if (fresh.object) {
        fresh.disabled = fresh.object.accountEnabled === false;
        fresh.lastSignIn = fresh.object.signInActivity?.lastSuccessfulSignInDateTime ?? null;
      }
      due.push({ record, fresh });
    }
    await runDueDeletions({ due, context, mode, token, graceDays, noun: "guest account", permission: "User.ReadWrite.All", deletePath: (id) => `/users/${id}`, results });

    return runGuestSponsorAction({
      filtered,
      results,
      mode,
      token,
      context,
      fallbackRecipient: parameters.fallbackRecipient,
      templateKey: actionStep.notificationTemplateKey || "guest-deactivated",
      notifySponsor: parameters.notifySponsor !== false,
      actionLabels: {
        live: "Disabled inactive guest account",
        dryRun: "[DRY RUN] Would disable inactive guest account",
      },
      mutate: (guest) =>
        graphMutate("PATCH", `/users/${guest.id}`, token, { accountEnabled: false }),
      scheduleDeletion: (guest) =>
        recordDisable({
          context,
          mode,
          kind: "guest",
          objectId: guest.id,
          displayName: guest.displayName || guest.userPrincipalName || guest.id,
          graceDays,
        }),
      // Variables match the "guest-deactivated" template's placeholders
      // (lastSignInDate/daysInactive/deletionDate/gracePeriodDays), which
      // differ from the pending-guest set above. The deletion date is the
      // recorded one; without it the callout that names it is left out.
      buildVars: (guest, deleteOn) => ({
        lastSignInDate: formatMailDate(guest._effectiveLastSignIn),
        daysInactive: timeAgo(guest._effectiveLastSignIn),
        deletionDate: deleteOn || "",
        gracePeriodDays: String(graceDays),
      }),
    });
  }

  // Handle notify-owners action (inactive-app-notifications)
  if (actionStep.actionId === "notify-owners") {
    // A visible parameter of both app jobs, with no default for a missing
    // value: checked before any write (spec decision 19a).
    const minAppAgeDays = Number(parameters.minAppAgeDays);
    if (!Number.isInteger(minAppAgeDays) || minAppAgeDays < 1) {
      return failedDriftRun(
        "parameters",
        "Check parameters",
        `"Minimum app age" must be a whole number of days, at least 1 (it is ${JSON.stringify(parameters.minAppAgeDays ?? null)}). Nothing was disabled or deleted.`,
      );
    }
    const templateKey = actionStep.templateKey || "inactive-apps-disabled";
    const tpl = getNotificationTemplate(templateKey);
    if (!tpl) {
      return {
        status: "failed",
        processedCount: 0,
        actions: [{
          resourceName: "System",
          resourceIdentifier: "template",
          action: "Template lookup",
          result: "failed",
          error: `Notification template "${actionStep.templateKey}" not found`,
        }],
      };
    }

    const graceDays = Number(parameters.deletionGracePeriodDays);
    const { records, failed } = readCleanupRecords(context);
    if (failed) return failed;

    // Optional exclusion list: apps the admin wants protected from cleanup
    // (e.g. Entra-managed app registrations or business-critical custom
    // apps). See buildExclusionMatcher for the format; an unreadable list
    // fails the run closed. Read before anything else, because it protects
    // apps from deletion too.
    const exclusions = buildExclusionMatcher(parameters.excludedApps, context.ownAppIds);
    if (!exclusions.ok) return failedDriftRun("excluded-apps", "Parse exclusion list", exclusions.error);
    const getExclusionMatch = exclusions.match;

    // Orphaned App Cleanup takes the apps without any owner, Inactive App
    // Lifecycle Notifications those with one, so no app is handled by both.
    const forAppsWithoutOwner = template.id === "orphaned-app-cleanup";

    // The apps due for deletion, as the run's query read them (every app
    // registration, with isDisabled), else read fresh (spec decision 8d).
    const queried = new Map(queryResults.map((a) => [a.id, a]));
    const due = [];
    for (const record of dueRecords(records, graceDays)) {
      due.push({ record, fresh: await freshFor(record, queried, freshAppPath, token) });
    }

    // Enrich query results with lastActivity from the beta report servicePrincipalSignInActivities
    // (enrichAppsWithSignInActivity); a failed read fails the run closed below.
    const senderMailbox = context.senderMailbox || "";
    // testRecipient / Dry-Run preview redirection are handled inside
    // dispatchNotificationMail so the dry-run + live + test-recipient
    // matrix lives in one place. No local copy needed here.

    // Fetch sign-in activity for all apps in the result set at once
    // (the /applications endpoint does not return signInActivity — it lives on the SP side).
    //
    // Fail closed: if this enrichment fails we abort the whole run. Without
    // reliable last-activity data every app would look "never signed in" and
    // be disabled — so we surface a clear, admin-visible failure and disable
    // nothing, rather than deactivating the tenant's app registrations.
    try {
      await enrichAppsWithSignInActivity(filtered, token);
    } catch (err) {
      return {
        status: "failed",
        processedCount: 0,
        actions: [{
          resourceName: "System",
          resourceIdentifier: "sign-in-activity",
          action: "Fetch app sign-in activity",
          result: "failed",
          error:
            "Could not determine app sign-in activity, so no app was disabled or deleted (fail-safe). " +
            "This automation needs the sign-in activity report to tell active apps from " +
            "inactive ones. Verify the backend can reach Microsoft Graph and that it has the " +
            "required report permission (AuditLog.Read.All). " +
            `Underlying error: ${err.message}`,
        }],
      };
    }

    // First the due deletions (spec decision 4). No sign-in check: a disabled
    // app cannot obtain tokens (decision 3b). Orphaned App Cleanup re-reads
    // the owners of an app it would delete, by the selection's rule (a service
    // principal counts): one with an owner now is not its app any more (8c).
    for (const { fresh } of due) {
      if (!fresh.object) continue;
      fresh.disabled = fresh.object.isDisabled === true;
      fresh.excluded = !!getExclusionMatch(fresh.object);
      if (forAppsWithoutOwner && fresh.disabled && !fresh.excluded) {
        try {
          fresh.hasOwner = (await fetchAppOwners(fresh.object.id, token)).length > 0;
        } catch (err) {
          fresh.ownersError = err.message;
        }
      }
    }
    await runDueDeletions({ due, context, mode, token, graceDays, noun: "app registration", permission: "Application.ReadWrite.All", deletePath: (id) => `/applications/${id}`, results });

    // Filter again now that lastActivity is populated — the filter step
    // uses the _lastActivity marker field so we re-evaluate those conditions
    const inactivityThresholdDays = Number(parameters.inactivityThresholdDays ?? 90);
    const now = Date.now();
    const MS_PER_DAY = 1000 * 60 * 60 * 24;

    // Optional admin-configured cutoff: only apps created on or before this
    // calendar date are eligible. The complement to minAppAgeDays that
    // orphaned-app-cleanup offers, so the admin can pick a specific cutoff
    // (e.g. "everything created before 2026-01-01") instead of a day count.
    //
    // The string comes in as "YYYY-MM-DD" from an HTML date input. We
    // interpret it as the END of that day in UTC so an app created at
    // 23:59 on the cutoff date still counts as eligible.
    const createdBeforeRaw = parameters.createdBeforeDate;
    let createdBeforeCutoff = null;
    if (createdBeforeRaw && typeof createdBeforeRaw === "string") {
      const parsed = new Date(`${createdBeforeRaw}T23:59:59.999Z`);
      if (!isNaN(parsed.getTime())) {
        createdBeforeCutoff = parsed.getTime();
      }
    }

    // Optional toggle: include apps that have never signed in. Defaults
    // to true because for an "orphaned cleanup" use case, never-signed-in
    // apps are the most orphaned of all. Set to false explicitly to
    // restrict the action to apps that DID sign in but stopped doing so.
    const includeNeverSignedIn = parameters.includeNeverSignedIn !== false;

    // Track exclusions so we can show them in the run history — without
    // this the admin has no way to verify the exclusion list actually
    // matched the apps they intended to protect.
    const excludedApps = [];
    const multiTenantApps = [];
    let alreadyDisabled = 0;
    const dueIds = new Set(due.map((d) => d.record.objectId)); // their deletion row already names them
    const eligibleApps = filtered.filter((app) => {
      // Already disabled: neither disabled nor mailed again, so a later run
      // never repeats the mail with a new deletion date.
      if (app.isDisabled === true) {
        if (!dueIds.has(app.id)) alreadyDisabled++;
        return false;
      }

      // Admin-configured exclusion list — checked first so protected apps
      // never reach the disable step regardless of activity or age.
      const exclusionReason = getExclusionMatch(app);
      if (exclusionReason) {
        excludedApps.push({ app, reason: exclusionReason });
        return false;
      }

      // Minimum app age
      const ageDays = app.createdDateTime
        ? (now - new Date(app.createdDateTime).getTime()) / MS_PER_DAY
        : Infinity;
      if (ageDays < minAppAgeDays) return false;

      // Admin-configured "created on or before" cutoff
      if (createdBeforeCutoff !== null) {
        if (!app.createdDateTime) return false;
        const createdMs = new Date(app.createdDateTime).getTime();
        if (isNaN(createdMs) || createdMs > createdBeforeCutoff) return false;
      }

      // Inactivity check — never-signed-in apps respect the includeNever flag
      const inactive = app._lastActivity
        ? (now - new Date(app._lastActivity).getTime()) / MS_PER_DAY >= inactivityThresholdDays
        : includeNeverSignedIn;
      // This tenant's report does not see sign-ins in other tenants, and isDisabled would
      // stop the app in all of them: a multi-tenant app never counts as inactive here.
      if (inactive && app.signInAudience && app.signInAudience !== "AzureADMyOrg") {
        multiTenantApps.push(app);
        return false;
      }
      return inactive;
    });

    if (excludedApps.length > 0) {
      console.log(`[Engine] ${excludedApps.length} apps protected by exclusion list`);
      // Surface each exclusion in the run history so the admin can verify
      // their exclusion list actually matched the apps they intended.
      for (const { app, reason } of excludedApps) {
        results.push({
          resourceName: app.displayName || app.appId,
          resourceIdentifier: app.appId,
          action: protectedAction(reason),
          result: "success",
        });
      }
    }
    for (const app of multiTenantApps) {
      results.push({
        resourceName: app.displayName || app.appId,
        resourceIdentifier: app.appId,
        action: "Skipped — multi-tenant app: its sign-ins in other tenants are not visible here",
        result: "success",
      });
    }
    // One summary row, not one per app: a disabled app is neither disabled nor mailed again, and
    // its owners are not read, so the count may hold apps the other app job handles.
    if (alreadyDisabled > 0) {
      results.push({
        resourceName: alreadyDisabled === 1 ? "1 app registration" : `${alreadyDisabled} app registrations`,
        resourceIdentifier: "already disabled",
        action: "Not considered — already disabled, by a job or by hand, so neither disabled nor mailed again",
        result: "success",
        note: true,
      });
    }
    console.log(`[Engine] ${alreadyDisabled} apps already disabled, ${eligibleApps.length} inactive apps passed age+inactivity thresholds`);

    // fallbackRecipient may be a single address or newline-separated list
    const fallbacks = typeof parameters.fallbackRecipient === "string"
      ? parameters.fallbackRecipient.split(/\r?\n/).map((r) => r.trim()).filter(Boolean)
      : [];

    // For each eligible app: read its owners, which decide whether this job
    // handles it and who is told; then disable the app registration (live
    // mode only), record its deletion date and send one mail per recipient. An app nobody can be told
    // about stays enabled. Disable happens before the mail so its "disabled"
    // wording matches reality; if the disable fails, no mail goes out.
    //
    // Each app produces ONE top-level entry with all owner notifications
    // attached as `children`. This makes the run history scannable per app
    // (instead of a flat list mixing disables and notifications) and lets
    // processedCount reflect the actual number of unique apps touched.
    for (const app of eligibleApps) {
      const appEntry = {
        resourceName: app.displayName || app.appId,
        resourceIdentifier: app.appId,
        action: mode === "live" ? "Disabled app registration" : "[DRY RUN] Would disable app registration",
        result: "success",
        children: [],
      };

      let owners;
      try {
        owners = await fetchAppOwners(app.id, token);
      } catch (err) {
        appEntry.action = "Read app owners";
        appEntry.result = "failed";
        appEntry.error = `Could not read the app's owners, so it was left alone: ${err.message}`;
        results.push(appEntry);
        continue;
      }
      // The other app job's app: no row, it is not this job's to report.
      if ((owners.length === 0) !== forAppsWithoutOwner) continue;

      // Only an enabled owner with a mail address is reachable (spec decision 17b).
      let recipients = owners.filter((o) => o.reachable).map((o) => ({ displayName: o.displayName, mail: o.address }));
      const usedFallback = recipients.length === 0 && fallbacks.length > 0;
      if (usedFallback) {
        recipients = fallbacks.map((fb) => ({
          id: "fallback",
          displayName: "Fallback recipient",
          mail: fb,
          userPrincipalName: fb,
        }));
      }
      if (recipients.length === 0) {
        appEntry.action = forAppsWithoutOwner
          ? "Skipped — nobody to notify: no fallback recipient, so the app stays enabled"
          : "Skipped — nobody to notify: no owner with a mail address and no fallback recipient, so the app stays enabled";
        results.push(appEntry);
        continue;
      }

      if (mode === "live") {
        const disableResult = await disableAppRegistration(
          `https://graph.microsoft.com/beta/applications/${encodeURIComponent(app.id)}`,
          token,
        );
        if (!disableResult.ok) {
          appEntry.action = "Disable app registration";
          appEntry.result = "failed";
          appEntry.error = disableResult.error;
          // Skip notifications for this app — don't lie to owners
          results.push(appEntry);
          continue;
        }
      }

      // The deletion date, recorded before any mail names it (spec decision 7).
      const { deleteOn, error: notRecorded } = recordDisable({
        context,
        mode,
        kind: "app",
        objectId: app.id,
        displayName: app.displayName || app.appId,
        graceDays,
      });
      if (notRecorded) {
        appEntry.action = NOT_RECORDED;
        appEntry.result = "failed";
        appEntry.error = notRecorded;
      }

      for (const owner of recipients) {
        const vars = {
          ...buildInactiveAppVariables(
            app,
            owner,
            senderMailbox,
            parameters.deletionGracePeriodDays,
            parameters.inactivityThresholdDays,
            context.contactBlock,
            context.contacts,
            context.logoBlock,
            context.brandVars
          ),
          // The recorded deletion date; without it the callout that names it is left out.
          deletionDate: deleteOn || "",
          deletionGracePeriodDays: String(graceDays),
          // {{teamName}} — see guest-pending dispatch site above.
          teamName: context.teamName || DEFAULT_TEAM_NAME,
          // {{documentUrl}} / {{faqUrl}} — see guest-pending dispatch above.
          documentUrl: tpl.documentUrl || "",
          faqUrl: tpl.faqUrl || "",
        };
        const subject = renderTemplate(usedFallback ? subjectForFallback(tpl, templateKey) : tpl.subject, vars);
        // Inject the vendor attribution AFTER template substitution —
        // see comment above on the guest-pending dispatch site.
        const body = injectPoweredByFooter(
          renderNotificationTemplate(
            usedFallback ? bodyForFallback(tpl, templateKey, !!deleteOn) : deleteOn ? tpl.body : bodyWithoutDeletion(tpl),
            DEFAULT_ENVELOPE_BODY,
            vars,
          ),
        );

        // Delegate to the shared dispatcher so live sends, test-mode
        // redirects and Dry-Run previews flow through a single code
        // path. Each real/preview recipient becomes its own child row
        // so the run history stays transparent about where every mail
        // actually went.
        const dispatchedChildren = await dispatchNotificationMail({
          ownerLabel: owner.displayName,
          originalRecipient: owner.mail,
          subject,
          body,
          mode,
          context,
          verb: usedFallback ? "Send mail to fallback" : "Send mail to",
        });
        for (const child of dispatchedChildren) {
          appEntry.children.push(child);
        }
      }

      // Roll up child failures into the parent's status so the per-app row
      // reflects "everything went well" vs "something needs attention" at
      // a glance — without forcing the admin to expand every row.
      const anyChildFailed = appEntry.children.some((c) => c.result === "failed");
      if (anyChildFailed && appEntry.result === "success") {
        // Parent disable succeeded but at least one notification failed —
        // treat the row as failed so it surfaces in the partial-status badge.
        appEntry.result = "failed";
      }

      results.push(appEntry);
    }

    // processedCount counts UNIQUE rows the admin sees — notifications
    // nested as children affect the status but do not inflate the count.
    return summarizeRun(results);
  }

  // Safety guard: never let a mutating generic action run against an
  // UNFILTERED result set. A template with no filter step, or an empty
  // `conditions` array (`[].every()` is true → everything matches), would
  // otherwise mutate EVERY object the query returned — a mass delete/patch on
  // the whole collection. Built-in handlers that do their own internal scoping
  // (notify-owners, delete-pending-guest) return earlier and
  // never reach this generic loop. A template can still opt in explicitly with
  // `allowUnfiltered: true` for the rare case where mutating the whole result
  // set is genuinely intended.
  // Only a non-empty `conditions` array counts as "actually filtered". A
  // `filterStep.mode` does NOT: no mode is recognized, so a filter step that
  // carries one instead of conditions narrowed nothing — `filtered` still
  // equals the full query result. Crediting `mode` here would wave exactly
  // that mass-mutation case through, which is what the guard exists to stop.
  const hasEffectiveFilter =
    !!filterStep &&
    Array.isArray(filterStep.conditions) &&
    filterStep.conditions.length > 0;
  const isMutatingAction =
    typeof actionStep.method === "string" &&
    ["POST", "PATCH", "PUT", "DELETE"].includes(actionStep.method.toUpperCase());
  if (isMutatingAction && !hasEffectiveFilter && template.allowUnfiltered !== true) {
    return {
      status: "failed",
      processedCount: 0,
      actions: [{
        resourceName: "System",
        resourceIdentifier: "filter-guard",
        action: "Safety check",
        result: "failed",
        error:
          `Refused to run: this automation would ${actionStep.method} every object its query ` +
          `returns because it has no filter conditions. Add at least one filter condition, or set ` +
          `the template's "allowUnfiltered" flag if mutating the entire result set is truly intended.`,
      }],
    };
  }

  // Handle standard resource-based actions (orphaned-guests, revoke-admin-account-sessions)
  for (const resource of filtered) {
    const result = {
      resourceName: resource.displayName || resource.userPrincipalName || "Unknown",
      resourceIdentifier: resource.mail || resource.userPrincipalName || resource.id,
      action: actionStep.label || actionStep.actionId,
      result: "success",
    };

    if (mode === "live") {
      try {
        const endpoint = actionStep.endpointPattern.replace("{{id}}", resource.id);
        const mutResult = await graphMutate(
          actionStep.method,
          endpoint,
          token,
          actionStep.body
        );
        if (!mutResult.ok) {
          result.result = "failed";
          result.error = `Graph API ${mutResult.status}: ${typeof mutResult.body === "string" ? mutResult.body : JSON.stringify(mutResult.body)}`;
        }
      } catch (err) {
        result.result = "failed";
        result.error = err.message;
      }
    } else {
      // Dry run — record what would happen without executing
      result.action = `[DRY RUN] ${result.action}`;
    }

    results.push(result);
  }

  return summarizeRun(results);
}

module.exports = {
  executeAutomation,
  buildInactiveAppVariables,
  buildDeviceVariables,
  buildGroupVariables,
  buildEnterpriseAppVariables,
  buildUserVariables,
  commonMailVars,
  // Exported for unit tests only — the filter-condition evaluator is pure logic.
  evaluateCondition,
  // Exported for unit tests — the mail's tier badge.
  tierBadgeHtml,
  // Exported for unit tests — the admin-account scope filter and the query step's merge.
  buildAdminAccountSuffixFilters,
  readVerifiedDomainNames,
  expandQueryParams,
  mergeById,
  // Exported for unit tests — both take an injectable engine loader.
  runBaselineDriftReport,
  runPermissionWatch,
  runT0RightsWatch,
  // Exported for unit tests — takes injectable bundle, publisher, picture and PDF modules.
  runTenantDocumentation,
  // Exported for unit tests — takes an injectable bundle and Graph write.
  runHardDeletionProtection,
  // Exported for unit tests — takes an injectable apps reader.
  runAppOwnerAttestation,
  // Exported for unit tests — takes an injectable apps reader and clock.
  runAppCredentialExpiry,
  // Its owner sign-in preflight, computed by server.cjs from the three env ids.
  ownerSignInGap,
  // Exported for unit tests — the exclusion list shared by the app jobs, whose
  // own-app rule the owner endpoints (server.cjs) apply too.
  buildExclusionMatcher,
  // Exported for the integration suite — the fresh reads before a deletion.
  freshGuestPath,
  freshAppPath,
  // The manual "Disable & send notification" mail, whose app no job deletes (server.cjs).
  bodyWithoutDeletion,
  bodyForFallback,
  subjectForFallback,
  // The owner endpoints' live ownership check (server.cjs) — reads only.
  graphGet,
  graphGetAllPages,
  // The Permission Watch template's preview and test send, and the IDemFlow
  // URL rule the settings save shares with the mail (server.cjs).
  renderPermissionWatchSample,
  idemflowBaseUrl,
  // The drift mail's button, for its preview and test send (server.cjs).
  driftOverviewHref,
  // The drift mail's category cards — exported for unit tests.
  buildDriftCategoriesHtml,
  // The attestation templates' preview sample (server.cjs).
  attestationSampleAppList,
  // The credential expiry templates' preview sample (server.cjs).
  credentialSampleList,
};

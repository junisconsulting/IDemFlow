/**
 * Declarative automation templates.
 *
 * Each template describes WHAT an automation does without containing any
 * executable code. The automation engine reads these definitions and
 * translates the steps into Graph API calls at runtime.
 *
 * Template structure:
 *   query    — Graph API GET, possibly with pagination
 *   filter   — client-side conditions applied to the query results
 *   action   — Graph API mutation (PATCH, POST, DELETE) per matched resource
 *
 * Parameters use "{{paramKey}}" substitution and are filled from the
 * automation's saved parameter values at execution time.
 */

/** Built-in templates shipped with the product */
const TEMPLATES = {
  // ── Inactive Guest Cleanup ───────────────────────────────────
  // Disables guest accounts that haven't signed in for X days and
  // notifies the guest's sponsor (manager). After the grace period the
  // same job deletes the accounts it disabled (ADR 0020).
  "inactive-guest-cleanup": {
    id: "inactive-guest-cleanup",
    name: "Inactive Guest Cleanup",
    tier: "t2",
    // Drives the domain-grouping of automations on the Automations page
    // so "Guests", "App Registrations" and "Admin Accounts" group visually
    // even when their templateIds are arbitrary strings. Must match a
    // Resource Type filter option in automationColumns.tsx.
    resourceTypeId: "guest-users",
    // Operational intent — pre-fills the category Select in the
    // deploy dialog and becomes the default `operationalCategory`
    // on the resulting automation. Admins pick exactly one from:
    // lifecycle, monitoring, hygiene, compliance, provisioning.
    // See operationalCategories.ts on the frontend for the labels.
    operationalCategory: "hygiene",
    requiredPermissions: ["User.ReadWrite.All", "AuditLog.Read.All"],
    parameters: [
      {
        key: "inactivityThresholdDays",
        label: "Inactivity threshold (days)",
        description: "Guest accounts inactive for this many days will be disabled, counted from the later of the last sign-in and the acceptance of the invitation, else from the invitation date. Recommendation: 90 days to align with quarterly Access Reviews.",
        type: "number",
        defaultValue: 90,
        min: 7,
        max: 365,
      },
      {
        key: "deletionGracePeriodDays",
        label: "Deletion grace period (days)",
        description: "Days after deactivation before the account is permanently deleted. The sponsor is notified about this deadline. Set to 0 to disable automatic deletion.",
        type: "number",
        defaultValue: 90,
        min: 0,
        max: 365,
      },
      {
        key: "notifySponsor",
        label: "Notify sponsor on deactivation",
        description: "Send an email to the guest's manager (sponsor) when their guest account is disabled. Uses the 'Guest Deactivated' email template from Settings.",
        type: "boolean",
        defaultValue: true,
      },
      {
        key: "fallbackRecipient",
        label: "Fallback recipients",
        description: "Where to send notifications when a guest has no assigned manager. All listed recipients receive the notification. Leave empty to skip notification for unsponsored guests.",
        type: "user-picker",
        defaultValue: "",
      },
    ],
    steps: [
      {
        type: "query",
        endpoint: "/users",
        queryParams: {
          $filter: "userType eq 'Guest'",
          $select: "id,displayName,mail,userPrincipalName,accountEnabled,signInActivity,externalUserStateChangeDateTime,createdDateTime",
          $count: "true",
        },
        headers: { ConsistencyLevel: "eventual" },
      },
      {
        type: "filter",
        conditions: [
          // Only consider currently enabled accounts
          { field: "accountEnabled", operator: "equals", value: true },
          // Must not have been active within the threshold.
          // _inactiveSince is a synthetic marker stamped by the engine: the
          // LATER of MAX(interactive, non-interactive) sign-in and the last
          // change of the invitation state (externalUserStateChangeDateTime,
          // the acceptance), or, for a guest with neither, the account's
          // createdDateTime. The acceptance counts because Microsoft writes a
          // sign-in up to 24 hours late: a guest who accepted yesterday would
          // otherwise count from its creation or from an old sign-in. Gating
          // on this (instead of _effectiveLastSignIn, which is null for
          // never-signed-in accounts) means a genuinely old never-signed-in
          // guest is caught, while one invited moments ago is not. Using MAX
          // of both sign-in signals also prevents false positives on guests
          // whose only recent activity is a background token refresh
          // (Teams/Outlook clients).
          { field: "_inactiveSince", operator: "olderThanDays", paramRef: "inactivityThresholdDays" },
        ],
      },
      {
        type: "action",
        actionId: "disable-and-notify-sponsor",
        label: "Disabled account and notified sponsor",
        method: "PATCH",
        endpointPattern: "/users/{{id}}",
        body: { accountEnabled: false },
        notificationTemplateKey: "guest-deactivated",
      },
    ],
  },

  // ── Pending Guest Cleanup ───────────────────────────────────
  // Deletes guest accounts whose invitation has been in the
  // "PendingAcceptance" state longer than the configured acceptance
  // window, counted from the last change of the invitation state
  // (externalUserStateChangeDateTime, else createdDateTime). After each
  // successful deletion the guest's sponsor — if one is assigned — is
  // notified via the "Guest Pending Invitation Removed" email template
  // so they know they need to re-invite the user if the collaboration
  // is still needed.
  "pending-guest-cleanup": {
    id: "pending-guest-cleanup",
    name: "Pending Guest Cleanup",
    tier: "t2",
    resourceTypeId: "guest-users",
    operationalCategory: "hygiene",
    requiredPermissions: [
      // Delete the guest user + read the sponsors navigation property
      "User.ReadWrite.All",
      "Directory.Read.All",
    ],
    parameters: [
      {
        key: "pendingThresholdDays",
        label: "Acceptance window (days)",
        description:
          "Guest accounts whose invitation has been in 'PendingAcceptance' state for more than this many days " +
          "(counted from the last change of the invitation state, else the creation date) will be deleted. " +
          "Default of 28 days gives invitees four weeks to accept before the account is cleaned up. A re-sent " +
          "invitation does not restart the count, so raise the window if invitations are often re-sent. Set to 0 in Dry Run mode to test the " +
          "automation immediately against a freshly invited guest — any pending guest older than a few " +
          "seconds will match.",
        type: "number",
        defaultValue: 28,
        min: 0,
        max: 365,
      },
      {
        key: "fallbackRecipient",
        label: "Fallback recipients",
        description:
          "Where to send the removal notification when a deleted guest had no sponsor assigned. " +
          "All listed recipients receive the notification. Leave empty to silently skip notifications for unsponsored guests. " +
          "The email content uses the 'Guest Pending Invitation Removed' template from Settings.",
        type: "user-picker",
        defaultValue: "",
      },
    ],
    steps: [
      {
        type: "query",
        endpoint: "/users",
        queryParams: {
          // Narrow at the service side to Guest accounts. The PendingAcceptance
          // sub-filter is applied client-side in the filter step because it
          // reads more naturally for admins reviewing the automation in the
          // detail page ("only match invitations that are still pending").
          $filter: "userType eq 'Guest'",
          $select: "id,displayName,mail,userPrincipalName,externalUserState,externalUserStateChangeDateTime,createdDateTime",
          $count: "true",
        },
        headers: { ConsistencyLevel: "eventual" },
      },
      {
        type: "filter",
        conditions: [
          // Only pending invitations — accepted guests are unrelated to this lifecycle
          { field: "externalUserState", operator: "equals", value: "PendingAcceptance" },
          // The invitation must have been sitting in PendingAcceptance for longer
          // than the configured window. _pendingSince (stamped by the engine) is
          // the last change of the invitation state, else createdDateTime: a guest
          // whose redemption was reset is pending again but keeps its old
          // createdDateTime, its groups and its app assignments (backlog B58).
          { field: "_pendingSince", operator: "olderThanDays", paramRef: "pendingThresholdDays" },
        ],
      },
      {
        // Custom action handled by the engine's "delete-pending-guest-notify-sponsor"
        // branch: deletes the user, resolves their sponsor (first entry on the
        // /sponsors relationship), and sends the "guest-pending-removed" mail
        // template to the sponsor. Skips the mail silently if no sponsor exists
        // and no fallback recipient is configured.
        type: "action",
        actionId: "delete-pending-guest-notify-sponsor",
        label: "Deleted pending guest and notified sponsor",
        templateKey: "guest-pending-removed",
      },
    ],
  },

  // ── App Credential Expiry Notifications ─────────────────────
  // Read-only: mails the owners of app registrations whose client secrets or
  // certificates crossed a reminder day or expired since the previous run of
  // the same mode (runAppCredentialExpiry in automation-engine.cjs).
  "app-credential-expiry": {
    id: "app-credential-expiry",
    name: "App Credential Expiry Notifications",
    tier: "t1",
    resourceTypeId: "app-registrations",
    operationalCategory: "monitoring",
    readOnly: true,
    liveEffect: "mails the owners of app credentials that expire soon or just expired (else the fallback recipients)",
    // Directory.Read.All covers the apps' credentials and the owner fields the
    // reachability rule reads (accountEnabled, otherMails).
    requiredPermissions: ["Directory.Read.All"],
    parameters: [
      {
        key: "reminderDays",
        label: "Reminder days",
        description:
          "How many days before a client secret or certificate expires its owners are reminded, separated by commas. Empty: only a mail when it has expired.",
        type: "text",
        defaultValue: "30, 14, 7, 1",
      },
      {
        key: "fallbackRecipient",
        label: "Fallback recipients",
        description:
          "Where to send the mails about apps without an owner who can be reached by mail: the app has no owners at all, or every owner is a service principal, a disabled account or an account without a mail address. Leave empty to list such apps in the run history only.",
        type: "user-picker",
        defaultValue: "",
      },
    ],
    steps: [
      {
        type: "action",
        actionId: "app-credential-expiry",
        templateKey: "app-credentials-expiring",
      },
    ],
  },

  // ── Inactive App Notifications ─────────────────────────────
  "inactive-app-notifications": {
    id: "inactive-app-notifications",
    name: "Inactive App Lifecycle Notifications",
    tier: "t1",
    resourceTypeId: "app-registrations",
    // Monitors inactivity and notifies owners — primary admin intent
    // is the notification flow, even though the engine also sets
    // isDisabled=true as a lifecycle side effect.
    operationalCategory: "monitoring",
    requiredPermissions: [
      // ReadWrite.All, not ReadUpdate.All: the job deletes the app registrations
      // it disabled once their grace period has passed, and deleting one
      // app-only needs it (ReadWrite.OwnedBy reaches only apps it owns).
      "Application.ReadWrite.All",
      "AuditLog.Read.All",
      "Directory.Read.All",
    ],
    parameters: [
      {
        key: "minAppAgeDays",
        label: "Minimum app age (days)",
        description:
          "Only notify about apps created at least this many days ago. Prevents spamming owners of apps that are still being set up. For a one-time initial cleanup of long-unused apps, 365 is a common starting point.",
        type: "number",
        defaultValue: 90,
        min: 1,
        max: 730,
      },
      {
        key: "inactivityThresholdDays",
        label: "Inactivity threshold (days)",
        description:
          "Apps with no sign-in activity for this many days are considered inactive. 90 suits ongoing lifecycle management; a one-time initial cleanup often starts at 365.",
        type: "number",
        defaultValue: 90,
        min: 7,
        max: 730,
      },
      {
        key: "deletionGracePeriodDays",
        label: "Deletion grace period (days)",
        description:
          "How many days after the notification the app will be permanently deleted. Included in the email so owners know their deadline for reactivation. Default: 90 (3 months). Set to 0 to turn automatic deletion off.",
        type: "number",
        defaultValue: 90,
        min: 0,
        max: 365,
      },
      {
        key: "fallbackRecipient",
        label: "Fallback recipients",
        description:
          "Where to send notifications when no owner of an app has a mail address. All listed recipients receive the notification. Leave empty to leave such apps enabled. Apps without any owner are left to Orphaned App Cleanup.",
        type: "user-picker",
        defaultValue: "",
      },
    ],
    steps: [
      {
        type: "query",
        endpoint: "/applications",
        queryParams: {
          $select: "id,appId,displayName,createdDateTime,signInAudience,isDisabled",
          $top: "999",
        },
      },
      {
        // Pre-filter: only apps created long enough ago. The notify action
        // handler does the final inactivity check after enriching with
        // sign-in activity data.
        type: "filter",
        conditions: [
          { field: "createdDateTime", operator: "olderThanDays", paramRef: "minAppAgeDays" },
        ],
      },
      {
        type: "action",
        actionId: "notify-owners",
        label: "Notified owner",
        templateKey: "inactive-apps-disabled",
      },
    ],
  },

  // ── Orphaned App Cleanup ───────────────────────────────────
  // Deactivates app registrations without any owner (a service principal
  // owner counts as one) whose last sign-in is older than the admin's
  // threshold, and tells the fallback recipients with the
  // "inactive-apps-disabled" notification template from Settings — such an
  // app has no owner to tell. Apps with an owner belong to Inactive App
  // Lifecycle Notifications, so no app is handled by both jobs.
  //
  // Reuses the engine's notify-owners action handler: sign-in activity
  // enrichment (beta servicePrincipalSignInActivities), the owner read,
  // disabling the app registration (isDisabled = true) and the mail.
  "orphaned-app-cleanup": {
    id: "orphaned-app-cleanup",
    name: "Orphaned App Cleanup",
    tier: "t1",
    resourceTypeId: "app-registrations",
    operationalCategory: "hygiene",
    requiredPermissions: [
      // ReadWrite.All, not ReadUpdate.All: the job deletes the app registrations
      // it disabled once their grace period has passed, and deleting one
      // app-only needs it (ReadWrite.OwnedBy reaches only apps it owns).
      "Application.ReadWrite.All",
      "AuditLog.Read.All",
      "Directory.Read.All",
    ],
    parameters: [
      {
        key: "minAppAgeDays",
        label: "Minimum app age (days)",
        description:
          "Only consider apps created at least this many days ago. Protects apps that are still being set up.",
        type: "number",
        defaultValue: 30,
        min: 1,
        max: 730,
      },
      {
        key: "inactivityThresholdDays",
        label: "Last usage older than (days)",
        description:
          "App registrations without any owner and with no sign-in activity for this many days are disabled. " +
          "Apps that have never signed in are included unless 'Include apps that never signed in' is turned off.",
        type: "number",
        defaultValue: 180,
        min: 1,
        max: 730,
      },
      {
        key: "deletionGracePeriodDays",
        label: "Deletion grace period (days)",
        description:
          "How many days after the deactivation the app will be permanently deleted. Included in the email so the recipients know the deadline for reactivation. Default: 90 (3 months). Set to 0 to turn automatic deletion off.",
        type: "number",
        defaultValue: 90,
        min: 0,
        max: 365,
      },
      {
        key: "createdBeforeDate",
        label: "Created on or before",
        description:
          "Only consider apps created on or before this date. Protects against catching very new apps " +
          "that have not had time to be used yet. Leave empty to skip the creation-date check.",
        type: "date",
        defaultValue: "",
      },
      {
        key: "includeNeverSignedIn",
        label: "Include apps that never signed in",
        description:
          "When enabled, apps with no sign-in activity at all are treated as orphaned. " +
          "Turn off if you only want to act on apps that DID sign in but stopped doing so.",
        type: "boolean",
        defaultValue: true,
      },
      {
        key: "fallbackRecipient",
        label: "Fallback owners",
        description:
          "Who is told when an app is disabled: the apps this job handles have no owner to tell. " +
          "All listed recipients receive the notification. Without a recipient no app is disabled.",
        type: "user-picker",
        defaultValue: "",
      },
      {
        key: "excludedApps",
        label: "Excluded apps",
        description:
          "Apps to protect from cleanup — useful for Entra-managed app registrations and " +
          "business-critical custom apps. The frontend exposes a typeahead picker that searches " +
          "the tenant's app registrations and stores each pick by appId for precise matching. " +
          "Stored as newline-separated appId GUIDs (exact match). Excluded apps appear in the " +
          "run history with a 'Protected' note.",
        type: "app-picker",
        defaultValue: "",
      },
    ],
    steps: [
      {
        type: "query",
        endpoint: "/applications",
        queryParams: {
          $select: "id,appId,displayName,createdDateTime,signInAudience,isDisabled",
          $top: "999",
        },
      },
      {
        // No pre-filter: the notify-owners handler applies the minimum age,
        // the inactivity threshold and the owner rule after enriching each
        // app with its last sign-in.
        type: "filter",
        conditions: [],
      },
      {
        type: "action",
        actionId: "notify-owners",
        label: "Notified owner",
        templateKey: "inactive-apps-disabled",
      },
    ],
  },

  // ── Revoke Inactive Admin Account Sessions ─────────────────
  "revoke-admin-account-sessions": {
    id: "revoke-admin-account-sessions",
    name: "Revoke Inactive Admin Account Sessions",
    tier: "t0",
    resourceTypeId: "admin-accounts",
    // Primary intent is T0 compliance — break-glass accounts should
    // never have long-lived sessions. Pick compliance over hygiene
    // here because the audit framing matters more than the cleanup
    // mechanics for this highly privileged account class.
    operationalCategory: "compliance",
    requiredPermissions: ["User.ReadWrite.All", "AuditLog.Read.All"],
    parameters: [
      {
        key: "inactiveDaysThreshold",
        label: "Inactivity threshold (days)",
        description: "Revoke sessions for admin accounts that have not signed in for this many days.",
        type: "number",
        defaultValue: 14,
        min: 1,
        max: 90,
      },
    ],
    steps: [
      {
        type: "query",
        endpoint: "/users",
        queryParams: {
          // Admin accounts are identified by the tenant-configured UPN
          // suffix list (Settings → Governance → Naming Conventions). The
          // engine expands the placeholder at execute time so a later
          // suffix change applies on the next run without re-saving.
          $filter: "{{__adminAccountSuffixFilter__}}",
          $select: "id,displayName,userPrincipalName,accountEnabled,signInActivity",
          $count: "true",
        },
        headers: { ConsistencyLevel: "eventual" },
      },
      {
        type: "filter",
        conditions: [
          { field: "accountEnabled", operator: "equals", value: true },
          // See enrichUsersWithEffectiveSignIn() in automation-engine.cjs.
          // For admin accounts we use the effective sign-in so a cached
          // refresh token burning in the background still counts as
          // "recently used" — which for a break-glass account is what we
          // want to detect as well: revoking an account whose tokens are
          // being actively consumed would terminate a live admin session.
          { field: "_effectiveLastSignIn", operator: "olderThanDays", paramRef: "inactiveDaysThreshold" },
        ],
      },
      {
        type: "action",
        actionId: "revoke-sessions",
        label: "Revoked refresh tokens",
        method: "POST",
        endpointPattern: "/users/{{id}}/revokeSignInSessions",
        body: null,
      },
    ],
  },

  // ── Baseline Drift Report ──────────────────────────────────
  // Runs the desired-state verify of every baseline category against the
  // tenant and mails fixed recipients when the result CHANGED since the
  // previous run. Read-only: the bundled engine cannot write, so Live only
  // means "the real recipients get the mail". Needs the backend's own
  // identity — in delegated mode there is nothing to schedule it with, and
  // Run Now would request these permissions as delegated scopes the SPA
  // app registration does not carry.
  "baseline-drift-report": {
    id: "baseline-drift-report",
    name: "Baseline Drift Report",
    // Reads and reports on the T0 control plane (Conditional Access, PIM,
    // tenant authorization policy); the mail itself describes T0 posture.
    tier: "t0",
    resourceTypeId: "tenant-configuration",
    operationalCategory: "monitoring",
    readOnly: true,
    requiresBackendIdentity: true,
    // A changed setting should be heard within minutes: it may run every 15
    // minutes, and a new job starts hourly (spec drift-signal, decisions 13-14).
    allowQuarterHourly: true,
    defaultSchedule: { frequency: "hourly", everyHours: 1, timeUtc: 0 },
    // Least-privileged APPLICATION permissions for every read the verify
    // makes (Microsoft Learn, checked 2026-09-24). Directory.Read.All is
    // not needed: User.Read.All covers the break-glass account lookups.
    // The first four also read /organization (the tenant's name for the mail),
    // although Microsoft names Organization.Read.All (verified live 2026-11-30).
    requiredPermissions: [
      "Policy.Read.All",
      "Policy.Read.AuthenticationMethod",
      "User.Read.All",
      "RoleManagementPolicy.Read.Directory",
      "GroupSettings.Read.All",
    ],
    parameters: [
      {
        key: "recipients",
        label: "Recipients",
        description:
          "Who receives the report when the result changes. Use a team mailbox or the admins' office addresses — dedicated admin accounts have no mailbox.",
        type: "user-picker",
        defaultValue: "",
      },
    ],
    steps: [
      {
        type: "action",
        actionId: "baseline-drift-report",
        templateKey: "baseline-drift-changed",
      },
    ],
  },

  // ── T0 Rights Watch ────────────────────────────────────────
  // The ready-made core job (ADR 0022, spec t0-rights-watch): Permission
  // Watch's run over every T0 Entra role and T0 Microsoft Graph application
  // permission of IDemFlow's tier data, read anew on every run, so it has
  // no rights parameter. Same mail, same read-only bundle; besides the mail
  // every successful run stores its new holders for the start page.
  "t0-rights-watch": {
    id: "t0-rights-watch",
    name: "T0 Rights Watch",
    tier: "t0",
    resourceTypeId: "tenant-configuration",
    operationalCategory: "monitoring",
    readOnly: true,
    requiresBackendIdentity: true,
    // A new Global Administrator should be heard within minutes (decision 7).
    allowQuarterHourly: true,
    defaultSchedule: { frequency: "quarterHourly", timeUtc: 0 },
    // Permission Watch's five (see there): delegated grants, which this job
    // does not read, fall under Directory.Read.All, so none drops (decision 8).
    // Plus the app consent policies of custom roles (ADR 0025): without it
    // those roles read Unknown and the run names the gap instead of failing.
    requiredPermissions: [
      "Directory.Read.All",
      "RoleManagement.Read.Directory",
      "PrivilegedEligibilitySchedule.Read.AzureADGroup",
      "PrivilegedAssignmentSchedule.Read.AzureADGroup",
      "AuditLog.Read.All",
      "Policy.Read.PermissionGrant",
    ],
    parameters: [
      {
        key: "recipients",
        label: "Recipients",
        description:
          "Who is told when someone new gets a T0 role or a T0 Microsoft Graph application permission. Use a team mailbox or the admins' office addresses — dedicated admin accounts have no mailbox.",
        type: "user-picker",
        defaultValue: "",
      },
    ],
    steps: [
      {
        type: "action",
        actionId: "t0-rights-watch",
        templateKey: "permission-watch",
      },
    ],
  },

  // ── Permission Watch ───────────────────────────────────────
  // A scheduled Permission Check: re-reads who holds the watched API
  // permissions and Entra roles, and mails the responsible people about
  // every holder that was not there the run before. Read-only, like the
  // drift report — the bundled engine refuses anything but a read, so Live
  // only means "the real recipients get the mail". One instance per watch:
  // each has its own rights, recipients and interval.
  "permission-watch": {
    id: "permission-watch",
    name: "Permission Watch",
    // Watches and names the holders of T0 rights; the mail is a list of
    // who can take over the tenant.
    tier: "t0",
    resourceTypeId: "tenant-configuration",
    operationalCategory: "monitoring",
    readOnly: true,
    requiresBackendIdentity: true,
    // A watch is an alert: a day-late T0 grant is a weak alert. The deploy
    // page pre-selects this; the admin can pick any other schedule.
    defaultSchedule: { frequency: "hourly", everyHours: 4, timeUtc: 0 },
    // An alert may also run every 15 minutes (spec drift-signal, decision 13).
    allowQuarterHourly: true,
    // APPLICATION permissions for every read of the Permission Check plus
    // the watch's own (Microsoft Learn, checked 2026-09-30):
    //  - Directory.Read.All: POST /directoryObjects/getByIds has no
    //    least-privileged alternative; it also covers service principals,
    //    applications, their owners, group members and delegated grants
    //  - RoleManagement.Read.Directory: role assignments, PIM eligibility
    //    and assignment schedule instances (activations)
    //  - PrivilegedEligibilitySchedule.Read.AzureADGroup: PIM for Groups
    //    eligibility of the groups that hold a watched role
    //  - PrivilegedAssignmentSchedule.Read.AzureADGroup: PIM for Groups
    //    activations of those groups, so an activation is not a new grant
    //  - AuditLog.Read.All: who granted a new right (best effort; missing,
    //    the mail says so instead of failing)
    // tests/integration pins the exact list against a live app-only token.
    requiredPermissions: [
      "Directory.Read.All",
      "RoleManagement.Read.Directory",
      "PrivilegedEligibilitySchedule.Read.AzureADGroup",
      "PrivilegedAssignmentSchedule.Read.AzureADGroup",
      "AuditLog.Read.All",
    ],
    parameters: [
      {
        key: "rights",
        label: "Watched rights",
        description:
          "The API permissions and Entra roles to watch. Each entry is one API with a set of its permissions, or a set of roles — add as many as the people you notify are responsible for.",
        type: "rights-picker",
        defaultValue: "[]",
      },
      {
        key: "recipients",
        label: "Recipients",
        description:
          "Who is told when a watched right gets a new holder. Use a team mailbox or the office addresses of the people responsible — dedicated admin accounts have no mailbox.",
        type: "user-picker",
        defaultValue: "",
      },
    ],
    steps: [
      {
        type: "action",
        actionId: "permission-watch",
        templateKey: "permission-watch",
      },
    ],
  },

  // ── Tenant Documentation ───────────────────────────────────
  // Renders the home tenant's baseline snapshot as wiki pages and commits
  // them into the customer's Azure DevOps or GitHub repository, only when a page
  // changed: the repository's history is the record of every configuration
  // change (spec .scratch/tenant-documentation, ADRs 0015, 0016). Nothing in
  // the tenant changes; Live means "commit to the repository". It mails its
  // recipients only when a run fails and once when it works again.
  "tenant-documentation": {
    id: "tenant-documentation",
    name: "Tenant Documentation",
    // Writes the T0 configuration (CA, PIM, authentication methods) to a
    // system outside the tenant.
    tier: "t0",
    resourceTypeId: "tenant-configuration",
    operationalCategory: "compliance",
    readOnly: true,
    requiresBackendIdentity: true,
    liveEffect: "commits the documentation to your repository; mails its recipients only when a run fails or recovers",
    defaultSchedule: { frequency: "daily", timeUtc: 3 },
    // The drift report's reads, with Directory.Read.All for the one getByIds
    // that names the CA policies' users and groups (spec 6). It also covers
    // the group settings, so GroupSettings.Read.All is not needed here.
    requiredPermissions: [
      "Policy.Read.All",
      "Policy.Read.AuthenticationMethod",
      "User.Read.All",
      "RoleManagementPolicy.Read.Directory",
      "Directory.Read.All",
    ],
    parameters: [
      {
        key: "repositoryUrl",
        label: "Repository URL",
        description:
          "The Git repository the documentation is committed to. Azure DevOps: https://dev.azure.com/<organization>/<project>/_git/<repository> (a project wiki is <project>.wiki); the backend identity needs Basic access and Contribute on it. GitHub: https://github.com/<owner>/<repository>; the GitHub App from Settings needs Contents: Read and write on it.",
        type: "text",
        defaultValue: "",
      },
      {
        key: "branch",
        label: "Branch",
        description:
          "The branch to commit to; empty means the repository's default branch. A branch that is set must exist: it is not created. An Azure DevOps project wiki uses wikiMain.",
        type: "text",
        defaultValue: "",
      },
      {
        key: "folder",
        label: "Target folder",
        description:
          "The folder the job owns: every run rewrites it and deletes pages it no longer generates. The home page is written beside it as <folder>.md on Azure DevOps and inside it as README.md on GitHub.",
        type: "text",
        defaultValue: "Tenant-Documentation",
      },
      {
        // Start page spec 1: on for a new job.
        key: "startPage",
        label: "Write the repository start page (README.md)",
        description:
          "Replaces the README.md at the repository root with the documentation's start page, so it is the first thing the repository shows; the old README.md stays in the Git history. Not offered for an Azure DevOps project wiki, whose home page already is the start page.",
        type: "boolean",
        defaultValue: true,
      },
      {
        // Anthropic key spec 2–4: the job pages show only the chosen provider's fields.
        key: "illustrations",
        label: "Illustrations",
        description:
          "Who draws one explanatory picture per page. Claude on Microsoft Foundry runs on your own Foundry resource, signed in with the backend identity or a Foundry API key. Claude by Anthropic needs an API key under Settings → Connection → Claude for illustrations, and sends each page's design settings (no names or IDs) to Anthropic, which may process them outside the EU and keeps them up to 30 days. Off: the pages carry tables only.",
        type: "select",
        options: [
          { value: "off", label: "Off" },
          { value: "foundry", label: "Claude on Microsoft Foundry" },
          { value: "anthropic", label: "Claude by Anthropic" },
        ],
        defaultValue: "off",
      },
      {
        key: "foundryEndpoint",
        label: "Foundry endpoint",
        description: "https://<resource>.services.ai.azure.com",
        type: "text",
        defaultValue: "",
      },
      {
        key: "foundryDeployment",
        label: "Foundry deployment",
        description: "The name of the Claude deployment on that endpoint.",
        type: "text",
        defaultValue: "",
      },
      {
        // Foundry key spec 6, 7: chosen explicitly, never switched by a stored key.
        key: "foundryAuth",
        label: "Foundry authentication",
        description:
          "Backend identity: needs the role Cognitive Services User on the Foundry resource, nothing is stored. API key: the Foundry API key under Settings → Connection → Claude for illustrations.",
        type: "select",
        options: [
          { value: "identity", label: "Backend identity" },
          { value: "apiKey", label: "API key" },
        ],
        defaultValue: "identity",
      },
      {
        key: "anthropicModel",
        label: "Anthropic model",
        description: "The Claude model ID, for example claude-opus-5-5. Anthropic retires models with at least 60 days' notice; then enter the newer one here.",
        type: "text",
        defaultValue: "claude-opus-5-5",
      },
      {
        key: "generatePdf",
        label: "Generate PDF",
        description: "Also commit one PDF of the whole documentation, rebuilt whenever a page changes. It is never mailed.",
        type: "boolean",
        defaultValue: false,
      },
      {
        key: "recipients",
        label: "Recipients",
        description:
          "Who is told when a run fails and when it works again — not about documentation changes, which the commits record. Use a team mailbox or the admins' office addresses.",
        type: "user-picker",
        defaultValue: "",
      },
    ],
    steps: [
      {
        type: "action",
        actionId: "tenant-documentation",
        templateKey: "tenant-documentation-status",
      },
    ],
  },

  // ── Hard Deletion Protection for T0/T1 Objects ─────────────
  // Sets Hard Deletion Protection on the T0 and T1 objects T0 Protection
  // lists and nothing else (ADR 0031, spec hard-deletion-protection-job):
  // never the protection group, never isAssignableToRole. The reads and the
  // selection run in the read-only bundle; the one write, a PATCH per object,
  // runs in the engine behind Live (runHardDeletionProtection). Backend
  // identity only: the write must not depend on who clicked Run Now.
  "hard-deletion-protection": {
    id: "hard-deletion-protection",
    name: "Hard Deletion Protection for T0/T1 Objects",
    tier: "t0",
    resourceTypeId: "tenant-configuration",
    operationalCategory: "compliance",
    requiresBackendIdentity: true,
    liveEffect: "Sets Hard Deletion Protection on the selected objects. It cannot be undone.",
    defaultSchedule: { frequency: "daily", timeUtc: 3 },
    // T0 Protection's app-only reads (directory, CA policies, role assignments
    // and PIM eligibility, custom roles and their consent policies) plus the
    // write, which can only switch the protection on (spec decision 34).
    requiredPermissions: [
      "Directory.Read.All",
      "Policy.Read.All",
      "RoleManagement.Read.Directory",
      "PrivilegedEligibilitySchedule.Read.AzureADGroup",
      "Policy.Read.PermissionGrant",
      "HardDeletionSetting.ReadWrite.Enable",
    ],
    parameters: [
      { key: "includeT0", label: "T0 objects", description: "Protect the T0 objects T0 Protection lists.", type: "boolean", defaultValue: true },
      {
        key: "includeT1",
        label: "T1 objects",
        description: "Protect the T1 admin accounts and T1 apps T0 Protection lists.",
        type: "boolean",
        defaultValue: true,
      },
      { key: "users", label: "Users", description: "Admin accounts.", type: "boolean", defaultValue: true },
      { key: "groups", label: "Groups", description: "Groups that hold T0 rights.", type: "boolean", defaultValue: true },
      { key: "applications", label: "App registrations", description: "App registrations in this tenant.", type: "boolean", defaultValue: true },
      { key: "servicePrincipals", label: "Service principals", description: "Enterprise applications.", type: "boolean", defaultValue: true },
      {
        key: "recipients",
        label: "Recipients",
        description:
          "Who is told, with counts per object type, when a Live run protected an object or failed. Use a team mailbox or the admins' office addresses — dedicated admin accounts have no mailbox.",
        type: "user-picker",
        defaultValue: "",
      },
    ],
    steps: [
      {
        type: "action",
        actionId: "hard-deletion-protection",
        templateKey: "hard-deletion-protection",
      },
    ],
  },

  // ── App Owner Attestation ──────────────────────────────────
  // Asks the owners of every app registration, every few months, whether
  // their apps are still needed. Each owner gets one mail listing all the
  // apps they own and answers in IDemFlow; apps without an owner who can be
  // asked go to the identity team as a list. Owners who do not answer are
  // reminded, and an app nobody confirms is deactivated the day after the
  // deadline — any owner can reactivate it in Microsoft Entra.
  //
  // Not `readOnly`: deactivating apps nobody confirms is part of the job.
  // Not `requiresBackendIdentity`: that would disable Run Now and with it the
  // delegated Dry Run — the engine branch refuses a delegated LIVE run
  // itself. Runs daily (the deploy page's default), because each run only
  // sends what is due that day.
  "app-owner-attestation": {
    id: "app-owner-attestation",
    name: "App Owner Attestation",
    tier: "t1",
    resourceTypeId: "app-registrations",
    operationalCategory: "lifecycle",
    // Application.ReadWrite.All: the deactivation (isDisabled) of unconfirmed
    // apps. ReadUpdate.All would do (verified live 2026-10-21), but the backend
    // identity holds ReadWrite.All for the app cleanup jobs' deletions, and one
    // identity holds one of the two. Directory.Read.All: every app with its
    // owners, and the owners' accountEnabled and otherMails.
    requiredPermissions: ["Application.ReadWrite.All", "Directory.Read.All"],
    parameters: [
      {
        key: "campaignIntervalMonths",
        label: "Campaign interval (months)",
        description:
          "How often owners are asked. The next campaign starts this many months after the previous one; a changed value applies from the next campaign.",
        type: "number",
        defaultValue: 6,
        min: 1,
        max: 24,
      },
      {
        key: "responseDeadlineDays",
        label: "Response deadline (days)",
        description:
          "Days owners have to answer, counted from the campaign start. It must end at least two days before the next campaign starts; a changed value applies from the next campaign.",
        type: "number",
        defaultValue: 30,
        min: 1,
      },
      {
        key: "reminderDays",
        label: "Reminder days",
        description:
          "Days after the campaign start on which owners who have not answered are reminded. Whole numbers below the response deadline, separated by commas; empty sends no reminders. A changed value applies from the next campaign.",
        type: "text",
        defaultValue: "7, 14",
      },
      {
        key: "deactivateWhenNoAnswer",
        label: "Deactivate when nobody answers",
        description:
          "On: an app that no owner confirms is deactivated the day after the deadline, and its owners are told how to reactivate it. Off: such apps are only reported to the identity team. Switching it off also stops deactivation in a running campaign; switching it on applies from the next campaign. Apps without an owner who can be asked are never deactivated.",
        type: "boolean",
        defaultValue: true,
      },
      {
        key: "excludedApps",
        label: "Excluded apps",
        description:
          "Apps the campaigns never ask about — for example Microsoft-managed or business-critical app registrations. Stored as newline-separated appId GUIDs (exact match). Excluded apps appear in the run history with a 'Protected' note.",
        type: "app-picker",
        defaultValue: "",
      },
      {
        key: "fallbackRecipient",
        label: "Identity team",
        description:
          "Who receives the list of apps that have no owner who can be reached by mail: the app has no owners at all, or every owner is a service principal, a disabled account or an account without a mail address. Use a team mailbox or the admins' office addresses.",
        type: "user-picker",
        defaultValue: "",
      },
    ],
    steps: [
      {
        type: "action",
        actionId: "app-owner-attestation",
        templateKey: "app-attestation-start",
      },
    ],
  },
};

/** Get a built-in template by id; undefined when the id is unknown. */
function getTemplate(templateId) {
  // hasOwn: an id like "constructor" must not resolve to Object.prototype's.
  return Object.hasOwn(TEMPLATES, templateId) ? TEMPLATES[templateId] : undefined;
}

/** Get template metadata (without steps) for API responses */
function getTemplateSummaries() {
  /** One projection per template: everything the UI needs, without `steps`. */
  const summarize = (t) => ({
    id: t.id,
    name: t.name,
    tier: t.tier,
    // Surfaced so the Automations page can group rows by the target
    // resource (Guests / Apps / Admin Accounts / ...) without duplicating the
    // mapping on the frontend.
    resourceTypeId: t.resourceTypeId,
    // Default operational category — the deploy dialog pre-fills
    // from this, admins can override per automation.
    operationalCategory: t.operationalCategory,
    requiredPermissions: t.requiredPermissions,
    parameters: t.parameters || [],
    // Behaviour flags the UI copy depends on: a read-only template's Live
    // mode changes nothing in the tenant, and a backend-identity template
    // cannot run with the admin's delegated token.
    readOnly: t.readOnly === true,
    requiresBackendIdentity: t.requiresBackendIdentity === true,
    // Whether the schedule picker offers "Every 15 minutes".
    allowQuarterHourly: t.allowQuarterHourly === true,
    // What Live does for a read-only template whose Live is not "mail the recipients".
    liveEffect: t.liveEffect,
    // The schedule the deploy page pre-selects; absent = the page default.
    defaultSchedule: t.defaultSchedule,
  });

  return Object.values(TEMPLATES).map(summarize);
}

module.exports = {
  getTemplate,
  getTemplateSummaries,
};

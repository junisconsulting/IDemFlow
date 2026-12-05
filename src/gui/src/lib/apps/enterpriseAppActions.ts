/**
 * Which row actions an enterprise app offers, why an unavailable one is
 * greyed out, the HideApp tag update, and the wording of the live assignment
 * count.
 *
 * Pure, so every cell of the availability table is unit-tested.
 */
import type { AppType } from "@/lib/apps/appType";
import type { EnterpriseApp } from "@/types/enterpriseApp";

/** The tag that hides an app from My Apps, written exactly as Microsoft does. */
const HIDE_APP_TAG = "HideApp";

/** Is the app hidden from users (its service principal carries `HideApp`)? */
export function isHiddenFromUsers(tags: readonly string[]): boolean {
  return tags.includes(HIDE_APP_TAG);
}

/**
 * The complete tag list to write back: only `HideApp` added or removed, every
 * other tag kept in its order, no duplicate.
 */
export function withHideAppTag(tags: readonly string[], hidden: boolean): string[] {
  const others = tags.filter((t) => t !== HIDE_APP_TAG);
  return hidden ? [...others, HIDE_APP_TAG] : others;
}

export type EnterpriseAppAction =
  | "requireAssignment"
  | "stopRequiringAssignment"
  | "hide"
  | "show"
  | "disable"
  | "enable"
  | "delete"
  | "deleteAndNotify";

const NO_USER_SIGN_IN = "Managed identities have no user sign-in.";

/** Decision 6: why "Show to users" cannot work for an own-tenant app whose registration carries the tag. */
const HIDE_TAG_FROM_REGISTRATION =
  "The HideApp tag comes from the app registration, so removing it here would not show the app.";
const MANAGED_ON_AZURE_RESOURCE = "A managed identity is managed on its Azure resource.";
/** Disabling IDemFlow's own app would cut IDemFlow off from the tenant (B47). */
const OWN_APP = "IDemFlow's own app — manage it in Microsoft Entra.";
/** Before the backend has said which apps are IDemFlow's own, no app may be taken for a foreign one. */
const OWN_APPS_UNKNOWN = "Waiting for IDemFlow's settings: its own apps are not known yet.";

/**
 * The reason Disable and Delete are blocked: an own app, or own apps not known
 * (`null`), then worded by `configHold` (useSettings), which says why the
 * settings are not read: still loading, or the backend's refusal.
 */
export function ownAppReason(isOwnApp: boolean | null, configHold: string | null): string | undefined {
  if (isOwnApp === null) return configHold ?? OWN_APPS_UNKNOWN;
  return isOwnApp ? OWN_APP : undefined;
}

/** Decision 5: the reason an action group is greyed out per app type; absent = available. */
const UNAVAILABLE: Record<"assignment" | "visibility" | "enabled" | "delete", Partial<Record<AppType, string>>> = {
  assignment: { managedIdentity: NO_USER_SIGN_IN },
  visibility: {
    microsoft: "Microsoft documents hiding for non-Microsoft apps only.",
    managedIdentity: NO_USER_SIGN_IN,
  },
  enabled: {
    microsoft: "Microsoft first-party apps are managed by Microsoft.",
    managedIdentity: MANAGED_ON_AZURE_RESOURCE,
  },
  delete: {
    myOrg: "Delete it on App Registrations — that removes the registration and this enterprise app together.",
    microsoft: "Microsoft first-party apps cannot be deleted.",
    managedIdentity: MANAGED_ON_AZURE_RESOURCE,
  },
};

/** Attach `disabledReason` only when there is one, so available items carry no key. */
function item(action: EnterpriseAppAction, reason: string | undefined): { action: EnterpriseAppAction; disabledReason?: string } {
  return reason ? { action, disabledReason: reason } : { action };
}

/**
 * The row menu's app actions in menu order, each in the one direction that
 * changes something (decision 7), greyed out with its reason where the app
 * type does not allow it (5), where the HideApp tag comes from the app
 * registration (6; `undefined` = not known, so not greyed), where mail
 * needs the IDemFlow Admin role (18), or, for Require assignment, Disable and
 * Delete, where the app is IDemFlow's own.
 */
export function enterpriseAppActions(
  app: Pick<EnterpriseApp, "appType" | "assignmentRequired" | "tags" | "accountEnabled" | "applicationHasHideTag">,
  ctx: { isIdemflowAdmin: boolean; isOwnApp: boolean | null; configHold: string | null },
): Array<{ action: EnterpriseAppAction; disabledReason?: string }> {
  const type = app.appType;
  const hidden = isHiddenFromUsers(app.tags);
  const showReason = app.applicationHasHideTag === true ? HIDE_TAG_FROM_REGISTRATION : undefined;
  const deleteReason = UNAVAILABLE.delete[type] ?? ownAppReason(ctx.isOwnApp, ctx.configHold);
  return [
    // Requiring assignment on IDemFlow's own app locks out everyone not assigned, app owners on the Self-Service app included.
    item(
      app.assignmentRequired ? "stopRequiringAssignment" : "requireAssignment",
      UNAVAILABLE.assignment[type] ?? (app.assignmentRequired ? undefined : ownAppReason(ctx.isOwnApp, ctx.configHold)),
    ),
    item(hidden ? "show" : "hide", UNAVAILABLE.visibility[type] ?? (hidden ? showReason : undefined)),
    item(
      app.accountEnabled ? "disable" : "enable",
      UNAVAILABLE.enabled[type] ?? (app.accountEnabled ? ownAppReason(ctx.isOwnApp, ctx.configHold) : undefined),
    ),
    item("delete", deleteReason),
    item(
      "deleteAndNotify",
      deleteReason ?? (ctx.isIdemflowAdmin ? undefined : "Sending mail needs the IDemFlow Admin role."),
    ),
  ];
}

/**
 * Wording of the live assignment count in the "Require assignment" dialog
 * (decisions 8, 9). `null` = the read failed, which is never shown as 0.
 */
export function assignmentCountSummary(count: number | null): {
  text: string;
  severity: "info" | "danger" | "unknown";
} {
  if (count === null) return { text: "The assignments could not be read.", severity: "unknown" };
  if (count === 0)
    return { text: "Nobody is assigned to this app: practically nobody can sign in any more.", severity: "danger" };
  if (count === 1) return { text: "1 user, group or service principal is assigned.", severity: "info" };
  return { text: `${count} users, groups and service principals are assigned.`, severity: "info" };
}

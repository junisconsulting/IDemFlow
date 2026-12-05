/**
 * Application permissions of the backend identity — what the deployed
 * automations need versus what the identity's token actually carries.
 *
 * The backend identity (Notifications & Communication → Sending) runs every
 * scheduled automation and sends the mail, with no signed-in user. Without
 * this comparison a missing permission only surfaces as a 403 in a run's
 * history, after the fact, and an over-privileged identity is invisible.
 */

import { applicationPermissionTier, MICROSOFT_GRAPH_APP_ID } from "@/lib/tiering/roleTiering";
import type { Tier } from "@/lib/tiers";

/** One permission some deployed automation needs */
export interface RequiredPermissionRow {
  permission: string;
  /** Names of the deployed automations that need it */
  neededBy: string[];
  /**
   * `granted-broader`: not granted by name, but its ReadWrite sibling is
   * (`User.ReadWrite.All` covers `User.Read.All`).
   */
  status: "granted" | "granted-broader" | "missing";
  /** The granted permission that covers a `granted-broader` row */
  coveredBy?: string;
  /** `granted-broader` only: no deployed automation needs `coveredBy` itself, so it can be swapped for this one */
  broaderThanNeeded?: boolean;
  /** null = Unclassified. */
  tier: Tier | null;
}

/** One granted permission no deployed automation needs, but an IDemFlow template does */
export interface PreparedPermissionRow {
  permission: string;
  /** null = Unclassified. */
  tier: Tier | null;
  /** Names of the templates that need it, none of them deployed */
  preparedFor: string[];
}

/** One granted permission no automation template needs at all */
export interface ExtraPermissionRow {
  permission: string;
  /** null = Unclassified. */
  tier: Tier | null;
  /** Set when holding this permission is a problem in itself */
  warning?: string;
}

export interface BackendPermissionComparison {
  required: RequiredPermissionRow[];
  /** Granted for a template not deployed yet — e.g. by the setup script, ahead of the job */
  prepared: PreparedPermissionRow[];
  /** Granted, and no template needs it: only this widens the identity for nothing */
  extra: ExtraPermissionRow[];
  /**
   * Deployed automations whose template could not be resolved (template
   * list failed to load, or the job's template no longer exists). While any
   * exist the required list is incomplete, so `prepared` and `extra` must
   * not be read as "not in use".
   */
  unresolved: string[];
}

/**
 * The one permission whose mere presence on the backend identity undermines
 * a control IDemFlow relies on: the Exchange RBAC scope of the sender mailbox.
 */
const MAIL_SEND_WARNING =
  "Lets this identity send mail as ANY mailbox in the tenant. IDemFlow sends through Exchange Online RBAC scoped to the notification mailbox, and Entra-consented permissions add up with that scope — so this permission silently voids it. Remove it.";

/** Order used for the extra list: most privileged first, unclassified last */
const TIER_ORDER: Record<Tier, number> = { t0: 0, t1: 1, t2: 2 };

/**
 * Tier of a backend permission. The token is issued for Microsoft Graph, so
 * every name in its roles claim is a Graph application permission — the claim
 * carries names only, so the lookup is by name within Microsoft Graph.
 */
function tierOf(permission: string): Tier | null {
  // The API is known (Microsoft Graph), so the lookup never answers unknown.
  return applicationPermissionTier(MICROSOFT_GRAPH_APP_ID, { name: permission }) ?? null;
}

/**
 * Compare the deployed automations' needs with the granted permissions.
 *
 * shortcut: only the ReadWrite sibling counts as covering a read or an
 * update (`.Read.` / `.ReadUpdate.` → `.ReadWrite.`). Microsoft
 * documents broader alternatives per endpoint (Directory.Read.All covers
 * some reads, not others), so guessing them would report "granted" for a
 * read that then fails. A permission covered some other way shows as
 * missing here while the run succeeds — the run history is the proof.
 */
export function compareBackendPermissions(
  granted: readonly string[],
  automations: ReadonlyArray<{ name: string; templateId: string }>,
  templates: ReadonlyArray<{ id: string; name: string; requiredPermissions: readonly string[] }>,
): BackendPermissionComparison {
  const grantedSet = new Set(granted);
  const neededBy = new Map<string, string[]>();
  const unresolved: string[] = [];
  for (const automation of automations) {
    const template = templates.find((t) => t.id === automation.templateId);
    if (!template) unresolved.push(automation.name);
    for (const permission of template?.requiredPermissions ?? []) {
      neededBy.set(permission, [...(neededBy.get(permission) ?? []), automation.name]);
    }
  }

  const coveringUsed = new Set<string>();
  const required: RequiredPermissionRow[] = [...neededBy.keys()].sort().map((permission) => {
    const row = {
      permission,
      neededBy: [...new Set(neededBy.get(permission))].sort(),
      tier: tierOf(permission),
    };
    if (grantedSet.has(permission)) return { ...row, status: "granted" };
    const sibling = permission.replace(/\.Read(Update)?\./, ".ReadWrite.");
    if (sibling !== permission && grantedSet.has(sibling)) {
      coveringUsed.add(sibling);
      return { ...row, status: "granted-broader", coveredBy: sibling, broaderThanNeeded: !neededBy.has(sibling) };
    }
    return { ...row, status: "missing" };
  });

  // Every template not deployed yet, by the permissions that serve it: its own, and the
  // ReadWrite sibling the required list also accepts. A deployed template's needs are in
  // `required` already, so a grant that serves only deployed ones is extra, not "prepared".
  const deployed = new Set(automations.map((a) => a.templateId));
  const servesTemplates = new Map<string, Set<string>>();
  for (const template of templates) {
    if (deployed.has(template.id)) continue;
    for (const permission of template.requiredPermissions) {
      for (const key of [permission, permission.replace(/\.Read(Update)?\./, ".ReadWrite.")]) {
        servesTemplates.set(key, (servesTemplates.get(key) ?? new Set()).add(template.name));
      }
    }
  }
  const byTier = (a: { permission: string; tier: Tier | null }, b: { permission: string; tier: Tier | null }) =>
    (a.tier ? TIER_ORDER[a.tier] : 3) - (b.tier ? TIER_ORDER[b.tier] : 3) || a.permission.localeCompare(b.permission);

  const prepared: PreparedPermissionRow[] = [];
  const unused: string[] = [];
  for (const permission of grantedSet) {
    if (neededBy.has(permission) || coveringUsed.has(permission)) continue;
    const names = servesTemplates.get(permission);
    if (names) prepared.push({ permission, tier: tierOf(permission), preparedFor: [...names].sort() });
    else unused.push(permission);
  }
  prepared.sort(byTier);

  const extra: ExtraPermissionRow[] = unused
    .map((permission) => ({
      permission,
      tier: tierOf(permission),
      warning: permission === "Mail.Send" ? MAIL_SEND_WARNING : undefined,
    }))
    .sort((a, b) => Number(!!b.warning) - Number(!!a.warning) || byTier(a, b));

  return { required, prepared, extra, unresolved: unresolved.sort() };
}

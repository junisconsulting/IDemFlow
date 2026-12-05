import { createColumnHelper } from "@tanstack/react-table";
import { Badge } from "@/components/ui/badge";
import { entraRoleEntry } from "@/lib/tiering/roleTiering";
import type { DirectoryObjectName } from "@/hooks/useDirectoryObjectNames";
import type { CaGuestsOrExternalUsers, CaPolicy } from "@/types/conditionalAccess";
import { CA_STATE_LABEL } from "@/types/conditionalAccess";

const columnHelper = createColumnHelper<CaPolicy>();

/**
 * Lookup from directory object id to a display name. Supplied by the
 * page; an id the lookup does not know keeps its GUID rather than
 * vanishing, because a dropped principal reads as "nobody is targeted"
 * — the opposite of the truth.
 */
export type PrincipalNames = ReadonlyMap<string, DirectoryObjectName>;

/** How many names to spell out before collapsing into a count. */
const NAME_PREVIEW = 2;

/**
 * Role template ids are named from the tier data — directory roles only
 * exist as directory objects once activated, so a batch id lookup would
 * miss exactly the roles nobody has used yet. A role the data does not
 * list (a custom role) keeps its id.
 */
function roleName(id: string): string {
  return entraRoleEntry(id)?.name ?? id;
}

/**
 * Conditional Access keeps keyword values in its user arrays next to real
 * ids. "All" and "None" are handled where they change the meaning; this
 * one simply needs a name.
 */
const GUESTS_KEYWORD = "GuestsOrExternalUsers";
const GUESTS_LABEL = "All guest and external users";

/**
 * Portal wording for the guest/external kinds of the current schema. A Map,
 * because the key comes from Graph and a bare object would resolve
 * "toString" to a function; an unknown future kind shows as sent.
 */
const GUEST_KIND_LABEL = new Map([
  ["internalGuest", "local guests"],
  ["b2bCollaborationGuest", "B2B collaboration guests"],
  ["b2bCollaborationMember", "B2B collaboration members"],
  ["b2bDirectConnectUser", "B2B direct connect users"],
  ["otherExternalUser", "other external users"],
  ["serviceProvider", "service provider users"],
]);

/**
 * The guest scope of the current schema, which replaced the keyword above:
 * which kinds of guest or external user, from which tenants. Null when the
 * policy sets none. Tenant ids are counted, not listed — a bare tenant GUID
 * names nothing an admin can act on.
 */
function describeGuests(scope: CaGuestsOrExternalUsers | null | undefined): string | null {
  const kinds = (scope?.guestOrExternalUserTypes ?? "")
    .split(",")
    .map((kind) => kind.trim())
    .filter((kind) => kind && kind !== "none");
  if (kinds.length === 0) return null;
  const tenants = scope?.externalTenants;
  const from =
    tenants?.membershipKind === "enumerated"
      ? ` from ${tenants.members?.length ?? 0} listed tenant(s)`
      : "";
  return `Guests: ${kinds.map((kind) => GUEST_KIND_LABEL.get(kind) ?? kind).join(", ")}${from}`;
}

/**
 * Render a set of principals as names.
 *
 * `limit` truncates with a "+N more" tail, which is what the table
 * needs — a policy can target dozens of groups and a full list makes
 * the row unreadable. The CSV export passes no limit: a spreadsheet has
 * no width problem, and a truncated export is worthless for the audit
 * it exists to support.
 */
function describePrincipals(
  ids: readonly string[],
  names: PrincipalNames,
  opts: { limit?: number; resolve?: (id: string) => string } = {},
): string {
  const resolve =
    opts.resolve ??
    ((id) => (id === GUESTS_KEYWORD ? GUESTS_LABEL : names.get(id)?.displayName ?? id));
  if (ids.length === 0) return "";
  if (opts.limit === undefined || ids.length <= opts.limit) {
    return ids.map(resolve).join(", ");
  }
  const shown = ids.slice(0, opts.limit).map(resolve);
  return `${shown.join(", ")} +${ids.length - opts.limit} more`;
}

/**
 * Who a policy applies to, and who is exempt — the two facts the table
 * and the CSV both report. Shared so the export cannot drift from what
 * the admin saw on screen; only the truncation differs.
 */
export function caPolicyTarget(
  policy: CaPolicy,
  names: PrincipalNames,
  limit?: number,
): string {
  const roles = policy.conditions.users?.includeRoles ?? [];
  const groups = policy.conditions.users?.includeGroups ?? [];
  const users = policy.conditions.users?.includeUsers ?? [];
  if (users.includes("All")) return "All users";
  const parts: string[] = [];
  if (roles.length > 0) {
    parts.push(describePrincipals(roles, names, { limit, resolve: roleName }));
  }
  if (groups.length > 0) parts.push(describePrincipals(groups, names, { limit }));
  // Directly targeted users are rarer but just as real.
  const named = users.filter((u) => u !== "All" && u !== "None");
  if (named.length > 0) parts.push(describePrincipals(named, names, { limit }));
  const guests = describeGuests(policy.conditions.users?.includeGuestsOrExternalUsers);
  if (guests) parts.push(guests);
  return parts.join(" · ") || "—";
}

export function caPolicyExclusions(
  policy: CaPolicy,
  names: PrincipalNames,
  limit?: number,
): string {
  const users = policy.conditions.users?.excludeUsers ?? [];
  const groups = policy.conditions.users?.excludeGroups ?? [];
  // Excluded roles are a bypass path like any other — everyone holding
  // the role is exempt — so they are listed, not left out.
  const roles = policy.conditions.users?.excludeRoles ?? [];
  const parts: string[] = [];
  if (users.length + groups.length > 0) {
    parts.push(describePrincipals([...users, ...groups], names, { limit }));
  }
  if (roles.length > 0) {
    parts.push(describePrincipals(roles, names, { limit, resolve: roleName }));
  }
  const guests = describeGuests(policy.conditions.users?.excludeGuestsOrExternalUsers);
  if (guests) parts.push(guests);
  return parts.join(" · ") || "—";
}

/** State badge color mapping */
const STATE_BADGE: Record<CaPolicy["state"], string> = {
  enabled:
    "bg-green-100 text-green-800 dark:bg-green-900/30 dark:text-green-300",
  disabled:
    "bg-zinc-100 text-zinc-600 dark:bg-zinc-800/30 dark:text-zinc-400",
  enabledForReportingButNotEnforced:
    "bg-amber-100 text-amber-900 dark:bg-amber-900/30 dark:text-amber-300",
};

/**
 * Column definitions for the full CA policies table.
 *
 * A factory rather than a constant because the target and exclusion
 * columns need resolved principal names — the product's first UX rule
 * forbids showing a bare GUID, and the counts these columns used to
 * show ("3 group(s)") told an admin nothing they could act on.
 */
export function buildCaPolicyColumns(names: PrincipalNames) {
  return [
  columnHelper.accessor("displayName", {
    header: "Policy Name",
    meta: { displayName: "Policy Name" },
    cell: ({ getValue }) => (
      <span className="text-sm font-medium">{getValue()}</span>
    ),
  }),

  columnHelper.accessor("state", {
    header: "State",
    meta: { displayName: "State" },
    cell: ({ getValue }) => {
      const state = getValue();
      return (
        <Badge className={`${STATE_BADGE[state]} text-xs`}>
          {CA_STATE_LABEL[state]}
        </Badge>
      );
    },
    filterFn: "equals",
  }),

  // Grant controls summary
  columnHelper.accessor(
    (row) => {
      const controls = row.grantControls?.builtInControls ?? [];
      const strength = row.grantControls?.authenticationStrength?.displayName;
      const parts: string[] = [];
      if (strength) parts.push(strength);
      if (controls.includes("mfa")) parts.push("MFA");
      if (controls.includes("compliantDevice")) parts.push("Compliant Device");
      if (controls.includes("domainJoinedDevice")) parts.push("Hybrid Joined");
      if (controls.includes("block")) parts.push("Block");
      return parts.join(" + ") || "—";
    },
    {
      id: "grantControls",
      header: "Grant Controls",
      meta: { displayName: "Grant Controls" },
      cell: ({ getValue }) => (
        <span className="text-xs text-muted-foreground">{getValue()}</span>
      ),
    }
  ),

  // Target: who the policy applies to, by name
  columnHelper.accessor(
    (row) => caPolicyTarget(row, names, NAME_PREVIEW),
    {
      id: "target",
      header: "Target",
      meta: { displayName: "Target" },
      cell: ({ getValue }) => (
        <span className="text-xs text-muted-foreground">{getValue()}</span>
      ),
    }
  ),

  // Exclusions, by name — these are the bypass paths, so who is in
  // them matters more than how many there are.
  columnHelper.accessor(
    (row) => caPolicyExclusions(row, names, NAME_PREVIEW),
    {
      id: "exclusions",
      header: "Exclusions",
      meta: { displayName: "Exclusions" },
      cell: ({ getValue }) => (
        <span className="text-xs text-muted-foreground">{getValue()}</span>
      ),
    }
  ),

  // Last modified
  columnHelper.accessor("modifiedDateTime", {
    header: "Modified",
    meta: { displayName: "Modified" },
    cell: ({ getValue }) => (
      <span className="text-xs text-muted-foreground">
        {new Date(getValue()).toLocaleDateString()}
      </span>
    ),
  }),
  ];
}

/**
 * Mapping for the Access Analyzer's Fabric plane.
 *
 * Unlike SharePoint, Fabric HAS a per-user reverse index: one call to
 * /admin/users/{id}/artifactAccess answers "what can this user reach?"
 * directly. No enumeration, no scan, no persistent store — so this module only
 * has to decide what is worth showing, not how to find it.
 *
 * WHAT IS SHOWN: workspaces, capacities, published apps — the governance layer,
 * where a workspace admin and a capacity admin are two separate powers on the
 * same platform — plus semantic models, because that is where the DATA sits.
 *
 * WHAT IS NOT: reports, dashboards, dataflows and paginated reports. Reports in
 * particular are excluded on evidence, not taste: sharing one grants read on
 * its semantic model, so the two come back under the same name with the same
 * rights and listing both would double every row without adding a fact.
 * Lakehouses, Notebooks and Warehouses live behind a second, Preview-only
 * endpoint and are not covered at all — a user can hold rights on them without
 * appearing here, and the UI footnote says so.
 *
 * Kept pure: every rule here is decided without a network call, so it is
 * testable.
 */

import type { AccessAssignment } from "@/types/access";
import type { ArtifactAccessEntry } from "@/lib/fabric/adminApi";

/**
 * The artifact types this plane reports: their scope level, the prefix that
 * keeps "Admin" from ever standing unqualified (a capacity admin and a
 * workspace admin are different powers), and whether a portal address can be
 * built for them.
 *
 * `Group` is Power BI's name for the v1 (classic) workspace — same thing as
 * `Workspace` from an access point of view, so it lands on the same level.
 *
 * `PersonalGroup` is reported even though every user owns exactly one, which
 * would make it a constant: the API also returns personal workspaces belonging
 * to OTHER people, and reaching into someone else's personal workspace is
 * precisely the kind of access this tool exists to surface. It keeps its own
 * prefix so it never reads as an ordinary workspace, and gets no link —
 * personal workspaces are addressed as /groups/me, not by id.
 *
 * `Dataset` — a semantic model, in current Fabric naming — is the one item type
 * that IS reported, because it is where the data actually lives. A report is a
 * view; the model is the thing itself, and `Explore` lets a user build their
 * own content on it while `Reshare` lets them hand that access on. Reports are
 * excluded precisely because they add nothing: Power BI grants read on the
 * underlying model when a report is shared, so both come back under the same
 * name with the same rights (verified against a live tenant, 2026-07-23).
 *
 * Deliberately absent: Report / Dashboard / Dataflow / PaginatedReport.
 */
const ARTIFACT_KINDS = {
  Workspace: { level: "fabricWorkspace", prefix: "Workspace", link: true },
  Group: { level: "fabricWorkspace", prefix: "Workspace", link: true },
  PersonalGroup: {
    level: "fabricWorkspace",
    prefix: "Personal workspace",
    link: false,
  },
  Capacity: { level: "fabricCapacity", prefix: "Capacity", link: false },
  App: { level: "fabricApp", prefix: "App", link: false },
  // The API still says "Dataset"; the product has called it a semantic model
  // since 2023, which is what an admin sees in the portal.
  Dataset: {
    level: "fabricSemanticModel",
    prefix: "Semantic model",
    link: false,
  },
} as const;

/**
 * Build every Fabric row for one user.
 *
 * `via` is always direct: the artifactAccess API reports the items a user can
 * reach without saying through which principal, so claiming a group here would
 * be an invention. If the API turns out to include group-granted access, these
 * rows understate nothing — they just cannot name the group, which is what the
 * UI footnote tells the admin.
 */
export function buildFabricRows(
  entries: ArtifactAccessEntry[],
): AccessAssignment[] {
  const rows: AccessAssignment[] = [];

  for (const entry of entries) {
    const type = entry.artifactType;
    if (!type || !(type in ARTIFACT_KINDS)) continue;
    const { level, prefix, link } =
      ARTIFACT_KINDS[type as keyof typeof ARTIFACT_KINDS];

    // "None" is Power BI's way of saying the principal is known but holds
    // nothing. Listing it would overstate access — the same call the Exchange
    // resolver makes for a disabled role assignment.
    const right = entry.accessRight?.trim();
    if (!right || right === "None") continue;

    rows.push({
      key: `fabric:${level}:${entry.artifactId}`,
      plane: "fabric",
      roleId: `${type}:${right}`,
      roleName: `${prefix} ${right}`,
      scopeLevel: level,
      scopeId: entry.artifactId,
      scopeName: entry.displayName?.trim() || entry.artifactId,
      // Only shared workspaces get a link: the API returns no URL and a bare
      // GUID is unreadable (UX rule 1), but capacities, apps and personal
      // workspaces have no portal route stable enough to fabricate — a link
      // that 404s is worse than none.
      scopeUrl: link
        ? `https://app.powerbi.com/groups/${entry.artifactId}`
        : undefined,
      via: { kind: "direct" },
      // Fabric's own RBAC has no PIM equivalent — every assignment is standing.
      state: "active-permanent",
      // No tier in the tier data: the tier that matters for Fabric is carried by the
      // Fabric Administrator directory role, which the Entra plane reports.
      tier: null,
    });
  }

  // Group by kind before sorting by name. With a data-heavy user the semantic
  // models run into the hundreds, and a purely alphabetical order would bury
  // the handful of workspace and capacity rows — the ones that describe the
  // user's standing in the platform — somewhere in the middle of them.
  const RANK: Record<string, number> = {
    fabricWorkspace: 0,
    fabricCapacity: 1,
    fabricApp: 2,
    fabricSemanticModel: 3,
  };
  return rows.sort(
    (a, b) =>
      (RANK[a.scopeLevel] ?? 9) - (RANK[b.scopeLevel] ?? 9) ||
      (a.scopeName ?? "").localeCompare(b.scopeName ?? ""),
  );
}

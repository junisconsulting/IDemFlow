/**
 * Principal-kind rules for the Access Analyzer. Pure — no I/O.
 *
 * Two questions the analyzer asks over and over, answered in one place so the
 * page, the resolvers and the export cannot drift: which Graph collection does
 * this principal live in, and which sections are meaningful for it.
 */

import type { AccessSection, PrincipalKind } from "@/types/access";

/**
 * The Graph collection segment a principal's navigations hang off.
 *
 * A managed identity IS a service principal in the directory — it has no
 * separate collection — so both non-user kinds resolve the same way.
 */
export function principalPath(
  kind: PrincipalKind,
): "users" | "servicePrincipals" {
  return kind === "user" ? "users" : "servicePrincipals";
}

/**
 * Which sections are meaningful for a principal kind.
 *
 * A section is left OUT only where it is structurally impossible for that kind,
 * never merely because it is likely to be empty — under-reporting access is the
 * failure mode that matters here, so anything that *could* return rows stays in
 * and shows its "empty ≠ no access" footnote instead.
 *
 * One section is shared but NOT one query: `exchange` resolves through the
 * admin-API relay by UPN for a user, and through the documented Graph beta
 * application-RBAC reverse index for a service principal. Two permission
 * systems, one heading — because "what does this principal hold in Exchange" is
 * one question to the admin asking it, and splitting it into two sections would
 * make the answer look like two unrelated facts.
 *
 * The exclusions, and why each one is structural rather than a guess:
 *
 * - `sharepoint` for non-users: the plane's two reverse-indexed sources are the
 *   tenant-wide SharePoint admin roles and the sites behind Microsoft 365
 *   groups. Service principals cannot be members of Microsoft 365 groups, and
 *   what a service principal actually reaches in SharePoint is a Sites.Selected
 *   grant, which has no reverse lookup at all (see the backlog).
 * - `defender` for non-users: Microsoft documents that assigning permissions to
 *   a service principal is not supported in Defender Unified RBAC, so the query
 *   cannot match. An application reaches Defender through app roles instead.
 * - `fabric` for non-users: the artifactAccess endpoint documents its parameter
 *   as a user graph id or UPN; service-principal support is undocumented and
 *   unverified. Hidden rather than shown-and-always-empty until that is
 *   settled live — a section that always says "no access" is worse than none.
 * - `appPermissions` / `delegatedGrants` for users: a user holds no app-role
 *   assignments of its own and is not an OAuth client.
 * - `delegatedGrants` for managed identities: a delegated permission is only
 *   ever exercised on behalf of a signed-in user, and a managed identity cannot
 *   run an on-behalf-of flow — the grant collection is empty by construction.
 * - `credentials` for users: a user authenticates with its own sign-in methods,
 *   which are a different subject entirely and are not what this section means.
 *   Managed identities DO keep it — a user-assigned one can carry federated
 *   credentials — but the section shows only those, never Azure's internal
 *   certificates (see resolveCredentials).
 * - `signInActivity` for users: user sign-ins are a different report with a
 *   different retention story, and the analyzer is about entitlement, not
 *   attendance. For an application it belongs here because "holds T0
 *   permissions and has never signed in" is one finding, not two.
 */
export function visibleSections(kind: PrincipalKind): Set<AccessSection> {
  const shared: AccessSection[] = [
    "entra",
    "azure",
    "billing",
    "ownership",
    "membership",
  ];
  if (kind === "user") {
    return new Set<AccessSection>([
      ...shared,
      "exchange",
      "sharepoint",
      "fabric",
      "defender",
    ]);
  }
  const sections = new Set<AccessSection>([
    ...shared,
    "exchange",
    "appPermissions",
    "credentials",
    "signInActivity",
  ]);
  if (kind === "servicePrincipal") sections.add("delegatedGrants");
  return sections;
}

/**
 * Whether a principal can hold PIM-ELIGIBLE (not yet activated) role
 * assignments, and therefore whether the eligibility read is worth making.
 *
 * Ordinary service principals and managed identities cannot: Microsoft is
 * explicit that they can't perform the activation steps, so an eligible
 * assignment can't exist for them and the endpoint returns nothing.
 *
 * Agent identities (`servicePrincipalType: "ServiceIdentity"`, 2026) are the
 * exception — they CAN be made eligible. Gating on "is a service principal"
 * rather than on the subtype would make a whole class of standing-but-not-yet-
 * active privilege invisible, which is exactly the failure this tool exists to
 * prevent. One extra request, only for agent identities.
 */
export function canHoldEligibleRoles(
  kind: PrincipalKind,
  servicePrincipalType?: string,
): boolean {
  return kind === "user" || servicePrincipalType === "ServiceIdentity";
}

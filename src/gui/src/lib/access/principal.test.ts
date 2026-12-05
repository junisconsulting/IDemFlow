import { describe, it, expect } from "vitest";
import {
  principalPath,
  visibleSections,
  canHoldEligibleRoles,
} from "@/lib/access/principal";
import type { AccessSection } from "@/types/access";

describe("principalPath", () => {
  it("routes users to /users", () => {
    expect(principalPath("user")).toBe("users");
  });

  it("routes both service-principal kinds to /servicePrincipals", () => {
    // A managed identity has no collection of its own — it IS a service
    // principal in the directory.
    expect(principalPath("servicePrincipal")).toBe("servicePrincipals");
    expect(principalPath("managedIdentity")).toBe("servicePrincipals");
  });
});

describe("visibleSections", () => {
  const ALL: AccessSection[] = [
    "entra",
    "azure",
    "exchange",
    "sharepoint",
    "fabric",
    "defender",
    "billing",
    "ownership",
    "membership",
    "appPermissions",
    "delegatedGrants",
    "credentials",
    "signInActivity",
  ];

  /** The sections that exist only for non-human principals. */
  const APPLICATION_ONLY: AccessSection[] = [
    "appPermissions",
    "delegatedGrants",
    "credentials",
    "signInActivity",
  ];

  it("shows every user-applicable section for a user", () => {
    // Everything except the application-only three: a user holds no app-role
    // assignments of its own, is not an OAuth client, and authenticates with
    // sign-in methods rather than the credentials this section means.
    expect([...visibleSections("user")].sort()).toEqual(
      ALL.filter((s) => !APPLICATION_ONLY.includes(s)).sort(),
    );
  });

  it("hides the three structurally impossible sections for service principals", () => {
    const sections = visibleSections("servicePrincipal");
    for (const hidden of ["sharepoint", "defender", "fabric"]) {
      expect(sections.has(hidden as AccessSection)).toBe(false);
    }
  });

  it("keeps every section that can genuinely return rows for a service principal", () => {
    const sections = visibleSections("servicePrincipal");
    // Entra roles, Azure RBAC and billing roles are all assignable to a
    // service principal; it can own objects and be in security groups; and
    // API permissions are the whole point of analyzing one.
    for (const shown of [
      "entra",
      "azure",
      // Exchange grants APPLICATION RBAC to service principals through its own
      // API — a different permission system from the user plane, same section.
      "exchange",
      "billing",
      "ownership",
      "membership",
      "appPermissions",
      "delegatedGrants",
      "credentials",
      "signInActivity",
    ]) {
      expect(sections.has(shown as AccessSection)).toBe(true);
    }
  });

  it("hides delegated grants for a managed identity, which cannot run OBO", () => {
    // A delegated permission is only ever exercised on behalf of a signed-in
    // user; a managed identity has none, so the grant collection is empty by
    // construction rather than merely likely to be empty.
    const mi = visibleSections("managedIdentity");
    expect(mi.has("delegatedGrants")).toBe(false);
    expect(mi.has("appPermissions")).toBe(true);
    // Credentials stays: a user-assigned managed identity can carry federated
    // credentials, and the section shows only those.
    expect(mi.has("credentials")).toBe(true);
  });

  it("matches service principals on every other section", () => {
    const mi = visibleSections("managedIdentity");
    const sp = visibleSections("servicePrincipal");
    expect([...mi].sort()).toEqual(
      [...sp].filter((s) => s !== "delegatedGrants").sort(),
    );
  });
});

describe("canHoldEligibleRoles", () => {
  it("is true for users", () => {
    expect(canHoldEligibleRoles("user")).toBe(true);
  });

  it("is false for ordinary service principals and managed identities", () => {
    // Microsoft: they cannot perform the activation steps, so an eligible
    // assignment cannot exist — the read would always come back empty.
    expect(canHoldEligibleRoles("servicePrincipal", "Application")).toBe(false);
    expect(canHoldEligibleRoles("managedIdentity", "ManagedIdentity")).toBe(
      false,
    );
    expect(canHoldEligibleRoles("servicePrincipal")).toBe(false);
    expect(canHoldEligibleRoles("servicePrincipal", "Legacy")).toBe(false);
  });

  it("is true for agent identities, which CAN be made eligible", () => {
    // The whole point of the subtype gate: skipping the read for every service
    // principal would hide standing-but-not-yet-active privilege.
    expect(canHoldEligibleRoles("servicePrincipal", "ServiceIdentity")).toBe(
      true,
    );
  });
});

import { describe, it, expect } from "vitest";
import { mapOwnedObjects } from "@/lib/access/ownedObjects";
import type { RawOwnedObjects } from "@/lib/access/ownedObjects";

/** Empty input for every kind, so each test only fills what it exercises. */
function raw(partial: Partial<RawOwnedObjects>): RawOwnedObjects {
  return {
    appRegistration: [],
    servicePrincipal: [],
    group: [],
    device: [],
    ...partial,
  };
}

describe("mapOwnedObjects", () => {
  it("orders by display name — the page groups by kind, not the mapper", () => {
    const rows = mapOwnedObjects(
      raw({
        device: [{ id: "d1", displayName: "AAA-Laptop" }],
        group: [{ id: "g1", displayName: "ZZZ-Group" }],
        appRegistration: [{ id: "a1", displayName: "MMM-App" }],
      }),
    );
    expect(rows.map((r) => r.displayName)).toEqual([
      "AAA-Laptop",
      "MMM-App",
      "ZZZ-Group",
    ]);
  });

  it("labels a nameless object by appId rather than showing nothing", () => {
    const [row] = mapOwnedObjects(
      raw({ appRegistration: [{ id: "app-1", appId: "client-1", displayName: "   " }] }),
    );
    expect(row.displayName).toBe("client-1");
    expect(row.objectId).toBe("app-1");
  });

  it("flags a role-assignable group and classifies the others", () => {
    const rows = mapOwnedObjects(
      raw({
        group: [
          { id: "g1", displayName: "A Role Group", isAssignableToRole: true, securityEnabled: true },
          { id: "g2", displayName: "B Security", securityEnabled: true },
          { id: "g3", displayName: "C Team", groupTypes: ["Unified"] },
        ],
      }),
    );
    expect(rows.map((r) => [r.isAssignableToRole, r.detail])).toEqual([
      [true, "Security"],
      [false, "Security"],
      [false, "Microsoft 365"],
    ]);
  });

  it("renders device OS and a human join type, not Entra's storage names", () => {
    const [row] = mapOwnedObjects(
      raw({
        device: [
          {
            id: "d1",
            displayName: "DE-LT-0042",
            operatingSystem: "Windows",
            trustType: "ServerAd",
            accountEnabled: true,
          },
        ],
      }),
    );
    expect(row.detail).toBe("Windows · Hybrid joined");
    expect(row.status).toBe("enabled");
  });

  it("derives app registration status from isDisabled, not accountEnabled", () => {
    // A registration and its principal have two independent switches:
    // isDisabled disables the registration, accountEnabled blocks sign-in to
    // the enterprise app. Reading the principal's flag here would report the
    // wrong object's state.
    const rows = mapOwnedObjects(
      raw({
        appRegistration: [
          { id: "a1", displayName: "A", isDisabled: true },
          { id: "a2", displayName: "B" },
        ],
      }),
    );
    expect(rows.map((r) => r.status)).toEqual(["disabled", "enabled"]);
  });

  it("carries notes through and drops whitespace-only ones", () => {
    const rows = mapOwnedObjects(
      raw({
        appRegistration: [
          { id: "a1", displayName: "A", notes: "  owned by finance  " },
          { id: "a2", displayName: "B", notes: "   " },
        ],
      }),
    );
    expect(rows.map((r) => r.notes)).toEqual(["owned by finance", undefined]);
  });

  it("gives groups no lifecycle status", () => {
    const [row] = mapOwnedObjects(
      raw({ group: [{ id: "g1", displayName: "G", securityEnabled: true }] }),
    );
    expect(row.status).toBeUndefined();
  });

  it("passes an unrecognised trustType through instead of dropping it", () => {
    const [row] = mapOwnedObjects(
      raw({ device: [{ id: "d1", displayName: "X", trustType: "SomethingNew" }] }),
    );
    expect(row.detail).toBe("SomethingNew");
  });

  it("suppresses the meaningless default service principal type", () => {
    const rows = mapOwnedObjects(
      raw({
        servicePrincipal: [
          { id: "sp1", displayName: "A", servicePrincipalType: "Application" },
          { id: "sp2", displayName: "B", servicePrincipalType: "ManagedIdentity" },
        ],
      }),
    );
    expect(rows.map((r) => r.detail)).toEqual([undefined, "ManagedIdentity"]);
  });
});

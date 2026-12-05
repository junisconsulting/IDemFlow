import { describe, it, expect } from "vitest";
import { appTypeOf, readsFor, thirdPartyFromFastRead } from "@/lib/apps/appType";

const TENANT = "11111111-1111-1111-1111-111111111111";
const app = (appOwnerOrganizationId: string | null) => ({ servicePrincipalType: "Application", appOwnerOrganizationId });

describe("appTypeOf", () => {
  it("classifies applications by their owning tenant", () => {
    expect(appTypeOf(app(TENANT), TENANT)).toBe("myOrg");
    expect(appTypeOf(app("f8cdef31-a31e-4b4a-93e4-5f571e91255a"), TENANT)).toBe("microsoft");
    expect(appTypeOf(app("72f988bf-86f1-41af-91ab-2d7cd011db47"), TENANT)).toBe("microsoft");
    expect(appTypeOf(app("22222222-2222-2222-2222-222222222222"), TENANT)).toBe("thirdParty");
  });

  it("matches the tenant id whatever its case", () => {
    expect(appTypeOf(app("abcdef00-0000-0000-0000-000000000000"), "ABCDEF00-0000-0000-0000-000000000000")).toBe("myOrg");
  });

  it("counts an app without an owning tenant as third-party", () => {
    expect(appTypeOf(app(null), TENANT)).toBe("thirdParty");
  });

  it("classifies a managed identity by type, whatever its owning tenant", () => {
    expect(appTypeOf({ servicePrincipalType: "ManagedIdentity", appOwnerOrganizationId: TENANT }, TENANT)).toBe(
      "managedIdentity",
    );
  });
});

describe("readsFor", () => {
  const reads = (thirdParty: boolean, allApplications: boolean, managedIdentities: boolean) => ({
    thirdParty,
    allApplications,
    managedIdentities,
  });

  it("reads only third-party apps for the default selection", () => {
    expect(readsFor(["thirdParty"], false)).toEqual(reads(true, false, false));
    expect(readsFor(["thirdParty", "managedIdentity"], false)).toEqual(reads(true, false, true));
  });

  it("reads every application once My org or Microsoft is selected", () => {
    for (const selection of [["myOrg"], ["microsoft"], ["thirdParty", "microsoft"], ["myOrg", "managedIdentity"]] as const) {
      const expected = reads(false, true, selection.includes("managedIdentity" as never));
      expect(readsFor(selection, false)).toEqual(expected);
      expect(readsFor(selection, true)).toEqual(expected);
    }
  });

  it("serves third-party rows from a cached full read instead of the third-party read", () => {
    expect(readsFor(["thirdParty"], true)).toEqual(reads(false, true, false));
    expect(readsFor(["thirdParty", "managedIdentity"], true)).toEqual(reads(false, true, true));
  });

  it("reads managed identities alone when only they are selected, cached full read or not", () => {
    expect(readsFor(["managedIdentity"], false)).toEqual(reads(false, false, true));
    expect(readsFor(["managedIdentity"], true)).toEqual(reads(false, false, true));
  });

  it("reads everything for an empty selection and for all four checked", () => {
    for (const fullCached of [false, true]) {
      expect(readsFor([], fullCached)).toEqual(reads(false, true, true));
      expect(readsFor(["thirdParty", "myOrg", "microsoft", "managedIdentity"], fullCached)).toEqual(reads(false, true, true));
    }
  });
});

describe("thirdPartyFromFastRead", () => {
  it("keeps third-party rows from the fast read while an added type's full read loads", () => {
    // [Third-party] loaded, then Microsoft managed is added: the full read is planned but empty.
    const reads = readsFor(["thirdParty", "microsoft"], false);
    expect(thirdPartyFromFastRead(reads, false, true)).toBe(true);
    expect(thirdPartyFromFastRead(reads, true, true)).toBe(false);
  });

  it("uses the fast read when it is the planned read, and the full read when the fast one has nothing", () => {
    expect(thirdPartyFromFastRead(readsFor(["thirdParty"], false), false, false)).toBe(true);
    expect(thirdPartyFromFastRead(readsFor([], false), false, false)).toBe(false);
  });
});

/**
 * The owned-application verdict: highest tier across a service principal's Graph
 * application permissions and directory roles. Real ids and names from the tier data.
 */
import { describe, it, expect } from "vitest";
import { tierForPrivileges } from "@/lib/access/appPrivilege";
import { MICROSOFT_GRAPH_APP_ID } from "@/lib/tiering/roleTiering";

const graph = (name: string) => ({ resourceAppId: MICROSOFT_GRAPH_APP_ID, name });
/** RoleManagement.ReadWrite.Directory's appRole id: Tier 0 in the tier data. */
const ROLE_MANAGEMENT_ID = "9e3f62cf-ca93-4989-b6ce-bf83c28f9fe8";

describe("tierForPrivileges", () => {
  it("takes the highest tier and names only what reached it", () => {
    const verdict = tierForPrivileges(
      [graph("User.Read.All"), graph("RoleManagement.ReadWrite.Directory")],
      [{ name: "Some Role", tier: "t1" }],
    );
    expect(verdict).toEqual({ tier: "t0", reasons: ["RoleManagement.ReadWrite.Directory"] });
  });

  it("lets a directory role reach the top when it outranks every permission", () => {
    expect(tierForPrivileges([graph("User.Read.All")], [{ name: "Some Role", tier: "t0" }])).toEqual({
      tier: "t0",
      reasons: ["Some Role"],
    });
  });

  it("never tiers a permission of another API, even with a Graph name", () => {
    const verdict = tierForPrivileges([{ resourceAppId: "00000003-0000-0ff1-ce00-000000000000", name: "Sites.FullControl.All" }], []);
    expect(verdict).toEqual({ tier: null, reasons: [] });
  });

  it("dedupes a permission granted twice", () => {
    expect(tierForPrivileges([graph("RoleManagement.ReadWrite.Directory"), graph("RoleManagement.ReadWrite.Directory")], [])).toEqual({
      tier: "t0",
      reasons: ["RoleManagement.ReadWrite.Directory"],
    });
  });

  it("answers null when nothing is classified", () => {
    expect(tierForPrivileges([], [{ name: "Some Role", tier: null }])).toEqual({ tier: null, reasons: [] });
  });

  it("answers undefined (unknown) when a permission's API could not be read, unless a T0 is known", () => {
    const unread = { resourceAppId: undefined, id: ROLE_MANAGEMENT_ID, name: "x" };
    expect(tierForPrivileges([unread], [{ name: "Some Role", tier: "t1" }])).toEqual({ tier: undefined, reasons: [] });
    expect(tierForPrivileges([unread], [{ name: "Some Role", tier: "t0" }])).toEqual({ tier: "t0", reasons: ["Some Role"] });
  });

  it("names a permission by the tier data when the caller only has its appRole id", () => {
    expect(
      tierForPrivileges([{ resourceAppId: MICROSOFT_GRAPH_APP_ID, id: ROLE_MANAGEMENT_ID, name: ROLE_MANAGEMENT_ID }], []),
    ).toEqual({ tier: "t0", reasons: ["RoleManagement.ReadWrite.Directory"] });
  });
});

import { describe, it, expect } from "vitest";
import { sharePointReachFromPermissions } from "@/lib/access/sharePointReach";
import type { AppPermissionGrant } from "@/types/access";

/** A minimal application-permission grant on Microsoft Graph. */
function grant(
  permission: string,
  over: Partial<AppPermissionGrant> = {},
): AppPermissionGrant {
  return {
    key: `k:${permission}:${over.resourceId ?? "graph"}`,
    permissionType: "application",
    permission,
    resourceId: "res-graph",
    resourceAppId: "00000003-0000-0000-c000-000000000000",
    resourceDisplayName: "Microsoft Graph",
    tier: null,
    ...over,
  };
}

describe("sharePointReachFromPermissions", () => {
  it("states tenant-wide reach for each Sites.* role", () => {
    const rows = sharePointReachFromPermissions([
      grant("Sites.ReadWrite.All"),
      grant("Sites.Read.All"),
    ]);
    expect(rows.map((r) => r.permission)).toEqual([
      "Sites.ReadWrite.All",
      "Sites.Read.All",
    ]);
    expect(rows[0].reach).toMatch(/every site/i);
  });

  it("orders by consequence, not by the order the grants arrived", () => {
    const rows = sharePointReachFromPermissions([
      grant("Files.Read.All"),
      grant("Sites.Selected"),
      grant("Sites.FullControl.All"),
    ]);
    expect(rows.map((r) => r.permission)).toEqual([
      "Sites.FullControl.All",
      "Sites.Selected",
      "Files.Read.All",
    ]);
  });

  it("recognises Sites.Selected on the SharePoint Online resource too", () => {
    // PnP/CSOM tooling grants the Office 365 SharePoint Online role, not the
    // Graph one — matching on the resource id would have missed it entirely.
    const rows = sharePointReachFromPermissions([
      grant("Sites.Selected", {
        resourceId: "res-spo",
        resourceAppId: "00000003-0000-0ff1-ce00-000000000000",
        resourceDisplayName: "Office 365 SharePoint Online",
      }),
    ]);
    expect(rows).toHaveLength(1);
    expect(rows[0].reach).toMatch(/cannot be retrieved/i);
  });

  it("collapses the same permission granted on two resources into one row", () => {
    const rows = sharePointReachFromPermissions([
      grant("Sites.Read.All"),
      grant("Sites.Read.All", {
        resourceId: "res-spo",
        resourceAppId: "00000003-0000-0ff1-ce00-000000000000",
        resourceDisplayName: "Office 365 SharePoint Online",
      }),
    ]);
    expect(rows).toHaveLength(1);
  });

  it("ignores delegated grants, which never exceed the user's own rights", () => {
    expect(
      sharePointReachFromPermissions([
        grant("Sites.ReadWrite.All", { permissionType: "delegated" }),
      ]),
    ).toEqual([]);
  });

  it("invents nothing for an unknown or non-SharePoint permission", () => {
    expect(
      sharePointReachFromPermissions([
        grant("Mail.Read"),
        grant("Sites.Something.New"),
      ]),
    ).toEqual([]);
    expect(sharePointReachFromPermissions([])).toEqual([]);
  });
});

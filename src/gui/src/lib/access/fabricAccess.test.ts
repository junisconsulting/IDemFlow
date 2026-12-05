import { describe, it, expect } from "vitest";
import { buildFabricRows } from "@/lib/access/fabricAccess";
import type { ArtifactAccessEntry } from "@/lib/fabric/adminApi";

function entry(partial: Partial<ArtifactAccessEntry> = {}): ArtifactAccessEntry {
  return {
    artifactId: "11111111-1111-1111-1111-111111111111",
    displayName: "Finance Analytics",
    artifactType: "Workspace",
    accessRight: "Admin",
    ...partial,
  };
}

describe("buildFabricRows — what is kept", () => {
  it("maps a workspace role to a linked workspace row", () => {
    const [row] = buildFabricRows([entry()]);
    expect(row.plane).toBe("fabric");
    expect(row.roleName).toBe("Workspace Admin");
    expect(row.scopeLevel).toBe("fabricWorkspace");
    expect(row.scopeName).toBe("Finance Analytics");
    expect(row.scopeUrl).toBe(
      "https://app.powerbi.com/groups/11111111-1111-1111-1111-111111111111",
    );
    // Fabric has no PIM and carries no tier in IDemFlow's tier data.
    expect(row.state).toBe("active-permanent");
    expect(row.tier).toBeNull();
    expect(row.via).toEqual({ kind: "direct" });
  });

  it("treats a v1 'Group' workspace as a workspace", () => {
    const [row] = buildFabricRows([
      entry({ artifactType: "Group", accessRight: "Viewer" }),
    ]);
    expect(row.scopeLevel).toBe("fabricWorkspace");
    expect(row.roleName).toBe("Workspace Viewer");
  });

  it("keeps capacities and apps, and leaves them unlinked", () => {
    const rows = buildFabricRows([
      entry({ artifactId: "c1", displayName: "F64-Prod", artifactType: "Capacity" }),
      entry({
        artifactId: "a1",
        displayName: "Sales App",
        artifactType: "App",
        accessRight: "Read",
      }),
    ]);
    const byLevel = Object.fromEntries(rows.map((r) => [r.scopeLevel, r]));
    expect(byLevel.fabricCapacity.roleName).toBe("Capacity Admin");
    expect(byLevel.fabricApp.roleName).toBe("App Read");
    // No portal route stable enough to fabricate — a 404 link is worse than none.
    expect(byLevel.fabricCapacity.scopeUrl).toBeUndefined();
    expect(byLevel.fabricApp.scopeUrl).toBeUndefined();
  });

  it("keeps a personal workspace, labelled apart and unlinked", () => {
    // Not a constant to be filtered out: the API also returns personal
    // workspaces belonging to OTHER people, with accessRight Admin, and
    // reaching into someone else's is exactly what this tool should surface.
    const [row] = buildFabricRows([
      entry({
        artifactId: "p1",
        displayName: "PersonalWorkspace Jane Doe",
        artifactType: "PersonalGroup",
        accessRight: "Admin",
      }),
    ]);
    expect(row.roleName).toBe("Personal workspace Admin");
    expect(row.scopeName).toBe("PersonalWorkspace Jane Doe");
    // Personal workspaces are addressed as /groups/me, never by id.
    expect(row.scopeUrl).toBeUndefined();
  });

  it("prefixes the role so 'Admin' is never ambiguous across artifact types", () => {
    const rows = buildFabricRows([
      entry({ artifactId: "w1", artifactType: "Workspace" }),
      entry({ artifactId: "c1", artifactType: "Capacity" }),
    ]);
    expect(rows.map((r) => r.roleName).sort()).toEqual([
      "Capacity Admin",
      "Workspace Admin",
    ]);
  });

  it("keeps a semantic model — that is where the data lives", () => {
    // The API still calls it a Dataset; the product renamed it in 2023.
    const [row] = buildFabricRows([
      entry({
        artifactId: "d1",
        displayName: "Sales Model",
        artifactType: "Dataset",
        accessRight: "ReadWriteReshareExplore",
      }),
    ]);
    expect(row.roleName).toBe("Semantic model ReadWriteReshareExplore");
    expect(row.scopeLevel).toBe("fabricSemanticModel");
    expect(row.scopeUrl).toBeUndefined();
  });

  it("sorts by scope name so the table is stable across analyses", () => {
    const rows = buildFabricRows([
      entry({ artifactId: "w1", displayName: "Zeta" }),
      entry({ artifactId: "w2", displayName: "Alpha" }),
    ]);
    expect(rows.map((r) => r.scopeName)).toEqual(["Alpha", "Zeta"]);
  });

  it("groups by kind first, so a flood of models cannot bury the workspaces", () => {
    const rows = buildFabricRows([
      entry({ artifactId: "d1", displayName: "AAA model", artifactType: "Dataset" }),
      entry({ artifactId: "w1", displayName: "ZZZ workspace" }),
      entry({ artifactId: "c1", displayName: "AAA capacity", artifactType: "Capacity" }),
    ]);
    expect(rows.map((r) => r.scopeLevel)).toEqual([
      "fabricWorkspace",
      "fabricCapacity",
      "fabricSemanticModel",
    ]);
  });

  it("gives each row a key unique per artifact", () => {
    const rows = buildFabricRows([
      entry({ artifactId: "w1" }),
      entry({ artifactId: "w2" }),
    ]);
    expect(new Set(rows.map((r) => r.key)).size).toBe(2);
  });
});

describe("buildFabricRows — what is dropped", () => {
  it("drops accessRight 'None' — a known principal holding nothing", () => {
    expect(buildFabricRows([entry({ accessRight: "None" })])).toEqual([]);
  });

  it("drops entries with no accessRight at all", () => {
    expect(buildFabricRows([entry({ accessRight: undefined })])).toEqual([]);
    expect(buildFabricRows([entry({ accessRight: "  " })])).toEqual([]);
  });

  it("drops reports and the other item types — but NOT semantic models", () => {
    // Reports are excluded on evidence: sharing a report grants read on its
    // semantic model, so both return the same name with the same rights and
    // listing both would double every row without adding a fact.
    const items = ["Report", "Dashboard", "Dataflow", "PaginatedReport"];
    const rows = buildFabricRows(
      items.map((artifactType, i) =>
        entry({ artifactId: `i${i}`, artifactType, accessRight: "Read" }),
      ),
    );
    expect(rows).toEqual([]);
  });

  it("drops an unknown artifact type rather than mislabelling it", () => {
    // Microsoft documents that new artifact types may appear at any time.
    expect(
      buildFabricRows([entry({ artifactType: "SomethingNewIn2027" })]),
    ).toEqual([]);
    expect(buildFabricRows([entry({ artifactType: undefined })])).toEqual([]);
  });

  it("falls back to the id when the item has no display name", () => {
    const [row] = buildFabricRows([entry({ displayName: undefined })]);
    expect(row.scopeName).toBe("11111111-1111-1111-1111-111111111111");
  });
});

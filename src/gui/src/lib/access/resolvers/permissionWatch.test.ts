/**
 * The watch run's own reads: entries merged into one set of rows, and the
 * actor lookup's page cap and failure — each a status the mail words, never
 * a failed run. Driven with a fake graphFetch; the never-writes guard for the
 * same run lives in permissionCheck.test.ts.
 */
import { describe, expect, it } from "vitest";
import { readWatchedRights, runWatch } from "@/lib/access/resolvers/permissionWatch";
import { watchRightIds } from "@/lib/access/permissionWatch";
import type { WatchSelection, WatchState } from "@/lib/access/permissionWatch";
import { GraphApiError } from "@/lib/errors";
import type { GraphFetchFn } from "@/lib/graphHelpers";

const GA = "62e90394-69f5-4237-9190-012177145e10";
const USER = "00000000-0000-4000-8000-000000000001";
const NOW = "2026-09-30T12:00:00Z";
const roles = [{ id: GA, displayName: "Global Administrator", isBuiltIn: true, tier: "t0" as const }];

/** A tenant with one active Global Administrator; `audit` answers the audit-log read. */
function tenant(audit: (url: string) => Response): GraphFetchFn {
  return async (url, options) => {
    if (url.startsWith("/roleManagement/directory/roleAssignments?"))
      return Response.json({ value: [{ id: "ra1", roleDefinitionId: GA, principalId: USER, directoryScopeId: "/" }] });
    if (url.startsWith("/roleManagement/directory/role")) return Response.json({ value: [] });
    if (url === "/directoryObjects/getByIds") {
      const { ids } = JSON.parse(String(options?.body)) as { ids: string[] };
      return Response.json({
        value: ids.includes(USER) ? [{ id: USER, "@odata.type": "#microsoft.graph.user", displayName: "Admin" }] : [],
      });
    }
    if (url.startsWith("/auditLogs/directoryAudits") || url.startsWith("https://graph.microsoft.com/v1.0/auditLogs")) return audit(url);
    throw new Error(`unexpected read: ${url}`);
  };
}

/** A previous run that saw nobody, so the one holder is a new grant and the audit log is read. */
const knewNobody = (selection: WatchSelection): WatchState => ({
  rights: watchRightIds(selection),
  audience: "",
  keys: [],
  gaps: [],
  takenAt: "2026-09-30T08:00:00Z",
  failingSince: null,
});

describe("runWatch", () => {
  it("merges entries that reach the same holder into one row", async () => {
    const twice: WatchSelection = [
      { category: "entraRoles", roles },
      { category: "entraRoles", roles },
    ];
    const result = await runWatch(tenant(() => Response.json({ value: [] })), "https://graph.microsoft.com/beta", {
      selection: twice,
      audience: "",
      previousState: knewNobody(twice),
      now: NOW,
    });
    expect(result.alerts).toHaveLength(1);
    expect(result.holderCount).toBe(1);
  });

  it("stops the actor lookup at its page cap and says so", async () => {
    const selection: WatchSelection = [{ category: "entraRoles", roles }];
    let pages = 0;
    const endless = () => {
      pages++;
      return Response.json({ value: [], "@odata.nextLink": "https://graph.microsoft.com/v1.0/auditLogs/directoryAudits?$skiptoken=x" });
    };
    const result = await runWatch(tenant(endless), "https://graph.microsoft.com/beta", {
      selection,
      audience: "",
      previousState: knewNobody(selection),
      now: NOW,
    });
    expect(result.audit).toBe("truncated");
    expect(pages).toBe(20);
    expect(result.alerts[0].actor).toBeNull();
  });

  it("reports a refused audit read as unreadable, and still reports the grant", async () => {
    const selection: WatchSelection = [{ category: "entraRoles", roles }];
    const refused = () => {
      throw new GraphApiError(403, { error: { code: "Authorization_RequestDenied", message: "denied" } });
    };
    const result = await runWatch(tenant(refused), "https://graph.microsoft.com/beta", {
      selection,
      audience: "",
      previousState: knewNobody(selection),
      now: NOW,
    });
    expect(result).toMatchObject({ mail: "alert", audit: "unreadable" });
    expect(result.error).toBeUndefined();
  });
});

describe("readWatchedRights", () => {
  it("keeps PIM activations for the page — no activation read, progress reported", async () => {
    const urls: string[] = [];
    const progress: string[] = [];
    const base = tenant(() => Response.json({ value: [] }));
    const read = await readWatchedRights(
      (url, options) => {
        urls.push(url);
        return base(url, options);
      },
      "https://graph.microsoft.com/beta",
      [{ category: "entraRoles", roles }],
      { skipActivations: false, onProgress: (message) => progress.push(message) },
    );
    expect(read.rows).toHaveLength(1);
    expect(urls.some((u) => u.includes("roleAssignmentScheduleInstances"))).toBe(false);
    expect(progress).toContain("Reading role assignments…");
  });
});

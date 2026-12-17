/**
 * Pins the partial results of the tenant-wide sign-in activity sweep.
 *
 * The report takes minutes in a large tenant, so the App Registrations and
 * Enterprise Apps pages render apps as their values become final. Two rules
 * keep that honest: nothing is published before the provisioning logs have
 * been read (they could still bring a newer date), and an app counts as known
 * only once its report row has been read. A value shown early must be the
 * value the finished sweep ends with.
 */
import { describe, expect, it } from "vitest";
import { GraphApiError } from "@/lib/errors";
import {
  activityOf,
  fetchAppSignInActivity,
  fetchSignInActivityForApp,
  markSharedSignInWindows,
  rebookAppOnlyAsDelegated,
  type AppActivitySnapshot,
} from "@/lib/graph/appSignInActivity";
import type { GraphFetchFn } from "@/lib/graphHelpers";
import type { AppActivitySummary } from "@/types/enterpriseApp";

const REPORT = "https://graph.microsoft.com/beta/reports/servicePrincipalSignInActivities?$top=999";
const REPORT_PAGE_2 = `${REPORT}&$skiptoken=page2`;

/** A promise plus the function that resolves it. */
function deferred() {
  let release!: () => void;
  const promise = new Promise<void>((resolve) => (release = resolve));
  return { promise, release };
}

/** Let every pending promise continuation run. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

const json = (body: object) => new Response(JSON.stringify(body));

/**
 * A tenant where app-a is in report page 1 AND has a newer date in the
 * provisioning logs, app-b appears only in the provisioning logs, app-c is in
 * report page 2 without any timestamp, and app-d is in report page 2 with one.
 */
function tenant(gates: { provisioning: Promise<void>; reportPage2: Promise<void> }): GraphFetchFn {
  return async (endpoint) => {
    if (endpoint === REPORT) {
      return json({
        value: [
          { appId: "app-a", delegatedClientSignInActivity: { lastSignInDateTime: "2026-10-01T00:00:00Z" } },
        ],
        "@odata.nextLink": REPORT_PAGE_2,
      });
    }
    if (endpoint === REPORT_PAGE_2) {
      await gates.reportPage2;
      return json({
        value: [
          { appId: "app-c", lastSignInActivity: { lastSignInDateTime: null } },
          { appId: "app-d", delegatedClientSignInActivity: { lastSignInDateTime: "2026-08-01T00:00:00Z" } },
        ],
      });
    }
    if (endpoint.startsWith("/auditLogs/provisioning")) {
      await gates.provisioning;
      return json({
        value: [
          { activityDateTime: "2026-10-10T00:00:00Z", servicePrincipal: { id: "sp-a" } },
          { activityDateTime: "2026-09-15T00:00:00Z", servicePrincipal: { id: "sp-b" } },
        ],
      });
    }
    throw new Error(`unexpected request: ${endpoint}`);
  };
}

describe("fetchAppSignInActivity — partial snapshots", () => {
  it("publishes only values that the finished sweep keeps", async () => {
    const provisioning = deferred();
    const reportPage2 = deferred();
    const partials: AppActivitySnapshot[] = [];

    const sweep = fetchAppSignInActivity(
      tenant({ provisioning: provisioning.promise, reportPage2: reportPage2.promise }),
      new Map([
        ["sp-a", "app-a"],
        ["sp-b", "app-b"],
      ]),
      "[test]",
      (partial) => partials.push(partial)
    );

    // Report page 1 is in, but the provisioning logs are still open:
    // app-a's newer date could still arrive, so nothing is published.
    await settle();
    expect(partials).toHaveLength(0);

    // Provisioning logs read: app-a is final, with the newest of both sources.
    provisioning.release();
    await settle();
    expect(partials).toHaveLength(1);
    const first = partials[0];
    expect(first.complete).toBe(false);
    expect(activityOf(first, "app-a")?.lastActivityDateTime).toBe("2026-10-10T00:00:00Z");
    expect(activityOf(first, "app-a")?.breakdown.map((b) => b.type)).toEqual([
      "Provisioning",
      "Delegated",
    ]);
    // Seen in the provisioning logs but not yet in the report: still loading.
    expect(activityOf(first, "app-b")).toBeUndefined();
    expect(activityOf(first, "app-c")).toBeUndefined();

    // Report page 2 publishes again: app-c is now known to have no activity.
    reportPage2.release();
    const final = await sweep;
    expect(partials).toHaveLength(2);
    expect(activityOf(partials[1], "app-c")).toBeNull();
    expect(activityOf(partials[1], "app-b")).toBeUndefined();

    // The finished sweep agrees with every published value and resolves the rest.
    expect(final.complete).toBe(true);
    expect(activityOf(final, "app-a")).toEqual(activityOf(first, "app-a"));
    expect(activityOf(final, "app-b")?.lastActivityDateTime).toBe("2026-09-15T00:00:00Z");
    expect(activityOf(final, "app-c")).toBeNull();
    expect(activityOf(final, "app-unknown")).toBeNull();
    expect(final.diagnostics.map((d) => d.status)).toEqual(["ok", "ok"]);
  });

  it("a published snapshot does not change while the sweep goes on", async () => {
    const reportPage2 = deferred();
    const partials: AppActivitySnapshot[] = [];
    const sweep = fetchAppSignInActivity(
      tenant({ provisioning: Promise.resolve(), reportPage2: reportPage2.promise }),
      new Map(),
      "[test]",
      (partial) => partials.push(partial)
    );
    await settle();
    const before = partials[partials.length - 1];
    reportPage2.release();
    await sweep;
    expect(before.settled.has("app-d")).toBe(false);
    expect(before.activityMap.has("app-d")).toBe(false);
  });
});

describe("activityOf", () => {
  it("reads nothing from a missing snapshot as still loading", () => {
    expect(activityOf(undefined, "app-a")).toBeUndefined();
  });
});

describe("report row — lastSignInActivity carries no type", () => {
  /** One report row for "app-x", read through the filtered single-app lookup. */
  const lookup = (row: object) =>
    fetchSignInActivityForApp(async () => json({ value: [{ appId: "app-x", ...row }] }), "app-x");

  it("a resource sign-in does not show up as the app signing in itself", async () => {
    const { activity } = await lookup({
      applicationAuthenticationClientSignInActivity: { lastSignInDateTime: "2026-05-01T00:00:00Z" },
      applicationAuthenticationResourceSignInActivity: { lastSignInDateTime: "2026-10-03T00:00:00Z" },
      lastSignInActivity: { lastSignInDateTime: "2026-10-03T00:00:00Z" },
    });
    expect(activity?.lastActivityDateTime).toBe("2026-10-03T00:00:00Z");
    expect(activity?.breakdown).toEqual([
      { type: "App-only resource", lastDateTime: "2026-10-03T00:00:00Z" },
      { type: "App-only auth", lastDateTime: "2026-05-01T00:00:00Z" },
    ]);
  });

  it("a row with only the overall date reads as Unspecified", async () => {
    const { activity } = await lookup({ lastSignInActivity: { lastSignInDateTime: "2026-10-03T00:00:00Z" } });
    expect(activity?.breakdown).toEqual([{ type: "Unspecified", lastDateTime: "2026-10-03T00:00:00Z" }]);
  });
});

describe("report row — the 0001-01-01 placeholder", () => {
  /** One report row for "app-x", read through the tenant-wide sweep the list pages use. */
  const lookup = async (row: object) => {
    const result = await fetchAppSignInActivity(
      async (endpoint) => json({ value: endpoint === REPORT ? [{ appId: "app-x", ...row }] : [] }),
      new Map(),
      "[test]"
    );
    return { activity: activityOf(result, "app-x") };
  };
  const PLACEHOLDER = { lastSignInDateTime: "0001-01-01T00:00:00Z" };

  it("a row with only placeholders reads as no activity", async () => {
    const { activity } = await lookup({
      applicationAuthenticationClientSignInActivity: PLACEHOLDER,
      lastSignInActivity: PLACEHOLDER,
    });
    expect(activity).toBeNull();
  });

  it("a placeholder does not hide a real date beside it", async () => {
    const { activity } = await lookup({
      applicationAuthenticationClientSignInActivity: PLACEHOLDER,
      lastSignInActivity: { lastSignInDateTime: "2026-10-03T00:00:00Z" },
    });
    expect(activity?.breakdown).toEqual([{ type: "Unspecified", lastDateTime: "2026-10-03T00:00:00Z" }]);
  });
});

describe("markSharedSignInWindows", () => {
  type Type = AppActivitySummary["breakdown"][number]["type"];
  const BURST = Date.parse("2026-10-03T00:20:00Z");
  /** The report's data end, a day after the burst: later activity of one more app. */
  const DATA_END = [BURST + 24 * 60 * 60_000];
  const iso = (ms: number) => new Date(ms).toISOString();

  /** One app per timestamp, each with a single value of the given type. */
  function apps(type: Type, times: number[], prefix = type): [string, AppActivitySummary][] {
    return times.map((t, i) => [
      `${prefix}-${i}`,
      { lastActivityDateTime: iso(t), breakdown: [{ type, lastDateTime: iso(t) }] },
    ]);
  }
  /** `n` timestamps from `start`, `stepSeconds` apart. */
  const spread = (start: number, n: number, stepSeconds: number) =>
    Array.from({ length: n }, (_, i) => start + i * stepSeconds * 1000);
  const marked = (map: Map<string, AppActivitySummary>) =>
    [...map.values()].flatMap((s) => s.breakdown).filter((b) => b.sharedWindow);

  it("marks a burst with almost nothing in the 2 hours before", () => {
    const lead = spread(BURST - 90 * 60_000, 4, 60); // 4 < 5 % of 100
    const map = new Map(apps("App-only auth", [...lead, ...spread(BURST, 100, 10), ...DATA_END]));
    const result = markSharedSignInWindows(map);
    const hits = marked(result);
    expect(hits).toHaveLength(100);
    expect(hits[0].sharedWindow).toEqual({
      count: 100,
      start: iso(BURST),
      end: iso(BURST + 99 * 10_000),
    });
    // A lead-in value is not part of the window, and the input map is not touched.
    expect(result.get("App-only auth-0")?.breakdown[0].sharedWindow).toBeUndefined();
    expect(marked(map)).toHaveLength(0);
  });

  it("does not mark a rise that the 2 hours before lead up to (the report's daily data end)", () => {
    const lead = spread(BURST - 90 * 60_000, 5, 60); // exactly 5 % of 100
    const map = new Map(apps("App-only auth", [...lead, ...spread(BURST, 100, 10), ...DATA_END]));
    expect(marked(markSharedSignInWindows(map))).toHaveLength(0);
  });

  it("does not judge the pile-up of busy apps just before the report's data end", () => {
    // 300 pollers whose newest value falls in the last 15 minutes, few hourly jobs before.
    const lead = spread(BURST - 90 * 60_000, 10, 300);
    const map = new Map(apps("App-only auth", [...lead, ...spread(BURST, 300, 3)]));
    expect(marked(markSharedSignInWindows(map))).toHaveLength(0);
  });

  it("does not mark 99 values", () => {
    const map = new Map(apps("App-only auth", [...spread(BURST, 99, 10), ...DATA_END]));
    expect(marked(markSharedSignInWindows(map))).toHaveLength(0);
  });

  it("a value exactly 30 minutes after the start is outside the window", () => {
    const map = new Map(apps("App-only auth", [...spread(BURST, 99, 10), BURST + 30 * 60_000, ...DATA_END]));
    expect(marked(markSharedSignInWindows(map))).toHaveLength(0);
  });

  it("judges each sign-in type on its own and never Provisioning or Unspecified", () => {
    const map = new Map([
      ...apps("App-only auth", [...spread(BURST, 60, 10), ...DATA_END]),
      ...apps("Delegated", [...spread(BURST, 60, 10), ...DATA_END]),
      ...apps("Provisioning", spread(BURST, 150, 1)),
      ...apps("Unspecified", spread(BURST, 150, 1)),
    ]);
    expect(marked(markSharedSignInWindows(map))).toHaveLength(0);
  });

  it("merges overlapping windows and stops where the lead-in grows too large", () => {
    // 150 values 16 s apart: a window from value i holds 113 values and i of
    // them lie before it, so starts 0–5 qualify (5 < 5.65) and merge into one
    // window over values 0–117.
    const times = [...spread(BURST, 150, 16), ...DATA_END];
    const result = markSharedSignInWindows(new Map(apps("App-only auth", times)));
    const hits = marked(result);
    expect(hits).toHaveLength(118);
    expect(hits[0].sharedWindow).toEqual({ count: 118, start: iso(times[0]), end: iso(times[117]) });
    expect(result.get("App-only auth-118")?.breakdown[0].sharedWindow).toBeUndefined();
  });

  it("marks only the value in the window, not a newer one of another type", () => {
    const map = new Map(apps("App-only auth", [...spread(BURST, 100, 10), ...DATA_END]));
    map.set("App-only auth-0", {
      lastActivityDateTime: "2026-11-20T00:00:00Z",
      breakdown: [
        { type: "Delegated", lastDateTime: "2026-11-20T00:00:00Z" },
        { type: "App-only auth", lastDateTime: iso(BURST) },
      ],
    });
    const app = markSharedSignInWindows(map).get("App-only auth-0");
    expect(app?.breakdown[0].sharedWindow).toBeUndefined();
    expect(app?.breakdown[1].sharedWindow?.count).toBe(100);
  });
});

describe("fetchAppSignInActivity — shared windows need the whole report", () => {
  /** A report whose first page holds a burst of 100 app-only sign-ins, and one app active a day later. */
  const burstPage = {
    value: [
      ...Array.from({ length: 100 }, (_, i) => ({
        appId: `app-${i}`,
        applicationAuthenticationClientSignInActivity: {
          lastSignInDateTime: new Date(Date.parse("2026-10-03T00:20:00Z") + i * 10_000).toISOString(),
        },
      })),
      { appId: "app-later", applicationAuthenticationClientSignInActivity: { lastSignInDateTime: "2026-10-04T00:20:00Z" } },
    ],
  };

  it("marks the burst once every page is read", async () => {
    const result = await fetchAppSignInActivity(
      async (endpoint) => (endpoint === REPORT ? json(burstPage) : json({ value: [] })),
      new Map(),
      "[test]"
    );
    expect(activityOf(result, "app-0")?.breakdown[0].sharedWindow?.count).toBe(100);
  });

  it("marks nothing when the report breaks off after it", async () => {
    const result = await fetchAppSignInActivity(
      async (endpoint) => {
        if (endpoint === REPORT) return json({ ...burstPage, "@odata.nextLink": REPORT_PAGE_2 });
        if (endpoint === REPORT_PAGE_2) throw new Error("throttled");
        return json({ value: [] });
      },
      new Map(),
      "[test]"
    );
    expect(result.diagnostics[0].status).toBe("error");
    expect(activityOf(result, "app-0")?.breakdown[0].sharedWindow).toBeUndefined();
  });
});

describe("fetchAppSignInActivity — diagnostics", () => {
  it("gives both sources the same role hint, so the start page names the missing role once", async () => {
    const refused: GraphFetchFn = async () => {
      throw new GraphApiError(403, { error: { code: "Authentication_RequestFromUnsupportedUserRole", message: "not in the allowed roles" } });
    };
    const result = await fetchAppSignInActivity(refused, new Map(), "[test]");
    const [report, provisioning] = result.diagnostics;
    expect(report.status).toBe("error");
    expect(report.hint).toContain("Reports Reader");
    expect(provisioning.hint).toBe(report.hint);
  });
});

describe("rebookAppOnlyAsDelegated", () => {
  const WINDOW = { count: 120, start: "2026-12-14T12:00:00Z", end: "2026-12-14T12:20:00Z" };

  it("returns the summary itself when it holds no App-only auth value", () => {
    const summary: AppActivitySummary = {
      lastActivityDateTime: "2026-12-04T13:11:45Z",
      breakdown: [{ type: "Delegated", lastDateTime: "2026-12-04T13:11:45Z" }],
    };
    expect(rebookAppOnlyAsDelegated(summary)).toBe(summary);
  });

  it("renames a lone App-only auth value to Delegated, keeping its date and mark", () => {
    const result = rebookAppOnlyAsDelegated({
      lastActivityDateTime: "2026-12-14T12:05:04Z",
      breakdown: [
        { type: "App-only auth", lastDateTime: "2026-12-14T12:05:04Z", sharedWindow: WINDOW },
        { type: "Provisioning", lastDateTime: "2026-12-01T00:00:00Z" },
      ],
    });
    expect(result).toEqual({
      lastActivityDateTime: "2026-12-14T12:05:04Z",
      breakdown: [
        { type: "Delegated", lastDateTime: "2026-12-14T12:05:04Z", sharedWindow: WINDOW },
        { type: "Provisioning", lastDateTime: "2026-12-01T00:00:00Z" },
      ],
    });
  });

  it("merges into an older Delegated value: the newer date wins, newest first, date unchanged", () => {
    // The case seen live: report app-only 14 Dec, delegated ("Aggregated") 4 Dec.
    const summary: AppActivitySummary = {
      lastActivityDateTime: "2026-12-14T12:05:04Z",
      breakdown: [
        { type: "App-only auth", lastDateTime: "2026-12-14T12:05:04Z", sharedWindow: WINDOW },
        { type: "App-only resource", lastDateTime: "2026-12-10T00:00:00Z" },
        { type: "Delegated", lastDateTime: "2026-12-04T13:11:45Z" },
      ],
    };
    const before = structuredClone(summary);
    const result = rebookAppOnlyAsDelegated(summary);
    expect(result.lastActivityDateTime).toBe(summary.lastActivityDateTime);
    expect(result.breakdown).toEqual([
      { type: "Delegated", lastDateTime: "2026-12-14T12:05:04Z", sharedWindow: WINDOW },
      { type: "App-only resource", lastDateTime: "2026-12-10T00:00:00Z" },
    ]);
    expect(summary).toEqual(before);
  });

  it("keeps a newer Delegated value and drops the older App-only auth one", () => {
    const result = rebookAppOnlyAsDelegated({
      lastActivityDateTime: "2026-12-14T00:00:00Z",
      breakdown: [
        { type: "Delegated", lastDateTime: "2026-12-14T00:00:00Z" },
        { type: "App-only auth", lastDateTime: "2026-12-01T00:00:00Z", sharedWindow: WINDOW },
      ],
    });
    expect(result.breakdown).toEqual([{ type: "Delegated", lastDateTime: "2026-12-14T00:00:00Z" }]);
  });
});

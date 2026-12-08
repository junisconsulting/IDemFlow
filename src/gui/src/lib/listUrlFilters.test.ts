import { describe, expect, it } from "vitest";
import {
  appRegistrationUrlFilters,
  enterpriseAppUrlFilters,
  expiringWithinDaysOf,
  expiringWithinValue,
  groupUrlFilters,
  userUrlFilters,
  withDefaultFilters,
} from "./listUrlFilters";

const p = (query: string) => new URLSearchParams(query);
// Local noon, so the date arithmetic cannot cross a day boundary in any time zone
const NOW = new Date(2026, 10, 28, 12);

describe("appRegistrationUrlFilters", () => {
  it("maps owners, tier and credentials onto the existing column filters", () => {
    expect(appRegistrationUrlFilters(p("owners=none&tier=t0&credentials=expiring"), NOW)).toEqual([
      { id: "ownerCount", value: { names: [], noOwner: true } },
      { id: "tier", value: ["T0"] },
      { id: "credentialStatus", value: { types: [], statuses: ["expiring"], noCredentials: false } },
    ]);
    expect(appRegistrationUrlFilters(p("credentials=expired"), NOW)).toEqual([
      { id: "credentialStatus", value: { types: [], statuses: ["expired"], noCredentials: false } },
    ]);
  });

  it("maps credentials=expiring:N to 'Expiring' within N days", () => {
    expect(appRegistrationUrlFilters(p("credentials=expiring:14"), NOW)).toEqual([
      { id: "credentialStatus", value: { types: [], statuses: ["expiring"], noCredentials: false, expiringWithinDays: 14 } },
    ]);
    for (const bad of ["expiring:", "expiring:0", "expiring:07", "expiring:123456", "expiring:9x", "inactive:14"]) {
      expect(appRegistrationUrlFilters(p(`credentials=${bad}`), NOW)).toEqual([]);
    }
  });

  it("maps usage=never to 'Only never'", () => {
    expect(appRegistrationUrlFilters(p("usage=never"), NOW)).toEqual([
      { id: "lastUsage", value: { from: null, to: null, includeNever: false, neverOnly: true } },
    ]);
  });

  it("maps usage=inactive:N to 'older than N days, or never'", () => {
    expect(appRegistrationUrlFilters(p("usage=inactive:90"), NOW)).toEqual([
      // 90 days before 2026-11-28 is 2026-08-30; "more than 90" ends the day before
      { id: "lastUsage", value: { from: null, to: "2026-08-29", includeNever: true, neverOnly: false } },
    ]);
  });

  it("maps reference=none to the column's 'No reference'", () => {
    expect(appRegistrationUrlFilters(p("reference=none"), NOW)).toEqual([
      { id: "serviceManagementReference", value: { text: "", showEmptyOnly: true } },
    ]);
  });

  it("ignores unknown parameters and values", () => {
    expect(
      appRegistrationUrlFilters(
        p("foo=bar&owners=some&tier=t1&credentials=active&usage=inactive:abc&reference=some"),
        NOW
      )
    ).toEqual([]);
    for (const bad of ["inactive:", "inactive:0", "inactive:-5", "inactive:07", "inactive:123456", "inactive:9x"]) {
      expect(appRegistrationUrlFilters(p(`usage=${bad}`), NOW)).toEqual([]);
    }
  });
});

describe("enterpriseAppUrlFilters", () => {
  it("maps every supported parameter", () => {
    expect(enterpriseAppUrlFilters(p("owners=none&tier=t0&credentials=expired"))).toEqual([
      { id: "ownerCount", value: { names: [], noOwner: true } },
      { id: "tier", value: ["T0"] },
      { id: "credentialStatus", value: ["Expired"] },
    ]);
    expect(enterpriseAppUrlFilters(p("credentials=expiring"))).toEqual([
      { id: "credentialStatus", value: ["Expiring"] },
    ]);
  });

  it("maps credentials=expiring:N to its own readable value", () => {
    expect(enterpriseAppUrlFilters(p("credentials=expiring:14"))).toEqual([
      { id: "credentialStatus", value: ["Expiring within 14 days"] },
    ]);
    expect(expiringWithinDaysOf(expiringWithinValue(14))).toBe(14);
    expect(expiringWithinDaysOf("Expiring")).toBeNull();
    for (const bad of ["expiring:0", "expiring:123456", "expiring:x"]) {
      expect(enterpriseAppUrlFilters(p(`credentials=${bad}`))).toEqual([]);
    }
  });

  it("ignores what it does not support, usage included", () => {
    expect(enterpriseAppUrlFilters(p("usage=never&owners=x&credentials=valid"))).toEqual([]);
  });
});

describe("userUrlFilters", () => {
  it("maps signin, sponsor and status", () => {
    expect(userUrlFilters(p("signin=never&sponsor=none&status=enabled"), NOW)).toEqual([
      { id: "lastSignIn", value: { from: null, to: null, includeNever: false, neverOnly: true } },
      { id: "sponsor", value: { text: "", showEmptyOnly: true } },
      { id: "userStatus", value: ["enabled"] },
    ]);
  });

  it("leaves never-signed-in accounts out of signin=inactive:N", () => {
    expect(userUrlFilters(p("signin=inactive:14"), NOW)).toEqual([
      { id: "lastSignIn", value: { from: null, to: "2026-11-13", includeNever: false, neverOnly: false } },
    ]);
  });

  it("maps signin=idle:N to 'older than N days' judged by the creation date when never signed in", () => {
    expect(userUrlFilters(p("type=guest&signin=idle:90&status=enabled"), NOW)).toEqual([
      { id: "category", value: ["Guest"] },
      { id: "lastSignIn", value: { from: null, to: "2026-08-29", includeNever: false, neverOnly: false, orCreated: true } },
      { id: "userStatus", value: ["enabled"] },
    ]);
    expect(userUrlFilters(p("signin=idle:0"), NOW)).toEqual([]);
    expect(userUrlFilters(p("signin=idle:123456"), NOW)).toEqual([]);
  });

  it("maps type=", () => {
    expect(userUrlFilters(p("type=guest"))).toEqual([{ id: "category", value: ["Guest"] }]);
    expect(userUrlFilters(p("type=guestPending"))).toEqual([{ id: "category", value: ["Guest (Pending)"] }]);
    expect(userUrlFilters(p("type=admin"))).toEqual([{ id: "category", value: ["Admin Account"] }]);
    // The start page's passkey finding (spec admin-passkey-read, decision 44)
    expect(userUrlFilters(p("type=admin&passkey=none"))).toEqual([
      { id: "category", value: ["Admin Account"] },
      { id: "signInMethods", value: ["noPasskey"] },
    ]);
    expect(userUrlFilters(p("type=member"))).toEqual([{ id: "category", value: ["Cloud Member"] }]);
  });

  it("ignores unknown parameters and values", () => {
    expect(
      userUrlFilters(p("type=constructor&signin=inactive:abc&sponsor=some&status=disabled&x=1"), NOW)
    ).toEqual([]);
  });
});

describe("groupUrlFilters", () => {
  it("maps owners, signal and lens", () => {
    expect(groupUrlFilters(p("owners=none&signal=naming&lens=managed"))).toEqual({
      columnFilters: [
        { id: "ownerCount", value: "0" },
        { id: "signals", value: ["naming"] },
      ],
      lens: "managed",
    });
  });

  it("ignores unknown parameters and values", () => {
    expect(groupUrlFilters(p("owners=1&signal=empty&lens=unmanaged&y=2"))).toEqual({
      columnFilters: [],
      lens: "all",
    });
  });
});

describe("withDefaultFilters", () => {
  it("keeps defaults and lets a URL filter on the same column replace its default", () => {
    const defaults = [{ id: "userStatus", value: ["enabled", "disabled"] }];
    expect(withDefaultFilters(defaults, [])).toEqual(defaults);
    expect(
      withDefaultFilters(defaults, [
        { id: "userStatus", value: ["enabled"] },
        { id: "sponsor", value: { text: "", showEmptyOnly: true } },
      ])
    ).toEqual([
      { id: "userStatus", value: ["enabled"] },
      { id: "sponsor", value: { text: "", showEmptyOnly: true } },
    ]);
  });
});

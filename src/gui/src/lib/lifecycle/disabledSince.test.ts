import { describe, it, expect } from "vitest";
import { InteractionRequiredAuthError } from "@azure/msal-browser";
import { GraphApiError } from "@/lib/errors";
import type { GraphFetchFn } from "@/lib/graphHelpers";
import {
  findDisablingEvent,
  purgeDate,
  readDisabledSince,
  unknownReason,
  REASON_FAILED,
  REASON_LICENCE,
  REASON_NOT_FOUND,
  REASON_NO_SESSION,
  REASON_ROLE,
  REASON_THROTTLED,
  REASON_TOO_MANY,
  type AuditEvent,
} from "./disabledSince";

const ID = "11111111-1111-1111-1111-111111111111";

/** An audit event shaped like the ones seen live in the DEV tenant (2026-11-20). */
function event(
  activity: string,
  at: string,
  props: [string, string][],
  extra: Partial<AuditEvent> = {},
): AuditEvent {
  return {
    activityDisplayName: activity,
    activityDateTime: at,
    result: "success",
    initiatedBy: { user: { userPrincipalName: "admin@contoso.example" } },
    targetResources: [
      { id: ID, modifiedProperties: props.map(([displayName, newValue]) => ({ displayName, newValue })) },
    ],
    ...extra,
  };
}

describe("findDisablingEvent", () => {
  it("takes the newest change of AccountEnabled to false, with its initiator", () => {
    const events = [
      event("Update service principal", "2026-11-20T09:41:20Z", [["Included Updated Properties", '""']]),
      event("Update service principal", "2026-11-19T08:00:00Z", [["AccountEnabled", "[false]"]]),
      event("Update service principal", "2026-11-10T08:00:00Z", [["AccountEnabled", "[false]"]]),
    ];
    expect(findDisablingEvent(events, ID, "servicePrincipal")).toEqual({
      at: "2026-11-19T08:00:00Z",
      by: "admin@contoso.example",
      atCreation: false,
    });
  });

  it("never reaches past a newer enable: the disable after it is not logged yet", () => {
    const events = [
      event("Update user", "2026-11-20T08:00:00Z", [["AccountEnabled", "[true]"]]),
      event("Update user", "2026-11-01T08:00:00Z", [["AccountEnabled", "[false]"]]),
    ];
    expect(findDisablingEvent(events, ID, "user")).toEqual({ reason: REASON_NOT_FOUND });
  });

  it("ignores other properties, other objects and failed events", () => {
    const events = [
      event("Update user", "2026-11-19T08:00:00Z", [["DisplayName", '["false"]']]),
      event("Update user", "2026-11-18T08:00:00Z", [["AccountEnabled", "[false]"]], { result: "failure" }),
      {
        ...event("Update user", "2026-11-17T08:00:00Z", [["AccountEnabled", "[false]"]]),
        targetResources: [{ id: "other", modifiedProperties: [{ displayName: "AccountEnabled", newValue: "[false]" }] }],
      },
    ];
    expect(findDisablingEvent(events, ID, "user")).toBeNull();
  });

  it("reads an app registration's isDisabled set to true", () => {
    const events = [event("Update application", "2026-11-20T09:41:20Z", [["IsDisabled", "[true]"]])];
    expect(findDisablingEvent(events, ID, "application")).toMatchObject({ at: "2026-11-20T09:41:20Z" });
    expect(findDisablingEvent(events, ID, "user")).toBeNull();
  });

  it("counts a creation that set the object disabled", () => {
    const events = [event("Add user", "2026-11-20T09:41:18Z", [["AccountEnabled", "[false]"]])];
    expect(findDisablingEvent(events, ID, "user")).toMatchObject({ atCreation: true });
  });

  it("names an application initiator, and nobody when the event names nobody", () => {
    const byApp = event("Update device", "2026-11-20T08:00:00Z", [["AccountEnabled", "[false]"]], {
      initiatedBy: { app: { displayName: "Intune" } },
    });
    expect(findDisablingEvent([byApp], ID, "device")).toMatchObject({ by: "Intune" });
    expect(findDisablingEvent([{ ...byApp, initiatedBy: null }], ID, "device")).toMatchObject({ by: null });
  });
});

describe("unknownReason", () => {
  it("maps each refusal to its reason", () => {
    expect(unknownReason(new InteractionRequiredAuthError("consent_required"))).toBe(REASON_NO_SESSION);
    expect(
      unknownReason(
        new GraphApiError(403, {
          error: { code: "Authentication_RequestFromNonPremiumTenantOrB2CTenant", message: "x" },
        }),
      ),
    ).toBe(REASON_LICENCE);
    expect(
      unknownReason(
        new GraphApiError(403, { error: { code: "Authentication_RequestFromUnsupportedUserRole", message: "x" } }),
      ),
    ).toBe(REASON_ROLE);
    expect(
      unknownReason(new GraphApiError(403, { error: { code: "Authorization_RequestDenied", message: "x" } })),
    ).toBe(REASON_ROLE);
    expect(unknownReason(new GraphApiError(429, null))).toBe(REASON_THROTTLED);
    expect(unknownReason(new GraphApiError(500, null))).toBe(REASON_FAILED);
    expect(unknownReason(new TypeError("Failed to fetch"))).toBe(REASON_FAILED);
  });
});

describe("readDisabledSince", () => {
  /** A fake Graph that serves `pages` in turn and records each request. */
  function fakeGraph(pages: AuditEvent[][], endless = false) {
    const calls: { url: string; options: Parameters<GraphFetchFn>[1] }[] = [];
    const graphFetch: GraphFetchFn = async (url, options) => {
      calls.push({ url, options });
      const index = calls.length - 1;
      const more = endless || index < pages.length - 1;
      return new Response(
        JSON.stringify({
          value: pages[Math.min(index, pages.length - 1)],
          ...(more ? { "@odata.nextLink": "https://graph.microsoft.com/v1.0/auditLogs/directoryAudits?$skiptoken=x" } : {}),
        }),
      );
    };
    return { graphFetch, calls };
  }

  it("reads per object, newest first, silently, and stops at the page with the event", async () => {
    const hit = event("Update user", "2026-11-19T08:00:00Z", [["AccountEnabled", "[false]"]]);
    const { graphFetch, calls } = fakeGraph([[], [hit], []]);
    const result = await readDisabledSince(graphFetch, ID, "user");
    expect(result).toMatchObject({ at: "2026-11-19T08:00:00Z" });
    expect(calls).toHaveLength(2);
    expect(decodeURIComponent(calls[0].url)).toContain(`targetResources/any(t: t/id eq '${ID}')`);
    expect(calls[0].url).toContain("$orderby=activityDateTime desc");
    expect(calls[0].options).toMatchObject({ scopes: ["AuditLog.Read.All"], interactive: false });
  });

  it("says not found when the log ends without the event", async () => {
    const { graphFetch } = fakeGraph([[]]);
    expect(await readDisabledSince(graphFetch, ID, "user")).toEqual({ reason: REASON_NOT_FOUND });
  });

  it("gives up after three pages", async () => {
    const { graphFetch, calls } = fakeGraph([[]], true);
    expect(await readDisabledSince(graphFetch, ID, "user")).toEqual({ reason: REASON_TOO_MANY });
    expect(calls).toHaveLength(3);
  });

  it("turns a failure into a reason instead of throwing", async () => {
    const graphFetch: GraphFetchFn = async () => {
      throw new GraphApiError(429, null);
    };
    expect(await readDisabledSince(graphFetch, ID, "user")).toEqual({ reason: REASON_THROTTLED });
  });
});

describe("purgeDate", () => {
  it("is 30 days after the deletion", () => {
    expect(purgeDate("2026-11-01T10:00:00Z")).toBe("2026-12-01T10:00:00.000Z");
  });
});

/**
 * Tests for buildUserVariables (automation-engine.cjs): the last sign-in of
 * the user-disabled and user-deleted mails.
 *
 * The Users page flags a sign-in it could not read (Microsoft Graph refused
 * signInActivity, for example in a tenant without Entra ID P1/P2) with
 * lastSignInUnknown. Without the flag the mail would tell the manager the
 * user never signed in.
 */
import { describe, it, expect, vi, afterEach } from "vitest";
// CommonJS imports — Vitest handles the CJS interop; tests/ is outside tsc -b.
import { buildUserVariables } from "../automation-engine.cjs";
import { buildBrandVariables, readTemplates, renderNotificationTemplate, DEFAULT_ENVELOPE_BODY } from "../notification-templates.cjs";

const RECIPIENT = {
  displayName: "Jane Doe",
  mail: "jane.doe@example.com",
  userPrincipalName: "jane.doe@example.com",
};

const USER = {
  id: "5b1e7c2a-3d4f-4a6b-8c9d-0e1f2a3b4c5d",
  displayName: "John Smith",
  userPrincipalName: "john.smith@example.com",
  jobTitle: null,
  department: null,
};

/** The variable map the notify-lifecycle route builds for one recipient. */
function vars(user: Record<string, unknown>) {
  return buildUserVariables({ ...USER, ...user }, RECIPIENT, "noreply@example.com", 30, "", {}, "", buildBrandVariables());
}

describe("buildUserVariables — last sign-in", () => {
  it("says Unknown for a sign-in that could not be read", () => {
    const v = vars({ lastSignInDateTime: null, lastSignInUnknown: true });
    expect(v.lastSignInDate).toBe("Unknown");
    expect(v.daysInactive).toBe("");
  });

  it("says Never only for a user read as never signed in", () => {
    const v = vars({ lastSignInDateTime: null, lastSignInUnknown: false });
    expect(v.lastSignInDate).toBe("Never");
    expect(v.daysInactive).toBe("");
  });

  it("writes only the date in the mail when there is none to count from", () => {
    // Not "Never (never signed in)" or "Unknown (could not be read)": the empty "()" is dropped.
    const body = readTemplates()["user-disabled"].body;
    for (const [user, date] of [[{ lastSignInDateTime: null }, "Never"], [{ lastSignInDateTime: null, lastSignInUnknown: true }, "Unknown"]] as const) {
      const html = renderNotificationTemplate(body, DEFAULT_ENVELOPE_BODY, vars(user));
      expect(html).toContain(date);
      expect(html).not.toContain(`${date} (`);
      expect(html).not.toContain("()");
    }
    // Only a variable's own parentheses go: an app named "Billing ()" keeps its name.
    expect(renderNotificationTemplate("<p>{{appName}} ({{daysInactive}})</p>", "{{mailBody}}", { appName: "Billing ()", daysInactive: "" })).toBe("<p>Billing ()</p>");
  });

  afterEach(() => vi.useRealTimers());

  it("says how long ago a known sign-in was, with its unit", () => {
    // Counted in UTC calendar days, like the date printed beside it. Frozen clock, so no run crosses midnight.
    vi.useFakeTimers({ now: new Date("2026-12-04T10:00:00Z") });
    const startOfToday = Date.parse("2026-12-04");
    const at = (days: number, hourUtc: number) => new Date(startOfToday - days * 86_400_000 + hourUtc * 3_600_000).toISOString();
    expect(vars({ lastSignInDateTime: at(157, 12) }).daysInactive).toBe("157 days ago");
    expect(vars({ lastSignInDateTime: at(1, 23.9) }).daysInactive).toBe("1 day ago");
    expect(vars({ lastSignInDateTime: at(0, 0) }).daysInactive).toBe("today");
  });
});

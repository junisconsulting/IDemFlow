import { describe, it, expect } from "vitest";
import {
  caPolicyExclusions,
  caPolicyTarget,
  type PrincipalNames,
} from "@/components/eam/CaPolicyColumns";
import type { CaPolicy } from "@/types/conditionalAccess";

/** Global Administrator — named from the tier data. */
const GLOBAL_ADMIN_TEMPLATE_ID = "62e90394-69f5-4237-9190-012177145e10";

const names: PrincipalNames = new Map([
  ["g1", { displayName: "grp-ca-include-admins", kind: "group" }],
  ["g2", { displayName: "grp-ca-include-guests", kind: "group" }],
  ["g3", { displayName: "grp-ca-exclude-breakglass", kind: "group" }],
  ["u1", { displayName: "bg-01@contoso.com", kind: "user" }],
]);

function policy(users: Partial<NonNullable<CaPolicy["conditions"]["users"]>>): CaPolicy {
  return {
    id: "p1",
    displayName: "CA001",
    state: "enabled",
    createdDateTime: "2026-01-01T00:00:00Z",
    modifiedDateTime: "2026-01-01T00:00:00Z",
    conditions: { users },
    grantControls: null,
    sessionControls: null,
  };
}

describe("caPolicyTarget", () => {
  it("names groups instead of counting them", () => {
    expect(caPolicyTarget(policy({ includeGroups: ["g1"] }), names)).toBe(
      "grp-ca-include-admins",
    );
  });

  it("names directory roles from the tier data, by template id", () => {
    // Roles only exist as directory objects once activated, so a batch
    // id lookup would miss exactly the ones nobody has used yet.
    expect(caPolicyTarget(policy({ includeRoles: [GLOBAL_ADMIN_TEMPLATE_ID] }), names)).toBe(
      "Global Administrator",
    );
  });

  it("keeps the id of a role the tier data does not list", () => {
    expect(caPolicyTarget(policy({ includeRoles: ["custom-role-id"] }), names)).toBe(
      "custom-role-id",
    );
  });

  it("keeps 'All users' as its own answer", () => {
    expect(caPolicyTarget(policy({ includeUsers: ["All"] }), names)).toBe("All users");
  });

  it("falls back to the raw id rather than dropping an unknown principal", () => {
    // A dropped row would read as "nobody is targeted" — the opposite
    // of the truth.
    expect(caPolicyTarget(policy({ includeGroups: ["unknown-id"] }), names)).toBe(
      "unknown-id",
    );
  });

  it("returns an em dash when nothing is targeted", () => {
    expect(caPolicyTarget(policy({}), names)).toBe("—");
  });

  it("names the guests-and-external-users keyword instead of printing it raw", () => {
    expect(caPolicyTarget(policy({ includeUsers: ["GuestsOrExternalUsers"] }), names)).toBe(
      "All guest and external users",
    );
  });
});

describe("caPolicyExclusions", () => {
  it("merges excluded users and groups into one list of names", () => {
    const out = caPolicyExclusions(
      policy({ excludeUsers: ["u1"], excludeGroups: ["g3"] }),
      names,
    );
    expect(out).toBe("bg-01@contoso.com, grp-ca-exclude-breakglass");
  });

  it("returns an em dash when nothing is excluded", () => {
    expect(caPolicyExclusions(policy({}), names)).toBe("—");
  });

  it("lists excluded roles — everyone holding the role bypasses the policy", () => {
    const out = caPolicyExclusions(
      policy({ excludeGroups: ["g3"], excludeRoles: [GLOBAL_ADMIN_TEMPLATE_ID] }),
      names,
    );
    expect(out).toBe("grp-ca-exclude-breakglass · Global Administrator");
  });

  it("reports guests excluded through the current schema's guest scope", () => {
    // A policy that exempts guests only this way must not read "—", which
    // would claim nobody is excluded.
    const out = caPolicyExclusions(
      policy({
        excludeGuestsOrExternalUsers: {
          guestOrExternalUserTypes: "internalGuest,b2bDirectConnectUser",
          externalTenants: { membershipKind: "enumerated", members: ["t1", "t2"] },
        },
      }),
      names,
    );
    expect(out).toBe("Guests: local guests, B2B direct connect users from 2 listed tenant(s)");
  });

  it("ignores an empty guest scope and keeps an unknown future kind as sent", () => {
    expect(
      caPolicyTarget(policy({ includeGuestsOrExternalUsers: { guestOrExternalUserTypes: "none" } }), names),
    ).toBe("—");
    expect(
      caPolicyTarget(
        policy({ includeGuestsOrExternalUsers: { guestOrExternalUserTypes: "futureKind" } }),
        names,
      ),
    ).toBe("Guests: futureKind");
  });

  it("names the guests-and-external-users keyword in exclusions too", () => {
    expect(caPolicyExclusions(policy({ excludeUsers: ["GuestsOrExternalUsers"] }), names)).toBe(
      "All guest and external users",
    );
  });
});

describe("truncation — the table abbreviates, the export does not", () => {
  const many = policy({ excludeGroups: ["g1", "g2", "g3"] });

  it("abbreviates for the table so a row stays readable", () => {
    expect(caPolicyExclusions(many, names, 2)).toBe(
      "grp-ca-include-admins, grp-ca-include-guests +1 more",
    );
  });

  it("spells out every principal for the CSV export", () => {
    // A "+1 more" in an audit export is worthless, and a spreadsheet
    // has no width problem.
    expect(caPolicyExclusions(many, names)).toBe(
      "grp-ca-include-admins, grp-ca-include-guests, grp-ca-exclude-breakglass",
    );
  });

  it("does not append a tail when the list fits the limit", () => {
    expect(caPolicyExclusions(policy({ excludeGroups: ["g1", "g2"] }), names, 2)).toBe(
      "grp-ca-include-admins, grp-ca-include-guests",
    );
  });
});

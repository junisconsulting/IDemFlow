/**
 * Tests for buildGroupVariables (automation-engine.cjs) against the
 * group-deleted mail template.
 *
 * The failure this guards is silent: a template token with no matching
 * variable does not throw — it renders as an empty string, so an owner
 * receives a mail with a blank "Members at deletion" row and nobody finds
 * out. The first test therefore drives the assertion off the template's own
 * {{tokens}} rather than a hand-written list, so adding a fact to the
 * template without a variable to fill it goes red here.
 */
import { describe, it, expect } from "vitest";
// CommonJS imports — Vitest handles the CJS interop; tests/ is outside tsc -b.
import { buildGroupVariables } from "../automation-engine.cjs";
import {
  buildBrandVariables,
  renderStandardLayout,
} from "../notification-templates.cjs";
import { STANDARD_CONTENT } from "../notification-layout.cjs";

const OWNER = {
  displayName: "Jane Doe",
  mail: "jane.doe@example.com",
  userPrincipalName: "jane.doe@example.com",
};

const GROUP = {
  id: "c7e4d2f1-0a9b-4c3d-8e7f-2b1a0c9d8e7f",
  displayName: "grp-spo-projecthub-member",
  description: "Read access to HR reporting",
  category: "security",
  memberCount: 14,
};

/** Build the variable map the backend route would build. Brand tokens come
 *  from buildBrandVariables exactly as buildMailContext supplies them, so the
 *  coverage test below cannot be satisfied by a hand-maintained allowlist that
 *  silently grows every time the layout gains a token. */
function vars(group = GROUP, owner = OWNER, graceDays: number | undefined = 30) {
  return buildGroupVariables(
    group,
    owner,
    "noreply@example.com",
    graceDays,
    "",
    {},
    "",
    buildBrandVariables(),
  );
}

/** Every {{token}} the subject + rendered body reference. */
function tokensIn(text: string): string[] {
  return [...text.matchAll(/\{\{(\w+)\}\}/g)].map((m) => m[1]);
}

describe("buildGroupVariables", () => {
  it("produces every token the group-deleted template references", () => {
    const body = renderStandardLayout(STANDARD_CONTENT["group-deleted"]);
    const subject = '[Notice] The group "{{groupName}}" has been deleted';
    const produced = vars();

    // The only tokens lifecycleNotifyHandler adds after buildVars returns.
    const injectedByHandler = new Set(["teamName", "documentUrl", "faqUrl"]);

    const missing = [...new Set(tokensIn(subject + body))]
      .filter((t) => !injectedByHandler.has(t))
      .filter((t) => !(t in produced));

    expect(missing).toEqual([]);
  });

  it("keeps a zero member count instead of collapsing it to a fallback", () => {
    // An empty group is exactly the kind most likely to be deleted, so "0"
    // must survive — a falsy check here would print "unknown".
    expect(vars({ ...GROUP, memberCount: 0 }).memberCount).toBe("0");
  });

  it("reports an unknown member count when enrichment never produced one", () => {
    // useGroups leaves memberCount null past ENRICHMENT_MAX_GROUPS.
    expect(vars({ ...GROUP, memberCount: null }).memberCount).toBe("unknown");
  });

  it("defaults the grace period to Entra's 30-day group recycle bin", () => {
    // Not the 90 days the app-registration builder uses.
    expect(vars(GROUP, OWNER, undefined).gracePeriodDays).toBe("30");
  });

  it("dates the deletion by the grace period", () => {
    const expected = new Date();
    expected.setUTCDate(expected.getUTCDate() + 7);
    expect(vars(GROUP, OWNER, 7).deletionDate).toBe(
      expected.toISOString().slice(0, 10),
    );
  });

  it("maps the frontend category to wording an owner understands", () => {
    expect(vars({ ...GROUP, category: "m365" }).groupType).toBe("Microsoft 365");
    expect(vars({ ...GROUP, category: "distribution" }).groupType).toBe("Distribution");
    // An unexpected value must not render blank in the mail
    expect(vars({ ...GROUP, category: "something-new" }).groupType).toBe("Security");
    // The category arrives over HTTP. A bare object index would resolve
    // "toString" to a function, survive the || fallback, and stringify a
    // chunk of JavaScript into the mail — hence the Map.
    expect(vars({ ...GROUP, category: "toString" }).groupType).toBe("Security");
    expect(vars({ ...GROUP, category: "constructor" }).groupType).toBe("Security");
  });

  it("falls back to the UPN when an owner has no mail address", () => {
    const owner = { displayName: "Ops", mail: null, userPrincipalName: "ops@example.com" };
    expect(vars(GROUP, owner).ownerEmail).toBe("ops@example.com");
  });

  it("renders a description placeholder rather than an empty row", () => {
    expect(vars({ ...GROUP, description: null }).groupDescription).toBe("—");
  });
});

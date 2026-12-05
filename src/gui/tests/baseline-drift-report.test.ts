/**
 * Tests for the "Baseline drift report" automation
 * (runBaselineDriftReport in automation-engine.cjs).
 *
 * The engine is the real TypeScript baselines entry, injected instead of
 * the built bundle and bound to a stubbed Graph — so these cover the
 * TypeScript↔CommonJS seam as it runs in production, without a network.
 * Pinned here: who gets mail in Live, Dry Run and Dry Run preview; when
 * the stored state may move on (only once everybody was reached); the
 * refusals that stop a run before it checks anything; and that nothing
 * tenant-specific — a Conditional Access policy name — reaches the mail,
 * the run history or the persisted state.
 */
import { describe, it, expect, afterAll } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildDriftResult, runHeadlessDriftCheck, type HeadlessDriftCheckInput } from "@/lib/baselines/backendEntry";
import { CATEGORY_BY_ID, POSTURE_CATALOG } from "@/lib/baselines/postureCatalog";
import { GraphApiError } from "@/lib/errors";
import type { GraphFetch } from "@/lib/graph/executeGraphFetch";

// The template store path is resolved at module load (the engine requires
// notification-templates.cjs), so DATA_DIR must point at a throwaway
// directory first — hence require() rather than a hoisted import.
const dir = mkdtempSync(join(tmpdir(), "idemflow-drift-report-"));
process.env.DATA_DIR = dir;
const { runBaselineDriftReport } = require("../automation-engine.cjs");

afterAll(() => rmSync(dir, { recursive: true, force: true }));

const TENANT = "00000000-0000-4000-8000-00000000aaaa";
const BREAK_GLASS = "00000000-0000-4000-8000-0000000000bb";
const SENTINEL_POLICY = "SENTINEL-POLICY-NAME";
/** An app-only token as far as the engine looks at it: only `tid` is read */
const TOKEN = ["e30", Buffer.from(JSON.stringify({ tid: TENANT })).toString("base64url"), "sig"].join(".");
const ACTION_STEP = { type: "action", actionId: "baseline-drift-report", templateKey: "baseline-drift-changed" };
const RECIPIENTS = "iam-team@contoso.test\nsecops@contoso.test";

/** The shipped Hardened authorization policy, as a tenant that matches it returns it */
const AUTHZ_DESIRED = CATEGORY_BY_ID["tenant-authz"].postures[0].resources[0].desired;

/** A JSON 200 response, the shape the real graphFetch hands back */
function ok(body: unknown): Response {
  return new Response(JSON.stringify(body), { status: 200 });
}

/**
 * A tenant whose authorization policy reads `authz` and whose only CA
 * policy fails to exclude the declared break-glass account. Everything
 * else is not found — reported as missing or failed, the same way every
 * run, which is all the change detection needs. The organization reads
 * `orgName` when given, else it is not found like a missing permission.
 */
function tenantGraph(authz: Record<string, unknown>, orgName?: string): GraphFetch {
  return async (endpoint) => {
    if (orgName && endpoint.startsWith("/organization")) return ok({ value: [{ displayName: orgName, verifiedDomains: [] }] });
    if (endpoint.startsWith("/policies/authorizationPolicy")) return ok(authz);
    if (endpoint.startsWith("/identity/conditionalAccess/policies")) {
      return ok({
        value: [
          {
            id: "policy-1",
            displayName: SENTINEL_POLICY,
            state: "enabled",
            conditions: { users: { excludeUsers: [], excludeGroups: [] } },
            grantControls: null,
            sessionControls: null,
          },
        ],
      });
    }
    if (endpoint.startsWith(`/users/${BREAK_GLASS}/transitiveMemberOf`)) return ok({ value: [] });
    if (endpoint.startsWith(`/users/${BREAK_GLASS}`)) {
      return ok({ id: BREAK_GLASS, displayName: "BG", userPrincipalName: "bg@contoso.test" });
    }
    throw new GraphApiError(404, null);
  };
}

/** The bundle, as runBaselineDriftReport loads it — bound to a stubbed tenant */
function engineFor(authz: Record<string, unknown>, orgName?: string) {
  return () => ({
    runHeadlessDriftCheck: (input: HeadlessDriftCheckInput) =>
      runHeadlessDriftCheck({ ...input, graphFetch: tenantGraph(authz, orgName) }),
    buildDriftResult,
  });
}

type SentMail = { to: string; subject: string; body: string };

/** The engine context server.cjs builds, with a recording sendMail */
function contextWith(overrides: Record<string, unknown> = {}) {
  const sent: SentMail[] = [];
  const context = {
    authMode: "app-registration",
    driftState: {},
    readBaselineInputs: () => ({
      activePostures: {},
      overrides: {},
      caConfig: { breakGlassUserIds: [BREAK_GLASS], namingSchema: null },
      tenantLabel: "Contoso <b>Prod</b>",
    }),
    sendMail: async (mail: SentMail) => {
      sent.push(mail);
    },
    sendDryRunPreview: false,
    previewRecipients: [],
    senderMailbox: "noreply@contoso.test",
    teamName: "IAM Team",
    ...overrides,
  };
  return { context, sent };
}

/** One report run */
function run(
  mode: "live" | "dry-run",
  context: Record<string, unknown>,
  authz: Record<string, unknown> = AUTHZ_DESIRED,
  parameters: Record<string, unknown> = { recipients: RECIPIENTS },
) {
  return runBaselineDriftReport({
    actionStep: ACTION_STEP,
    parameters,
    token: TOKEN,
    mode,
    context,
    loadEngine: engineFor(authz),
  });
}

describe("runBaselineDriftReport — Live", () => {
  it("mails every recipient on the first run and hands back the state to remember", async () => {
    const { context, sent } = contextWith();
    const result = await run("live", context);

    expect(sent.map((m) => m.to)).toEqual(["iam-team@contoso.test", "secops@contoso.test"]);
    expect(sent[0].subject).toMatch(/^\[Baseline drift\] /);
    // One flat row per category — no children, or the history says "apps processed".
    expect(result.processedCount).toBe(POSTURE_CATALOG.length);
    expect(result.actions.every((row: { children?: unknown }) => row.children === undefined)).toBe(true);
    expect(result.driftState.mode).toBe("live");
    expect(result.driftState.state.drift.tenantId).toBe(TENANT);
  });

  it("sends nothing when the next run finds the same picture", async () => {
    const first = await run("live", contextWith().context);
    const { context, sent } = contextWith({ driftState: { live: first.driftState.state } });

    const second = await run("live", context);

    expect(sent).toEqual([]);
    expect(second.actions.at(-1).action).toContain("No change");
    expect(second.driftState).toBeDefined();
  });

  it("ignores the rmau category an earlier version chose and checked, without a mail", async () => {
    const first = await run("live", contextWith().context);
    const { drift } = first.driftState.state;
    const stale = {
      ...first.driftState.state,
      drift: { ...drift, categories: { ...drift.categories, rmau: { postureId: "eam-v2-2", failed: false, resources: {} } } },
    };
    const { context, sent } = contextWith({ driftState: { live: stale } });
    const inputs = context.readBaselineInputs();
    context.readBaselineInputs = () => ({ ...inputs, activePostures: { rmau: "eam-v2-2" } });

    const second = await run("live", context);

    expect(sent).toEqual([]);
    expect(second.processedCount).toBe(POSTURE_CATALOG.length);
    expect(second.driftState.state.drift.categories).not.toHaveProperty("rmau");
  });

  it("mails again once the drift changes", async () => {
    const first = await run("live", contextWith().context);
    const { context, sent } = contextWith({ driftState: { live: first.driftState.state } });

    await run("live", context, { ...AUTHZ_DESIRED, blockMsolPowerShell: false });

    expect(sent).toHaveLength(2);
  });

  it("keeps the old state when no mail got through, so the next run tries again", async () => {
    const { context } = contextWith({
      sendMail: async () => {
        throw new Error("Graph sendMail 403");
      },
    });

    const result = await run("live", context);

    expect(result.status).toBe("partial");
    expect(result.driftState).toBeUndefined();
  });

  it("moves on once anyone was reached — one dead address must not re-mail the rest every run", async () => {
    const { context } = contextWith({
      sendMail: async ({ to }: SentMail) => {
        if (to === "secops@contoso.test") throw new Error("Graph sendMail 400");
      },
    });

    const result = await run("live", context);

    expect(result.status).toBe("partial");
    expect(result.driftState).toBeDefined();
  });

  it("sends the current picture to a newly added recipient without waiting for a drift change", async () => {
    const first = await run("live", contextWith().context, AUTHZ_DESIRED, {
      recipients: "iam-team@contoso.test",
    });
    const { context, sent } = contextWith({ driftState: { live: first.driftState.state } });

    await run("live", context);

    expect(sent.map((m) => m.to)).toEqual(["iam-team@contoso.test", "secops@contoso.test"]);
  });

  it("keeps the old state under a test redirect — the real recipients were never told", async () => {
    const { context, sent } = contextWith({ testRecipient: "me@contoso.test" });

    const result = await run("live", context);

    expect(sent.every((m) => m.to === "me@contoso.test")).toBe(true);
    expect(result.driftState).toBeUndefined();
  });

  it("names the tenant with its ID, falling back to the escaped label while the organization is unreadable", async () => {
    const { context, sent } = contextWith();
    await run("live", context);

    expect(sent[0].body).toContain("<b>Contoso &lt;b&gt;Prod&lt;/b&gt;</b>");
    expect(sent[0].body).toContain(`Tenant ID ${TENANT}`);
    expect(sent[0].body).not.toContain("Contoso <b>Prod</b>");
  });

  it("names the tenant as Entra does when the organization is readable", async () => {
    const { context, sent } = contextWith();
    await runBaselineDriftReport({
      actionStep: ACTION_STEP,
      parameters: { recipients: RECIPIENTS },
      token: TOKEN,
      mode: "live",
      context,
      loadEngine: engineFor(AUTHZ_DESIRED, "Contoso Ltd"),
    });

    expect(sent[0].body).toContain("<b>Contoso Ltd</b>");
    expect(sent[0].body).toContain(`Contoso Ltd<br><span style="color:#6b7280;font-size:12px;">Tenant ID ${TENANT}</span>`);
    expect(sent[0].body).not.toContain("Prod");
  });
});

describe("runBaselineDriftReport — Dry Run", () => {
  it("sends no mail without preview recipients and remembers its own slice", async () => {
    const { context, sent } = contextWith();

    const result = await run("dry-run", context);

    expect(sent).toEqual([]);
    expect(result.actions.at(-1).action).toBe(
      "[DRY RUN] Send mail to iam-team@contoso.test, secops@contoso.test — not sent: no Dry-Run preview recipients in Settings",
    );
    expect(result.driftState.mode).toBe("dry-run");
  });

  it("blames the automation's own switch when preview recipients exist", async () => {
    // The context server.cjs builds: the flag is off, the list is not empty.
    const { context, sent } = contextWith({ previewRecipients: ["admin-a@contoso.test"] });

    const result = await run("dry-run", context);

    expect(sent).toEqual([]);
    expect(result.actions.at(-1).action).toMatch(/— not sent: Dry-Run preview is off for this automation$/);
  });

  it("sends each preview recipient ONE preview, however many real recipients there are", async () => {
    const { context, sent } = contextWith({
      sendDryRunPreview: true,
      previewRecipients: ["admin-a@contoso.test", "admin-b@contoso.test"],
    });

    await run("dry-run", context);

    expect(sent.map((m) => m.to)).toEqual(["admin-a@contoso.test", "admin-b@contoso.test"]);
    expect(sent[0].subject).toMatch(/^\[DRY RUN PREVIEW\] /);
  });

  it("sends a preview as soon as previews are switched on, even when nothing drifted since", async () => {
    const logOnly = await run("dry-run", contextWith().context);
    const { context, sent } = contextWith({
      driftState: { "dry-run": logOnly.driftState.state },
      sendDryRunPreview: true,
      previewRecipients: ["admin-a@contoso.test"],
    });

    await run("dry-run", context);

    expect(sent.map((m) => m.to)).toEqual(["admin-a@contoso.test"]);
  });
});

describe("runBaselineDriftReport — refusals", () => {
  const neverLoaded = () => {
    throw new Error("the engine must not be loaded for a refused run");
  };

  it.each([
    ["delegated mode", { authMode: "delegated" }, TOKEN, RECIPIENTS, "Backend identity check"],
    ["a token without tenant", {}, "not-a-jwt", RECIPIENTS, "Tenant lookup"],
    ["no recipients", {}, TOKEN, " \n ", "Recipient check"],
  ])("stops before checking anything on %s", async (_case, overrides, token, recipients, action) => {
    const { context, sent } = contextWith(overrides);

    const result = await runBaselineDriftReport({
      actionStep: ACTION_STEP,
      parameters: { recipients },
      token,
      mode: "live",
      context,
      loadEngine: neverLoaded,
    });

    expect(result.status).toBe("failed");
    expect(result.actions[0].action).toBe(action);
    expect(result.driftState).toBeUndefined();
    expect(sent).toEqual([]);
  });

  it("names the build step when the backend bundle is missing", async () => {
    const result = await runBaselineDriftReport({
      actionStep: ACTION_STEP,
      parameters: { recipients: RECIPIENTS },
      token: TOKEN,
      mode: "live",
      context: contextWith().context,
      loadEngine: () => null,
    });

    expect(result.status).toBe("failed");
    expect(result.actions[0].error).toContain("npm run build");
  });
});

describe("runBaselineDriftReport — stored result and mail links (spec drift-signal)", () => {
  const drifted = { ...AUTHZ_DESIRED, blockMsolPowerShell: false };
  /** The stored result's entry for the authorization policy */
  const authzCheck = (result: { driftResult: { checks: { categoryId: string; since: string | null }[] } }) =>
    result.driftResult.checks.find((c) => c.categoryId === "tenant-authz");

  it("returns the result on every run, also when no mail was sent, and carries since across modes", async () => {
    const first = await run("live", contextWith().context, drifted);
    const since = authzCheck(first)?.since;
    expect(since).toBe(first.driftResult.checkedAt);

    // Dry Run, nothing changed, no preview: no mail, yet a result with the same since.
    const { context, sent } = contextWith({ driftResult: first.driftResult });
    const second = await run("dry-run", context, drifted);
    expect(sent).toEqual([]);
    expect(authzCheck(second)?.since).toBe(since);
  });

  it("returns the result although no mail got through", async () => {
    const { context } = contextWith({
      sendMail: async () => {
        throw new Error("Graph sendMail 403");
      },
    });
    const result = await run("live", context, drifted);
    expect(result.driftState).toBeUndefined();
    expect(authzCheck(result)).toBeDefined();
  });

  it("returns no result for a run that checked nothing", async () => {
    const { context } = contextWith();
    const result = await runBaselineDriftReport({
      actionStep: ACTION_STEP,
      parameters: { recipients: RECIPIENTS },
      token: "not-a-jwt",
      mode: "live",
      context,
      loadEngine: engineFor(drifted),
    });
    expect(result.status).toBe("failed");
    expect(result).not.toHaveProperty("driftResult");
  });

  it("names since when each check drifts and links the button to the Drift Overview", async () => {
    const { context, sent } = contextWith({ idemflowUrl: "https://idemflow.contoso.test/" });
    const result = await run("live", context, drifted);
    const since = authzCheck(result)!.since!;
    expect(sent[0].body).toContain(`since ${since.slice(0, 16).replace("T", " ")} UTC`);
    expect(sent[0].body).toContain('href="https://idemflow.contoso.test/configuration"');
  });

  it("groups the categories: needs action by severity, failed checks with their reason, resolved as a count", async () => {
    const first = await run("live", contextWith().context, drifted);
    const { context, sent } = contextWith({ driftState: { live: first.driftState.state }, driftResult: first.driftResult });
    await run("live", context, AUTHZ_DESIRED); // the authorization policy is fixed again
    const body: string = sent[0].body;
    const at = (text: string) => {
      expect(body).toContain(text);
      return body.indexOf(text);
    };

    // The stub tenant: Conditional Access drifts (critical), PIM reads 404, and
    // the authorization policy that drifted on the first run is fixed.
    expect(at("Needs action")).toBeLessThan(at("<b>Conditional Access</b>"));
    // Sorted by severity: Conditional Access (critical) before Authentication
    // Methods (checks that are not configured only), against the catalog order.
    expect(at("<b>Conditional Access</b>")).toBeLessThan(at("<b>Authentication Methods</b>"));
    expect(at("<b>Authentication Methods</b>")).toBeLessThan(at("Check failed — not drift"));
    expect(at("Check failed — not drift")).toBeLessThan(at("<b>PIM Tier Compliance</b>"));
    expect(body).toContain("This resource was not found. It may have been deleted.");
    expect(at("Matches baseline")).toBeLessThan(at("<b>Tenant Authorization</b>"));
    expect(body).toMatch(/<b>Tenant Authorization<\/b> <span[^>]*>compliant<\/span> <span[^>]*>1 resolved<\/span>/);
    // Within Conditional Access the critical check comes before the medium one.
    expect(at("Break-glass exclusion coverage")).toBeLessThan(at("Policy naming convention"));
  });

  it("leaves the button out while the IDemFlow URL is empty", async () => {
    const { context, sent } = contextWith({ idemflowUrl: "" });
    await run("live", context, drifted);
    expect(sent[0].body).not.toContain("Open Drift Overview");
  });
});

describe("runBaselineDriftReport — nothing tenant-specific leaves the report", () => {
  it("keeps Conditional Access policy names out of the mail, the rows, the state and the result", async () => {
    const { context, sent } = contextWith();

    const result = await run("live", context);

    // The stubbed tenant's only policy is both misnamed and missing the
    // break-glass exclusion, so it is a finding in two checks.
    const ca = result.actions.find((row: { resourceName: string }) => row.resourceName === "Conditional Access");
    expect(ca.action).toContain("open finding");
    expect(result.driftResult.checks.some((c: { categoryId: string }) => c.categoryId === "conditional-access")).toBe(true);
    expect(JSON.stringify({ sent, actions: result.actions, state: result.driftState, result: result.driftResult })).not.toContain(
      SENTINEL_POLICY,
    );
  });
});

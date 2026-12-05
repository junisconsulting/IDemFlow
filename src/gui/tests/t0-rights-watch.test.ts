/**
 * runT0RightsWatch (automation-engine.cjs) over the real TypeScript entry
 * (lib/baselines/backendEntry.ts), bound to a stubbed tenant — the run, its
 * stored record and its mail links (spec t0-rights-watch).
 */
import { describe, it, expect, afterAll } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runHeadlessT0RightsWatch, type HeadlessT0RightsWatchInput } from "@/lib/baselines/backendEntry";
import { GraphApiError } from "@/lib/errors";
import type { GraphFetch } from "@/lib/graph/executeGraphFetch";

// The template store path is resolved when the engine is required, so
// DATA_DIR must point at a throwaway directory first.
const dir = mkdtempSync(join(tmpdir(), "idemflow-t0-rights-watch-"));
process.env.DATA_DIR = dir;
const { runT0RightsWatch } = require("../automation-engine.cjs");
const { getTemplate } = require("../automation-templates.cjs");

afterAll(() => rmSync(dir, { recursive: true, force: true }));

const TENANT = "00000000-0000-4000-8000-00000000aaaa";
const GLOBAL_ADMIN = "62e90394-69f5-4237-9190-012177145e10";
const GRAPH_SP = "00000000-0000-4000-8000-0000000000ff";
const TOKEN = ["e30", Buffer.from(JSON.stringify({ tid: TENANT })).toString("base64url"), "sig"].join(".");
const ACTION_STEP = { type: "action", actionId: "t0-rights-watch", templateKey: "permission-watch" };
const RECIPIENTS = "secops@contoso.test";
const NOW = "2026-12-01T12:00:00.000Z";
const AUTOMATION_ID = "auto-1764000000000";
const IDEMFLOW_URL = "https://idemflow.contoso.test";
const DENIED = { error: { code: "Authorization_RequestDenied", message: "Insufficient privileges" } };

const user = (n: number, name = `Admin ${n}`) => ({
  id: `00000000-0000-4000-8000-0000000000${String(n).padStart(2, "0")}`,
  "@odata.type": "#microsoft.graph.user",
  displayName: name,
  userPrincipalName: `admin${n}@contoso.test`,
});
type TenantUser = ReturnType<typeof user>;

/** A JSON 200 response, the shape the real graphFetch hands back */
function ok(body: unknown): Response {
  return new Response(JSON.stringify(body), { status: 200 });
}

interface TenantOptions {
  /** Every role read answers 403 — the watch cannot read the tenant. */
  failing?: boolean;
  /** Microsoft Graph's service principal cannot be read. */
  graphLookupFails?: boolean;
  /** PIM eligibility cannot be read (not a licence refusal). */
  eligibilityFails?: boolean;
  /** The audit log's events. */
  audits?: unknown[];
  /** The tenant's custom roles, each with the consent policy its action names and its active holders. */
  customRoles?: { id: string; displayName: string; policy: string; holders: TenantUser[] }[];
  /** App consent policies by id; one not listed answers 404, an Error is thrown. */
  policies?: Record<string, unknown>;
}

/** An app consent policy that admits every Microsoft Graph application permission, and one that admits delegated ones only. */
const ADMITS_ALL = { id: "p", displayName: "Grant anything", includes: [{ permissionType: "application", resourceApplication: "any", permissions: ["all"] }], excludes: [] };
const DELEGATED_ONLY = { id: "p", displayName: "Grant anything", includes: [{ permissionType: "delegated", resourceApplication: "any", permissions: ["all"] }], excludes: [] };
const CUSTOM_ROLE = "00000000-0000-4000-8000-00000000c001";

/** A tenant where `holders` are the active Global Administrators and nobody else holds a T0 right, but through `options.customRoles`. */
function tenantGraph(holders: TenantUser[], options: TenantOptions = {}): GraphFetch {
  const customRoles = options.customRoles ?? [];
  return async (endpoint, init) => {
    if (endpoint.startsWith("/roleManagement/directory/roleDefinitions?")) {
      if (options.failing) throw new GraphApiError(403, DENIED);
      return ok({
        value: customRoles.map((r) => ({
          id: r.id,
          displayName: r.displayName,
          rolePermissions: [{ allowedResourceActions: [`microsoft.directory/servicePrincipals/managePermissionGrantsForAll.${r.policy}`] }],
        })),
      });
    }
    if (endpoint.startsWith("/policies/permissionGrantPolicies/")) {
      const policy = options.policies?.[endpoint.split("/").pop() ?? ""];
      if (policy instanceof Error) throw policy;
      if (!policy) throw new GraphApiError(404, null);
      return ok(policy);
    }
    if (endpoint.startsWith("/organization?")) return ok({ value: [{ displayName: "Contoso Ltd", verifiedDomains: [{ name: "contoso.test", isDefault: true }] }] });
    if (endpoint.startsWith("/servicePrincipals(appId='00000003-0000-0000-c000-000000000000')")) {
      if (options.graphLookupFails) throw new GraphApiError(403, DENIED);
      return ok({ id: GRAPH_SP, appId: "00000003-0000-0000-c000-000000000000", displayName: "Microsoft Graph" });
    }
    if (endpoint.startsWith(`/servicePrincipals/${GRAPH_SP}/appRoleAssignedTo`)) return ok({ value: [] });
    if (options.failing) throw new GraphApiError(403, DENIED);
    if (endpoint.startsWith("/roleManagement/directory/roleAssignments?")) {
      const custom = customRoles.find((r) => endpoint.includes(r.id));
      const [roleDefinitionId, list] = custom ? [custom.id, custom.holders] : [GLOBAL_ADMIN, endpoint.includes(GLOBAL_ADMIN) ? holders : []];
      return ok({ value: list.map((u) => ({ id: `ra-${roleDefinitionId}-${u.id}`, roleDefinitionId, principalId: u.id, directoryScopeId: "/" })) });
    }
    if (endpoint.startsWith("/roleManagement/directory/roleEligibilityScheduleInstances")) {
      if (options.eligibilityFails) throw new GraphApiError(500, null);
      return ok({ value: [] });
    }
    if (endpoint.startsWith("/roleManagement/directory/roleAssignmentScheduleInstances")) return ok({ value: [] });
    if (endpoint === "/directoryObjects/getByIds") {
      const { ids } = JSON.parse(String(init?.body)) as { ids: string[] };
      return ok({ value: [...holders, ...customRoles.flatMap((r) => r.holders)].filter((o) => ids.includes(o.id)) });
    }
    if (endpoint.startsWith("/oauth2PermissionGrants")) throw new Error("a T0 Rights Watch reads no delegated grant");
    if (endpoint.startsWith("/auditLogs/directoryAudits")) return ok({ value: options.audits ?? [] });
    throw new GraphApiError(404, null);
  };
}

/** The bundle, as runT0RightsWatch loads it — bound to a stubbed tenant */
function engineFor(graph: GraphFetch) {
  return () => ({
    runHeadlessT0RightsWatch: (input: HeadlessT0RightsWatchInput) => runHeadlessT0RightsWatch({ ...input, graphFetch: graph, now: NOW }),
  });
}

type SentMail = { to: string; subject: string; body: string };

/** The engine context server.cjs builds, with a recording sendMail */
function contextWith(overrides: Record<string, unknown> = {}) {
  const sent: SentMail[] = [];
  const context = {
    authMode: "app-registration",
    driftState: {},
    t0WatchResult: null,
    t0WatchHolders: null,
    automationName: "T0 Rights Watch",
    automationId: AUTOMATION_ID,
    idemflowUrl: IDEMFLOW_URL,
    readTenantInfo: () => ({ label: "Contoso", cloud: "global" }),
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

function run(context: Record<string, unknown>, graph: GraphFetch, parameters: Record<string, unknown> = { recipients: RECIPIENTS }) {
  return runT0RightsWatch({ actionStep: ACTION_STEP, parameters, token: TOKEN, mode: "live", context, loadEngine: engineFor(graph) });
}

/** The context of the run after `first`, carrying everything it stored. */
const after = (first: { driftState: { state: unknown }; t0WatchResult: unknown; t0WatchHolders: unknown }, overrides: Record<string, unknown> = {}) =>
  contextWith({ driftState: { live: first.driftState.state }, t0WatchResult: first.t0WatchResult, t0WatchHolders: first.t0WatchHolders, ...overrides });

describe("the T0 Rights Watch template", () => {
  it("is a read-only backend job of the five Permission Watch permissions plus the consent policies, every 15 minutes, with recipients only", () => {
    const t = getTemplate("t0-rights-watch");
    expect(t).toMatchObject({ name: "T0 Rights Watch", tier: "t0", readOnly: true, requiresBackendIdentity: true, allowQuarterHourly: true });
    expect(t.defaultSchedule.frequency).toBe("quarterHourly");
    expect(t.requiredPermissions).toEqual([...getTemplate("permission-watch").requiredPermissions, "Policy.Read.PermissionGrant"]);
    expect(t.parameters.map((p: { key: string }) => p.key)).toEqual(["recipients"]);
  });
});

describe("runT0RightsWatch", () => {
  it("mails the holder count on its first run, records no new holder, and links to T0 Protection", async () => {
    const { context, sent } = contextWith();
    const result = await run(context, tenantGraph([user(1), user(2)]));
    expect(result.status).toBe("success");
    expect(sent[0].subject).toBe("[Permission Watch] Watch active – T0 Rights Watch");
    expect(sent[0].body).toContain("Show the 2 holders in IDemFlow");
    expect(sent[0].body).not.toContain("/permission-check");
    expect(sent[0].body).not.toContain(`${IDEMFLOW_URL}/permission-watch`);
    expect(sent[0].body.match(new RegExp(`href="${IDEMFLOW_URL}/tiering/protection"`, "g"))).toHaveLength(2);
    expect(result.t0WatchResult).toEqual({ checkedAt: NOW, entries: [], unreadable: [] });
    expect(result.t0WatchHolders.holders).toHaveLength(2);
  });

  it("records and mails a new holder with who granted it", async () => {
    const first = await run(contextWith().context, tenantGraph([user(1)]));
    const { context, sent } = after(first);
    const audits = [
      {
        activityDisplayName: "Add member to role",
        activityDateTime: NOW,
        result: "success",
        initiatedBy: { user: { userPrincipalName: "granter@contoso.test" } },
        targetResources: [{ id: user(2).id, modifiedProperties: [{ displayName: "Role.DisplayName", newValue: '"Global Administrator"' }] }],
      },
    ];
    const result = await run(context, tenantGraph([user(1), user(2, "New Admin")], { audits }));
    expect(sent[0].subject).toBe("[T0] New holder of Global Administrator – T0 Rights Watch");
    expect(sent[0].body).toContain(`href="${IDEMFLOW_URL}/tiering/protection"`);
    expect(result.t0WatchResult.entries).toEqual([
      expect.objectContaining({ holder: "New Admin", holderType: "User", right: "Global Administrator", path: "Direct", grantedBy: "granter@contoso.test", foundAt: NOW }),
    ]);
  });

  it("writes its record when no mail got through, and leaves the watch snapshot for the next try", async () => {
    const first = await run(contextWith().context, tenantGraph([user(1)]));
    const { context } = after(first, {
      sendMail: async () => {
        throw new Error("Graph sendMail 403");
      },
    });
    const result = await run(context, tenantGraph([user(1), user(2)]));
    expect(result.driftState).toBeUndefined();
    expect(result.t0WatchResult.entries).toHaveLength(1);
    expect(result.t0WatchHolders.holders).toHaveLength(2);
  });

  it("succeeds with its gaps when only some paths could not be read", async () => {
    const result = await run(contextWith().context, tenantGraph([user(1)], { eligibilityFails: true }));
    expect(result.t0WatchResult.unreadable).toEqual(["PIM"]);
    expect(result.status).toBe("partial");
  });

  it.each([
    ["the role reads fail", { failing: true }],
    ["Microsoft Graph's service principal cannot be read", { graphLookupFails: true }],
  ])("fails without a record when %s, still mailing once that it cannot check", async (_label, options) => {
    const { context, sent } = contextWith();
    const result = await run(context, tenantGraph([user(1)], options));
    expect(result.status).toBe("failed");
    expect(result.t0WatchResult).toBeUndefined();
    expect(result.t0WatchHolders).toBeUndefined();
    expect(sent[0].subject).toBe("[Permission Watch] Watch not working – T0 Rights Watch");
  });

  describe("custom roles that can consent to T0 Graph permissions (ADR 0025)", () => {
    const role = (holders: TenantUser[]) => [{ id: CUSTOM_ROLE, displayName: "Consent delegate", policy: "p", holders }];

    it("only records them on the first run that judges custom roles, and reports a later holder as T0", async () => {
      // A snapshot from before this job knew custom roles: no `customRoles` in it.
      const before = await run(contextWith().context, tenantGraph([user(1)]));
      delete before.driftState.state.customRoles;
      delete before.t0WatchHolders.customRoles;

      const first = after(before);
      const recorded = await run(first.context, tenantGraph([user(1)], { customRoles: role([user(2)]), policies: { p: ADMITS_ALL } }));
      expect(recorded.t0WatchResult.entries).toEqual([]);
      expect(first.sent.map((m) => m.subject)).toEqual(["[Permission Watch] Watch active – T0 Rights Watch"]);
      expect(recorded.driftState.state.customRoles).toEqual([{ id: CUSTOM_ROLE, displayName: "Consent delegate" }]);
      expect(recorded.t0WatchHolders.customRoles).toEqual([{ id: CUSTOM_ROLE, displayName: "Consent delegate" }]);

      const next = after(recorded);
      const result = await run(next.context, tenantGraph([user(1)], { customRoles: role([user(2), user(3, "New delegate")]), policies: { p: ADMITS_ALL } }));
      expect(next.sent[0].subject).toBe("[T0] New holder of Consent delegate – T0 Rights Watch");
      expect(next.sent[0].body).toContain("<b>Why T0:</b> Custom role. Can grant tenant-wide consent to any Microsoft Graph application permission through the app consent policy &#39;Grant anything&#39;.");
      expect(result.t0WatchResult.entries.map((e: { holder: string; right: string }) => [e.holder, e.right])).toEqual([["New delegate", "Consent delegate"]]);
    });

    it("reports the existing holders of a role that turned T0 because its consent policy changed", async () => {
      const tenant = (policy: unknown) => tenantGraph([user(1)], { customRoles: role([user(2, "Old delegate")]), policies: { p: policy } });
      const first = await run(contextWith().context, tenant(DELEGATED_ONLY));
      expect(first.driftState.state.customRoles).toEqual([]);

      const { context, sent } = after(first);
      const result = await run(context, tenant(ADMITS_ALL));
      expect(sent[0].subject).toBe("[T0] New holder of Consent delegate – T0 Rights Watch");
      expect(sent[0].body).toContain("<b>Why T0:</b> Custom role, T0 since this check. Can grant");
      expect(result.t0WatchResult.entries.map((e: { holder: string }) => e.holder)).toEqual(["Old delegate"]);

      // Nothing changed since: no mail, and no changed configuration that would mail the holder count again.
      const quiet = after(result);
      await run(quiet.context, tenant(ADMITS_ALL));
      expect(quiet.sent).toEqual([]);
    });

    it("names a consent policy it cannot read as a gap, keeps watching a role that was T0, and alerts nobody for the gap", async () => {
      const first = await run(contextWith().context, tenantGraph([user(1)], { customRoles: role([user(2)]), policies: { p: ADMITS_ALL } }));
      const { context, sent } = after(first);
      const result = await run(
        context,
        tenantGraph([user(1)], { customRoles: role([user(2), user(3, "Granted meanwhile")]), policies: { p: new GraphApiError(403, DENIED) } }),
      );
      expect(result.status).toBe("partial");
      expect(result.t0WatchResult.unreadable).toEqual(["the consent policy of the custom role Consent delegate"]);
      // Still watched with its last verdict: the grant made while the policy is unreadable is reported.
      expect(sent[0].body).toContain("Granted meanwhile");
      expect(sent[0].body).toContain("<b>Why T0:</b> Custom role, T0 at the last check.");
      expect(result.driftState.state.customRoles).toEqual([{ id: CUSTOM_ROLE, displayName: "Consent delegate" }]);
    });

    it("keeps the snapshot as it was when the watch read fails, without the rights of a role that turned T0", async () => {
      const tenant = (policy: unknown) => tenantGraph([user(1)], { customRoles: role([user(2)]), policies: { p: policy } });
      const first = await run(contextWith().context, tenant(DELEGATED_ONLY));
      const turnedBlind = tenant(ADMITS_ALL);
      const blind: GraphFetch = (endpoint, init) =>
        endpoint.startsWith("/roleManagement/directory/roleAssignments?") ? Promise.reject(new GraphApiError(403, DENIED)) : turnedBlind(endpoint, init);
      const result = await run(after(first).context, blind);
      expect(result.status).toBe("failed");
      expect(result.driftState.state).toEqual({ ...first.driftState.state, failingSince: NOW });
    });

    it("carries over a role only the holder record held as T0 through a gap, after a mail that reached nobody", async () => {
      const tenant = (policy: unknown) => tenantGraph([user(1)], { customRoles: role([user(2)]), policies: { p: policy } });
      const first = await run(contextWith().context, tenant(DELEGATED_ONLY));
      const unsent = after(first, {
        sendMail: async () => {
          throw new Error("Graph sendMail 403");
        },
      });
      const turned = await run(unsent.context, tenant(ADMITS_ALL));
      expect(turned.driftState).toBeUndefined();

      const { context } = contextWith({ driftState: { live: first.driftState.state }, t0WatchResult: turned.t0WatchResult, t0WatchHolders: turned.t0WatchHolders });
      const result = await run(context, tenant(new GraphApiError(403, DENIED)));
      expect(result.t0WatchHolders.customRoles).toEqual([{ id: CUSTOM_ROLE, displayName: "Consent delegate" }]);
      expect(result.t0WatchHolders.holders).toEqual(turned.t0WatchHolders.holders);
    });

    it("does not watch or alert on a role whose verdict was never T0 and is Unknown", async () => {
      const first = await run(contextWith().context, tenantGraph([user(1)]));
      const { context, sent } = after(first);
      const result = await run(context, tenantGraph([user(1)], { customRoles: role([user(2)]), policies: { p: new GraphApiError(403, DENIED) } }));
      expect(sent).toEqual([]);
      expect(result.t0WatchResult.entries).toEqual([]);
      expect(result.t0WatchResult.unreadable).toEqual(["the consent policy of the custom role Consent delegate"]);
    });
  });

  it("fails before any read without recipients, saying so", async () => {
    const untouched: GraphFetch = async (endpoint) => {
      throw new Error(`no read expected: ${endpoint}`);
    };
    const result = await run(contextWith().context, untouched, { recipients: "" });
    expect(result.status).toBe("failed");
    expect(result.actions[0].error).toMatch(/^No recipients are configured\. Add a team mailbox or the office addresses of the admins to notify/);
  });
});

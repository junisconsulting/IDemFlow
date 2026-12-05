/**
 * runPermissionWatch (automation-engine.cjs) over the real TypeScript entry
 * (lib/baselines/backendEntry.ts) instead of the built bundle, bound to a
 * stubbed tenant — the TypeScript↔CommonJS seam as it runs in production.
 */
import { describe, it, expect, afterAll } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  parseWatchSelection,
  runHeadlessPermissionWatch,
  type HeadlessPermissionWatchInput,
} from "@/lib/baselines/backendEntry";
import { GraphApiError, getErrorMessage } from "@/lib/errors";
import type { GraphFetch } from "@/lib/graph/executeGraphFetch";
import { getEntraGroupUrl } from "@/lib/urls";

// The template store path is resolved when the engine is required, so
// DATA_DIR must point at a throwaway directory first.
const dir = mkdtempSync(join(tmpdir(), "idemflow-permission-watch-"));
process.env.DATA_DIR = dir;
const { runPermissionWatch, tierBadgeHtml } = require("../automation-engine.cjs");
const { escapeHtml, getNotificationTemplate, updateNotificationTemplate, resetNotificationTemplate } = require("../notification-templates.cjs");

afterAll(() => rmSync(dir, { recursive: true, force: true }));

const TENANT = "00000000-0000-4000-8000-00000000aaaa";
const GLOBAL_ADMIN = "62e90394-69f5-4237-9190-012177145e10";
const TOKEN = ["e30", Buffer.from(JSON.stringify({ tid: TENANT })).toString("base64url"), "sig"].join(".");
const ACTION_STEP = { type: "action", actionId: "permission-watch", templateKey: "permission-watch" };
const RECIPIENTS = "secops@contoso.test\niam-team@contoso.test";
const RIGHTS = JSON.stringify([
  { category: "entraRoles", roles: [{ id: GLOBAL_ADMIN, displayName: "Global Administrator", isBuiltIn: true, tier: "t0" }] },
]);
const NOW = "2026-09-30T12:00:00.000Z";
const AUTOMATION_ID = "auto-1759000000000";
const IDEMFLOW_URL = "https://idemflow.contoso.test";
/** What the failing fixture's role reads answer. */
const DENIED = { error: { code: "Authorization_RequestDenied", message: "Insufficient privileges" } };
const ORGANIZATION = {
  displayName: "Contoso Ltd",
  verifiedDomains: [
    { name: "contoso.onmicrosoft.com", isDefault: false },
    { name: "contoso.test", isDefault: true },
  ],
};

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
  /** Every role read answers 403 — the watch cannot check the tenant. */
  failing?: boolean;
  /** The audit log's events, or refuse the read. */
  audits?: unknown[];
  auditFails?: boolean;
  /** PIM-eligible Global Administrators, or an eligibility read that fails (not a licence refusal). */
  eligible?: TenantUser[];
  eligibilityFails?: boolean;
  /** A group that holds Global Administrator; without `members` its member and owner reads fail. */
  group?: { id: string; displayName: string; members?: TenantUser[] };
  /** The organization read's entry — answered even while the role reads fail; refused when unset. */
  organization?: unknown;
}

/**
 * A tenant where `holders` are the active Global Administrators, shaped by
 * `options` (see TenantOptions).
 */
function tenantGraph(holders: TenantUser[], options: TenantOptions = {}): GraphFetch {
  const group = options.group;
  const objects: { id: string }[] = [
    ...holders,
    ...(options.eligible ?? []),
    ...(group ? [{ id: group.id, "@odata.type": "#microsoft.graph.group", displayName: group.displayName }] : []),
  ];
  const assigned = [...holders.map((u) => u.id), ...(group ? [group.id] : [])];
  return async (endpoint, init) => {
    if (options.organization && endpoint.startsWith("/organization?")) return ok({ value: [options.organization] });
    if (options.failing) throw new GraphApiError(403, DENIED);
    if (endpoint.startsWith("/roleManagement/directory/roleAssignments?")) {
      return ok({ value: assigned.map((id) => ({ id: `ra-${id}`, roleDefinitionId: GLOBAL_ADMIN, principalId: id, directoryScopeId: "/" })) });
    }
    if (endpoint.startsWith("/roleManagement/directory/roleEligibilityScheduleInstances")) {
      if (options.eligibilityFails) throw new GraphApiError(500, null);
      return ok({
        value: (options.eligible ?? []).map((u) => ({ id: `el-${u.id}`, roleDefinitionId: GLOBAL_ADMIN, principalId: u.id, directoryScopeId: "/", memberType: "Direct" })),
      });
    }
    if (endpoint.startsWith("/roleManagement/directory/roleAssignmentScheduleInstances")) return ok({ value: [] });
    if (endpoint === "/directoryObjects/getByIds") {
      const { ids } = JSON.parse(String(init?.body)) as { ids: string[] };
      return ok({ value: objects.filter((o) => ids.includes(o.id)) });
    }
    if (group && endpoint.startsWith(`https://graph.microsoft.com/beta/groups/${group.id}/`)) {
      if (!group.members) throw new GraphApiError(500, null);
      return ok({ value: endpoint.includes("/members?") ? group.members : [] });
    }
    if (endpoint.startsWith("/identityGovernance/privilegedAccess/group/")) return ok({ value: [] });
    // The API permission an API watch covers: nobody holds it.
    if (endpoint.startsWith("/servicePrincipals/")) return ok({ value: [] });
    if (endpoint.startsWith("/auditLogs/directoryAudits")) {
      if (options.auditFails) throw new GraphApiError(403, { error: { code: "Authorization_RequestDenied", message: "denied" } });
      return ok({ value: options.audits ?? [] });
    }
    throw new GraphApiError(404, null);
  };
}

/** The bundle, as runPermissionWatch loads it — bound to a stubbed tenant */
function engineFor(graph: GraphFetch) {
  return () => ({
    parseWatchSelection,
    runHeadlessPermissionWatch: (input: HeadlessPermissionWatchInput) =>
      runHeadlessPermissionWatch({ ...input, graphFetch: graph, now: NOW }),
  });
}

type SentMail = { to: string; subject: string; body: string };

/** The engine context server.cjs builds, with a recording sendMail */
function contextWith(overrides: Record<string, unknown> = {}) {
  const sent: SentMail[] = [];
  const context = {
    authMode: "app-registration",
    driftState: {},
    automationName: "Graph T0 → SecOps",
    automationId: AUTOMATION_ID,
    idemflowUrl: "",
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

function run(
  mode: "live" | "dry-run",
  context: Record<string, unknown>,
  graph: GraphFetch,
  parameters: Record<string, unknown> = { rights: RIGHTS, recipients: RECIPIENTS },
) {
  return runPermissionWatch({ actionStep: ACTION_STEP, parameters, token: TOKEN, mode, context, loadEngine: engineFor(graph) });
}

/** Run `graph` after a first run over `before`, returning the second run and its mails */
async function afterFirstRun(before: TenantUser[], graph: GraphFetch, mode: "live" | "dry-run" = "live") {
  const first = await run(mode, contextWith().context, tenantGraph(before));
  const { context, sent } = contextWith({ driftState: { [mode]: first.driftState.state } });
  const result = await run(mode, context, graph);
  return { result, sent };
}

describe("runPermissionWatch — Live", () => {
  it("sends every recipient a count-only inventory on the first run", async () => {
    // A stored IDemFlow URL that is not http(s)://… counts as unset.
    const { context, sent } = contextWith({ idemflowUrl: "https:idemflow.contoso.test" });
    const result = await run("live", context, tenantGraph([user(1, "Alice Admin"), user(2, "Bob Admin")]));

    expect(sent.map((m) => m.to)).toEqual(["secops@contoso.test", "iam-team@contoso.test"]);
    expect(sent[0].subject).toBe("[Permission Watch] Watch active – Graph T0 → SecOps");
    expect(sent[0].body).toContain("Your Permission Watch is active");
    expect(sent[0].body).toContain("background-color:#4f46e5");
    expect(sent[0].body).toContain("<b>1 role</b> this watch covers");
    expect(sent[0].body).toContain("Today <b>2 users, groups or apps</b> hold at least one of them");
    expect(sent[0].body).not.toContain("What you need to do");
    // The inventory is a count — never the list of who can take over the tenant.
    expect(sent[0].body).not.toContain("Alice Admin");
    expect(sent[0].body).not.toContain("admin1@contoso.test");
    expect(sent[0].body).not.toContain("Show the");
    expect(sent[0].body).not.toContain("Open IDemFlow");
    expect(result.driftState.mode).toBe("live");
    expect(result.driftState.state.keys).toHaveLength(2);
  });

  it("links the holders and the watch page from the inventory when the IDemFlow URL is set", async () => {
    const { context, sent } = contextWith({ idemflowUrl: `${IDEMFLOW_URL}/` });
    await run("live", context, tenantGraph([user(1), user(2)]));
    expect(sent[0].body).toContain(`href="${IDEMFLOW_URL}/permission-check?watch=${AUTOMATION_ID}"`);
    expect(sent[0].body).toContain("Show the 2 holders in IDemFlow");
    expect(sent[0].body).toContain(`href="${IDEMFLOW_URL}/permission-watch"`);
    expect(sent[0].body).toContain("Open IDemFlow</a>");
  });

  it("leaves the IDemFlow links out, without failing, when the stored IDemFlow URL is not a string", async () => {
    const { context, sent } = contextWith({ idemflowUrl: 1 });
    await run("live", context, tenantGraph([user(1)]));
    expect(sent[0].body).toContain("Your Permission Watch is active");
    expect(sent[0].body).not.toContain("Open IDemFlow");
  });

  it("words the counts: permissions for an API watch, one holder in the singular", async () => {
    const apiRights = JSON.stringify([
      {
        category: "apiPermissions",
        resource: { id: "graph-sp", appId: "00000003-0000-0000-c000-000000000000", displayName: "Microsoft Graph" },
        permissions: [{ name: "RoleManagement.ReadWrite.Directory", appRoleIds: ["approle-1"], hasDelegated: false, tier: "t0" }],
      },
    ]);
    const api = contextWith();
    await run("live", api.context, tenantGraph([]), { rights: apiRights, recipients: RECIPIENTS });
    expect(api.sent[0].body).toContain("<b>1 permission</b> this watch covers");

    const mixed = contextWith();
    const mixedRights = JSON.stringify([...JSON.parse(apiRights), ...JSON.parse(RIGHTS)]);
    await run("live", mixed.context, tenantGraph([]), { rights: mixedRights, recipients: RECIPIENTS });
    expect(mixed.sent[0].body).toContain("<b>2 permissions and roles</b> this watch covers");

    const one = contextWith();
    await run("live", one.context, tenantGraph([user(1)]));
    expect(one.sent[0].body).toContain("Today <b>1 user, group or app</b> holds at least one of them");
  });

  it("lays the template's frame over the mail: greeting, category and footer, customized ones too", async () => {
    const frame = getNotificationTemplate("permission-watch").content;
    const standard = contextWith();
    await run("live", standard.context, tenantGraph([user(1)]));
    expect(standard.sent[0].body).toContain(frame.greeting);
    expect(standard.sent[0].body).toContain(frame.category);
    expect(standard.sent[0].body).toContain(frame.context.text);

    updateNotificationTemplate("permission-watch", { content: { ...frame, greeting: "Good morning, SecOps," } });
    try {
      const customized = contextWith();
      await run("live", customized.context, tenantGraph([user(1)]));
      expect(customized.sent[0].body).toContain("Good morning, SecOps,");
    } finally {
      resetNotificationTemplate("permission-watch");
    }
  });

  it("fills {{documentUrl}} in a customized frame instead of shipping the token", async () => {
    const frame = getNotificationTemplate("permission-watch").content;
    const documentUrl = "https://contoso.test/watch-policy";
    updateNotificationTemplate("permission-watch", {
      documentUrl,
      content: { ...frame, context: { ...frame.context, learnMoreUrl: "{{documentUrl}}" } },
    });
    try {
      const { context, sent } = contextWith();
      await run("live", context, tenantGraph([user(1)]));
      expect(sent[0].body).toContain(`href="${documentUrl}"`);
      expect(sent[0].body).not.toContain("{{documentUrl}}");
    } finally {
      // A reset keeps the document link; clear it first.
      updateNotificationTemplate("permission-watch", { documentUrl: "" });
      resetNotificationTemplate("permission-watch");
    }
  });

  it.each([
    ["with its default domain", ORGANIZATION, "<b>Contoso Ltd (contoso.test)</b>"],
    ["by name alone without a default domain", { ...ORGANIZATION, verifiedDomains: [{ name: "contoso.test", isDefault: false }] }, "<b>Contoso Ltd</b>"],
    ["by IDemFlow's label without a name", { ...ORGANIZATION, displayName: null }, "<b>Contoso</b>"],
    ["by IDemFlow's label when the read fails", undefined, "<b>Contoso</b>"],
  ])("names the tenant %s", async (_label, organization, named) => {
    const { context, sent } = contextWith();
    await run("live", context, tenantGraph([user(1)], { organization }));
    expect(sent[0].body).toContain(`covers in ${named}. Today`);
  });

  it("sends nothing when the holders did not change", async () => {
    const { result, sent } = await afterFirstRun([user(1)], tenantGraph([user(1)]));
    expect(sent).toEqual([]);
    expect(result.actions.at(-1).action).toContain("No new grants");
    expect(result.driftState).toBeDefined();
  });

  it("alerts on a new holder, naming holder, right and who granted it", async () => {
    const newcomer = user(2, "Mallory");
    const audits = [
      {
        activityDisplayName: "Add member to role",
        activityDateTime: "2026-09-30T11:00:00Z",
        result: "success",
        initiatedBy: { user: { userPrincipalName: "rogue@contoso.test" } },
        targetResources: [{ id: newcomer.id, modifiedProperties: [{ displayName: "Role.DisplayName", newValue: '"Global Administrator"' }] }],
      },
    ];
    const { result, sent } = await afterFirstRun([user(1)], tenantGraph([user(1), newcomer], { audits }));

    expect(sent).toHaveLength(2);
    expect(sent[0].subject).toBe("[T0] New holder of Global Administrator – Graph T0 → SecOps");
    expect(sent[0].body).toContain("New holder of a watched permission");
    expect(sent[0].body).toContain("New permission grant");
    expect(sent[0].body).toContain("background-color:#b91c1c");
    expect(sent[0].body).toContain("What you need to do");
    expect(sent[0].body).toContain("<b>Who:</b> <b>Mallory</b> · User · admin2@contoso.test");
    expect(sent[0].body).toContain("Global Administrator");
    expect(sent[0].body).toContain("<b>Granted by:</b> rogue@contoso.test on 2026-09-30 11:00 UTC");
    // A directly held role: the user's Assigned roles page.
    expect(sent[0].body).toContain(`UserProfileMenuBlade/~/AdministrativeRole/userId/${newcomer.id}">Open in Entra</a>`);
    expect(result.actions[0]).toMatchObject({ resourceName: "Mallory", resourceIdentifier: "Global Administrator" });
  });

  it("says which check it compared with — the snapshot's time, not this run's", async () => {
    const first = await run("live", contextWith().context, tenantGraph([user(1)]));
    const { context, sent } = contextWith({
      driftState: { live: { ...first.driftState.state, takenAt: "2026-09-29T06:30:00.000Z" } },
    });
    await run("live", context, tenantGraph([user(1), user(2)]));
    expect(sent[0].body).toContain("Compared with");
    expect(sent[0].body).toContain("the check on 2026-09-29 06:30 UTC");
    expect(sent[0].body).not.toContain("the check on 2026-09-30 12:00 UTC");
  });

  it("shows a holder with two new grants as one card holding both, and links the group of the second", async () => {
    const admins = { id: "00000000-0000-4000-8000-0000000000bb", displayName: "Tier0 Admins" };
    const first = await run("live", contextWith().context, tenantGraph([user(1)], { group: { ...admins, members: [] } }));
    const { context, sent } = contextWith({ driftState: { live: first.driftState.state } });
    await run("live", context, tenantGraph([user(1), user(2, "Mallory")], { group: { ...admins, members: [user(2, "Mallory")] } }));

    expect(sent[0].subject).toBe("[T0] New holder of Global Administrator – Graph T0 → SecOps");
    expect(sent[0].body.match(/<b>Who:<\/b>/g)).toHaveLength(1);
    expect(sent[0].body.match(/<b>Got:<\/b>/g)).toHaveLength(2);
    expect(sent[0].body).toContain(`(<a href="${getEntraGroupUrl(admins.id)}">open the group in Entra</a>)`);
    // The group's grant is older than this run, so the member path has no actor to take.
    expect(sent[0].body.match(/<b>Granted by:<\/b> not found in the audit log/g)).toHaveLength(2);
    expect(sent[0].body).not.toContain("with the grant to");
  });

  it("gives a member the actor of the group's grant when the group got the role in the same run", async () => {
    const admins = { id: "00000000-0000-4000-8000-0000000000bb", displayName: "Tier0 Admins" };
    const audits = [
      {
        activityDisplayName: "Add member to role",
        activityDateTime: "2026-09-30T11:00:00Z",
        result: "success",
        initiatedBy: { user: { userPrincipalName: "rogue@contoso.test" } },
        targetResources: [{ id: admins.id, modifiedProperties: [{ displayName: "Role.DisplayName", newValue: '"Global Administrator"' }] }],
      },
    ];
    const graph = tenantGraph([user(1)], { group: { ...admins, members: [user(2, "Mallory")] }, audits });
    const { sent } = await afterFirstRun([user(1)], graph);
    expect(sent[0].body).toContain(
      "<b>Granted by:</b> rogue@contoso.test on 2026-09-30 11:00 UTC — with the grant to Tier0 Admins",
    );
  });

  it("caps the mail at 25 cards and points at the run history, which keeps every grant", async () => {
    const newcomers = Array.from({ length: 27 }, (_, i) => user(i + 2));
    const first = await run("live", contextWith().context, tenantGraph([user(1)]));
    const graph = tenantGraph([user(1), ...newcomers]);

    const linked = contextWith({ driftState: { live: first.driftState.state }, idemflowUrl: IDEMFLOW_URL });
    const result = await run("live", linked.context, graph);
    const body = linked.sent[0].body;
    expect(linked.sent[0].subject).toBe("[T0] 27 new holders of watched permissions – Graph T0 → SecOps");
    expect(body).toContain("27 new holders of watched permissions");
    expect(body.match(/<b>Who:<\/b>/g)).toHaveLength(25);
    expect(body).toContain(
      `and 2 more holders — <a href="${IDEMFLOW_URL}/automations/${AUTOMATION_ID}?tab=history">Show all in IDemFlow</a>`,
    );
    expect(result.actions.filter((r: { action: string }) => r.action.startsWith("New grant"))).toHaveLength(27);
    // An alert's one button: the watch page.
    expect(body).toContain(`href="${IDEMFLOW_URL}/permission-watch"`);
    expect(body).not.toContain("Show the");

    const unlinked = contextWith({ driftState: { live: first.driftState.state } });
    await run("live", unlinked.context, graph);
    expect(unlinked.sent[0].body).toContain("and 2 more holders — see the watch's execution history in IDemFlow");
    expect(unlinked.sent[0].body).not.toContain("/automations/");
    expect(unlinked.sent[0].body).not.toContain("Open IDemFlow");
  });

  it("keeps a raw watch name in the subject and escapes it in the body", async () => {
    const first = await run("live", contextWith().context, tenantGraph([user(1)]));
    const { context, sent } = contextWith({ driftState: { live: first.driftState.state }, automationName: "Tier 0 & <Graph>" });
    await run("live", context, tenantGraph([user(1), user(2, "Mallory")]));
    expect(sent[0].subject).toBe("[T0] New holder of Global Administrator – Tier 0 & <Graph>");
    expect(sent[0].body).toContain("Tier 0 &amp; &lt;Graph&gt;");
    expect(sent[0].body).not.toContain("<Graph>");
  });

  it("shows the tier as a badge, and says why the actor is missing when the audit log is refused", async () => {
    const { sent } = await afterFirstRun([user(1)], tenantGraph([user(1), user(2, "Mallory")], { auditFails: true }));
    expect(sent[0].body).toContain("background:#fee2e2");
    expect(sent[0].body).toContain("the audit log could not be read (the backend identity needs AuditLog.Read.All)");
  });

  it("writes Unclassified as plain text, never as a tier badge", () => {
    expect(tierBadgeHtml("T0")).toContain("background:#fee2e2");
    expect(tierBadgeHtml("Unclassified")).toBe("Unclassified");
  });

  it("raises no alert when a path that was unreadable reads again", async () => {
    const eligible = [user(5, "Eligible Eve")];
    const first = await run("live", contextWith().context, tenantGraph([user(1)], { eligible }));

    const blind = contextWith({ driftState: { live: first.driftState.state } });
    const incomplete = await run("live", blind.context, tenantGraph([user(1)], { eligibilityFails: true }));
    expect(blind.sent).toEqual([]);

    const again = contextWith({ driftState: { live: incomplete.driftState.state } });
    await run("live", again.context, tenantGraph([user(1)], { eligible }));
    expect(again.sent).toEqual([]);
  });

  it("counts the objects it could not read in the inventory, without naming them", async () => {
    const { sent } = await (async () => {
      const { context, sent } = contextWith();
      await run("live", context, tenantGraph([user(1)], { group: { id: "00000000-0000-4000-8000-0000000000aa", displayName: "Tier0 Admins" } }));
      return { sent };
    })();
    expect(sent[0].subject).toMatch(/Watch active/);
    expect(sent[0].body).toContain("1 object could not be read this time");
    expect(sent[0].body).not.toContain("Tier0 Admins");
  });

  it("does not report a removal", async () => {
    const { sent } = await afterFirstRun([user(1), user(2)], tenantGraph([user(1)]));
    expect(sent).toEqual([]);
  });

  it("escapes tenant-derived names before they reach the mail", async () => {
    const { sent } = await afterFirstRun([user(1)], tenantGraph([user(1), user(2, "<img src=x onerror=alert(1)>")]));
    expect(sent[0].body).not.toContain("<img src=x");
    expect(sent[0].body).toContain("&lt;img src=x");
  });

  it("mails once when the watch starts failing, then reports what happened meanwhile when it recovers", async () => {
    const first = await run("live", contextWith().context, tenantGraph([user(1)]));

    const failing = contextWith({ driftState: { live: first.driftState.state } });
    const failed = await run(
      "live",
      failing.context,
      tenantGraph([], { failing: true, organization: ORGANIZATION }),
    );
    expect(failing.sent).toHaveLength(2);
    expect(failing.sent[0].subject).toBe("[Permission Watch] Watch not working – Graph T0 → SecOps");
    expect(failing.sent[0].body).toContain("Your Permission Watch cannot check the tenant");
    expect(failing.sent[0].body).toContain("Since 2026-09-30 12:00 UTC the watch cannot read Contoso Ltd (contoso.test)");
    expect(failing.sent[0].body).toContain("background-color:#b45309");
    expect(failing.sent[0].body).toContain("Settings → Connection → Application API Permissions");
    expect(failed.status).toBe("partial");
    // The run history keeps the error; the mail does not carry it.
    const mapped = getErrorMessage(new GraphApiError(403, DENIED));
    expect(failed.actions[0].error).toBe(mapped);
    expect(failing.sent[0].body).not.toContain(escapeHtml(mapped));

    const stillFailing = contextWith({ driftState: { live: failed.driftState.state } });
    await run("live", stillFailing.context, tenantGraph([], { failing: true }));
    expect(stillFailing.sent).toEqual([]);

    const recovering = contextWith({ driftState: { live: failed.driftState.state } });
    await run("live", recovering.context, tenantGraph([user(1), user(3, "Granted While Blind")]));
    // Grants made while failing: the red New-holder mail, which adds that the watch works again.
    expect(recovering.sent[0].subject).toBe("[T0] New holder of Global Administrator – Graph T0 → SecOps");
    expect(recovering.sent[0].body).toContain("background-color:#b91c1c");
    expect(recovering.sent[0].body).toContain("The watch works again.");
    expect(recovering.sent[0].body).toContain("Granted While Blind");
  });

  it("starts Active, saying it works again, when its very first run failed", async () => {
    const failed = await run("live", contextWith().context, tenantGraph([], { failing: true }));
    const { context, sent } = contextWith({ driftState: { live: failed.driftState.state } });
    await run("live", context, tenantGraph([user(1)]));
    expect(sent[0].subject).toBe("[Permission Watch] Watch active – Graph T0 → SecOps");
    expect(sent[0].body).toContain("that is the starting point the watch compares against. The watch works again.");
  });

  it("says it works again, grey and with nothing to do, when nothing was granted while it failed", async () => {
    const first = await run("live", contextWith().context, tenantGraph([user(1)]));
    const failed = await run(
      "live",
      contextWith({ driftState: { live: first.driftState.state } }).context,
      tenantGraph([], { failing: true }),
    );
    const { context, sent } = contextWith({ driftState: { live: failed.driftState.state } });
    await run("live", context, tenantGraph([user(1)]));
    expect(sent[0].subject).toBe("[Permission Watch] Watch working again – Graph T0 → SecOps");
    expect(sent[0].body).toContain("Your Permission Watch works again");
    expect(sent[0].body).toContain("No permission got a new holder while it was failing.");
    expect(sent[0].body).toContain("background-color:#4b5563");
    expect(sent[0].body).not.toContain("What you need to do");
  });

  it("keeps the old state when no mail got through, so the next run tries again", async () => {
    const { context } = contextWith({
      sendMail: async () => {
        throw new Error("Graph sendMail 403");
      },
    });
    const result = await run("live", context, tenantGraph([user(1)]));
    expect(result.driftState).toBeUndefined();
  });
});

describe("runPermissionWatch — Dry Run", () => {
  it("keeps its own snapshot: a Live snapshot does not count as seen in Dry Run", async () => {
    const live = await run("live", contextWith().context, tenantGraph([user(1)]));
    const { context } = contextWith({ driftState: { live: live.driftState.state } });
    const result = await run("dry-run", context, tenantGraph([user(1), user(2)]));
    // No Dry Run snapshot yet: an inventory, not an alert for user 2.
    expect(result.actions.some((r: { action: string }) => r.action.startsWith("Holder count mailed"))).toBe(true);
    expect(result.driftState.mode).toBe("dry-run");
  });

  it("mails nobody without previews, and remembers that nobody was the audience", async () => {
    const { context, sent } = contextWith();
    const result = await run("dry-run", context, tenantGraph([user(1)]));
    expect(sent).toEqual([]);
    expect(result.actions.some((r: { action: string }) => r.action.startsWith("[DRY RUN]"))).toBe(true);
    expect(result.driftState).toMatchObject({ mode: "dry-run", state: { audience: "" } });
  });

  it("sends the preview to the preview recipients only", async () => {
    const { context, sent } = contextWith({ sendDryRunPreview: true, previewRecipients: ["reviewer@contoso.test"] });
    await run("dry-run", context, tenantGraph([user(1)]));
    expect(sent.map((m) => m.to)).toEqual(["reviewer@contoso.test"]);
    expect(sent[0].subject).toMatch(/^\[DRY RUN PREVIEW\]/);
  });
});

describe("runPermissionWatch — refusals before any read", () => {
  const untouched: GraphFetch = async (endpoint) => {
    throw new Error(`no read expected: ${endpoint}`);
  };

  it.each([
    ["delegated mode", contextWith({ authMode: "delegated" }).context, { rights: RIGHTS, recipients: RECIPIENTS }],
    ["a national cloud", contextWith({ readTenantInfo: () => ({ label: "Contoso CN", cloud: "china" }) }).context, { rights: RIGHTS, recipients: RECIPIENTS }],
    ["no recipients", contextWith().context, { rights: RIGHTS, recipients: "" }],
    ["no rights", contextWith().context, { rights: "[]", recipients: RECIPIENTS }],
  ])("refuses %s", async (_label, context, parameters) => {
    const result = await run("live", context, untouched, parameters);
    expect(result.status).toBe("failed");
    expect(result.driftState).toBeUndefined();
  });
});

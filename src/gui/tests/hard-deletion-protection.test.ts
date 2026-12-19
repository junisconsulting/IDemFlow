/**
 * runHardDeletionProtection (automation-engine.cjs) with a faked bundle and a
 * faked Graph write (spec hard-deletion-protection-job, test seam "Job run"):
 * Dry Run writes nothing, Live PATCHes each object once, a token without the
 * permission stops the run before any write, a failed write does not, a read
 * that throws fails the run, the mail counts only and goes
 * out only when something was protected or failed, and a delegated run is refused.
 */
import { describe, it, expect, afterAll } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { HdpSelection } from "@/lib/tiering/hdpSelection";

// The template store path is resolved when the engine is required, so
// DATA_DIR must point at a throwaway directory first.
const dir = mkdtempSync(join(tmpdir(), "idemflow-hdp-"));
process.env.DATA_DIR = dir;
const { runHardDeletionProtection } = require("../automation-engine.cjs");
const { getTemplate } = require("../automation-templates.cjs");

afterAll(() => rmSync(dir, { recursive: true, force: true }));

const TENANT = "00000000-0000-4000-8000-00000000aaaa";
/** An unsigned JWT with the given claims; the engine only decodes it */
const jwt = (claims: object) => ["e30", Buffer.from(JSON.stringify(claims)).toString("base64url"), "sig"].join(".");
const TOKEN = jwt({ tid: TENANT, roles: ["Directory.Read.All", "HardDeletionSetting.ReadWrite.Enable"] });
const ALL = { includeT0: true, includeT1: true, users: true, groups: true, applications: true, servicePrincipals: true, recipients: "secops@contoso.test" };

/** A selection with two objects to protect, one of each skip kind, two already protected and one gap */
function selection(overrides: Partial<HdpSelection> = {}): HdpSelection {
  return {
    toProtect: [
      { kind: "user", id: "u1", displayName: "Alice_eadm", tier: "t0" },
      { kind: "servicePrincipal", id: "sp1", displayName: "Deploy Pipeline", tier: "t1" },
    ],
    skipped: [
      { kind: "group", id: "g1", displayName: "grp-az-mg-tenantroot-owner", tier: "t0", reason: "roleAssignable" },
      { kind: "servicePrincipal", id: "sp2", displayName: "Microsoft Graph", tier: "t0", reason: "microsoft" },
      { kind: "user", id: "u2", displayName: "Bob_eadm", tier: "t0", reason: "unreadable", detail: "Its sync state could not be read." },
    ],
    alreadyProtected: { user: 2, group: 0, application: 0, servicePrincipal: 0 },
    gaps: [{ label: "Groups with Azure rights", reason: "Azure Resource Graph was not read." }],
    activeOnly: false,
    ...overrides,
  };
}

type Write = { method: string; url: string; body: unknown };
type SentMail = { to: string; subject: string; body: string };

/** Runs the job against a faked bundle and write; `answer` decides each write's response by call index */
async function run(
  mode: "live" | "dryRun",
  options: {
    sel?: HdpSelection;
    parameters?: Record<string, unknown>;
    answer?: (i: number) => { ok: boolean; status: number; body: unknown };
    context?: Record<string, unknown>;
    token?: string;
    readFails?: boolean;
  } = {},
) {
  const writes: Write[] = [];
  const sent: SentMail[] = [];
  const inputs: unknown[] = [];
  const context = {
    authMode: "app-registration",
    readTenantInfo: () => ({ label: "Contoso", cloud: "global" }),
    sendMail: async (mail: SentMail) => {
      sent.push(mail);
    },
    sendDryRunPreview: false,
    previewRecipients: [],
    teamName: "IAM Team",
    ...options.context,
  };
  const result = await runHardDeletionProtection(options.parameters ?? ALL, options.token ?? TOKEN, mode, context, {
    loadEngine: () => ({
      runHeadlessHdpSelection: async (input: unknown) => {
        inputs.push(input);
        if (options.readFails) throw new Error("Graph answered 500");
        return options.sel ?? selection();
      },
    }),
    mutate: async (method: string, url: string, _token: string, body: unknown) => {
      writes.push({ method, url, body });
      return options.answer ? options.answer(writes.length - 1) : { ok: true, status: 204, body: null };
    },
  });
  return { result, writes, sent, inputs };
}

describe("the Hard Deletion Protection template", () => {
  it("is a T0 backend job that writes, daily at 03:00, with the six permissions and six checkboxes on by default", () => {
    const t = getTemplate("hard-deletion-protection");
    expect(t).toMatchObject({ tier: "t0", resourceTypeId: "tenant-configuration", operationalCategory: "compliance", requiresBackendIdentity: true });
    expect(t.readOnly).not.toBe(true);
    expect(t.defaultSchedule).toEqual({ frequency: "daily", timeUtc: 3 });
    expect(t.requiredPermissions).toContain("HardDeletionSetting.ReadWrite.Enable");
    const booleans = t.parameters.filter((p: { type: string }) => p.type === "boolean");
    expect(booleans.map((p: { key: string }) => p.key)).toEqual(["includeT0", "includeT1", "users", "groups", "applications", "servicePrincipals"]);
    expect(booleans.every((p: { defaultValue: unknown }) => p.defaultValue === true)).toBe(true);
  });
});

describe("runHardDeletionProtection", () => {
  it("Dry Run writes nothing and lists what it would protect, with skips, the summary and gaps as notes", async () => {
    const { result, writes, sent, inputs } = await run("dryRun");
    expect(writes).toEqual([]);
    expect(sent).toEqual([]);
    expect(inputs[0]).toMatchObject({ tenantId: TENANT, armToken: null, options: { tiers: { t0: true, t1: true } } });
    const actions = result.actions.map((a: { action: string }) => a.action);
    expect(actions).toContain("[DRY RUN] Would set Hard Deletion Protection (T0 user)");
    expect(actions).toContain("Already had Hard Deletion Protection: 2 users");
    expect(actions.some((a: string) => a.startsWith("Skipped — role-assignable"))).toBe(true);
    // The history view marks a label starting with "Protected" as an exclusion and gives any "protected" a shield icon.
    expect(actions.some((a: string) => a.toLowerCase().includes("protected"))).toBe(false);
    // Skips, the summary and the gap are notes: they neither fail the run nor count as processed.
    expect(result.status).toBe("success");
    expect(result.processedCount).toBe(3); // two "would set" rows plus the "not sent" mail row
  });

  it("Live PATCHes each object once on beta, mails counts only, never a name", async () => {
    const { result, writes, sent } = await run("live");
    expect(writes).toEqual([
      { method: "PATCH", url: "https://graph.microsoft.com/beta/users/u1", body: { isHardDeleteProtectionEnabled: true } },
      { method: "PATCH", url: "https://graph.microsoft.com/beta/servicePrincipals/sp1", body: { isHardDeleteProtectionEnabled: true } },
    ]);
    expect(result.status).toBe("success");
    expect(sent).toHaveLength(1);
    expect(sent[0].subject).toBe("[Hard Deletion Protection] 2 objects protected");
    expect(sent[0].body).not.toContain("Alice_eadm");
    expect(sent[0].body).not.toContain("Deploy Pipeline");
  });

  it("a token without HardDeletionSetting.ReadWrite.Enable stops the run before any write and names the permission", async () => {
    const { result, writes, sent } = await run("live", { token: jwt({ tid: TENANT, roles: ["Directory.Read.All"] }) });
    expect(writes).toEqual([]);
    const failed = result.actions.filter((a: { result: string; note?: boolean }) => a.result === "failed" && !a.note);
    expect(failed).toHaveLength(1);
    expect(failed[0].error).toContain("HardDeletionSetting.ReadWrite.Enable");
    expect(failed[0].error).toContain("2 objects not attempted");
    expect(result.status).toBe("failed");
    expect(sent).toHaveLength(1);
    expect(sent[0].subject).toBe("[Hard Deletion Protection] Run stopped before any write: HardDeletionSetting.ReadWrite.Enable is missing");
  });

  it("Dry Run does not check the permission: it writes nothing anyway", async () => {
    const { result } = await run("dryRun", { token: jwt({ tid: TENANT }) });
    expect(result.status).toBe("success");
  });

  it("a read that throws fails the run before any write and mails the failure, not a count", async () => {
    const { result, writes, sent } = await run("live", { readFails: true });
    expect(writes).toEqual([]);
    expect(result.status).toBe("failed");
    expect(sent).toHaveLength(1);
    expect(sent[0].subject).toBe("[Hard Deletion Protection] Run failed before any write: the objects could not be read");
    expect(sent[0].body).toContain("Run failed before any write: the objects could not be read");
    expect(sent[0].body).not.toContain("0 objects protected");
    expect(sent[0].body).not.toContain("Nothing, if every object was protected");
  });

  it("a 403 on the first write with the permission present fails that object only and the run goes on", async () => {
    const { result, writes, sent } = await run("live", {
      answer: (i) => (i === 0 ? { ok: false, status: 403, body: { error: { message: "Insufficient privileges" } } } : { ok: true, status: 204, body: null }),
    });
    expect(writes).toHaveLength(2);
    const failed = result.actions.filter((a: { result: string; note?: boolean }) => a.result === "failed" && !a.note);
    expect(failed.map((a: { resourceIdentifier: string; error: string }) => [a.resourceIdentifier, a.error])).toEqual([["u1", "Insufficient privileges"]]);
    expect(result.status).toBe("partial");
    expect(sent[0].subject).toBe("[Hard Deletion Protection] 1 object protected · 1 failure");
  });

  it("a failure after the first write is named and the run goes on", async () => {
    const sel = selection({ toProtect: [...selection().toProtect, { kind: "application", id: "a1", displayName: "Deploy App", tier: "t1" }] });
    const { result, writes, sent } = await run("live", {
      sel,
      answer: (i) => (i === 1 ? { ok: false, status: 403, body: { error: { message: "Insufficient privileges" } } } : { ok: true, status: 204, body: null }),
    });
    expect(writes).toHaveLength(3);
    expect(result.status).toBe("partial");
    expect(sent[0].subject).toBe("[Hard Deletion Protection] 2 objects protected · 1 failure");
  });

  it("a Live run with nothing to protect sends no mail", async () => {
    const { result, writes, sent } = await run("live", { sel: selection({ toProtect: [] }) });
    expect(writes).toEqual([]);
    expect(sent).toEqual([]);
    expect(result.status).toBe("success");
  });

  it("refuses a delegated run, a national cloud and a job without a tier before reading", async () => {
    const delegated = await run("live", { context: { authMode: "delegated" } });
    const national = await run("live", { context: { readTenantInfo: () => ({ label: "Contoso", cloud: "usgov" }) } });
    const noTier = await run("live", { parameters: { ...ALL, includeT0: false, includeT1: false } });
    for (const r of [delegated, national, noTier]) {
      expect(r.result.status).toBe("failed");
      expect(r.inputs).toEqual([]);
      expect(r.writes).toEqual([]);
    }
  });

  it("asks the bundle for Azure through the backend identity's ARM token when it can get one", async () => {
    const resources: string[] = [];
    const { inputs } = await run("dryRun", {
      context: {
        acquireToken: async (resource: string) => {
          resources.push(resource);
          return "arm";
        },
      },
    });
    await (inputs[0] as { armToken: () => Promise<string> }).armToken();
    expect(resources).toEqual(["https://management.azure.com"]);
  });
});

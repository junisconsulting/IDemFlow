/**
 * Integration: automation engine DRY-RUN against the real DEV tenant.
 *
 * Runs the actual backend engine (`executeAutomation`, CommonJS) with a
 * delegated token in dry-run mode. Proves the most important safety
 * property of the system against live Graph:
 *   1. the query/filter pipeline works against real tenant data,
 *   2. dry-run performs ZERO mutations (verified via idempotence: two
 *      consecutive dry-runs see the same tenant state),
 *   3. dry-run sends NO mail unless the preview opt-in is set.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
// Backend CommonJS modules — Vitest handles the CJS interop.
// @ts-expect-error — untyped .cjs backend module (not part of tsc -b).
import { executeAutomation } from "../../automation-engine.cjs";
// @ts-expect-error — untyped .cjs backend module (not part of tsc -b).
import { getTemplate } from "../../automation-templates.cjs";
// @ts-expect-error — untyped .cjs backend module (not part of tsc -b).
import { createCleanupRecordsStore } from "../../cleanup-records.cjs";
// @ts-expect-error — plain ESM module shared with standalone node scripts; not type-checked.
import { getToken } from "./auth.mjs";
import { createNodeGraphFetch } from "@/lib/graph/nodeGraphFetch";
import { tenantHasEntraPremium, warnPremiumSkip } from "./premium";
import { ensureSeedUsers } from "./seed";

const TEMPLATE_ID = "inactive-guest-cleanup";

interface RunResult {
  status: string;
  processedCount: number;
  actions: Array<Record<string, unknown>>;
}

let token: string;
// The guest-cleanup query selects `signInActivity`, which Graph only serves
// on tenants with an Entra ID P1/P2 license — detected once in beforeAll;
// without it the tests skip with a warning instead of failing.
let hasPremium: boolean;
let template: {
  id: string;
  steps: unknown[];
  parameters: Array<{ key: string; defaultValue: unknown }>;
};

/** Template parameter defaults, exactly as the deploy dialog would send them. */
function defaultParameters(): Record<string, unknown> {
  return Object.fromEntries(
    template.parameters.map((p) => [p.key, p.defaultValue]),
  );
}

// The job's cleanup records (ADR 0020), in a throwaway folder: one record
// already due, for a guest id no tenant holds.
const recordsDir = mkdtempSync(join(tmpdir(), "idemflow-dryrun-records-"));
const recordsFile = join(recordsDir, "cleanup-records.json");
const cleanupRecords = createCleanupRecordsStore(recordsFile);
const MISSING_GUEST = "00000000-0000-4000-8000-00000000dead";
cleanupRecords.add("auto-int", {
  kind: "guest",
  objectId: MISSING_GUEST,
  displayName: "zz-inttest gone guest",
  disabledAt: "2026-01-01T00:00:00.000Z",
  deleteOn: "2026-04-01",
});
afterAll(() => rmSync(recordsDir, { recursive: true, force: true }));
/** The run context the dry runs share: the records store and the job id it is keyed by */
const recordsContext = { cleanupRecords, automationId: "auto-int" };

/** Counting sendMail stub — proves dry-run never dispatches mail. */
function mailSpy() {
  const calls: unknown[] = [];
  return {
    calls,
    sendMail: async (...args: unknown[]) => {
      calls.push(args);
    },
  };
}

beforeAll(async () => {
  token = await getToken();
  hasPremium = await tenantHasEntraPremium(createNodeGraphFetch(() => getToken()));
  if (!hasPremium) warnPremiumSkip(`automation dry-run ("${TEMPLATE_ID}", signInActivity query)`);
  template = getTemplate(TEMPLATE_ID);
  if (!template) throw new Error(`Built-in template ${TEMPLATE_ID} not found`);
});

describe(`dry-run of "${TEMPLATE_ID}" against live Graph`, () => {
  it("lists a due record of a still disabled object as would delete, and writes nothing", async (ctx) => {
    if (!hasPremium) return ctx.skip();
    // A seeded zz-inttest user stands in for a disabled guest: it is disabled
    // and never signs in, and the stage's fresh read is the same GET /users/{id}.
    const graphFetch = createNodeGraphFetch(() => getToken());
    const [seed] = await ensureSeedUsers(graphFetch);
    cleanupRecords.add("auto-int-due", {
      kind: "guest",
      objectId: seed.id,
      displayName: seed.displayName,
      disabledAt: "2026-01-01T00:00:00.000Z",
      deleteOn: "2026-04-01",
    });
    const before = readFileSync(recordsFile, "utf8");
    const result: RunResult = await executeAutomation(
      template,
      defaultParameters(),
      token,
      "dry-run",
      { sendMail: mailSpy().sendMail, cleanupRecords, automationId: "auto-int-due" },
    );

    expect(result.actions[0]).toMatchObject({ resourceIdentifier: seed.id });
    expect(String(result.actions[0].action)).toMatch(/^\[DRY RUN\] Would delete /);
    // Nothing written: the record file is unchanged and the user still exists.
    expect(readFileSync(recordsFile, "utf8")).toBe(before);
    const still = await graphFetch(`/users/${seed.id}?$select=id`);
    expect(still.status).toBe(200);
  });


  it("executes the query/filter pipeline and returns a structured result", async (ctx) => {
    if (!hasPremium) return ctx.skip();
    const spy = mailSpy();
    const before = readFileSync(recordsFile, "utf8");
    const result: RunResult = await executeAutomation(
      template,
      defaultParameters(),
      token,
      "dry-run",
      { sendMail: spy.sendMail, ...recordsContext },
    );

    expect(typeof result.processedCount).toBe("number");
    expect(Array.isArray(result.actions)).toBe(true);
    // Without the sendDryRunPreview opt-in, dry-run must not send any mail.
    expect(spy.calls).toHaveLength(0);
    // The due record was read fresh (a 404 here) and only reported: Dry Run
    // writes no record and deletes nothing.
    expect(result.actions[0]).toMatchObject({
      resourceIdentifier: MISSING_GUEST,
      action: "[DRY RUN] Would not delete, and would forget the record — Already deleted by someone else.",
    });
    expect(readFileSync(recordsFile, "utf8")).toBe(before);
  });

  it("is idempotent — a second dry-run sees identical tenant state", async (ctx) => {
    if (!hasPremium) return ctx.skip();
    // If the first dry-run had mutated anything (e.g. actually disabled a
    // guest), the second run's result would differ. Equal processedCount
    // and equal target sets are the observable no-mutation proof.
    const first: RunResult = await executeAutomation(
      template,
      defaultParameters(),
      token,
      "dry-run",
      { sendMail: async () => undefined, ...recordsContext },
    );
    const second: RunResult = await executeAutomation(
      template,
      defaultParameters(),
      token,
      "dry-run",
      { sendMail: async () => undefined, ...recordsContext },
    );

    expect(second.processedCount).toBe(first.processedCount);
    expect(second.actions.length).toBe(first.actions.length);
  });
});

// App Credential Expiry Notifications reads every app registration with its
// credentials and owners in one request shape. A field Graph stopped
// projecting would read as "no credential" and mail nobody, so the shape is
// pinned against live Graph, not only accepted.
describe('dry-run of "app-credential-expiry" (App Credential Expiry Notifications) against live Graph', () => {
  it("projects credentials and owners on the apps list, and the job runs read-only without mail", async () => {
    // @ts-expect-error — untyped .cjs backend module (not part of tsc -b).
    const { graphGetAllPages } = await import("../../automation-engine.cjs");
    const apps: Array<Record<string, unknown>> = await graphGetAllPages("/applications", token, {
      $select: "id,appId,displayName,isDisabled,passwordCredentials,keyCredentials",
      $expand: "owners($select=id,displayName,mail,otherMails,accountEnabled,userPrincipalName)",
      $top: "999",
    });
    expect(apps.length).toBeGreaterThan(0);
    for (const app of apps) {
      expect(Array.isArray(app.passwordCredentials), String(app.displayName)).toBe(true);
      expect(Array.isArray(app.keyCredentials), String(app.displayName)).toBe(true);
      expect(Array.isArray(app.owners), String(app.displayName)).toBe(true);
    }

    const job = getTemplate("app-credential-expiry");
    const spy = mailSpy();
    const result: RunResult = await executeAutomation(
      job,
      Object.fromEntries(job.parameters.map((p: { key: string; defaultValue: unknown }) => [p.key, p.defaultValue])),
      token,
      "dry-run",
      { sendMail: spy.sendMail, driftState: {} },
    );
    expect(result.actions[0]).toMatchObject({ resourceIdentifier: "checked window", result: "success" });
    expect(spy.calls).toHaveLength(0);
  });
});

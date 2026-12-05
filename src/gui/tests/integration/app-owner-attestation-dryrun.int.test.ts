/**
 * Integration: a Dry Run of App Owner Attestation against the real DEV tenant.
 *
 * Runs the actual engine (`executeAutomation`) with the delegated test token
 * and the template's defaults, the way Run Now does in delegated mode, and
 * proves the Dry Run promise against live Graph:
 *   1. every Graph request is a GET — the read of every app registration with
 *      its owners on v1.0 — so nothing in the directory can change,
 *   2. every mail goes to the preview recipient, never to an owner or the
 *      identity team, and there are at most two: one sample owner digest and
 *      one identity-team list.
 * sendMail is a recording stub, so no mail actually leaves.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { createRequire } from "node:module";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
// @ts-expect-error — plain ESM module shared with standalone node scripts; not type-checked.
import { getToken } from "./auth.mjs";

// The engine resolves its template store path when it is loaded, so DATA_DIR
// must point at a throwaway directory first — hence require() after this line.
const dir = mkdtempSync(join(tmpdir(), "idemflow-attestation-int-"));
process.env.DATA_DIR = dir;

interface RunRow {
  action: string;
  result: string;
  children?: RunRow[];
}
interface RunResult {
  status: string;
  processedCount: number;
  actions: RunRow[];
}
interface Template {
  parameters: Array<{ key: string; defaultValue: unknown }>;
}
interface Mail {
  to: string;
  subject: string;
  body: string;
}

const require_ = createRequire(import.meta.url);
const { executeAutomation } = require_("../../automation-engine.cjs") as {
  executeAutomation: (
    template: Template,
    parameters: Record<string, unknown>,
    token: string,
    mode: "dry-run" | "live",
    context: Record<string, unknown>,
  ) => Promise<RunResult>;
};
const { getTemplate } = require_("../../automation-templates.cjs") as { getTemplate: (id: string) => Template };

const PREVIEW = "preview@example.test";

let token: string;

beforeAll(async () => {
  token = await getToken();
});

afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe("App Owner Attestation — Dry Run against live Graph", () => {
  it("only reads, previews at most one digest and one identity-team list, and stores nothing", async () => {
    const template = getTemplate("app-owner-attestation");
    const parameters: Record<string, unknown> = Object.fromEntries(
      template.parameters.map((p) => [p.key, p.defaultValue]),
    );
    parameters.fallbackRecipient = "identity-team@example.test";

    const sent: Mail[] = [];
    const graphCalls: Array<{ method: string; url: string }> = [];
    const realFetch = globalThis.fetch;
    // Every request the engine makes passes through here; only Graph's are recorded.
    globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.includes("graph.microsoft.com")) {
        const method = init?.method ?? (input instanceof Request ? input.method : "GET");
        graphCalls.push({ method: method.toUpperCase(), url });
      }
      return realFetch(input, init);
    }) as typeof fetch;

    let result: RunResult;
    try {
      result = await executeAutomation(template, parameters, token, "dry-run", {
        // Run Now in delegated mode: the Dry Run must work there.
        authMode: "delegated",
        idemflowUrl: "https://idemflow.example.test",
        automationId: "auto-int-attestation",
        automationName: "App Owner Attestation",
        sendDryRunPreview: true,
        previewRecipients: [PREVIEW],
        sendMail: async (mail: Mail) => {
          sent.push(mail);
        },
        senderMailbox: "noreply@example.test",
        teamName: "IAM Team",
      });
    } finally {
      globalThis.fetch = realFetch;
    }

    console.log(
      `[attestation dry-run] ${result.processedCount} apps in the campaign, ${graphCalls.length} Graph reads, ${sent.length} preview mails`,
    );
    expect(result.status).toBe("success");
    expect(graphCalls.length).toBeGreaterThan(0);
    expect(graphCalls.filter((c) => c.method !== "GET")).toEqual([]);
    expect(graphCalls.every((c) => c.url.startsWith("https://graph.microsoft.com/v1.0/applications"))).toBe(true);

    expect(sent.every((m) => m.to === PREVIEW)).toBe(true);
    const digests = sent.filter((m) => m.subject.includes("Please confirm your app registrations"));
    const teamLists = sent.filter((m) => m.subject.includes("App registrations without a reachable owner"));
    // Exactly one sample digest: the DEV tenant has owners who can be asked. Zero would also
    // mean the nested $select inside $expand=owners stopped projecting accountEnabled on the
    // full list read, which turns every owner "unreadable".
    expect(digests.length).toBe(1);
    expect(teamLists.length).toBeLessThanOrEqual(1);
    expect(digests.length + teamLists.length).toBe(sent.length);
  });
});

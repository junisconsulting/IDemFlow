/**
 * Drift guard: every route that can send mail must sit behind the
 * IDemFlow-admin gate.
 *
 * These routes send with the INSTANCE's stored credentials whenever the
 * backend is not in delegated mode, so an ungated one is an authenticated
 * mail relay reachable by anything that can reach the port. A forwarded
 * delegated Mail.Send token is not proof of admin either — it only proves the
 * caller can send as themselves, not that they may send as the instance.
 *
 * Every one of these was ungated at some point, which is exactly why this
 * guard exists: adding a send route is a two-line change, and forgetting the
 * gate produces no error, no test failure and no visible symptom.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const server = readFileSync(
  fileURLToPath(new URL("../server.cjs", import.meta.url)),
  "utf8",
);

/**
 * Every route whose handler reaches a send path. Keep in sync with the
 * resolveSendToken tripwire below — that test fails when a new send site
 * appears, and this list is where the new route belongs.
 */
const MAIL_ROUTES = [
  "/api/send-notification",
  "/api/apps/notify-lifecycle",
  "/api/apps/notify-created",
  "/api/devices/notify-lifecycle",
  "/api/groups/notify-lifecycle",
  "/api/enterprise-apps/notify-lifecycle",
  "/api/users/notify-lifecycle",
  "/api/notification-templates/:key/test-send",
  "/api/admin-accounts/send-onboarding",
];

describe("mail-sending routes", () => {
  it.each(MAIL_ROUTES)("%s is gated by requireIdemflowAdmin", (path) => {
    const marker = `app.post(\n  "${path}",`;
    const inline = `app.post("${path}",`;
    const index = server.includes(marker)
      ? server.indexOf(marker)
      : server.indexOf(inline);

    // A path that no longer matches must fail loudly rather than read as
    // "nothing ungated" — a rename has to be reflected in MAIL_ROUTES.
    expect(index, `route ${path} not found in server.cjs`).toBeGreaterThan(-1);

    // The gate sits between the path and the handler; 120 chars covers both
    // the inline and the multi-line registration style.
    expect(server.slice(index, index + 120)).toContain("requireIdemflowAdmin");
  });

  it("has no send site outside MAIL_ROUTES", () => {
    // Four call sites cover the nine routes above: the six lifecycle routes
    // share one, inside lifecycleNotifyHandler. A fifth call site means a new
    // send path exists — add its route to MAIL_ROUTES and bump this number.
    const sendSites = [...server.matchAll(/const auth = resolveSendToken\(/g)];
    expect(sendSites).toHaveLength(4);
  });
});

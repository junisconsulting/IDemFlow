/**
 * Integration: a Permission Watch run, APP-ONLY, against the real DEV tenant.
 *
 * A watch runs with the backend's own identity and exactly five application
 * permissions (Directory.Read.All, RoleManagement.Read.Directory,
 * PrivilegedEligibilitySchedule.Read.AzureADGroup,
 * PrivilegedAssignmentSchedule.Read.AzureADGroup, AuditLog.Read.All). This
 * suite proves they cover every read a run makes — the Permission Check reads
 * for Microsoft Graph's T0 permissions and Global Administrator, the PIM
 * activation read, and the audit-log lookup — and that nothing else is
 * granted. It also reads the app sign-in report the older app jobs need (the
 * same AuditLog.Read.All). Strictly read-only: the bundle's fetch refuses
 * anything but a read, and the report check is a plain GET.
 *
 * Opt-in: skipped (visibly) unless IDEMFLOW_INT_WATCH_APP_CLIENT_ID and
 * IDEMFLOW_INT_WATCH_APP_CLIENT_SECRET are set — see appOnlyAuth.mjs.
 */
import { describe, it, expect, beforeAll } from "vitest";
import { runHeadlessPermissionWatch } from "@/lib/baselines/backendEntry";
import { createNodeGraphFetch } from "@/lib/graph/nodeGraphFetch";
import { fetchApiCatalog, fetchRoleOptions } from "@/lib/access/resolvers/permissionCheck";
import { presetPermissionNames } from "@/lib/access/permissionCheck";
import { watchRightIds } from "@/lib/access/permissionWatch";
import type { WatchSelection } from "@/lib/access/permissionWatch";
import type { WatchRunResult } from "@/lib/access/resolvers/permissionWatch";
import { tenantHasEntraPremium, warnPremiumSkip } from "./premium";
// @ts-expect-error — untyped .cjs backend module (not part of tsc -b).
import { getTemplate } from "../../automation-templates.cjs";
// @ts-expect-error — plain ESM module shared with standalone node scripts; not type-checked.
import { getToken } from "./auth.mjs";
// @ts-expect-error — plain ESM module, see above.
import { getAppOnlyConfig, getAppOnlyToken } from "./appOnlyAuth.mjs";

const PREFIX = "IDEMFLOW_INT_WATCH_APP";
const GRAPH_APP_ID = "00000003-0000-0000-c000-000000000000";
const GLOBAL_ADMINISTRATOR = "62e90394-69f5-4237-9190-012177145e10";

const configured = getAppOnlyConfig(PREFIX) !== null;
if (!configured) {
  process.stderr.write(
    `[permission-watch-apponly] SKIPPED — set ${PREFIX}_CLIENT_ID and ${PREFIX}_CLIENT_SECRET ` +
      "(dedicated DEV app registration with the watch's five application permissions) to run it.\n",
  );
}

describe.skipIf(!configured)("Permission Watch — app-only run against the DEV tenant", () => {
  let grantedRoles: string[];
  let token: string;
  let premium: boolean;
  let first: WatchRunResult;
  let second: WatchRunResult;

  beforeAll(async () => {
    // The selection is built the way the deploy page builds it: delegated,
    // from the tenant's own catalogues.
    const delegated = createNodeGraphFetch(() => getToken());
    premium = await tenantHasEntraPremium(delegated);
    const catalog = await fetchApiCatalog(delegated, GRAPH_APP_ID);
    const t0 = new Set(presetPermissionNames(catalog!.options, "t0"));
    const roles = (await fetchRoleOptions(delegated)).filter((r) => r.id === GLOBAL_ADMINISTRATOR);
    const selection: WatchSelection = [
      { category: "apiPermissions", resource: catalog!.resource, permissions: catalog!.options.filter((o) => t0.has(o.name)) },
      { category: "entraRoles", roles },
    ];

    token = await getAppOnlyToken(PREFIX);
    grantedRoles = JSON.parse(Buffer.from(token.split(".")[1], "base64url").toString("utf8")).roles ?? [];
    const rights = JSON.stringify(selection);

    first = await runHeadlessPermissionWatch({ token, rights, audience: "", previousState: null });
    // A snapshot that knew nobody: every holder is "new", so the audit log is read too.
    second = await runHeadlessPermissionWatch({
      token,
      rights,
      audience: "",
      previousState: {
        rights: watchRightIds(selection),
        audience: "",
        keys: [],
        gaps: [],
        takenAt: new Date(Date.now() - 24 * 3600 * 1000).toISOString(),
        failingSince: null,
      },
    });
  }, 120_000);

  it("runs with exactly the template's application permissions — no more, no fewer", () => {
    const required: string[] = getTemplate("permission-watch").requiredPermissions;
    expect([...grantedRoles].sort(), "application permissions of the test app registration").toEqual(
      [...required].sort(),
    );
  });

  it("reads every watched right: an inventory, nothing unreadable", () => {
    expect(first.error, first.error).toBeUndefined();
    expect(first.mail).toBe("inventory");
    // Global Administrator has at least one holder in any tenant.
    expect(first.holderCount).toBeGreaterThan(0);
    expect(first.unreadable).toEqual([]);
    if (!premium) warnPremiumSkip("PIM eligibility and activations (app-only)");
    expect(first.pimStatus).toBe(premium ? "ok" : "unlicensed");
  });

  it("reads the app sign-in report of Inactive App Lifecycle Notifications and Orphaned App Cleanup", async () => {
    // Both jobs read it app-only with AuditLog.Read.All, the one permission it takes.
    const res = await fetch("https://graph.microsoft.com/beta/reports/servicePrincipalSignInActivities?$top=5", {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.value.every((row: Record<string, unknown>) => "lastSignInActivity" in row)).toBe(true);
  });

  it("reads the audit log for the actor lookup (AuditLog.Read.All app-only)", () => {
    expect(second.error, second.error).toBeUndefined();
    expect(second.mail).toBe("alert");
    expect(second.audit).toBe("ok");
  });
});

/**
 * Integration: the reads of the Hard Deletion Protection job, APP-ONLY, against the real DEV tenant.
 *
 * The job runs with the backend's own identity and exactly six application permissions
 * (Directory.Read.All, Policy.Read.All, RoleManagement.Read.Directory,
 * PrivilegedEligibilitySchedule.Read.AzureADGroup, Policy.Read.PermissionGrant,
 * HardDeletionSetting.ReadWrite.Enable; spec decision 34). This suite proves that they cover
 * every Graph read T0 Protection's sources make headless — no source note but Azure, which it
 * leaves unread on purpose (no ARM token: Reader on the root management group is optional) —
 * and that nothing else is granted.
 *
 * Strictly read-only: `runHeadlessHdpSelection` reads through the bundle's read-only fetch and
 * returns the selection; the PATCH lives in the backend engine and is not called here. What the
 * write answers per object type was verified live once (root CLAUDE.md, Hard Deletion Protection).
 *
 * Opt-in: skipped (visibly) unless IDEMFLOW_INT_HDP_APP_CLIENT_ID and
 * IDEMFLOW_INT_HDP_APP_CLIENT_SECRET are set — see appOnlyAuth.mjs.
 */
import { describe, it, expect, beforeAll } from "vitest";
import { runHeadlessHdpSelection } from "@/lib/baselines/backendEntry";
import type { HdpSelection } from "@/lib/tiering/hdpSelection";
// @ts-expect-error — untyped .cjs backend module (not part of tsc -b).
import { getTemplate } from "../../automation-templates.cjs";
// @ts-expect-error — plain ESM module shared with standalone node scripts; not type-checked.
import { getAppOnlyConfig, getAppOnlyToken } from "./appOnlyAuth.mjs";

const PREFIX = "IDEMFLOW_INT_HDP_APP";
/** The label T0 Protection gives the Azure source note (`buildT0Protection`). */
const AZURE_LABEL = "Groups with Azure rights that control access or take over an identity at a management group";

const configured = getAppOnlyConfig(PREFIX) !== null;
if (!configured) {
  process.stderr.write(
    `[hard-deletion-protection-apponly] SKIPPED — set ${PREFIX}_CLIENT_ID and ${PREFIX}_CLIENT_SECRET ` +
      "(dedicated DEV app registration with the job's six application permissions) to run it.\n",
  );
}

describe.skipIf(!configured)("Hard Deletion Protection job — app-only reads against the DEV tenant", () => {
  let grantedRoles: string[];
  let selection: HdpSelection;

  beforeAll(async () => {
    const token: string = await getAppOnlyToken(PREFIX);
    const claims = JSON.parse(Buffer.from(token.split(".")[1], "base64url").toString("utf8"));
    grantedRoles = claims.roles ?? [];
    // Every tier and object type, so every source T0 Protection reads is exercised.
    selection = await runHeadlessHdpSelection({
      token,
      tenantId: claims.tid,
      armToken: null,
      namingConvention: null,
      options: {
        tiers: { t0: true, t1: true },
        kinds: { user: true, group: true, application: true, servicePrincipal: true },
      },
    });
  }, 180_000);

  it("runs with exactly the template's application permissions — no more, no fewer", () => {
    const required: string[] = getTemplate("hard-deletion-protection").requiredPermissions;
    expect([...grantedRoles].sort(), "application permissions of the test app registration").toEqual(
      [...required].sort(),
    );
  });

  it("reads every source app-only: the only gap is Azure, which this run does not read", () => {
    expect(selection.gaps.map((g) => g.label), JSON.stringify(selection.gaps)).toEqual([AZURE_LABEL]);
    if (selection.activeOnly) {
      process.stderr.write("\n[hard-deletion-protection-apponly] no Entra ID P2: eligible roles not read\n");
    }
  });

  it("judges every listed object: none skipped as unreadable", () => {
    const unreadable = selection.skipped.filter((s) => s.reason === "unreadable");
    expect(unreadable, JSON.stringify(unreadable)).toEqual([]);
  });

  it("finds T0 objects: Global Administrator has a holder in any tenant", () => {
    const already = Object.values(selection.alreadyProtected).reduce((a, b) => a + b, 0);
    const total = selection.toProtect.length + selection.skipped.length + already;
    process.stderr.write(
      `\n[hard-deletion-protection-apponly] to protect ${selection.toProtect.length}, ` +
        `skipped ${selection.skipped.length}, already protected ${already}\n`,
    );
    expect(total).toBeGreaterThan(0);
  });
});

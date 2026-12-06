/**
 * Integration: the per-account sign-in methods read behind the start page's
 * passkey row and the Admin accounts tab (ADR 0028, spec admin-passkey-read,
 * decision 32).
 *
 * `fetchAdminSignInMethods` reads `GET /users/{id}/authentication/methods`,
 * 20 to a `$batch`, with delegated `UserAuthenticationMethod.Read.All`.
 * Microsoft documents no licence for it, unlike the registration report this
 * replaced. Pinned here:
 *
 * - the Global Administrators' methods come back through `$batch`, one read
 *   outcome per account (the test account holds Global Administrator, which
 *   may read every account's methods);
 * - a passkey on that list carries `passkeyType`, `model`, `aaGuid` and
 *   `attestationLevel` (skips visibly when no Global Administrator in DEV has
 *   a FIDO2 passkey).
 *
 * Read-only: nothing is written.
 */
import { describe, it, expect, beforeAll } from "vitest";
import type { GraphFetch } from "@/lib/graph/executeGraphFetch";
import { createNodeGraphFetch } from "@/lib/graph/nodeGraphFetch";
import { fetchAdminSignInMethods } from "@/hooks/useAdminSignInMethods";
import type { AccountMethods } from "@/lib/users/signInMethods";
// @ts-expect-error — plain ESM module shared with standalone node scripts; not type-checked.
import { getToken } from "./auth.mjs";

const GLOBAL_ADMINISTRATOR = "62e90394-69f5-4237-9190-012177145e10";

let byId: Map<string, AccountMethods>;
let ids: string[];

beforeAll(async () => {
  const graphFetch: GraphFetch = createNodeGraphFetch(() => getToken());
  const res = await graphFetch(
    `/roleManagement/directory/roleAssignments?$filter=roleDefinitionId eq '${GLOBAL_ADMINISTRATOR}'&$expand=principal`
  );
  const assignments = (await res.json()).value as { principalId: string; principal: { "@odata.type": string } }[];
  ids = [...new Set(assignments.filter((a) => a.principal["@odata.type"] === "#microsoft.graph.user").map((a) => a.principalId))];
  byId = await fetchAdminSignInMethods(graphFetch, ids);
}, 60_000);

describe("per-account sign-in methods (ADR 0028)", () => {
  it("reads every Global Administrator's methods through $batch", () => {
    expect(ids.length).toBeGreaterThan(0);
    for (const id of ids) expect(byId.get(id)?.state, id).toBe("read");
  });

  it("a FIDO2 passkey carries passkeyType, model, aaGuid and attestationLevel", (ctx) => {
    const passkey = [...byId.values()]
      .flatMap((m) => (m.state === "read" ? m.methods : []))
      .find((m) => m["@odata.type"] === "#microsoft.graph.fido2AuthenticationMethod");
    if (!passkey) {
      process.stderr.write(`\n[admin-sign-in-methods] no Global Administrator in DEV has a FIDO2 passkey — skipping\n`);
      ctx.skip();
    }
    expect(["deviceBound", "synced"]).toContain(passkey!.passkeyType);
    expect(passkey).toHaveProperty("model");
    expect(passkey!.aaGuid).toMatch(/^[0-9a-f-]{36}$/i);
    expect(["attested", "notAttested"]).toContain(passkey!.attestationLevel);
  });
});

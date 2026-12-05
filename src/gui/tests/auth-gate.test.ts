/**
 * Tests for the gates and role checks of auth-gate.cjs.
 *
 * hasAdminClaim and hasOperatorClaim are the whole authorization rule for the
 * IDemFlow instance — everything around them (JWKS fetch, signature, audience,
 * issuer) is jose's job. Each app role counts only through its pinned
 * role-assignable group, because roles below T0 can assign an app role to
 * anyone directly (decision 79); the Global Administrator fallback is a role
 * template GUID that must not be confused with any other built-in role id.
 *
 * The two mount gates are exercised end to end with a local key pair: each
 * admits only its own audience, refuses a token carrying an access-token
 * claim, and fails CLOSED (503) without its env values. Only adminAppGate and
 * the role checks pass through — and only under the insecure switch, which
 * insecureNoAuthActive grants only without the pair and outside production.
 * adminAppGate lets through exactly the requests selfServiceGate admitted.
 * Every refusal carries `gate: true`, and every request writes exactly one
 * audit line naming only a verified oid.
 */
import { describe, it, expect, beforeAll, vi } from "vitest";
import { generateKeyPair, exportJWK, createLocalJWKSet, SignJWT, UnsecuredJWT } from "jose";
import type { JWTPayload } from "jose";
// CommonJS import — Vitest handles the CJS interop; tests/ is outside tsc -b.
import {
  hasAdminClaim,
  hasOperatorClaim,
  createAdminAppGate,
  createRoleChecks,
  createSelfServiceGate,
  insecureNoAuthActive,
  IDEMFLOW_ADMIN_ROLE,
  IDEMFLOW_OPERATOR_ROLE,
  GLOBAL_ADMIN_ROLE_TEMPLATE_ID,
} from "../auth-gate.cjs";

const ADMIN_GROUP = "55555555-5555-4555-8555-555555555555";
const OPERATOR_GROUP = "66666666-6666-4666-8666-666666666666";
const GROUPS = { adminGroupId: ADMIN_GROUP, operatorGroupId: OPERATOR_GROUP };
/** Groups Administrator: a real directory role, no business in IDemFlow's stores. */
const GROUPS_ADMIN_ROLE_ID = "fdd7a751-b60b-444a-984c-02652fe8fa1c";

describe("hasAdminClaim and hasOperatorClaim", () => {
  const admin = { roles: [IDEMFLOW_ADMIN_ROLE], groups: [ADMIN_GROUP] };
  const operator = { roles: [IDEMFLOW_OPERATOR_ROLE], groups: [OPERATOR_GROUP] };
  const ga = { wids: [GLOBAL_ADMIN_ROLE_TEMPLATE_ID] };

  it("admits IDemFlow.Operator through the operator group as Operator, not as Admin", () => {
    expect(hasOperatorClaim(operator, GROUPS)).toBe(true);
    expect(hasAdminClaim(operator, GROUPS)).toBe(false);
  });

  it("admits IDemFlow.Admin through the admin group as both: Admin implies Operator", () => {
    expect(hasAdminClaim(admin, GROUPS)).toBe(true);
    expect(hasOperatorClaim(admin, GROUPS)).toBe(true);
  });

  it("admits an active Global Administrator as both, with or without the group ids", () => {
    for (const groups of [GROUPS, { adminGroupId: "", operatorGroupId: "" }, undefined]) {
      expect(hasAdminClaim(ga, groups)).toBe(true);
      expect(hasOperatorClaim(ga, groups)).toBe(true);
    }
  });

  it("refuses a role without its group: assigned directly, or through any other group", () => {
    for (const claims of [
      { roles: [IDEMFLOW_ADMIN_ROLE] },
      { roles: [IDEMFLOW_ADMIN_ROLE], groups: [OPERATOR_GROUP] },
      { roles: [IDEMFLOW_ADMIN_ROLE], groups: ["77777777-7777-4777-8777-777777777777"] },
      { roles: [IDEMFLOW_OPERATOR_ROLE] },
      { roles: [IDEMFLOW_OPERATOR_ROLE], groups: [ADMIN_GROUP] },
    ]) {
      expect(hasAdminClaim(claims, GROUPS)).toBe(false);
      expect(hasOperatorClaim(claims, GROUPS)).toBe(false);
    }
  });

  it("refuses a group without its role", () => {
    expect(hasOperatorClaim({ groups: [OPERATOR_GROUP, ADMIN_GROUP] }, GROUPS)).toBe(false);
    expect(hasAdminClaim({ roles: ["IDemFlow.Reader"], groups: [ADMIN_GROUP] }, GROUPS)).toBe(false);
  });

  it("refuses a signed-in admin with no IDemFlow role", () => {
    // The normal case for a Groups or Application admin: a perfectly valid
    // token, full Graph access in the tenant, no business in the stores.
    const claims = { oid: "00000000-0000-0000-0000-000000000001", wids: [GROUPS_ADMIN_ROLE_ID] };
    expect(hasOperatorClaim(claims, GROUPS)).toBe(false);
    expect(hasAdminClaim(claims, GROUPS)).toBe(false);
  });

  it("compares role values verbatim: wrong case and surrounding whitespace are refused", () => {
    for (const roles of [
      ["idemflow.admin", "idemflow.operator"],
      ["IDEMFLOW.OPERATOR"],
      [` ${IDEMFLOW_OPERATOR_ROLE}`, `${IDEMFLOW_ADMIN_ROLE} `],
    ]) {
      const claims = { roles, groups: [ADMIN_GROUP, OPERATOR_GROUP] };
      expect(hasOperatorClaim(claims, GROUPS)).toBe(false);
      expect(hasAdminClaim(claims, GROUPS)).toBe(false);
    }
  });

  it("compares group ids lower-cased", () => {
    expect(hasOperatorClaim({ roles: [IDEMFLOW_OPERATOR_ROLE], groups: [OPERATOR_GROUP.toUpperCase()] }, GROUPS)).toBe(true);
    expect(
      hasAdminClaim(
        { roles: [IDEMFLOW_ADMIN_ROLE], groups: [ADMIN_GROUP] },
        { adminGroupId: ADMIN_GROUP.toUpperCase(), operatorGroupId: OPERATOR_GROUP },
      ),
    ).toBe(true);
  });

  it("refuses claims that are not arrays", () => {
    for (const claims of [
      { roles: IDEMFLOW_ADMIN_ROLE, groups: [ADMIN_GROUP] },
      { roles: [IDEMFLOW_ADMIN_ROLE], groups: ADMIN_GROUP },
      { roles: IDEMFLOW_OPERATOR_ROLE, groups: [OPERATOR_GROUP] },
      { wids: GLOBAL_ADMIN_ROLE_TEMPLATE_ID },
    ]) {
      expect(hasOperatorClaim(claims, GROUPS)).toBe(false);
      expect(hasAdminClaim(claims, GROUPS)).toBe(false);
    }
  });

  it("refuses a groups-overage token, whose groups it never looks up, unless the account is an active Global Administrator", () => {
    // Over Entra's limit the token carries an overage marker instead of `groups` (Microsoft Learn, ID token claims reference).
    for (const overage of [
      { _claim_names: { groups: "src1" }, _claim_sources: { src1: { endpoint: "https://graph.microsoft.com/v1.0/users/u1/getMemberObjects" } } },
      { hasgroups: true },
    ]) {
      for (const roles of [[IDEMFLOW_ADMIN_ROLE], [IDEMFLOW_OPERATOR_ROLE]]) {
        expect(hasAdminClaim({ ...overage, roles }, GROUPS)).toBe(false);
        expect(hasOperatorClaim({ ...overage, roles }, GROUPS)).toBe(false);
      }
      expect(hasAdminClaim({ ...overage, roles: [IDEMFLOW_ADMIN_ROLE], wids: [GLOBAL_ADMIN_ROLE_TEMPLATE_ID] }, GROUPS)).toBe(true);
    }
  });

  it("refuses tokens without role claims at all, and no claims", () => {
    // Entra omits `wids` and `groups` unless groupMembershipClaims asks for
    // them — the check must deny, not throw.
    for (const claims of [{}, null, undefined]) {
      expect(hasOperatorClaim(claims, GROUPS)).toBe(false);
      expect(hasAdminClaim(claims, GROUPS)).toBe(false);
    }
  });

  it("admits only the Global Administrator path while a group id is missing or not a GUID", () => {
    for (const groups of [
      { adminGroupId: "", operatorGroupId: "" },
      { adminGroupId: undefined, operatorGroupId: undefined },
      { adminGroupId: "grp-app-idemflow-admin", operatorGroupId: "grp-app-idemflow-operator" },
      undefined,
    ]) {
      expect(hasAdminClaim(admin, groups)).toBe(false);
      expect(hasOperatorClaim(admin, groups)).toBe(false);
      expect(hasOperatorClaim(operator, groups)).toBe(false);
      // Even a group claim that literally carries the unusable value.
      expect(hasOperatorClaim({ roles: [IDEMFLOW_OPERATOR_ROLE], groups: [""] }, groups)).toBe(false);
    }
    // One pin missing leaves the other working.
    expect(hasOperatorClaim(operator, { adminGroupId: "", operatorGroupId: OPERATOR_GROUP })).toBe(true);
    expect(hasAdminClaim(admin, { adminGroupId: ADMIN_GROUP, operatorGroupId: "" })).toBe(true);
  });
});

const TENANT = "11111111-1111-4111-8111-111111111111";
const CLIENT = "22222222-2222-4222-8222-222222222222";
/** The IDemFlow Self-Service app registration: the audience of /api/me */
const SELF_SERVICE = "44444444-4444-4444-8444-444444444444";
const FOREIGN_TENANT = "33333333-3333-4333-8333-333333333333";
const ISSUER = `https://login.microsoftonline.com/${TENANT}/v2.0`;
const NOT_CONFIGURED = {
  error: "Sign-in is not configured on this instance: ENTRA_TENANT_ID / ENTRA_CLIENT_ID are not set, or not GUIDs.",
  gate: true,
};
const SELF_SERVICE_NOT_CONFIGURED = {
  error:
    "Self-service sign-in is not configured on this instance: ENTRA_TENANT_ID / ENTRA_SELF_SERVICE_CLIENT_ID " +
    "are not set or not GUIDs, or ENTRA_SELF_SERVICE_CLIENT_ID equals ENTRA_CLIENT_ID.",
  gate: true,
};
const NO_TOKEN = { error: "No sign-in token was sent — reload the page and sign in again.", gate: true };
const REJECTED = { error: "Sign-in token rejected. Reload the page and sign in again.", gate: true };
/** The claims Entra puts on access tokens only; a gate refuses a token carrying any of them. */
const ACCESS_TOKEN_CLAIMS = ["scp", "azp", "azpacr", "appid", "appidacr", "idtyp"];
/** What the fake request carries besides the token: it must never reach an audit line. */
const BODY_SECRET = "body-secret-never-logged";
const ROUTE = "/api/ca-governance";

type Middleware = (req: unknown, res: unknown, next: () => void) => unknown;
type Audit = { audit: string; at: string; oid: string | null; route: string; decision: string; status?: number };

/**
 * Send one request with this token on the ID-token header through `chain`, as
 * Express would: each middleware runs only when the one before called next().
 * Reports the status and body of a refusal, whether the request reached the
 * route, the request itself, and every audit line written on the way.
 */
async function call(chain: Middleware | Middleware[], token?: string, path = `${ROUTE}?tenant=x`) {
  const req: { method: string; originalUrl: string; body: unknown; get: (h: string) => string | undefined; signedInUser?: unknown } = {
    method: "GET",
    originalUrl: path,
    body: { secret: BODY_SECRET },
    get: (h) => (h.toLowerCase() === "x-idemflow-id-token" ? token : undefined),
  };
  const out: { status: number; body: unknown; passed: boolean } = { status: 200, body: undefined, passed: false };
  const res = {
    status(code: number) {
      out.status = code;
      return res;
    },
    json(body: unknown) {
      out.body = body;
      return res;
    },
  };
  const log = vi.spyOn(console, "log").mockImplementation(() => {});
  try {
    const middleware = Array.isArray(chain) ? chain : [chain];
    let i = 0;
    let advanced = true;
    while (advanced && i < middleware.length) {
      advanced = false;
      await middleware[i++](req, res, () => {
        advanced = true;
      });
    }
    out.passed = advanced;
    const lines = log.mock.calls.map(([line]) => String(line));
    return { ...out, req, lines, audit: lines.map((line) => JSON.parse(line) as Audit) };
  } finally {
    log.mockRestore();
  }
}

/** The one audit line a request wrote: exactly one, with this decision, route, oid and (on a refusal) status. */
function expectOneAuditLine(r: Awaited<ReturnType<typeof call>>, decision: "allow" | "deny", oid: string | null, status?: number) {
  expect(r.audit).toHaveLength(1);
  const [line] = r.audit;
  expect(line).toEqual({ audit: "api", at: line.at, oid, route: `GET ${ROUTE}`, decision, ...(status ? { status } : {}) });
  expect(Number.isNaN(Date.parse(line.at))).toBe(false);
  expect(r.lines[0]).not.toContain(BODY_SECRET);
}

let privateKey: CryptoKey;
let otherKey: CryptoKey;
let jwks: ReturnType<typeof createLocalJWKSet>;

/** An ID token for our app (or `audience`), signed with `key`, valid for an hour */
const sign = (claims: JWTPayload, key = privateKey, audience = CLIENT) =>
  new SignJWT(claims)
    .setProtectedHeader({ alg: "RS256", kid: "k1" })
    .setIssuer(ISSUER)
    .setAudience(audience)
    .setIssuedAt()
    .setExpirationTime("1h")
    .sign(key);

/** An unsigned token (alg "none") naming a victim's oid: what a forger sends. */
const forge = (claims: JWTPayload, audience = CLIENT) =>
  new UnsecuredJWT(claims).setIssuer(ISSUER).setAudience(audience).setIssuedAt().setExpirationTime("1h").encode();

beforeAll(async () => {
  const pair = await generateKeyPair("RS256");
  privateKey = pair.privateKey;
  otherKey = (await generateKeyPair("RS256")).privateKey;
  const jwk = { ...(await exportJWK(pair.publicKey)), kid: "k1", alg: "RS256" };
  jwks = createLocalJWKSet({ keys: [jwk] });
});

const adminAppGate = () => createAdminAppGate({ tenantId: TENANT, clientId: CLIENT, jwks });
const selfServiceGate = () => createSelfServiceGate({ tenantId: TENANT, clientId: CLIENT, selfServiceClientId: SELF_SERVICE, jwks });

describe("createAdminAppGate", () => {
  it("fails closed with 503 without the env pair and without the switch", async () => {
    for (const env of [
      { tenantId: "", clientId: "" },
      { tenantId: TENANT, clientId: "" },
      { tenantId: "", clientId: CLIENT },
      { tenantId: TENANT, clientId: "not-a-guid" },
      { tenantId: "contoso.onmicrosoft.com", clientId: CLIENT },
    ]) {
      const r = await call(createAdminAppGate({ ...env, jwks }), await sign({ tid: TENANT, oid: "u1", roles: [IDEMFLOW_ADMIN_ROLE] }));
      expect(r.status).toBe(503);
      expect(r.body).toEqual(NOT_CONFIGURED);
      expect(r.passed).toBe(false);
      expectOneAuditLine(r, "deny", null, 503);
    }
  });

  it("passes everything through under the switch without the env pair (local dev), says so, and audits nothing", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { requireIdemflowOperator, requireIdemflowAdmin } = createRoleChecks({ ...GROUPS, insecureNoAuth: true });
    const r = await call([createAdminAppGate({ tenantId: "", clientId: "", insecureNoAuth: true }), requireIdemflowOperator, requireIdemflowAdmin]);
    expect(r.passed).toBe(true);
    expect(r.audit).toEqual([]);
    expect(warn).toHaveBeenCalledOnce();
    warn.mockRestore();
  });

  it("keeps checking tokens under the switch once the env pair is set", async () => {
    const r = await call(createAdminAppGate({ tenantId: TENANT, clientId: CLIENT, insecureNoAuth: true, jwks }));
    expect(r.status).toBe(401);
    expect(r.body).toEqual(NO_TOKEN);
    expect(r.passed).toBe(false);
  });

  it("401 without a token, and for garbage or a token signed with another key", async () => {
    const none = await call(adminAppGate());
    expect(none.status).toBe(401);
    expect(none.body).toEqual(NO_TOKEN);
    expectOneAuditLine(none, "deny", null, 401);
    // jose's reason goes to the server log only — it can quote the token's header.
    for (const token of ["garbage", await sign({ tid: TENANT, oid: "u1", roles: [IDEMFLOW_ADMIN_ROLE] }, otherKey)]) {
      const r = await call(adminAppGate(), token);
      expect(r.status).toBe(401);
      expect(r.body).toEqual(REJECTED);
      expect(r.passed).toBe(false);
      expectOneAuditLine(r, "deny", null, 401);
    }
  });

  it("401 for a Self-Service ID token, a token of another tenant, and one naming no user", async () => {
    for (const token of [
      await sign({ tid: TENANT, oid: "u1", roles: [IDEMFLOW_ADMIN_ROLE] }, privateKey, SELF_SERVICE),
      await sign({ tid: FOREIGN_TENANT, oid: "u1", roles: [IDEMFLOW_ADMIN_ROLE] }),
      await sign({ tid: TENANT, roles: [IDEMFLOW_ADMIN_ROLE] }),
    ]) {
      const r = await call(adminAppGate(), token);
      expect(r.status).toBe(401);
      expect((r.body as { gate: boolean }).gate).toBe(true);
      expect(r.passed).toBe(false);
      expect(r.req.signedInUser).toBeUndefined();
      expectOneAuditLine(r, "deny", null, 401);
    }
  });

  it("passes a valid home-tenant user, names them, and leaves the audit line to the role check", async () => {
    const r = await call(adminAppGate(), await sign({ tid: TENANT, oid: "u1", name: "Jane Doe", preferred_username: "jane@contoso.test" }));
    expect(r.passed).toBe(true);
    // A sign-in name is never taken as the display name.
    expect(r.req.signedInUser).toEqual({ oid: "u1", name: "Jane Doe" });
    expect(r.audit).toEqual([]);
  });

  it("skips exactly the requests selfServiceGate admitted — by its marker, never by the path", async () => {
    const selfServiceToken = await sign({ tid: TENANT, oid: "u1" }, privateKey, SELF_SERVICE);
    const admitted = await call([selfServiceGate(), adminAppGate()], selfServiceToken, "/api/ca-governance");
    expect(admitted.passed).toBe(true);
    // One line: the allow selfServiceGate decided.
    expectOneAuditLine(admitted, "allow", "u1");

    // A request under /api/me that did not pass selfServiceGate is not skipped.
    const notAdmitted = await call(adminAppGate(), selfServiceToken, "/api/me/app-attestation");
    expect(notAdmitted.status).toBe(401);
    expect(notAdmitted.passed).toBe(false);

    // Nor is one that merely looks signed in.
    const looksSignedIn: Middleware = (req, _res, next) => {
      (req as { signedInUser?: unknown }).signedInUser = { oid: "u1", name: "" };
      next();
    };
    const r = await call([looksSignedIn, adminAppGate()]);
    expect(r.status).toBe(401);
    expect(r.passed).toBe(false);
  });

  it("skips them in its fail-closed form too: /api/me can work without ENTRA_CLIENT_ID", async () => {
    const r = await call(
      [
        createSelfServiceGate({ tenantId: TENANT, clientId: "", selfServiceClientId: SELF_SERVICE, jwks }),
        createAdminAppGate({ tenantId: TENANT, clientId: "", jwks }),
      ],
      await sign({ tid: TENANT, oid: "u1" }, privateKey, SELF_SERVICE),
    );
    expect(r.passed).toBe(true);
    expectOneAuditLine(r, "allow", "u1");
  });
});

describe("createRoleChecks", () => {
  const { requireIdemflowOperator, requireIdemflowAdmin } = createRoleChecks(GROUPS);
  const OPERATOR_REFUSAL = {
    error:
      "This needs the IDemFlow Operator role: the IDemFlow.Operator app role through the IDemFlow operator group, " +
      "IDemFlow Admin, or an active Global Administrator assignment. If you were just added, sign out and back in.",
    gate: true,
  };
  const ADMIN_REFUSAL = {
    error:
      "This action is restricted to IDemFlow administrators. It requires the IDemFlow.Admin app role through the " +
      "IDemFlow admin group, or an active Global Administrator assignment. If you were just added, sign out and back in.",
    gate: true,
  };

  it("401 without claims adminAppGate verified — never a pass", async () => {
    for (const check of [requireIdemflowOperator, requireIdemflowAdmin]) {
      const r = await call(check, await sign({ tid: TENANT, oid: "u1", roles: [IDEMFLOW_ADMIN_ROLE], groups: [ADMIN_GROUP] }));
      expect(r.status).toBe(401);
      expect(r.body).toEqual({ error: "No verified sign-in for this request. Reload the page and sign in again.", gate: true });
      expect(r.passed).toBe(false);
      expectOneAuditLine(r, "deny", null, 401);
    }
  });

  it("passes without claims only under the switch", async () => {
    const open = createRoleChecks({ ...GROUPS, insecureNoAuth: true });
    for (const check of [open.requireIdemflowOperator, open.requireIdemflowAdmin]) {
      const r = await call(check);
      expect(r.passed).toBe(true);
      expect(r.audit).toEqual([]);
    }
  });

  it("admits an Operator to Operator routes and refuses Admin routes with 403, naming the role", async () => {
    const token = await sign({ tid: TENANT, oid: "op1", roles: [IDEMFLOW_OPERATOR_ROLE], groups: [OPERATOR_GROUP] });
    const read = await call([adminAppGate(), requireIdemflowOperator], token);
    expect(read.passed).toBe(true);
    expectOneAuditLine(read, "allow", "op1");

    const write = await call([adminAppGate(), requireIdemflowAdmin], token);
    expect(write.status).toBe(403);
    expect(write.body).toEqual(ADMIN_REFUSAL);
    expect(write.passed).toBe(false);
    expectOneAuditLine(write, "deny", "op1", 403);
  });

  it("refuses a signed-in user without a counted role with 403 on both, naming Operator", async () => {
    for (const claims of [
      // Default Access: a valid token, no roles claim.
      { tid: TENANT, oid: "u1" },
      // The role assigned directly — the path roles below T0 can create.
      { tid: TENANT, oid: "u1", roles: [IDEMFLOW_OPERATOR_ROLE, IDEMFLOW_ADMIN_ROLE] },
      { tid: TENANT, oid: "u1", wids: [GROUPS_ADMIN_ROLE_ID] },
    ]) {
      const token = await sign(claims);
      const read = await call([adminAppGate(), requireIdemflowOperator], token);
      expect(read.status).toBe(403);
      expect(read.body).toEqual(OPERATOR_REFUSAL);
      expectOneAuditLine(read, "deny", "u1", 403);
      const write = await call([adminAppGate(), requireIdemflowAdmin], token);
      expect(write.status).toBe(403);
      expect(write.body).toEqual(ADMIN_REFUSAL);
    }
  });

  it("admits an IDemFlow administrator and an active Global Administrator everywhere", async () => {
    for (const claims of [
      { tid: TENANT, oid: "a1", roles: [IDEMFLOW_ADMIN_ROLE], groups: [ADMIN_GROUP] },
      { tid: TENANT, oid: "a1", wids: [GLOBAL_ADMIN_ROLE_TEMPLATE_ID] },
    ]) {
      const token = await sign(claims);
      for (const check of [requireIdemflowOperator, requireIdemflowAdmin]) {
        const r = await call([adminAppGate(), check], token);
        expect(r.passed).toBe(true);
        expectOneAuditLine(r, "allow", "a1");
      }
    }
  });

  it("admits only a Global Administrator while the group ids are missing", async () => {
    const unpinned = createRoleChecks({ adminGroupId: "", operatorGroupId: "" });
    const admin = await sign({ tid: TENANT, oid: "a1", roles: [IDEMFLOW_ADMIN_ROLE], groups: [ADMIN_GROUP] });
    expect((await call([adminAppGate(), unpinned.requireIdemflowOperator], admin)).status).toBe(403);
    const ga = await sign({ tid: TENANT, oid: "g1", wids: [GLOBAL_ADMIN_ROLE_TEMPLATE_ID] });
    expect((await call([adminAppGate(), unpinned.requireIdemflowAdmin], ga)).passed).toBe(true);
  });
});

describe("createSelfServiceGate", () => {
  it("fails closed with 503 without its tenant or client id, with one that is not a GUID, or with the admin app's id", async () => {
    const token = await sign({ tid: TENANT, oid: "u1" }, privateKey, SELF_SERVICE);
    for (const env of [
      { tenantId: "", clientId: CLIENT, selfServiceClientId: SELF_SERVICE },
      { tenantId: "contoso.onmicrosoft.com", clientId: CLIENT, selfServiceClientId: SELF_SERVICE },
      { tenantId: TENANT, clientId: CLIENT, selfServiceClientId: "" },
      { tenantId: TENANT, clientId: CLIENT, selfServiceClientId: undefined },
      { tenantId: TENANT, clientId: CLIENT, selfServiceClientId: "my-self-service-app" },
      // A copied admin id would collapse the two audiences into one.
      { tenantId: TENANT, clientId: CLIENT, selfServiceClientId: CLIENT },
      // The insecure switch has no say here: an owner's answer must name who gave it.
      { tenantId: "", clientId: "", selfServiceClientId: "", insecureNoAuth: true },
      { tenantId: TENANT, clientId: CLIENT, selfServiceClientId: CLIENT, insecureNoAuth: true },
    ]) {
      const r = await call(createSelfServiceGate({ ...env, jwks }), token);
      expect(r.status).toBe(503);
      expect(r.passed).toBe(false);
      expect(r.body).toEqual(SELF_SERVICE_NOT_CONFIGURED);
      expectOneAuditLine(r, "deny", null, 503);
    }
  });

  it("works without the admin app's id: only its own audience counts", async () => {
    const r = await call(
      createSelfServiceGate({ tenantId: TENANT, clientId: "", selfServiceClientId: SELF_SERVICE, jwks }),
      await sign({ tid: TENANT, oid: "u1" }, privateKey, SELF_SERVICE),
    );
    expect(r.passed).toBe(true);
  });

  it("401 without a token", async () => {
    const r = await call(selfServiceGate());
    expect(r.status).toBe(401);
    expect(r.body).toEqual(NO_TOKEN);
    expect(r.passed).toBe(false);
    expectOneAuditLine(r, "deny", null, 401);
  });

  it("401 for an ID token of the admin app, even an IDemFlow administrator's", async () => {
    const r = await call(selfServiceGate(), await sign({ tid: TENANT, oid: "u1", roles: [IDEMFLOW_ADMIN_ROLE], groups: [ADMIN_GROUP] }));
    expect(r.status).toBe(401);
    expect(r.body).toEqual(REJECTED);
    expect(r.passed).toBe(false);
    expectOneAuditLine(r, "deny", null, 401);
  });

  it("401 for a token signed with another key, of another tenant, or naming no user", async () => {
    for (const token of [
      await sign({ tid: TENANT, oid: "u1" }, otherKey, SELF_SERVICE),
      await sign({ tid: FOREIGN_TENANT, oid: "u1" }, privateKey, SELF_SERVICE),
      await sign({ tid: TENANT }, privateKey, SELF_SERVICE),
      "not.a.jwt",
    ]) {
      const r = await call(selfServiceGate(), token);
      expect(r.status).toBe(401);
      expect((r.body as { gate: boolean }).gate).toBe(true);
      expect(r.passed).toBe(false);
      expect(r.req.signedInUser).toBeUndefined();
      expectOneAuditLine(r, "deny", null, 401);
    }
  });

  it("passes any valid home-tenant user of the Self-Service app, no role needed, names them and audits the allow", async () => {
    const r = await call(
      selfServiceGate(),
      await sign({ tid: TENANT, oid: "u1", name: "Jane Doe", preferred_username: "jane@contoso.test" }, privateKey, SELF_SERVICE),
    );
    expect(r.passed).toBe(true);
    // A sign-in name is never taken as the display name: the attestation store must not hold one.
    expect(r.req.signedInUser).toEqual({ oid: "u1", name: "Jane Doe" });
    expectOneAuditLine(r, "allow", "u1");
  });
});

describe("a B2B guest", () => {
  // As P0 1b/4b read it live: issued by this tenant (`tid`, `iss`), its own tenant only in `idp`.
  const guest = { tid: TENANT, oid: "g1", name: "Guest Owner", preferred_username: "owner@fabrikam.example", idp: `https://sts.windows.net/${FOREIGN_TENANT}/` };

  it("signs in to the self-service gate as an owner, named by this tenant's oid", async () => {
    const r = await call(selfServiceGate(), await sign(guest, privateKey, SELF_SERVICE));
    expect(r.passed).toBe(true);
    expect(r.req.signedInUser).toEqual({ oid: "g1", name: "Guest Owner" });
    expectOneAuditLine(r, "allow", "g1");
  });

  it("is an Operator through the operator group, and nothing without it", async () => {
    const { requireIdemflowOperator } = createRoleChecks(GROUPS);
    const member = await call([adminAppGate(), requireIdemflowOperator], await sign({ ...guest, roles: [IDEMFLOW_OPERATOR_ROLE], groups: [OPERATOR_GROUP] }));
    expect(member.passed).toBe(true);
    expectOneAuditLine(member, "allow", "g1");
    expect((await call([adminAppGate(), requireIdemflowOperator], await sign(guest))).status).toBe(403);
  });

  it("is refused with a token from its own tenant", async () => {
    const own = await new SignJWT({ ...guest, tid: FOREIGN_TENANT })
      .setProtectedHeader({ alg: "RS256", kid: "k1" })
      .setIssuer(`https://login.microsoftonline.com/${FOREIGN_TENANT}/v2.0`)
      .setAudience(SELF_SERVICE)
      .setIssuedAt()
      .setExpirationTime("1h")
      .sign(privateKey);
    const r = await call(selfServiceGate(), own);
    expect(r.status).toBe(401);
    expect(r.body).toEqual(REJECTED);
    expectOneAuditLine(r, "deny", null, 401);
  });
});

describe("an expired ID token", () => {
  // 60 s of clock skew past `exp` and no more: the tail of the revocation lag (docs/setup/access.md).
  it("is admitted 59 s after exp and refused 61 s after", async () => {
    const now = Math.floor(Date.now() / 1000);
    vi.useFakeTimers({ toFake: ["Date"], now: now * 1000 });
    try {
      const expiredAgo = (seconds: number) =>
        new SignJWT({ tid: TENANT, oid: "u1" })
          .setProtectedHeader({ alg: "RS256", kid: "k1" })
          .setIssuer(ISSUER)
          .setAudience(CLIENT)
          .setIssuedAt(now - 3600)
          .setExpirationTime(now - seconds)
          .sign(privateKey);
      expect((await call(adminAppGate(), await expiredAgo(59))).passed).toBe(true);
      const late = await call(adminAppGate(), await expiredAgo(61));
      expect(late.status).toBe(401);
      expect(late.body).toEqual(REJECTED);
      expectOneAuditLine(late, "deny", null, 401);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("every mount gate refuses a token that is not a sign-in token", () => {
  // Signed by the home tenant's key for the gate's audience, so only the claim check can refuse it.
  it.each(ACCESS_TOKEN_CLAIMS)("401 for a token carrying %s", async (claim) => {
    const claims = { tid: TENANT, oid: "u1", roles: [IDEMFLOW_ADMIN_ROLE], groups: [ADMIN_GROUP], [claim]: "x" };
    for (const [gate, sent] of [
      [adminAppGate(), await sign(claims)],
      [selfServiceGate(), await sign(claims, privateKey, SELF_SERVICE)],
    ] as const) {
      const r = await call(gate, sent);
      expect(r.status).toBe(401);
      expect(r.passed).toBe(false);
      expect(r.body).toEqual({
        error: `Sign-in token rejected: not a sign-in token (it carries "${claim}"). Reload the page and sign in again.`,
        gate: true,
      });
      // Signed, but not a sign-in: its oid is not taken.
      expectOneAuditLine(r, "deny", null, 401);
    }
  });
});

describe("the audit line", () => {
  it("never logs the oid of a forged, unsigned token, nor the token itself", async () => {
    const { requireIdemflowAdmin } = createRoleChecks(GROUPS);
    const forged = forge({ tid: TENANT, oid: "victim-oid", roles: [IDEMFLOW_ADMIN_ROLE], groups: [ADMIN_GROUP] });
    const forgedSelfService = forge({ tid: TENANT, oid: "victim-oid" }, SELF_SERVICE);
    for (const r of [await call([adminAppGate(), requireIdemflowAdmin], forged), await call(selfServiceGate(), forgedSelfService)]) {
      expect(r.status).toBe(401);
      expect(r.passed).toBe(false);
      expectOneAuditLine(r, "deny", null, 401);
      expect(r.lines[0]).not.toContain("victim-oid");
      expect(r.lines[0]).not.toContain(forged.split(".")[1]);
      expect(r.lines[0]).not.toContain(forgedSelfService.split(".")[1]);
    }
  });

  it("carries a valid token's oid but never the token", async () => {
    const { requireIdemflowOperator } = createRoleChecks(GROUPS);
    const token = await sign({ tid: TENANT, oid: "op1", roles: [IDEMFLOW_OPERATOR_ROLE], groups: [OPERATOR_GROUP] });
    const r = await call([adminAppGate(), requireIdemflowOperator], token);
    expectOneAuditLine(r, "allow", "op1");
    expect(r.lines[0]).not.toContain(token.split(".")[1]);
  });
});

describe("insecureNoAuthActive", () => {
  const dev = { IDEMFLOW_INSECURE_NO_AUTH: "1", NODE_ENV: "development" };

  it("switches the gates off only for 1, without the env pair, outside production", () => {
    expect(insecureNoAuthActive({ env: dev, tenantId: "", clientId: "" })).toBe(true);
    expect(insecureNoAuthActive({ env: { IDEMFLOW_INSECURE_NO_AUTH: "1" }, tenantId: "", clientId: "" })).toBe(true);
    for (const value of [undefined, "", "0", "true"]) {
      expect(insecureNoAuthActive({ env: { ...dev, IDEMFLOW_INSECURE_NO_AUTH: value }, tenantId: "", clientId: "" })).toBe(false);
    }
  });

  it("is ignored, with an error line naming it, when either half of the pair is set", () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    for (const pair of [
      { tenantId: TENANT, clientId: "" },
      { tenantId: "", clientId: CLIENT },
      { tenantId: TENANT, clientId: CLIENT },
      // A value that is not a GUID is still set: the gates answer 503, never pass.
      { tenantId: "   ", clientId: "" },
    ]) {
      expect(insecureNoAuthActive({ env: dev, ...pair })).toBe(false);
    }
    expect(error).toHaveBeenCalledTimes(4);
    expect(error.mock.calls.every(([line]) => String(line).includes("IDEMFLOW_INSECURE_NO_AUTH=1 is IGNORED"))).toBe(true);
    error.mockRestore();
  });

  it("is ignored, with an error line naming it, under NODE_ENV=production", () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(insecureNoAuthActive({ env: { ...dev, NODE_ENV: "production" }, tenantId: "", clientId: "" })).toBe(false);
    expect(error).toHaveBeenCalledOnce();
    expect(String(error.mock.calls[0][0])).toContain("IDEMFLOW_INSECURE_NO_AUTH=1 is IGNORED under NODE_ENV=production");
    error.mockRestore();
  });
});

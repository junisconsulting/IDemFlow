/**
 * IDemFlow's sign-in gates and role checks (ADR 0004).
 *
 * IDemFlow itself runs purely delegated: every tenant operation is authorized
 * by Entra roles and Microsoft Graph. What this module guards is the INSTANCE:
 * its stores (scheduled jobs and their run history, the desired state, the PIM
 * activation history, the connected tenants), its settings and its own
 * credentials. Two audiences reach it, each through its own app registration:
 *
 *   - IDemFlow, the admin app. `adminAppGate`, mounted on /api, verifies the
 *     caller's ID token once; each route then carries one role check on the
 *     claims it verified:
 *       requireIdemflowOperator — reads the stores, switches the Groups page's
 *         data scope: `roles` ∋ IDemFlow.Operator AND `groups` ∋ the operator
 *         group id, or the admin rule (Admin implies Operator);
 *       requireIdemflowAdmin — changes the instance, sends mail, runs jobs:
 *         `roles` ∋ IDemFlow.Admin AND `groups` ∋ the admin group id, or an
 *         active Global Administrator in `wids`.
 *     The group pin is what makes a role count: User Administrator, Directory
 *     Writers and Identity Governance Administrator can assign any enterprise
 *     app's role to themselves (verified live 2026-10-19), but only a
 *     Privileged Role Administrator can change who is in the two
 *     role-assignable groups. Without ENTRA_ADMIN_GROUP_ID /
 *     ENTRA_OPERATOR_GROUP_ID only the Global Administrator path admits. That
 *     path is the bootstrap and lockout escape: `wids` carries ACTIVE
 *     assignments only, so a PIM-eligible GA must activate first. `wids` and
 *     `groups` need groupMembershipClaims "DirectoryRole, ApplicationGroup".
 *   - IDemFlow Self-Service, for app owners. `selfServiceGate`, mounted on
 *     /api/me, verifies that app's ID token; its routes act on the caller only
 *     and ask for no role. It marks the requests it admitted, and adminAppGate
 *     lets exactly those through — never by a path test of its own, so the two
 *     cannot disagree on what /api/me matches.
 *
 * The proof of identity is the home-tenant ID TOKEN on X-IdemFlow-Id-Token.
 * Its audience is the app's own client id, so this backend — the same
 * application — is the party meant to validate it. A token carrying an
 * access-token claim (`scp`, `azp`, …) is refused, so a later API exposure of
 * either app registration cannot turn its access tokens into keys.
 *
 * The trust anchor is the environment (the ENTRA_* ids server.cjs passes in),
 * deliberately NOT the tenant registry in tenants.json — that file is written
 * by the ensure-home bootstrap and must never be able to point a gate at an
 * attacker-controlled app registration.
 *
 * Both gates fail CLOSED: without their ids (or with one that is not a GUID)
 * every request gets 503. Only IDEMFLOW_INSECURE_NO_AUTH=1, while both halves
 * of the ENTRA_TENANT_ID / ENTRA_CLIENT_ID pair are unset and NODE_ENV is not
 * "production", turns adminAppGate and the role checks into a pass-through for
 * local development — decided once at boot by insecureNoAuthActive.
 * selfServiceGate never passes through. Every refusal answers
 * `{ error, gate: true }`, so the frontend can tell a gate's answer from the
 * answer of whatever the route relays (Exchange, Graph), and every gated
 * decision writes one audit line to stdout (auditLine).
 */

const { createRemoteJWKSet, jwtVerify } = require("jose");

/** App role value that grants changing the IDemFlow instance (Admin implies Operator). */
const IDEMFLOW_ADMIN_ROLE = "IDemFlow.Admin";

/** App role value that grants reading the IDemFlow instance stores. */
const IDEMFLOW_OPERATOR_ROLE = "IDemFlow.Operator";

/** Entra built-in role template id of Global Administrator (bootstrap path). */
const GLOBAL_ADMIN_ROLE_TEMPLATE_ID = "62e90394-69f5-4237-9190-012177145e10";

/** Request header carrying the home-tenant ID token. Mirrored in src/lib/adminApi.ts. */
const ID_TOKEN_HEADER = "x-idemflow-id-token";

/**
 * Claims Entra puts on access tokens (and app-only tokens) but never on a user's
 * ID token: Microsoft's ID-token claims reference lists none of them, and none
 * appeared on any ID token read live (2026-10-19, .claude/rules/entra-sign-in-facts.md).
 */
const ACCESS_TOKEN_CLAIMS = ["scp", "azp", "azpacr", "appid", "appidacr", "idtyp"];

/** GUID shape of an Entra tenant id or client id — anything else cannot be the pair. server.cjs validates route ids with it too. */
const GUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The fail-closed answer of adminAppGate on an instance whose sign-in is not configured. */
const NOT_CONFIGURED =
  "Sign-in is not configured on this instance: ENTRA_TENANT_ID / ENTRA_CLIENT_ID are not set, or not GUIDs.";

/** The fail-closed answer of the self-service gate while its audience is not configured. */
const SELF_SERVICE_NOT_CONFIGURED =
  "Self-service sign-in is not configured on this instance: ENTRA_TENANT_ID / ENTRA_SELF_SERVICE_CLIENT_ID " +
  "are not set or not GUIDs, or ENTRA_SELF_SERVICE_CLIENT_ID equals ENTRA_CLIENT_ID.";

/** Set by selfServiceGate on a request it admitted. A symbol, so no header, query or body can set it. */
const SELF_SERVICE_ADMITTED = Symbol("selfServiceAdmitted");

/** The claims adminAppGate verified, which the role checks read. A symbol for the same reason. */
const VERIFIED_CLAIMS = Symbol("adminAppClaims");

/**
 * Write the one audit line of a gated request to stdout, where the decision is
 * made: who (the oid of a verified token, null when none was verified, so a
 * forged token cannot name another user), which route (method and path, no
 * query string) and the decision, plus the status on a refusal. Never the
 * token, a header, the body or the response.
 */
function auditLine(req, decision, oid, status) {
  const line = {
    audit: "api",
    at: new Date().toISOString(),
    oid: oid || null,
    route: `${req.method} ${req.originalUrl.split("?")[0]}`,
    decision,
  };
  if (status) line.status = status;
  console.log(JSON.stringify(line));
}

/** Refuse a request as a gate and audit it — the `gate` marker tells the frontend it was not the relayed service. */
function refuse(req, res, status, error, oid = null) {
  auditLine(req, "deny", oid, status);
  return res.status(status).json({ error, gate: true });
}

/** True when `claim` is an array holding `value` verbatim — role values are case-sensitive. */
function claimHolds(claim, value) {
  return Array.isArray(claim) && claim.includes(value);
}

/** True when the token's `groups` claim names the pinned group; an id that is not a GUID pins nothing. */
function inPinnedGroup(claims, groupId) {
  if (!GUID_RE.test(groupId) || !Array.isArray(claims.groups)) return false;
  const pinned = groupId.toLowerCase();
  return claims.groups.some((id) => typeof id === "string" && id.toLowerCase() === pinned);
}

/**
 * The admin rule, a pure claim check — kept apart from token validation so it
 * can be unit tested without a tenant, and so it is readable in one place:
 * IDemFlow.Admin through the pinned admin group, or an active Global
 * Administrator.
 */
function hasAdminClaim(claims, { adminGroupId } = {}) {
  if (!claims || typeof claims !== "object") return false;
  return (
    (claimHolds(claims.roles, IDEMFLOW_ADMIN_ROLE) && inPinnedGroup(claims, adminGroupId)) ||
    claimHolds(claims.wids, GLOBAL_ADMIN_ROLE_TEMPLATE_ID)
  );
}

/** The operator rule: IDemFlow.Operator through the pinned operator group, or the admin rule. */
function hasOperatorClaim(claims, groups = {}) {
  if (!claims || typeof claims !== "object") return false;
  return (
    (claimHolds(claims.roles, IDEMFLOW_OPERATOR_ROLE) && inPinnedGroup(claims, groups.operatorGroupId)) ||
    hasAdminClaim(claims, groups)
  );
}

/**
 * Decide once, at boot, whether IDEMFLOW_INSECURE_NO_AUTH=1 switches the gates
 * off. It does only while both halves of the env pair are unset and NODE_ENV is
 * not "production" (the image sets production): a half-configured instance or a
 * container must never open itself. An ignored switch is logged as an error, so
 * an operator who set it learns why the instance still asks for a sign-in.
 */
function insecureNoAuthActive({ env, tenantId, clientId }) {
  if (env.IDEMFLOW_INSECURE_NO_AUTH !== "1") return false;
  if (tenantId || clientId) {
    console.error(
      "[auth] IDEMFLOW_INSECURE_NO_AUTH=1 is IGNORED because ENTRA_TENANT_ID / ENTRA_CLIENT_ID is set — " +
        "the gates stay on. Remove the switch.",
    );
    return false;
  }
  if (env.NODE_ENV === "production") {
    console.error(
      "[auth] IDEMFLOW_INSECURE_NO_AUTH=1 is IGNORED under NODE_ENV=production — every gated route answers 503. " +
        "Set ENTRA_TENANT_ID / ENTRA_CLIENT_ID and remove the switch.",
    );
    return false;
  }
  return true;
}

/**
 * The sign-in check both gates share: the token from the request header, its
 * signature against the home tenant's published keys, audience = the gate's
 * client id, issuer and `tid` = our home tenant, an `oid`, and none of the
 * access-token claims. On success it names the caller on `req.signedInUser`
 * and resolves to the token's claims; otherwise it answers 401 itself
 * (audited) and resolves to null. `jwks` replaces the remote key set in tests.
 */
function createIdTokenVerifier({ tenantId, clientId, jwks }) {
  // JWKS is fetched on first use and cached by jose, including a re-fetch when
  // Entra rotates signing keys and an unknown `kid` shows up.
  const keys =
    jwks ||
    createRemoteJWKSet(new URL(`https://login.microsoftonline.com/${tenantId}/discovery/v2.0/keys`));
  return async (req, res) => {
    const token = req.get(ID_TOKEN_HEADER);
    if (!token) {
      refuse(req, res, 401, "No sign-in token was sent — reload the page and sign in again.");
      return null;
    }
    let payload;
    try {
      // Audience + issuer pin the token to the gate's app registration in OUR
      // home tenant: a token issued for a different app, or by a different
      // tenant's app registration, is rejected before any claim is looked at.
      ({ payload } = await jwtVerify(token, keys, {
        audience: clientId,
        issuer: `https://login.microsoftonline.com/${tenantId}/v2.0`,
        clockTolerance: "60s",
        // Entra signs ID tokens with RS256; nothing else is accepted.
        algorithms: ["RS256"],
      }));
    } catch (err) {
      // jose's message can quote the token's own header, so the caller gets a
      // fixed sentence and only the server log the reason (e.g. a wrong audience).
      console.warn(`[auth] Sign-in token rejected: ${err.code || "error"} ${JSON.stringify(String(err.message))}`);
      refuse(req, res, 401, "Sign-in token rejected. Reload the page and sign in again.");
      return null;
    }
    const accessClaim = ACCESS_TOKEN_CLAIMS.find((claim) => claim in payload);
    if (accessClaim) {
      refuse(req, res, 401, `Sign-in token rejected: not a sign-in token (it carries "${accessClaim}"). Reload the page and sign in again.`);
      return null;
    }
    // Belt and braces next to the issuer check: only the home tenant's users —
    // a connected tenant must never unlock the instance it is connected to.
    if (payload.tid !== tenantId) {
      refuse(req, res, 401, "Only accounts of this instance's home tenant can sign in here.");
      return null;
    }
    if (typeof payload.oid !== "string" || !payload.oid) {
      refuse(req, res, 401, "The sign-in token names no user. Reload the page and sign in again.");
      return null;
    }
    // The display name only: preferred_username is a sign-in name, which the attestation store must not hold.
    req.signedInUser = { oid: payload.oid, name: payload.name || "" };
    return payload;
  };
}

/**
 * Build the mount gate of /api, the admin audience: the home-tenant ID token
 * of the IDemFlow app registration (audience `clientId`), so a Self-Service
 * token answers 401 here. On success the verified claims go on the request for
 * the route's role check, which also writes the audit line of the allow.
 * Requests selfServiceGate admitted pass untouched.
 *
 * Without the env pair (or with a value that is not a GUID) it cannot know
 * which app registration to trust, so it answers 503 — unless `insecureNoAuth`
 * (insecureNoAuthActive, false whenever either half is set) switches it to a
 * pass-through for local development, said loudly at boot.
 */
function createAdminAppGate({ tenantId, clientId, insecureNoAuth = false, jwks }) {
  const configured = GUID_RE.test(tenantId) && GUID_RE.test(clientId);
  if (!configured && insecureNoAuth) {
    console.warn(
      "[auth] ENTRA_TENANT_ID / ENTRA_CLIENT_ID are not set — the IDemFlow-Admin " +
        "gate is DISABLED. Instance settings can be changed by anyone who can " +
        "reach this port. Set both variables to enable it.",
    );
  }
  const verifyRequest = configured ? createIdTokenVerifier({ tenantId, clientId, jwks }) : null;

  return async function adminAppGate(req, res, next) {
    // Admitted by selfServiceGate under /api/me: the self-service audience, no admin-app sign-in.
    if (req[SELF_SERVICE_ADMITTED]) return next();
    if (!verifyRequest) return insecureNoAuth ? next() : refuse(req, res, 503, NOT_CONFIGURED);
    const claims = await verifyRequest(req, res);
    if (!claims) return;
    req[VERIFIED_CLAIMS] = claims;
    return next();
  };
}

/**
 * Build the two per-route role checks of the admin audience. Pure claim checks
 * on what adminAppGate verified — no second token validation — against the
 * pinned group ids (missing or not a GUID: only the Global Administrator path
 * admits). Without verified claims they answer 401; only `insecureNoAuth`, the
 * same boot-time switch as adminAppGate's, lets a request through without them.
 * The decision is final here, so the allow is audited here.
 */
function createRoleChecks({ adminGroupId, operatorGroupId, insecureNoAuth = false }) {
  const groups = { adminGroupId, operatorGroupId };
  const roleCheck = (rule, refusal) => (req, res, next) => {
    const claims = req[VERIFIED_CLAIMS];
    if (!claims) {
      if (insecureNoAuth) return next();
      return refuse(req, res, 401, "No verified sign-in for this request. Reload the page and sign in again.");
    }
    if (!rule(claims, groups)) return refuse(req, res, 403, refusal, claims.oid);
    auditLine(req, "allow", claims.oid);
    return next();
  };
  return {
    requireIdemflowOperator: roleCheck(
      hasOperatorClaim,
      "This needs the IDemFlow Operator role: the IDemFlow.Operator app role through the IDemFlow operator group, " +
        "IDemFlow Admin, or an active Global Administrator assignment. If you were just added, sign out and back in.",
    ),
    requireIdemflowAdmin: roleCheck(
      hasAdminClaim,
      "This action is restricted to IDemFlow administrators. It requires the IDemFlow.Admin app role through the " +
        "IDemFlow admin group, or an active Global Administrator assignment. If you were just added, sign out and back in.",
    ),
  };
}

/**
 * Build the mount gate of `/api/me`, the self-service audience (ADR 0004):
 * the home-tenant ID token of the IDemFlow Self-Service app registration,
 * verified like the admin app's but with `selfServiceClientId` as audience,
 * so an IDemFlow (admin app) token answers 401 here. On success it names the
 * caller on `req.signedInUser`, marks the request for adminAppGate and audits
 * the allow — the routes behind it carry no role check and act on that user only.
 *
 * It never passes through — an owner's answer must name who gave it, and
 * IDEMFLOW_INSECURE_NO_AUTH has no say here. Without the tenant id or the
 * self-service client id (or with one that is not a GUID) it answers 503,
 * and so it does when the self-service id equals the admin app's
 * `clientId`: a copied id would collapse the two audiences into one.
 */
function createSelfServiceGate({ tenantId, clientId, selfServiceClientId, jwks }) {
  if (!GUID_RE.test(tenantId) || !GUID_RE.test(selfServiceClientId) || selfServiceClientId === clientId) {
    return (req, res) => refuse(req, res, 503, SELF_SERVICE_NOT_CONFIGURED);
  }

  const verifyRequest = createIdTokenVerifier({ tenantId, clientId: selfServiceClientId, jwks });

  return async function selfServiceGate(req, res, next) {
    const claims = await verifyRequest(req, res);
    if (!claims) return;
    req[SELF_SERVICE_ADMITTED] = true;
    auditLine(req, "allow", claims.oid);
    return next();
  };
}

module.exports = {
  createAdminAppGate,
  createRoleChecks,
  createSelfServiceGate,
  insecureNoAuthActive,
  hasAdminClaim,
  hasOperatorClaim,
  GUID_RE,
  IDEMFLOW_ADMIN_ROLE,
  IDEMFLOW_OPERATOR_ROLE,
  GLOBAL_ADMIN_ROLE_TEMPLATE_ID,
};

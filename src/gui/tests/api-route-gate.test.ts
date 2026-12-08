/**
 * Tripwire: every /api route in server.cjs is classified, and carries exactly
 * the role check it is classified with (decisions 23, 25).
 *
 * App owners must reach the instance (App Owner Attestation), so the port is no
 * longer reachable by admins only. An unchecked route then serves whoever
 * signs in, and forgetting a check produces no error and no symptom. A new
 * route fails here until it is added to ROUTES below; its class is a
 * decision, not a default:
 *   - requireIdemflowAdmin — instance configuration, the instance's own
 *     credentials, mail, or a store every admin trusts
 *   - requireIdemflowOperator — the instance stores the domain pages read
 *     (jobs and their history, the desired state, the PIM history, the
 *     connected tenants), the instance config and the Exchange relay
 *   - gateConfigWrite — PUT /api/config: Operator for the two data-scope
 *     toggles alone, Admin for anything else
 *   - self-service — under /api/me, behind the mount gate selfServiceGate (the
 *     IDemFlow Self-Service sign-in, ADR 0004) and no per-route middleware; the
 *     handler acts on req.signedInUser and never on the directory with the
 *     backend identity (ADR 0005, the caller-scope checks below)
 *   - public — only what must answer before a sign-in, and reveals nothing
 *     else; registered before the /api/me mount gate, and nothing else is
 * Every other route sits behind the mount gate adminAppGate (the IDemFlow
 * sign-in), registered after the /api/me one. Both mount gates fail closed
 * (503) without their env values; only adminAppGate and the role checks pass
 * through, and only under IDEMFLOW_INSECURE_NO_AUTH=1 (auth-gate.cjs).
 *
 * mail-route-gate.test.ts pins more than the role (send call sites) and stays.
 */
import { describe, it, expect } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const server = readFileSync(fileURLToPath(new URL("../server.cjs", import.meta.url)), "utf8");
const attestation = readFileSync(fileURLToPath(new URL("../app-attestation.cjs", import.meta.url)), "utf8");

type Gate = "requireIdemflowAdmin" | "requireIdemflowOperator" | "gateConfigWrite" | "self-service" | "public";

const ROUTES: Record<string, Gate> = {
  // Liveness probe: status and a timestamp.
  "GET /api/health": "public",
  // The splash screen reads the branding before any token exists: a literal allowlist.
  "GET /api/branding": "public",
  // The uploaded logo the splash shows: a PNG or JPEG, never an SVG (ADR 0030).
  "GET /api/branding/logo": "public",
  // Changing the logo of every mail, the sidebar and the Tenant Documentation.
  "PUT /api/branding/logo": "requireIdemflowAdmin",
  "DELETE /api/branding/logo": "requireIdemflowAdmin",
  // The ids the SPA signs in with, which its bundle carries anyway.
  "GET /api/auth-config": "public",
  // Mailbox, backend identity ids and the naming pattern: not for outsiders (B45).
  "GET /api/config": "requireIdemflowOperator",
  // Admin, except a payload of only the two data-scope toggles (Operator, see below).
  "PUT /api/config": "gateConfigWrite",
  "POST /api/send-notification": "requireIdemflowAdmin",
  "POST /api/apps/notify-lifecycle": "requireIdemflowAdmin",
  "POST /api/apps/notify-created": "requireIdemflowAdmin",
  "POST /api/devices/notify-lifecycle": "requireIdemflowAdmin",
  "POST /api/groups/notify-lifecycle": "requireIdemflowAdmin",
  "POST /api/enterprise-apps/notify-lifecycle": "requireIdemflowAdmin",
  "POST /api/users/notify-lifecycle": "requireIdemflowAdmin",
  "GET /api/notification-templates": "requireIdemflowAdmin",
  "PUT /api/notification-templates/:key": "requireIdemflowAdmin",
  "POST /api/notification-templates/:key/reset": "requireIdemflowAdmin",
  // Renders caller-supplied content in the real branding.
  "POST /api/notification-templates/:key/render": "requireIdemflowAdmin",
  "POST /api/notification-templates/:key/test-send": "requireIdemflowAdmin",
  "POST /api/admin-accounts/send-onboarding": "requireIdemflowAdmin",
  "GET /api/backend-identity": "requireIdemflowAdmin",
  "GET /api/automation-templates": "requireIdemflowOperator",
  "GET /api/automations": "requireIdemflowOperator",
  "POST /api/automations": "requireIdemflowAdmin",
  "PUT /api/automations/:id": "requireIdemflowAdmin",
  "DELETE /api/automations/:id": "requireIdemflowAdmin",
  "GET /api/automations/:id/campaign": "requireIdemflowAdmin",
  // The App Owner Attestation owner page, /me/apps.
  "GET /api/me/app-attestation": "self-service",
  "POST /api/me/app-attestation/answer": "self-service",
  "POST /api/automations/:id/run": "requireIdemflowAdmin",
  "GET /api/posture-overrides": "requireIdemflowOperator",
  // Decides what "Fix all" writes and what the drift report checks.
  "PUT /api/posture-overrides": "requireIdemflowAdmin",
  "GET /api/ca-governance": "requireIdemflowOperator",
  // Approved CA snapshots and the declared break-glass accounts.
  "PUT /api/ca-governance/:tenantId": "requireIdemflowAdmin",
  "GET /api/pim-activation-history/:tenantId": "requireIdemflowOperator",
  // A high-water store: one forged date would stay for good.
  "POST /api/pim-activation-history/:tenantId/sync": "requireIdemflowAdmin",
  // Exchange validates the caller's own token, but a caller without the role
  // must not learn which tenants the instance manages.
  "POST /api/exo/invoke": "requireIdemflowOperator",
  "POST /api/tenants/ensure-home": "requireIdemflowOperator",
  "GET /api/tenants": "requireIdemflowOperator",
  "POST /api/tenants": "requireIdemflowAdmin",
  "PUT /api/tenants/:id": "requireIdemflowAdmin",
  "DELETE /api/tenants/:id": "requireIdemflowAdmin",
};

/** The mount gate of the self-service audience; public routes sit before it, every other route after. */
const SELF_SERVICE_MOUNT = 'app.use("/api/me", selfServiceGate);';
/** The mount gate of the admin audience, right after it; every route that is not public sits after this one. */
const ADMIN_APP_MOUNT = 'app.use("/api", adminAppGate);';

/**
 * Every `app.<method>("/api/…", …)` registration, inline or multi-line, with
 * the middleware it passes: the bare identifiers between the path and the
 * handler. Only real arguments count — a gate name in a comment or inside the
 * handler is not one. A route whose handler is a bare identifier
 * (`app.get("/api/x", handler)`) is matched with no middleware, so the map
 * would classify it as public; a new one still fails until it is in ROUTES.
 */
function registeredRoutes() {
  const routes = new Map<string, { index: number; middleware: string[] }>();
  for (const m of server.matchAll(/app\.(get|post|put|delete)\(\s*"(\/api[^"]*)"((?:\s*,\s*[A-Za-z_$][\w$]*)*)\s*,/g)) {
    const middleware = m[3].split(",").map((arg) => arg.trim()).filter(Boolean);
    routes.set(`${m[1].toUpperCase()} ${m[2]}`, { index: m.index, middleware });
  }
  return routes;
}

/** Every other app-level registration server.cjs may make, line by line, in order. */
const OTHER_REGISTRATIONS = [
  // The two mount gates, then — after them, so no unauthenticated body is
  // parsed — the body parsers: the larger limit for CA snapshots, then the
  // default.
  SELF_SERVICE_MOUNT,
  ADMIN_APP_MOUNT,
  'app.use("/api/ca-governance", express.json({ limit: "2mb" }));',
  "app.use(express.json());",
  // Marks a GET past the gates, so a store read that finds its file missing while IDemFlow is
  // paused answers 503 instead of defaults (ADR 0029, spec decisions 40, 41).
  'app.use("/api", (req, _res, next) => (req.method === "GET" ? apiRead.run(true, next) : next()));',
  'app.use(express.static(path.join(__dirname, "dist")));',
  // The SPA fallback.
  'app.get("/{*path}", (_req, res) => {',
  // A paused store read that escaped its route answers 503 with the pause marker.
  "app.use((err, _req, res, next) => (err && err.paused && !res.headersSent ? sendPaused(res) : next(err)));",
];

const routes = registeredRoutes();

/** The route's registration up to the next app-level registration: its middleware and its handler */
function routeSource(route: string) {
  const index = routes.get(route)?.index;
  // A renamed route must fail loudly rather than read as "nothing to check".
  expect(index, `route ${route} not found in server.cjs`).toBeDefined();
  const end = server.indexOf("\napp.", index! + 1);
  return server.slice(index, end === -1 ? undefined : end);
}

describe("/api route gates", () => {
  it("classifies every registered /api route, and only those", () => {
    expect([...routes.keys()].sort()).toEqual(Object.keys(ROUTES).sort());
  });

  it("registers no route this scan cannot see", () => {
    // Every app.<verb>( / app.use( / app.route( is a scanned /api route or one
    // of the known lines above; a path in a variable or single quotes, a
    // router mounted with app.use, or an app.route chain would otherwise
    // escape the classification.
    const scanned = new Set([...routes.values()].map((r) => r.index));
    const others = [...server.matchAll(/\bapp\.(get|post|put|delete|patch|all|options|head|use|route)\(/g)]
      .filter((m) => !scanned.has(m.index))
      .map((m) => server.slice(m.index, server.indexOf("\n", m.index)).trim());
    expect(others).toEqual(OTHER_REGISTRATIONS);
  });

  it("holds decision 23's classes: 4 public, 2 self-service, 9 operator, 1 gateConfigWrite, 27 admin", () => {
    const count = (gate: Gate) => Object.values(ROUTES).filter((g) => g === gate).length;
    const classes: Gate[] = ["public", "self-service", "requireIdemflowOperator", "gateConfigWrite", "requireIdemflowAdmin"];
    expect(classes.map(count)).toEqual([4, 2, 9, 1, 27]);
  });

  it.each(Object.entries(ROUTES))("%s carries %s", (route, gate) => {
    expect(routes.get(route)?.middleware).toEqual(gate === "public" || gate === "self-service" ? [] : [gate]);
  });

  it("registers exactly the public routes before the /api/me mount gate", () => {
    const mount = server.indexOf(SELF_SERVICE_MOUNT);
    expect(mount).toBeGreaterThan(-1);
    const before = [...routes].filter(([, r]) => r.index < mount).map(([route]) => route);
    expect(before.sort()).toEqual(Object.keys(ROUTES).filter((route) => ROUTES[route] === "public").sort());
  });

  it("registers every route that is not public after the /api mount gate", () => {
    const mount = server.indexOf(ADMIN_APP_MOUNT);
    expect(mount).toBeGreaterThan(server.indexOf(SELF_SERVICE_MOUNT));
    for (const [route, r] of routes) {
      if (ROUTES[route] !== "public") expect(r.index, route).toBeGreaterThan(mount);
    }
  });

  it("classifies a route as self-service exactly when its path is under /api/me/", () => {
    for (const [route, gate] of Object.entries(ROUTES)) {
      expect(gate === "self-service", route).toBe(route.split(" ")[1].startsWith("/api/me/"));
    }
  });

  it("gives the config toggles Operator and every other config write Admin, never a free pass", () => {
    const start = server.indexOf("function gateConfigWrite(");
    expect(start).toBeGreaterThan(-1);
    const body = server.slice(start, server.indexOf("\n}\n", start));
    expect(body).toContain("return requireIdemflowOperator(req, res, next);");
    expect(body).toContain("return requireIdemflowAdmin(req, res, next);");
    // next is only handed on, never called here.
    expect(body).not.toMatch(/\bnext\(/);
  });
});

/** Every backend module: the .cjs files next to server.cjs */
const backendDir = fileURLToPath(new URL("..", import.meta.url));
const BACKEND_MODULES = readdirSync(backendDir).filter((file) => file.endsWith(".cjs"));

describe("token headers stay apart (decision 44)", () => {
  it("reads the ID-token header only in auth-gate.cjs", () => {
    // The header name as a string literal, or its constant: what a read (req.get, req.headers[…]) needs.
    const header = /["'`]x-idemflow-id-token["'`]|\bID_TOKEN_HEADER\b/i;
    const reading = BACKEND_MODULES.filter((file) => header.test(readFileSync(`${backendDir}/${file}`, "utf8")));
    expect(reading).toEqual(["auth-gate.cjs"]);
  });

  it("forwards only Authorization: getDelegatedToken reads no other header", () => {
    const start = server.indexOf("function getDelegatedToken(req) {");
    expect(start, "getDelegatedToken not found in server.cjs").toBeGreaterThan(-1);
    const body = server.slice(start, server.indexOf("\n}\n", start));
    const reads = [...body.matchAll(/req\.(?:headers(?:\.\w+|\[[^\]]*\])|get\([^)]*\)|header\([^)]*\))/g)].map((m) => m[0]);
    expect(reads).toEqual(["req.headers.authorization"]);
  });
});

/** A top-level function of app-attestation.cjs, up to its closing brace */
function attestationFunction(name: string) {
  const start = attestation.search(new RegExp(`^(async )?function ${name}\\(`, "m"));
  expect(start, `function ${name} not found in app-attestation.cjs`).toBeGreaterThan(-1);
  return attestation.slice(start, attestation.indexOf("\n}\n", start));
}

/** What server.cjs imports from app-attestation.cjs: a handler calling one of these runs its code */
const ATTESTATION_IMPORTS = (server.match(/const \{([^}]*)\} = require\("\.\/app-attestation\.cjs"\)/)?.[1] ?? "")
  .split(",")
  .map((name) => name.trim())
  .filter(Boolean);

/**
 * Self-service routes that may make the backend acquire its app-only token:
 * the reviewed exceptions of ADR 0005, each a caller-scoped read. The answer
 * route reads the app's live owners and isDisabled with it, because the
 * backend cannot trust the browser's report of either.
 */
const REVIEWED_BACKEND_TOKEN = ["POST /api/me/app-attestation/answer"];

/** A Graph write or a mail send, in any of the shapes the backend makes them */
const WRITE_OR_SEND = /method:\s*["'](PATCH|POST|PUT|DELETE)["']|graphMutate|sendMail|resolveSendToken/i;

describe("self-service routes act as the caller only (ADR 0005)", () => {
  const selfService = Object.keys(ROUTES).filter((route) => ROUTES[route] === "self-service");

  it("finds what server.cjs imports from app-attestation.cjs", () => {
    expect(ATTESTATION_IMPORTS).toEqual(expect.arrayContaining(["ownerApps", "answerAsOwner"]));
  });

  it.each(selfService)("%s acts on req.signedInUser", (route) => {
    expect(routeSource(route)).toContain("req.signedInUser");
  });

  it.each(selfService)("%s and the app-attestation.cjs functions it calls never write to Graph or send mail", (route) => {
    const source = routeSource(route);
    expect(source).not.toMatch(WRITE_OR_SEND);
    const called = ATTESTATION_IMPORTS.filter((name) => new RegExp(`\\b${name}\\(`).test(source));
    expect(called.length, `${route} calls nothing from app-attestation.cjs`).toBeGreaterThan(0);
    for (const name of called) {
      expect(attestationFunction(name), name).not.toMatch(WRITE_OR_SEND);
    }
  });

  it.each(selfService)("%s uses the backend identity only as a reviewed exception", (route) => {
    const source = routeSource(route);
    if (REVIEWED_BACKEND_TOKEN.includes(route)) {
      expect(source).toContain("acquireBackendToken(");
    } else {
      expect(source).not.toMatch(/acquireBackendToken|graphGet/);
    }
  });

  it("lists only self-service routes as reviewed exceptions", () => {
    for (const route of REVIEWED_BACKEND_TOKEN) expect(ROUTES[route]).toBe("self-service");
  });
});

describe("IDemFlow's own app registrations", () => {
  it("are the sign-in app, the Self-Service app, the backend identity's app and IDemFlow's app in every connected tenant", () => {
    const start = server.indexOf("function ownAppIds(config) {");
    expect(start, "ownAppIds not found in server.cjs").toBeGreaterThan(-1);
    const body = server.slice(start, server.indexOf("\n}", start));
    // config.backendClientId is readConfig's merge of BACKEND_CLIENT_ID and the Settings value.
    const sources = [
      "ENTRA_CLIENT,",
      "ENTRA_SELF_SERVICE_CLIENT,",
      'config.backendAuthMode === "app-registration" ? config.backendClientId',
      "readTenants().tenants.map((t) => t?.clientId)",
    ];
    for (const source of sources) {
      expect(body).toContain(source);
    }
  });

  it("reach every job run and both owner routes", () => {
    expect(server).toContain("ownAppIds: ownAppIds(config),");
    for (const route of ["GET /api/me/app-attestation", "POST /api/me/app-attestation/answer"]) {
      expect(routeSource(route)).toContain('buildExclusionMatcher("", ownAppIds(config)).match');
    }
  });
});

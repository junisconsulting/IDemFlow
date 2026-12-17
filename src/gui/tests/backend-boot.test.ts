/**
 * Boots the real backend once, under IDEMFLOW_INSECURE_NO_AUTH=1, for what
 * only a round trip proves: how PUT /api/config's read and write combine (an
 * injected client secret must never land in notification-config.json; the
 * IDemFlow URL must land normalised), what the Permission Watch and App Owner
 * Attestation template previews render, that the PIM history sync drops a date from the future,
 * that the Exchange relay serves connected tenants only, that a tenant's account
 * domains are validated on PUT and survive ensure-home, and that the engine's
 * driftState neither leaves through GET /api/automations nor comes in through
 * POST or PUT, that the switch never opens /api/me, and how the customer logo
 * is uploaded, refused, served and removed. A second backend boots
 * with the env pair, a Self-Service client id AND the switch set, to prove the
 * switch is then ignored, the sign-in gates really gate, and each gated request
 * writes its audit line with the full route. A third boots
 * without the pair, with the switch, under NODE_ENV=production, to prove the
 * real server fails closed there, on every gated route.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { spawn, type ChildProcessByStdio } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { Readable } from "node:stream";
import { fileURLToPath } from "node:url";

const SERVER = fileURLToPath(new URL("../server.cjs", import.meta.url));
const SECRET = "env-secret-that-must-not-persist";
const ENV_CLIENT_ID = "env-client-id-that-must-not-persist";
const dataDir = mkdtempSync(path.join(tmpdir(), "idemflow-backend-boot-"));
const configFile = path.join(dataDir, "notification-config.json");
const automationsFile = path.join(dataDir, "automations.json");
let port: string;
let server: ChildProcessByStdio<null, Readable, null>;

/** A Permission Watch as the engine stores it: per mode the full snapshot, holder keys and audience included. */
const WATCH_STATE = {
  rights: ["graph:RoleManagement.ReadWrite.Directory"],
  audience: "secops@contoso.test",
  keys: ["row-key-1", "row-key-2"],
  gaps: ["pim"],
  takenAt: "2026-10-01T00:00:00.000Z",
  failingSince: null,
};
const WATCH = {
  id: "auto-1700000000001",
  templateId: "permission-watch",
  name: "Graph T0",
  status: "disabled",
  executionMode: "live",
  schedule: { frequency: "manual" },
  parameters: { rights: "graph:RoleManagement.ReadWrite.Directory" },
  driftState: { live: WATCH_STATE, "dry-run": { ...WATCH_STATE, failingSince: "2026-10-02T00:00:00.000Z" } },
};
/** The drift report keeps catalog keys and finding hashes — none of it is for the browser. */
const DRIFT_REPORT = {
  id: "auto-1700000000002",
  templateId: "baseline-drift-report",
  name: "Drift report",
  status: "disabled",
  executionMode: "live",
  schedule: { frequency: "manual" },
  parameters: {},
  driftState: { live: { drift: { "auth-methods:fido2": "sha256-hash" }, audience: "secops@contoso.test" } },
  driftResult: {
    checkedAt: "2026-11-29T10:00:00.000Z",
    checks: [
      {
        categoryId: "auth-methods",
        categoryName: "Authentication Methods",
        resourceKey: "/policies/authenticationMethodsPolicy/authenticationMethodConfigurations/sms",
        name: "SMS",
        severity: "high",
        findings: 1,
        since: "2026-11-29T09:45:00.000Z",
      },
    ],
  },
};

/** The T0 Rights Watch keeps its record for the start page and a holder list that never leaves the server. */
const T0_WATCH = {
  id: "auto-1700000000020",
  templateId: "t0-rights-watch",
  name: "T0 Rights Watch",
  status: "disabled",
  executionMode: "live",
  schedule: { frequency: "manual" },
  parameters: { recipients: "secops@contoso.test" },
  driftState: { live: WATCH_STATE },
  t0WatchResult: {
    checkedAt: "2026-12-01T10:00:00.000Z",
    entries: [
      {
        key: "row-key-3",
        holder: "New Admin",
        holderType: "User",
        right: "Global Administrator",
        path: "Direct",
        grantedBy: null,
        foundAt: "2026-12-01T10:00:00.000Z",
      },
    ],
    unreadable: [],
  },
  t0WatchHolders: { holders: ["row-key-1", "row-key-3"], rights: ["role:62e90394-69f5-4237-9190-012177145e10"], gaps: [] },
};

/** Start server.cjs with these env overrides and resolve once it is ready, with the port the OS gave it. */
async function boot(env: NodeJS.ProcessEnv) {
  // PORT=0: a random port of our own could collide with another test's server.
  const child = spawn(process.execPath, [SERVER], {
    env: { ...process.env, ...env, PORT: "0" },
    stdio: ["ignore", "pipe", "inherit"],
  });
  let stdout = "";
  const port = await new Promise<string>((resolve, reject) => {
    child.stdout.on("data", (chunk) => {
      stdout += chunk;
      // The "ready" line, not the listening one: the boot wait is over and the boot writes are done (decision 35).
      const ready = /listening on .*, port (\d+)\n[\s\S]*\[IDemFlow\] ready/.exec(stdout);
      if (ready) resolve(ready[1]);
    });
    child.on("exit", (code) => reject(new Error(`backend exited with ${code}`)));
  });
  return { child, port };
}

/** Stop a booted backend and wait until it has exited. */
async function stop(child: ChildProcessByStdio<null, Readable, null>) {
  child.kill();
  if (child.exitCode === null && child.signalCode === null) await once(child, "exit");
}

beforeAll(async () => {
  writeFileSync(automationsFile, JSON.stringify({ automations: [WATCH, DRIFT_REPORT, T0_WATCH], runs: {} }));
  // The switch with an empty ENTRA_* pair turns the gates off for the gated
  // routes; NODE_ENV is pinned because the switch is ignored under production.
  ({ child: server, port } = await boot({
    DATA_DIR: dataDir,
    BACKEND_CLIENT_SECRET: SECRET,
    BACKEND_CLIENT_ID: ENV_CLIENT_ID,
    ENTRA_TENANT_ID: "",
    ENTRA_CLIENT_ID: "",
    ENTRA_SELF_SERVICE_CLIENT_ID: "",
    IDEMFLOW_INSECURE_NO_AUTH: "1",
    NODE_ENV: "development",
  }));
}, 20_000);

afterAll(async () => {
  await stop(server);
  rmSync(dataDir, { recursive: true, force: true });
});

const api = (route: string, method = "GET", body?: object) =>
  fetch(`http://127.0.0.1:${port}${route}`, {
    method,
    headers: { "Content-Type": "application/json" },
    body: body && JSON.stringify(body),
  });
const putConfig = (body: object) => api("/api/config", "PUT", body);
const stored = () => JSON.parse(readFileSync(configFile, "utf8"));

it("uses an injected client secret but never writes it to the config file", async () => {
  expect(await (await api("/api/config")).json()).toMatchObject({
    hasClientSecret: true,
    clientSecretFromEnv: true,
  });
  // A secret saved in Settings is the fallback and must survive later saves.
  expect((await putConfig({ backendClientSecret: "settings-fallback" })).status).toBe(200);
  // An ungated data-scope toggle: the write path every Settings save takes.
  expect((await putConfig({ includeM365Groups: true })).status).toBe(200);
  expect(readFileSync(configFile, "utf8")).not.toContain(SECRET);
  expect(stored()).toMatchObject({ backendClientSecret: "settings-fallback", includeM365Groups: true });
});

it("locks an injected client id: GET flags it, and a PUT never writes it or a body value to the file", async () => {
  expect(await (await api("/api/config")).json()).toMatchObject({
    backendClientId: ENV_CLIENT_ID,
    clientIdFromEnv: true,
  });
  expect((await putConfig({ backendClientId: "from-the-body" })).status).toBe(200);
  const file = readFileSync(configFile, "utf8");
  expect(file).not.toContain(ENV_CLIENT_ID);
  expect(file).not.toContain("from-the-body");
});

it("signs the backend in to the home tenant only: a tenant id in an old settings export is not stored", async () => {
  expect(await (await api("/api/config")).json()).not.toHaveProperty("azureTenantId");
  expect((await putConfig({ azureTenantId: "other-tenant" })).status).toBe(200);
  expect(readFileSync(configFile, "utf8")).not.toContain("other-tenant");
});

it("stores the IDemFlow URL without a trailing slash, refuses anything but absolute http(s), and clears on empty", async () => {
  expect((await putConfig({ idemflowUrl: " https://idemflow.contoso.test/ " })).status).toBe(200);
  expect(stored().idemflowUrl).toBe("https://idemflow.contoso.test");
  expect((await (await api("/api/config")).json()).idemflowUrl).toBe("https://idemflow.contoso.test");

  // A query, fragment or credentials would break or leak through every link built on it.
  for (const idemflowUrl of [
    "ftp://x",
    "https:idemflow.contoso.com",
    null,
    "https://idemflow.contoso.com/?x=1",
    "https://idemflow.contoso.com/#/",
    "https://user:pw@idemflow.contoso.com",
  ]) {
    const refused = await putConfig({ idemflowUrl });
    expect(refused.status).toBe(400);
    expect((await refused.json()).error).toBe("IDemFlow URL must be an absolute http:// or https:// address, or empty.");
    expect(stored().idemflowUrl).toBe("https://idemflow.contoso.test");
  }

  expect((await putConfig({ idemflowUrl: "" })).status).toBe(200);
  expect(stored().idemflowUrl).toBe("");
});

it("keeps the service management reference switch off unless it is stored as true", async () => {
  const flag = async () => (await (await api("/api/config")).json()).appRegRequireServiceManagementReference;
  expect(await flag()).toBe(false);

  expect((await putConfig({ appRegRequireServiceManagementReference: true })).status).toBe(200);
  expect(stored().appRegRequireServiceManagementReference).toBe(true);
  expect(await flag()).toBe(true);

  // A non-boolean in the body leaves the stored value alone.
  expect((await putConfig({ appRegRequireServiceManagementReference: "no" })).status).toBe(200);
  expect(await flag()).toBe(true);

  // A hand-edited value that is not true reads as off.
  writeFileSync(configFile, JSON.stringify({ ...stored(), appRegRequireServiceManagementReference: "true" }));
  expect(await flag()).toBe(false);

  expect((await putConfig({ appRegRequireServiceManagementReference: false })).status).toBe(200);
  expect(stored().appRegRequireServiceManagementReference).toBe(false);
});

it("previews the Permission Watch template as the sample New-holder mail over the edited frame", async () => {
  const response = await api("/api/notification-templates/permission-watch/render", "POST", {
    subject: "Overridden subject",
    content: { greeting: "Good morning, SecOps,", category: "IDemFlow Permission Watch" },
  });
  const { subject, body } = await response.json();
  expect(subject).toBe("[T0] New holder of RoleManagement.ReadWrite.Directory – Graph T0 → Security Team");
  expect(body).toContain("Good morning, SecOps,");
  expect(body).toContain("<b>Deploy Pipeline</b>");
});

it("previews each attestation mail's app list as sent: owners column for the identity team, two sections in the deadline report", async () => {
  const owners = { start: 0, reminder: 0, final: 0, deactivated: 0, unreachable: 1, deadline: 2 };
  for (const [name, columns] of Object.entries(owners)) {
    const response = await api(`/api/notification-templates/app-attestation-${name}/render`, "POST", {});
    expect(response.status, name).toBe(200);
    const { body } = await response.json();
    expect(body, name).toContain(">App registration</th>");
    expect(body.match(/>Owners<\/th>/g) ?? [], name).toHaveLength(columns);
  }
  const { body } = await (await api("/api/notification-templates/app-attestation-deadline/render", "POST", {})).json();
  expect(body).toContain("Deactivated, no answer");
  expect(body).toContain("Still open");
});

it("records a past PIM activation but skips one dated in the future", async () => {
  const observation = (roleDefinitionId: string, lastActivationDateTime: string) => ({
    principalId: "user-1",
    roleDefinitionId,
    directoryScopeId: "/",
    lastActivationDateTime,
  });
  const past = new Date(Date.now() - 86_400_000).toISOString();
  const future = new Date(Date.now() + 86_400_000).toISOString();
  const tenantId = "11111111-2222-3333-4444-555555555555";
  const sync = await api(`/api/pim-activation-history/${tenantId}/sync`, "POST", {
    observations: [observation("role-past", past), observation("role-future", future)],
  });
  expect(sync.status).toBe(200);
  const { activations } = await (await api(`/api/pim-activation-history/${tenantId}`)).json();
  expect(Object.keys(activations)).toEqual(["user-1|role-past|/"]);
  expect(activations["user-1|role-past|/"].lastActivationDateTime).toBe(past);
  // Another tenant's history is its own, so it starts empty.
  const other = await (await api("/api/pim-activation-history/99999999-2222-3333-4444-555555555555")).json();
  expect(other).toEqual({ version: 1, activations: {} });
});

it("relays Exchange calls for a connected tenant only", async () => {
  const tenantId = "11111111-2222-3333-4444-555555555555";
  const exo = (body: object) =>
    fetch(`http://127.0.0.1:${port}/api/exo/invoke`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer not-a-real-token" },
      body: JSON.stringify(body),
    });
  const refused = await exo({ tenantId, cmdlet: "Get-RoleGroup" });
  expect(refused.status).toBe(400);
  expect((await refused.json()).error).toBe("This tenant is not connected to IDemFlow.");

  // Connected, the call passes the tenant check (in any case) and stops at the
  // cmdlet allowlist — still before any request to Exchange.
  expect((await api("/api/tenants/ensure-home", "POST", { id: tenantId })).status).toBe(200);
  const next = await exo({ tenantId: tenantId.toUpperCase(), cmdlet: "Set-Mailbox" });
  expect(next.status).toBe(400);
  expect((await next.json()).error).toMatch(/^Cmdlet not allowed/);
});

it("stores a tenant's account domains, clears one on empty, refuses anything but a lowercase domain, and keeps both through ensure-home", async () => {
  const tenantId = "11111111-2222-3333-4444-555555555555";
  const tenantsFile = path.join(dataDir, "tenants.json");
  const home = () => JSON.parse(readFileSync(tenantsFile, "utf8")).tenants.find((t: { id: string }) => t.id === tenantId);
  expect((await api("/api/tenants/ensure-home", "POST", { id: tenantId })).status).toBe(200);

  const put = (body: object) => api(`/api/tenants/${tenantId}`, "PUT", body);
  const saved = await put({ adminAccountDomain: "admins.contoso.com", cloudUserDomain: "contoso.com" });
  expect(saved.status).toBe(200);
  expect((await saved.json()).tenant).toMatchObject({ adminAccountDomain: "admins.contoso.com", cloudUserDomain: "contoso.com" });

  for (const adminAccountDomain of ["Contoso.com", "contoso", "contoso.com ", "-contoso.com", "user@contoso.com", null, 42]) {
    const refused = await put({ adminAccountDomain });
    expect(refused.status, String(adminAccountDomain)).toBe(400);
    expect((await refused.json()).error).toBe("The domain for admin accounts must be a lowercase domain name such as contoso.com, or empty.");
  }
  expect(home()).toMatchObject({ adminAccountDomain: "admins.contoso.com", cloudUserDomain: "contoso.com" });

  // ensure-home on every frontend start, here with the client-id backfill that rewrites the file.
  const clientId = "aaaaaaaa-1111-2222-3333-444444444444";
  expect((await api("/api/tenants/ensure-home", "POST", { id: tenantId, clientId })).status).toBe(200);
  expect(home()).toMatchObject({ clientId, adminAccountDomain: "admins.contoso.com", cloudUserDomain: "contoso.com" });

  // "" deletes the key, so the initial domain applies again and the projection leaves it out.
  expect((await put({ cloudUserDomain: "" })).status).toBe(200);
  expect(home()).not.toHaveProperty("cloudUserDomain");
  const listed = (await (await api("/api/tenants")).json()).tenants.find((t: { id: string }) => t.id === tenantId);
  expect(listed.adminAccountDomain).toBe("admins.contoso.com");
  expect(listed).not.toHaveProperty("cloudUserDomain");
});

it("keeps /api/me closed under the switch: without its ids the self-service gate answers 503", async () => {
  for (const [route, method] of [
    ["/api/me/app-attestation", "GET"],
    ["/api/me/app-attestation/answer", "POST"],
  ]) {
    const response = await api(route, method, method === "POST" ? { automationId: "a", appObjectId: "b", answer: "kept" } : undefined);
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ gate: true });
  }
});

it("serves a watch's driftState without holder keys, gaps or audience, and no other job's", async () => {
  const { automations } = await (await api("/api/automations")).json();
  const projected = { rights: WATCH_STATE.rights, takenAt: WATCH_STATE.takenAt, failingSince: null };
  expect(automations.find((a: { id: string }) => a.id === WATCH.id).driftState).toEqual({
    live: projected,
    "dry-run": { ...projected, failingSince: "2026-10-02T00:00:00.000Z" },
  });
  expect(automations.find((a: { id: string }) => a.id === DRIFT_REPORT.id)).not.toHaveProperty("driftState");
});

it("serves the drift report's driftResult and no other job's", async () => {
  const file = JSON.parse(readFileSync(automationsFile, "utf8"));
  file.automations.find((a: { id: string }) => a.id === WATCH.id).driftResult = DRIFT_REPORT.driftResult;
  writeFileSync(automationsFile, JSON.stringify(file));
  const { automations } = await (await api("/api/automations")).json();
  expect(automations.find((a: { id: string }) => a.id === DRIFT_REPORT.id).driftResult).toEqual(DRIFT_REPORT.driftResult);
  expect(automations.find((a: { id: string }) => a.id === WATCH.id)).not.toHaveProperty("driftResult");
});

it("ignores driftResult in a PUT and a POST", async () => {
  const forged = { checkedAt: "2020-01-01T00:00:00.000Z", checks: [] };
  expect((await api(`/api/automations/${DRIFT_REPORT.id}`, "PUT", { name: "Drift report", driftResult: forged })).status).toBe(200);
  const storedReport = JSON.parse(readFileSync(automationsFile, "utf8")).automations.find((a: { id: string }) => a.id === DRIFT_REPORT.id);
  expect(storedReport.driftResult).toEqual(DRIFT_REPORT.driftResult);

  const created = await api("/api/automations", "POST", {
    templateId: "baseline-drift-report",
    name: "Drift report imported",
    status: "disabled",
    schedule: { frequency: "manual" },
    parameters: {},
    driftResult: forged,
  });
  expect(created.status).toBe(201);
  const { id } = await created.json();
  const storedNew = JSON.parse(readFileSync(automationsFile, "utf8")).automations.find((a: { id: string }) => a.id === id);
  expect(storedNew).not.toHaveProperty("driftResult");
});

it("serves the T0 Rights Watch's record and no other job's, and never its holder list or watch snapshot", async () => {
  const file = JSON.parse(readFileSync(automationsFile, "utf8"));
  file.automations.find((a: { id: string }) => a.id === WATCH.id).t0WatchResult = T0_WATCH.t0WatchResult;
  writeFileSync(automationsFile, JSON.stringify(file));
  const { automations } = await (await api("/api/automations")).json();
  const t0 = automations.find((a: { id: string }) => a.id === T0_WATCH.id);
  expect(t0.t0WatchResult).toEqual(T0_WATCH.t0WatchResult);
  expect(t0).not.toHaveProperty("t0WatchHolders");
  expect(t0).not.toHaveProperty("driftState");
  expect(automations.find((a: { id: string }) => a.id === WATCH.id)).not.toHaveProperty("t0WatchResult");
});

it("ignores the T0 Rights Watch's record and holder list in a PUT and a POST", async () => {
  const forged = { t0WatchResult: { checkedAt: "2020-01-01T00:00:00.000Z", entries: [], unreadable: [] }, t0WatchHolders: [] };
  const response = await api(`/api/automations/${T0_WATCH.id}`, "PUT", { name: "T0 Rights Watch", ...forged });
  expect(response.status).toBe(200);
  expect(await response.json()).not.toHaveProperty("t0WatchHolders");
  const storedJob = JSON.parse(readFileSync(automationsFile, "utf8")).automations.find((a: { id: string }) => a.id === T0_WATCH.id);
  expect(storedJob.t0WatchResult).toEqual(T0_WATCH.t0WatchResult);
  expect(storedJob.t0WatchHolders).toEqual(T0_WATCH.t0WatchHolders);

  const created = await api("/api/automations", "POST", {
    templateId: "t0-rights-watch",
    name: "T0 Rights Watch imported",
    status: "disabled",
    schedule: { frequency: "manual" },
    parameters: T0_WATCH.parameters,
    ...forged,
  });
  expect(created.status).toBe(201);
  const { id } = await created.json();
  const storedNew = JSON.parse(readFileSync(automationsFile, "utf8")).automations.find((a: { id: string }) => a.id === id);
  expect(storedNew).not.toHaveProperty("t0WatchResult");
  expect(storedNew).not.toHaveProperty("t0WatchHolders");
});

it("lets only a template that allows it run every 15 minutes, on POST and PUT", async () => {
  const quarter = { frequency: "quarterHourly", timeUtc: 0 };
  const job = { name: "Q", status: "enabled", schedule: quarter, parameters: {} };
  const before = readFileSync(automationsFile, "utf8");
  const refused = await api("/api/automations", "POST", { ...job, templateId: "app-credential-expiry" });
  expect(refused.status).toBe(400);
  expect((await refused.json()).error).toMatch(/cannot run every 15 minutes/);
  const refusedPut = await api(`/api/automations/${WATCH.id}`, "PUT", { templateId: "tenant-documentation", schedule: quarter });
  expect(refusedPut.status).toBe(400);
  expect(readFileSync(automationsFile, "utf8")).toBe(before);

  const created = await api("/api/automations", "POST", { ...job, templateId: "baseline-drift-report" });
  expect(created.status).toBe(201);
  const { nextRunAt } = await created.json();
  expect(new Date(nextRunAt).getUTCMinutes() % 15).toBe(0);
  expect(new Date(nextRunAt).getTime() - Date.now()).toBeLessThanOrEqual(15 * 60_000);
  expect((await api(`/api/automations/${WATCH.id}`, "PUT", { schedule: quarter })).status).toBe(200);
});

it("keeps at most 200 runs per job, dropping the oldest when a run is stored", async () => {
  const file = JSON.parse(readFileSync(automationsFile, "utf8"));
  const run = (runNumber: number) => ({ runNumber, startedAt: "", completedAt: "", trigger: "manual", status: "success", processedCount: 0, actions: [] });
  file.runs[DRIFT_REPORT.id] = Array.from({ length: 200 }, (_, i) => run(200 - i));
  writeFileSync(automationsFile, JSON.stringify(file));

  // The backend has no auth mode here, so the run fails at once and is stored.
  expect((await api(`/api/automations/${DRIFT_REPORT.id}/run`, "POST")).status).toBe(200);
  await vi.waitFor(() => {
    const runs = JSON.parse(readFileSync(automationsFile, "utf8")).runs[DRIFT_REPORT.id];
    expect(runs[0].runNumber).toBe(201);
  });
  const runs = JSON.parse(readFileSync(automationsFile, "utf8")).runs[DRIFT_REPORT.id];
  expect(runs).toHaveLength(200);
  expect(runs.at(-1).runNumber).toBe(2);
  // A failed run leaves the last result in place.
  const storedReport = JSON.parse(readFileSync(automationsFile, "utf8")).automations.find((a: { id: string }) => a.id === DRIFT_REPORT.id);
  expect(storedReport.driftResult).toEqual(DRIFT_REPORT.driftResult);
});

it("builds the drift mail's button from the IDemFlow URL in the preview, and leaves it out while that is empty", async () => {
  const preview = async () => (await (await api("/api/notification-templates/baseline-drift-changed/render", "POST", { documentUrl: "https://docs.contoso.test/guide" })).json()).body;
  expect((await putConfig({ idemflowUrl: "https://idemflow.contoso.test" })).status).toBe(200);
  const body = await preview();
  expect(body).toContain('href="https://idemflow.contoso.test/configuration"');
  expect(body).not.toContain("docs.contoso.test");
  expect((await putConfig({ idemflowUrl: "" })).status).toBe(200);
  expect(await preview()).not.toContain("Open Drift Overview");
});

it("ignores driftState in a PUT and answers with the projection", async () => {
  const response = await api(`/api/automations/${WATCH.id}`, "PUT", {
    name: "Graph T0 renamed",
    driftState: { live: { rights: [], takenAt: "2020-01-01T00:00:00.000Z", failingSince: null } },
  });
  expect(response.status).toBe(200);
  const answered = await response.json();
  expect(answered.name).toBe("Graph T0 renamed");
  expect(answered.driftState.live).toEqual({ rights: WATCH_STATE.rights, takenAt: WATCH_STATE.takenAt, failingSince: null });
  const storedWatch = JSON.parse(readFileSync(automationsFile, "utf8")).automations.find((a: { id: string }) => a.id === WATCH.id);
  expect(storedWatch.name).toBe("Graph T0 renamed");
  expect(storedWatch.driftState).toEqual(WATCH.driftState);
});

it("ignores driftState in a POST", async () => {
  const response = await api("/api/automations", "POST", {
    templateId: "permission-watch",
    name: "Graph T0 imported",
    status: "disabled",
    executionMode: "live",
    schedule: { frequency: "manual" },
    parameters: WATCH.parameters,
    driftState: WATCH.driftState,
  });
  expect(response.status).toBe(201);
  const answered = await response.json();
  expect(answered.name).toBe("Graph T0 imported");
  expect(answered).not.toHaveProperty("driftState");
  const storedNew = JSON.parse(readFileSync(automationsFile, "utf8")).automations.find((a: { id: string }) => a.id === answered.id);
  expect(storedNew.name).toBe("Graph T0 imported");
  expect(storedNew).not.toHaveProperty("driftState");
});

it("refuses an unknown or missing templateId on POST and an unknown one on PUT, writing nothing", async () => {
  const before = readFileSync(automationsFile, "utf8");
  const job = { name: "Some job", status: "disabled", executionMode: "live", schedule: { frequency: "manual" } };

  const unknown = await api("/api/automations", "POST", { ...job, templateId: "no-such-template" });
  expect(unknown.status).toBe(400);
  expect((await unknown.json()).error).toBe("The template 'no-such-template' does not exist in this version of IDemFlow.");

  const missing = await api("/api/automations", "POST", job);
  expect(missing.status).toBe(400);
  expect((await missing.json()).error).toBe("The automation names no template.");

  // An array would pass the key lookup and then skip the Tenant Documentation checks.
  const array = await api("/api/automations", "POST", { ...job, templateId: ["tenant-documentation"] });
  expect(array.status).toBe(400);
  expect((await array.json()).error).toBe("The automation's templateId must be a template name.");

  const put = await api(`/api/automations/${WATCH.id}`, "PUT", { templateId: "constructor" });
  expect(put.status).toBe(400);
  expect((await put.json()).error).toMatch(/does not exist/);

  expect(readFileSync(automationsFile, "utf8")).toBe(before);
});

it("refuses a Tenant Documentation job with a disallowed repository on POST and an unsafe folder on PUT", async () => {
  const parameters = {
    repositoryUrl: "https://dev.azure.com/contoso/docs/_git/docs.wiki",
    branch: "wikiMain",
    folder: "Tenant-Documentation",
    recipients: "iam-team@contoso.test",
  };
  const job = { templateId: "tenant-documentation", name: "Docs", status: "disabled", executionMode: "live", schedule: { frequency: "manual" } };
  const storedJobs = () => JSON.parse(readFileSync(automationsFile, "utf8")).automations.filter((a: { templateId: string }) => a.templateId === "tenant-documentation");

  const refused = await api("/api/automations", "POST", { ...job, parameters: { ...parameters, repositoryUrl: "https://github.com/contoso/docs.wiki.git" } });
  expect(refused.status).toBe(400);
  expect((await refused.json()).error).toMatch(/GitHub wiki is not supported/);
  expect(storedJobs()).toEqual([]);

  const created = await api("/api/automations", "POST", { ...job, parameters });
  expect(created.status).toBe(201);
  const { id } = await created.json();
  const put = await api(`/api/automations/${id}`, "PUT", { parameters: { folder: ".." } });
  expect(put.status).toBe(400);
  expect(storedJobs().map((a: { parameters: { folder: string } }) => a.parameters.folder)).toEqual(["Tenant-Documentation"]);

  // Turning another job into a Tenant Documentation job checks the parameters against the new template.
  expect((await api(`/api/automations/${DRIFT_REPORT.id}`, "PUT", { templateId: "tenant-documentation" })).status).toBe(400);

  // A status toggle passes although the stored values stopped passing.
  const file = JSON.parse(readFileSync(automationsFile, "utf8"));
  file.automations.find((a: { id: string }) => a.id === id).parameters.folder = "..";
  writeFileSync(automationsFile, JSON.stringify(file));
  expect((await api(`/api/automations/${id}`, "PUT", { status: "enabled" })).status).toBe(200);
});

it("refuses to delete a running automation, leaving the job and its cleanup records alone", async () => {
  const job = { id: "auto-1700000000003", templateId: "orphaned-app-cleanup", name: "Orphans", status: "running", executionMode: "live", schedule: { frequency: "manual" }, parameters: {} };
  const file = JSON.parse(readFileSync(automationsFile, "utf8"));
  file.automations.push(job);
  writeFileSync(automationsFile, JSON.stringify(file));
  const recordsFile = path.join(dataDir, "cleanup-records.json");
  const record = { kind: "app", objectId: "a1", displayName: "Old app", disabledAt: "2026-11-01T00:00:00.000Z", deleteOn: "2027-01-30" };
  writeFileSync(recordsFile, JSON.stringify({ version: 1, automations: { [job.id]: { a1: record } } }));
  const before = readFileSync(automationsFile, "utf8");

  const refused = await api(`/api/automations/${job.id}`, "DELETE");
  expect(refused.status).toBe(409);
  expect((await refused.json()).error).toBe('"Orphans" is running. Delete it once the current run has finished.');
  expect(readFileSync(automationsFile, "utf8")).toBe(before);
  expect(JSON.parse(readFileSync(recordsFile, "utf8")).automations[job.id]).toEqual({ a1: record });

  // Once the run is over, the delete goes through and takes the records with it.
  writeFileSync(automationsFile, before.replace('"status":"running"', '"status":"disabled"'));
  expect((await api(`/api/automations/${job.id}`, "DELETE")).status).toBe(200);
  expect(JSON.parse(readFileSync(recordsFile, "utf8")).automations).toEqual({});
});

it("serves a running job's progress and keeps it out of a write (run progress spec 6)", async () => {
  const currentRun = { startedAt: "2026-11-29T13:42:10.000Z", step: "Writing pages", stepSince: "2026-11-29T13:50:00.000Z", trigger: "scheduled" };
  const job = { id: "auto-1700000000004", templateId: "tenant-documentation", name: "Docs running", status: "running", executionMode: "live", schedule: { frequency: "manual" }, parameters: {}, currentRun };
  const file = JSON.parse(readFileSync(automationsFile, "utf8"));
  file.automations.push(job);
  writeFileSync(automationsFile, JSON.stringify(file));

  const listed = (await (await api("/api/automations")).json()).automations.find((a: { id: string }) => a.id === job.id);
  expect(listed.currentRun).toEqual(currentRun);
  // The jobs pages' polling reads the jobs without their run history (run progress spec 14).
  const light = await (await api("/api/automations?runs=none")).json();
  expect(light.runs).toBeUndefined();
  expect(light.automations.find((a: { id: string }) => a.id === job.id).currentRun).toEqual(currentRun);
  expect((await (await api("/api/automations")).json()).runs).toBeDefined();
  // A body rebuilt from the GET cannot overwrite what the run reports.
  const put = await api(`/api/automations/${job.id}`, "PUT", { name: "Docs renamed", currentRun: { startedAt: "x", stepSince: "x", step: "forged" } });
  expect(put.status).toBe(200);
  const stored = JSON.parse(readFileSync(automationsFile, "utf8")).automations.find((a: { id: string }) => a.id === job.id);
  expect(stored).toMatchObject({ name: "Docs renamed", currentRun });

  const rest = JSON.parse(readFileSync(automationsFile, "utf8"));
  rest.automations = rest.automations.filter((a: { id: string }) => a.id !== job.id);
  writeFileSync(automationsFile, JSON.stringify(rest));
});

/** A 1×1 PNG: the smallest real logo. */
const PNG_1X1 = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", "base64");
const logoUrl = (query = "") => `http://127.0.0.1:${port}/api/branding/logo${query}`;
/** Upload as the browser does: the raw file, a Content-Type the server does not trust. */
const putLogo = (body: Buffer | string) =>
  fetch(logoUrl(), { method: "PUT", headers: { "Content-Type": "application/octet-stream" }, body });
const brandingHash = async () => (await (await api("/api/branding")).json()).customerLogoHash;

describe("the customer logo (ADR 0030)", () => {
  it("stores an uploaded PNG, serves it as image/png, and caches it for good only under its own hash", async () => {
    expect(await brandingHash()).toBe("");
    const upload = await putLogo(PNG_1X1);
    expect(upload.status).toBe(200);
    const { customerLogoHash } = await upload.json();
    expect(customerLogoHash).toMatch(/^[0-9a-f]{12}$/);
    expect(await brandingHash()).toBe(customerLogoHash);

    const logo = await fetch(logoUrl(`?v=${customerLogoHash}`));
    expect(logo.status).toBe(200);
    expect(logo.headers.get("content-type")).toBe("image/png");
    expect(logo.headers.get("x-content-type-options")).toBe("nosniff");
    expect(logo.headers.get("cache-control")).toBe("public, max-age=31536000, immutable");
    expect(Buffer.from(await logo.arrayBuffer()).equals(PNG_1X1)).toBe(true);
    // No v, or a stale one, must never pin a logo in the browser cache.
    for (const query of ["", "?v=000000000000"]) {
      expect((await fetch(logoUrl(query))).headers.get("cache-control"), query).toBe("no-cache");
    }
  });

  it("renders the mail preview with the cid reference, fitted into 180 × 40", async () => {
    const { body } = await (await api("/api/notification-templates/app-attestation-start/render", "POST", {})).json();
    expect(body).toMatch(/<img src="cid:customer-logo" alt="Customer logo" class="idf-logo" width="40" height="40" /);
  });

  it("refuses a text file, an SVG, a file over 256 KB, an empty one and one over the parser limit, keeping the previous logo", async () => {
    const before = await brandingHash();
    const cases: [Buffer | string, string][] = [
      ["just text", "Only PNG or JPEG files can be used as the logo. Save an SVG logo as PNG first."],
      [`<svg xmlns="http://www.w3.org/2000/svg" width="20" height="10"/>`, "Only PNG or JPEG files can be used as the logo. Save an SVG logo as PNG first."],
      [Buffer.concat([PNG_1X1, Buffer.alloc(262_145 - PNG_1X1.length)]), "The file is larger than 256 KB."],
      ["", "The file is empty."],
      [Buffer.alloc(2 * 1024 * 1024), "The file is larger than 256 KB."],
    ];
    for (const [body, error] of cases) {
      const response = await putLogo(body);
      expect(response.status, error).toBe(400);
      expect(await response.json()).toEqual({ error });
      expect(await brandingHash()).toBe(before);
    }
  });

  it("answers 500, not 404, for a stored file that is no PNG or JPEG, so an export never reads it as no logo", async () => {
    writeFileSync(path.join(dataDir, "customer-logo"), "not an image");
    const logo = await fetch(logoUrl());
    expect(logo.status).toBe(500);
    expect(await logo.json()).toEqual({ error: "The stored customer logo cannot be used: the file is not a readable PNG or JPEG image." });
    expect(await brandingHash()).toBe("");
  });

  it("refuses a test mail whose body is no text before it looks for the logo reference", async () => {
    const send = await api("/api/send-notification", "POST", { to: "a@example.org", subject: "s", body: { html: "x" } });
    expect(send.status).toBe(400);
    expect(await send.json()).toEqual({ error: "The body must be HTML text." });
  });

  it("removes the logo, and a second removal succeeds too", async () => {
    for (let i = 0; i < 2; i++) {
      const removal = await api("/api/branding/logo", "DELETE");
      expect(removal.status).toBe(200);
      expect(await removal.json()).toEqual({ customerLogoHash: "" });
    }
    const logo = await fetch(logoUrl());
    expect(logo.status).toBe(404);
    expect(await logo.json()).toEqual({ error: expect.any(String) });
    expect(await brandingHash()).toBe("");
  });
});

describe("with ENTRA_TENANT_ID / ENTRA_CLIENT_ID set", () => {
  const gatedDir = mkdtempSync(path.join(tmpdir(), "idemflow-backend-boot-gated-"));
  let gatedPort: string;
  let gated: ChildProcessByStdio<null, Readable, null>;
  let gatedOut = "";

  beforeAll(async () => {
    ({ child: gated, port: gatedPort } = await boot({
      DATA_DIR: gatedDir,
      // Padded and upper case on purpose: the backend trims and lower-cases
      // both ids once, so a copy-paste slip does not refuse every sign-in.
      ENTRA_TENANT_ID: "  ABCDEF12-2222-3333-4444-555555555555 ",
      ENTRA_CLIENT_ID: "AAAAAAAA-BBBB-CCCC-DDDD-EEEEEEEEEEEE",
      ENTRA_SELF_SERVICE_CLIENT_ID: " 12345678-BBBB-CCCC-DDDD-EEEEEEEEEEEE",
      // Set on purpose: with the pair set it must be ignored — and a switch
      // exported in the developer's shell cannot leak in through process.env.
      IDEMFLOW_INSECURE_NO_AUTH: "1",
      NODE_ENV: "development",
    }));
    gated.stdout.on("data", (chunk) => (gatedOut += chunk));
  }, 20_000);

  afterAll(async () => {
    await stop(gated);
    rmSync(gatedDir, { recursive: true, force: true });
  });

  const call = (route: string, method = "GET") =>
    fetch(`http://127.0.0.1:${gatedPort}${route}`, {
      method,
      headers: { "Content-Type": "application/json" },
      body: method === "GET" ? undefined : "{}",
    });

  it("seeds the home tenant with the trimmed, lower-cased ids the gates compare against", () => {
    const seeded = readFileSync(path.join(gatedDir, "tenants.json"), "utf-8");
    expect(seeded).toContain('"abcdef12-2222-3333-4444-555555555555"');
    expect(seeded).toContain('"aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee"');
    expect(seeded).not.toMatch(/ABCDEF12|AAAAAAAA/);
  });

  it("keeps the four pre-sign-in routes open, the branding to its allowlist", async () => {
    const health = await call("/api/health");
    expect(health.status).toBe(200);
    // Exactly these keys: the deploy script waits for `version` and `startedAt` to name a new process.
    const healthBody = await health.json();
    expect(Object.keys(healthBody).sort()).toEqual(["paused", "startedAt", "status", "timestamp", "version"]);
    // A single backend on its data directory is not paused (spec multi-instance-scheduler 33).
    expect(healthBody.paused).toBeNull();
    expect(healthBody.version).toBe(JSON.parse(readFileSync(fileURLToPath(new URL("../package.json", import.meta.url)), "utf-8")).version);
    expect(Number.isNaN(Date.parse(healthBody.startedAt))).toBe(false);
    const authConfig = await call("/api/auth-config");
    expect(authConfig.status).toBe(200);
    // Exactly the three ids, normalised like the gates compare them.
    expect(await authConfig.json()).toEqual({
      clientId: "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
      tenantId: "abcdef12-2222-3333-4444-555555555555",
      selfServiceClientId: "12345678-bbbb-cccc-dddd-eeeeeeeeeeee",
    });
    const branding = await call("/api/branding");
    expect(branding.status).toBe(200);
    expect(Object.keys(await branding.json()).sort()).toEqual(
      [
        "customerLogoAltText",
        "customerLogoHash",
        "teamName",
        "brandPrimary",
        "brandPrimarySoftBg",
        "brandPageBg",
        "brandCardBg",
        "brandCardRadius",
        "brandHeadingFont",
        "brandBodyFont",
        "brandTableBg",
        "brandBorderColor",
      ].sort(),
    );
    // No logo stored: an empty hash, and the logo route answers 404 itself, never the gate's 401.
    expect((await (await call("/api/branding")).json()).customerLogoHash).toBe("");
    const logo = await call("/api/branding/logo");
    expect(logo.status).toBe(404);
    expect(await logo.json()).not.toHaveProperty("gate");
  });

  it("refuses /api/me before any body is parsed", async () => {
    // Malformed JSON: a parser in front of the gate would answer 400.
    const response = await fetch(`http://127.0.0.1:${gatedPort}/api/me/app-attestation/answer`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{not json",
    });
    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({
      error: "No sign-in token was sent — reload the page and sign in again.",
      gate: true,
    });
  });

  it("refuses the Exchange relay before its tenant check, as the gate", async () => {
    // The seeded home tenant and an unknown one answer alike: no connected-tenant oracle.
    for (const tenantId of ["abcdef12-2222-3333-4444-555555555555", "99999999-2222-3333-4444-555555555555"]) {
      const response = await fetch(`http://127.0.0.1:${gatedPort}/api/exo/invoke`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: "Bearer x" },
        body: JSON.stringify({ tenantId, cmdlet: "Get-RoleGroup" }),
      });
      expect(response.status).toBe(401);
      expect(await response.json()).toEqual({
        error: "No sign-in token was sent — reload the page and sign in again.",
        gate: true,
      });
    }
  });

  it.each([
    // Operator routes
    ["GET", "/api/config"],
    ["POST", "/api/exo/invoke"],
    ["GET", "/api/automations"],
    ["GET", "/api/automation-templates"],
    ["GET", "/api/posture-overrides"],
    ["GET", "/api/ca-governance"],
    ["GET", "/api/pim-activation-history/11111111-2222-3333-4444-555555555555"],
    ["GET", "/api/tenants"],
    ["POST", "/api/tenants/ensure-home"],
    // gateConfigWrite, then admin routes
    ["PUT", "/api/config"],
    ["POST", "/api/pim-activation-history/11111111-2222-3333-4444-555555555555/sync"],
    ["GET", "/api/notification-templates"],
    ["PUT", "/api/posture-overrides"],
    ["POST", "/api/automations/auto-1/run"],
    ["PUT", "/api/branding/logo"],
    ["DELETE", "/api/branding/logo"],
    // Self-service routes
    ["GET", "/api/me/app-attestation"],
    ["POST", "/api/me/app-attestation/answer"],
  ])("answers %s %s with 401 without a sign-in token", async (method, route) => {
    expect((await call(route, method)).status).toBe(401);
  });

  it("writes one audit line for a gated request, with the full path and no query, and none for a public route", async () => {
    const from = gatedOut.length;
    expect((await call("/api/health")).status).toBe(200);
    expect((await call("/api/tenants?tenant=secret-query")).status).toBe(401);
    // Only this test's routes: an earlier test's audit line may still arrive after `from`.
    const lines = () => gatedOut.slice(from).split("\n")
      .filter((line) => line.startsWith('{"audit"') && /"route":"[A-Z]+ \/api\/(tenants|health)"/.test(line));
    await vi.waitFor(() => expect(lines()).toHaveLength(1));
    expect(JSON.parse(lines()[0])).toEqual({
      audit: "api",
      at: expect.any(String),
      oid: null,
      route: "GET /api/tenants",
      decision: "deny",
      status: 401,
    });
  });
});

describe("without ENTRA_TENANT_ID / ENTRA_CLIENT_ID, switch set, under NODE_ENV=production", () => {
  const closedDir = mkdtempSync(path.join(tmpdir(), "idemflow-backend-boot-closed-"));
  let closedPort: string;
  let closed: ChildProcessByStdio<null, Readable, null>;

  beforeAll(async () => {
    // The image's NODE_ENV: the switch must be ignored, so nothing passes through.
    ({ child: closed, port: closedPort } = await boot({
      DATA_DIR: closedDir,
      ENTRA_TENANT_ID: "",
      ENTRA_CLIENT_ID: "",
      // Malformed on purpose: /api/auth-config must not hand it to the browser.
      ENTRA_SELF_SERVICE_CLIENT_ID: "not-a-guid",
      IDEMFLOW_INSECURE_NO_AUTH: "1",
      NODE_ENV: "production",
    }));
  }, 20_000);

  afterAll(async () => {
    await stop(closed);
    rmSync(closedDir, { recursive: true, force: true });
  });

  const call = (route: string, method = "GET", body?: object) =>
    fetch(`http://127.0.0.1:${closedPort}${route}`, {
      method,
      headers: { "Content-Type": "application/json" },
      body: body && JSON.stringify(body),
    });

  it("keeps the four pre-sign-in routes open, the sign-in ids empty — a malformed one too", async () => {
    expect((await call("/api/health")).status).toBe(200);
    expect((await call("/api/branding")).status).toBe(200);
    // No logo stored: the route's own 404, not the fail-closed 503.
    expect((await call("/api/branding/logo")).status).toBe(404);
    const authConfig = await call("/api/auth-config");
    expect(authConfig.status).toBe(200);
    expect(await authConfig.json()).toEqual({ clientId: "", tenantId: "", selfServiceClientId: "" });
  });

  /**
   * Every /api route server.cjs registers but the four public ones, read from
   * its source with the path parameters filled in, so a route added later is
   * probed without being listed here (api-route-gate.test.ts classifies it).
   */
  const gatedRoutes = [...readFileSync(SERVER, "utf8").matchAll(/app\.(get|post|put|delete)\(\s*"(\/api[^"]*)"/g)]
    .map((m): [string, string] => [m[1].toUpperCase(), m[2].replace(/:\w+/g, "x")])
    .filter(([method, route]) => !["GET /api/health", "GET /api/branding", "GET /api/branding/logo", "GET /api/auth-config"].includes(`${method} ${route}`));

  it("finds the gated routes in server.cjs", () => {
    // An empty scan would let the it.each below pass on nothing.
    expect(gatedRoutes.length).toBeGreaterThan(30);
  });

  it.each(gatedRoutes)("answers %s %s with the fail-closed 503", async (method, route) => {
    // The gates answer before the body parsers, so an empty body serves every route.
    const response = await call(route, method, method === "GET" ? undefined : {});
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({
      error: route.startsWith("/api/me/")
        ? "Self-service sign-in is not configured on this instance: ENTRA_TENANT_ID / ENTRA_SELF_SERVICE_CLIENT_ID " +
          "are not set or not GUIDs, or ENTRA_SELF_SERVICE_CLIENT_ID equals ENTRA_CLIENT_ID."
        : "Sign-in is not configured on this instance: ENTRA_TENANT_ID / ENTRA_CLIENT_ID are not set, or not GUIDs.",
      gate: true,
    });
  });
});

describe("a run a restart cut off (run progress spec 7)", () => {
  const cutDir = mkdtempSync(path.join(tmpdir(), "idemflow-backend-boot-cut-"));
  let cut: ChildProcessByStdio<null, Readable, null>;
  const JOB = {
    id: "auto-1700000000009",
    templateId: "tenant-documentation",
    name: "Docs",
    status: "running",
    statusBeforeRun: "disabled",
    executionMode: "live",
    schedule: { frequency: "manual" },
    parameters: {},
    lastRunAt: "2026-11-29T03:00:00.000Z",
    lastRunStatus: "success",
    currentRun: {
      startedAt: "2026-11-29T13:42:10.000Z",
      step: "Drawing illustration 2 of 7: Conditional Access",
      stepSince: "2026-11-29T13:47:00.000Z",
      trigger: "manual",
    },
  };

  beforeAll(async () => {
    // A second job whose status an admin changed during its run: still recorded, its status kept.
    const toggled = { ...JOB, id: "auto-1700000000010", name: "Docs toggled", status: "enabled", statusBeforeRun: "disabled" };
    writeFileSync(path.join(cutDir, "automations.json"), JSON.stringify({ automations: [JOB, toggled], runs: { [JOB.id]: [{ runNumber: 4, status: "success" }] } }));
    cut = (await boot({ DATA_DIR: cutDir, ENTRA_TENANT_ID: "", ENTRA_CLIENT_ID: "", IDEMFLOW_INSECURE_NO_AUTH: "1", NODE_ENV: "development" })).child;
  }, 20_000);

  afterAll(async () => {
    await stop(cut);
    rmSync(cutDir, { recursive: true, force: true });
  });

  it("records it as failed, naming its step, and restores the job", async () => {
    // The recovery runs before the "ready" line boot() waits for (decision 11).
    const { automations, runs } = JSON.parse(readFileSync(path.join(cutDir, "automations.json"), "utf8"));
    expect(automations[0]).toMatchObject({ status: "disabled", lastRunStatus: "failed" });
    expect(automations[0].currentRun).toBeUndefined();
    expect(automations[0].lastRunAt > "2026-11-29T13:42:10.000Z").toBe(true);
    expect(runs[JOB.id][0]).toMatchObject({
      runNumber: 5,
      startedAt: "2026-11-29T13:42:10.000Z",
      trigger: "manual",
      status: "failed",
      processedCount: 0,
      actions: [{
        resourceName: "System",
        action: "Run interrupted",
        result: "failed",
        error: "Interrupted by an IDemFlow restart during Drawing illustration 2 of 7: Conditional Access, started 2026-11-29 13:42 UTC.",
      }],
    });
    expect(runs[JOB.id]).toHaveLength(2);
    expect(automations[1]).toMatchObject({ status: "enabled", lastRunStatus: "failed" });
    expect(automations[1].currentRun).toBeUndefined();
    expect(runs["auto-1700000000010"][0]).toMatchObject({ runNumber: 1, status: "failed", actions: [{ action: "Run interrupted" }] });
  });
});

describe("a store file that exists but cannot be parsed", () => {
  const dataDir = mkdtempSync(path.join(tmpdir(), "idemflow-backend-boot-broken-"));
  const env = { DATA_DIR: dataDir, ENTRA_TENANT_ID: "", ENTRA_CLIENT_ID: "", IDEMFLOW_INSECURE_NO_AUTH: "1", NODE_ENV: "development" };
  let backend: Awaited<ReturnType<typeof boot>> | undefined;

  afterAll(async () => {
    if (backend) await stop(backend.child);
    rmSync(dataDir, { recursive: true, force: true });
  });

  it("boots, answers 500 naming the file, and never writes defaults over it", async () => {
    const broken = { "automations.json": '{"automations": [', "notification-config.json": '{"schedulerEnabled": tru', "notification-templates.json": '{"permission-watch": {' };
    for (const [name, content] of Object.entries(broken)) writeFileSync(path.join(dataDir, name), content);
    backend = await boot(env);
    const call = (route: string, method = "GET", body?: object) =>
      fetch(`http://127.0.0.1:${backend!.port}${route}`, { method, headers: { "Content-Type": "application/json" }, body: body && JSON.stringify(body) });

    const list = await call("/api/automations");
    expect(list.status).toBe(500);
    expect((await list.json()).error).toMatch(/^IDemFlow cannot read automations\.json \(it is not valid JSON\)/);
    const create = await call("/api/automations", "POST", { templateId: "app-credential-expiry", name: "New", executionMode: "dry-run", schedule: { frequency: "manual" }, parameters: {} });
    expect(create.status).toBe(500);
    const save = await call("/api/config", "PUT", { includeM365Groups: true });
    expect(save.status).toBe(500);
    expect((await save.json()).error).toMatch(/^IDemFlow cannot read notification-config\.json/);
    // A broken template store is a store problem (500), never "unknown template" (404).
    const reset = await call("/api/notification-templates/permission-watch/reset", "POST");
    expect(reset.status).toBe(500);
    expect((await reset.json()).error).toMatch(/^IDemFlow cannot read notification-templates\.json/);
    // The public branding route names no file before sign-in.
    const branding = await call("/api/branding");
    expect(branding.status).toBe(500);
    expect(await branding.json()).toEqual({ error: "The branding cannot be read right now." });

    for (const [name, content] of Object.entries(broken)) expect(readFileSync(path.join(dataDir, name), "utf8"), name).toBe(content);
  });
});

describe("two backends on one data directory (ADR 0029)", () => {
  const sharedDir = mkdtempSync(path.join(tmpdir(), "idemflow-backend-boot-shared-"));
  const shared = (name: string) => path.join(sharedDir, name);
  const env = { DATA_DIR: sharedDir, ENTRA_TENANT_ID: "", ENTRA_CLIENT_ID: "", IDEMFLOW_INSECURE_NO_AUTH: "1", NODE_ENV: "development" };
  const JOB = { id: "auto-1700000000030", templateId: "app-credential-expiry", name: "Expiry", status: "disabled", executionMode: "live", schedule: { frequency: "manual" }, parameters: {} };
  const backends: ChildProcessByStdio<null, Readable, null>[] = [];

  afterAll(async () => {
    // Every spawned backend, also after a failed assertion: a live one would keep its heartbeat.
    for (const child of backends) await stop(child);
    rmSync(sharedDir, { recursive: true, force: true });
  });

  /** One backend's call on the shared data directory. */
  const on = (port: string) => (route: string, method = "GET", body?: object) =>
    fetch(`http://127.0.0.1:${port}${route}`, {
      method,
      headers: { "Content-Type": "application/json" },
      body: body && JSON.stringify(body),
    });
  const pausedOf = async (call: ReturnType<typeof on>) => (await (await call("/api/health")).json()).paused;

  // Only what needs no heartbeat wait: waiting 15–30 s for real heartbeats would slow every test run;
  // pausing at the next heartbeat and leaving after two empty listings are pinned in instance-guard.test.ts.
  it("pauses the second at once, refuses its saves and Run Now, serves its reads without writing, and removes its file on SIGTERM", async () => {
    writeFileSync(shared("automations.json"), JSON.stringify({ automations: [JOB], runs: {} }));
    const first = await boot(env);
    backends.push(first.child);
    const second = await boot(env);
    backends.push(second.child);
    const b = on(second.port);

    // The second sees the first's heartbeat file at boot and reports the pause at once.
    expect(Date.parse(await pausedOf(b))).not.toBeNaN();

    const files = () => Object.fromEntries(["notification-config.json", "automations.json", "tenants.json"].map((f) => [f, existsSync(shared(f)) ? readFileSync(shared(f), "utf8") : null]));
    const before = files();
    const refusal = { error: expect.stringMatching(/^IDemFlow cannot save right now/), paused: true };
    const save = await b("/api/config", "PUT", { includeM365Groups: true });
    expect(save.status).toBe(503);
    expect(await save.json()).toEqual(refusal);
    const run = await b(`/api/automations/${JOB.id}/run`, "POST");
    expect(run.status).toBe(503);
    expect(await run.json()).toEqual(refusal);
    // ensure-home answers the home tenant from memory, with tenants.json missing, and writes nothing (decisions 14, 40).
    const home = await b("/api/tenants/ensure-home", "POST", { id: "11111111-2222-3333-4444-555555555555" });
    expect(home.status).toBe(200);
    expect((await home.json()).tenants.map((t: { id: string }) => t.id)).toEqual(["11111111-2222-3333-4444-555555555555"]);
    expect(files()).toEqual(before);
    expect(before["tenants.json"]).toBeNull();

    // A store read as missing while paused answers 503, never an empty seed it would write (decision 28).
    rmSync(shared("automations.json"));
    const list = await b("/api/automations");
    expect(list.status).toBe(503);
    expect(await list.json()).toEqual(refusal);
    expect(existsSync(shared("automations.json"))).toBe(false);

    // The customer logo follows the same rules (logo spec 35): no upload or removal, and a logo
    // file read as missing answers 503, so a settings export never records "no logo".
    for (const [method, body] of [["PUT", "x"], ["DELETE", undefined]] as const) {
      const logo = await fetch(`http://127.0.0.1:${second.port}/api/branding/logo`, { method, body, headers: { "Content-Type": "application/octet-stream" } });
      expect(logo.status, method).toBe(503);
      expect(await logo.json()).toEqual(refusal);
    }
    expect((await b("/api/branding/logo")).status).toBe(503);

    // SIGTERM deletes the second's heartbeat file, so the first can resume; the first's file stays.
    const heartbeats = () => readdirSync(shared("instances"));
    expect(heartbeats()).toHaveLength(2);
    await stop(second.child);
    expect(heartbeats()).toHaveLength(1);
  }, 30_000);
});

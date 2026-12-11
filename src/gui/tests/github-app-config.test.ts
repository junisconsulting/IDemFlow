/**
 * The GitHub App of the Tenant Documentation job in GET/PUT /api/config
 * (GitHub spec 12–16a): the key is validated on PUT, never returned on GET,
 * kept on an empty field, removed with an empty App ID, and the env vars win
 * and lock. The job's Anthropic API key follows the same rules, is removed
 * with null, and saving a job set to Claude by Anthropic needs it (Anthropic
 * key spec 7, 8), and so does the Foundry API key for a Foundry job set to
 * sign in with it (Foundry key spec 2, 3, 8). Boots the real backend under
 * IDEMFLOW_INSECURE_NO_AUTH=1 once per combination of the env vars, like
 * backend-boot.test.ts.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { spawn, type ChildProcessByStdio } from "node:child_process";
import { generateKeyPairSync } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { Readable } from "node:stream";
import { fileURLToPath } from "node:url";

const SERVER = fileURLToPath(new URL("../server.cjs", import.meta.url));

/** A PEM private key of this type, in the PKCS#1 form GitHub hands out for RSA. */
function pem(type: "rsa" | "ec"): string {
  const { privateKey } =
    type === "rsa"
      ? generateKeyPairSync("rsa", {
          modulusLength: 2048,
          privateKeyEncoding: { type: "pkcs1", format: "pem" },
          publicKeyEncoding: { type: "spki", format: "pem" },
        })
      : generateKeyPairSync("ec", {
          namedCurve: "P-256",
          privateKeyEncoding: { type: "pkcs8", format: "pem" },
          publicKeyEncoding: { type: "spki", format: "pem" },
        });
  return privateKey;
}

/** The key body without its armour, to find it in a response or file in any line form. */
const body = (key: string) => key.split("\n")[1];

/** Start server.cjs on a fresh DATA_DIR with these env overrides; resolve once it is ready. */
async function boot(env: NodeJS.ProcessEnv) {
  const dataDir = mkdtempSync(path.join(tmpdir(), "idemflow-github-app-"));
  const child = spawn(process.execPath, [SERVER], {
    env: {
      ...process.env,
      // PORT=0: a random port of our own could collide with another test's server.
      PORT: "0",
      DATA_DIR: dataDir,
      ENTRA_TENANT_ID: "",
      ENTRA_CLIENT_ID: "",
      ENTRA_SELF_SERVICE_CLIENT_ID: "",
      IDEMFLOW_INSECURE_NO_AUTH: "1",
      NODE_ENV: "development",
      BACKEND_GITHUB_APP_ID: "",
      BACKEND_GITHUB_APP_PRIVATE_KEY: "",
      BACKEND_ANTHROPIC_API_KEY: "",
      BACKEND_FOUNDRY_API_KEY: "",
      ...env,
    },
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
  const api = (method = "GET", payload?: object, route = "/api/config") =>
    fetch(`http://127.0.0.1:${port}${route}`, {
      method,
      headers: { "Content-Type": "application/json" },
      body: payload && JSON.stringify(payload),
    });
  const file = () => readFileSync(path.join(dataDir, "notification-config.json"), "utf8");
  /** Stop the backend and remove its data directory. */
  const stop = async () => {
    child.kill();
    if (child.exitCode === null && child.signalCode === null) await once(child, "exit");
    rmSync(dataDir, { recursive: true, force: true });
  };
  return { api, file, stop };
}

describe("stored in Settings", () => {
  let server: Awaited<ReturnType<typeof boot>>;
  const key = pem("rsa");
  beforeAll(async () => {
    server = await boot({});
  }, 20_000);
  afterAll(() => server.stop());

  it("starts without a GitHub App and nothing locked", async () => {
    expect(await (await server.api()).json()).toMatchObject({
      githubAppId: "",
      hasGithubAppPrivateKey: false,
      githubAppIdFromEnv: false,
      githubAppPrivateKeyFromEnv: false,
    });
  });

  it.each(["Iv1.0123456789abcdef", "12 34", "-1"])("refuses the App ID %j", async (githubAppId) => {
    const res = await server.api("PUT", { githubAppId });
    expect(res.status).toBe(400);
    expect((await res.json()).error).toMatch(/digits only/);
  });

  it.each([
    ["text that is no key", "not a key"],
    ["an EC key", pem("ec")],
  ])("refuses %s", async (_label, githubAppPrivateKey) => {
    const res = await server.api("PUT", { githubAppPrivateKey });
    expect(res.status).toBe(400);
    expect((await res.json()).error).toMatch(/private key/);
  });

  it("stores an RSA key given with \\n escapes, with real line breaks, and GET never returns it", async () => {
    const escaped = key.trim().replace(/\n/g, "\\n");
    expect((await server.api("PUT", { githubAppId: " 123456 ", githubAppPrivateKey: escaped })).status).toBe(200);
    const text = await (await server.api()).text();
    expect(text).not.toContain(body(key));
    expect(JSON.parse(text)).toMatchObject({ githubAppId: "123456", hasGithubAppPrivateKey: true });
    expect(JSON.parse(server.file()).githubAppPrivateKey).toBe(key.trim());
  });

  it("keeps the stored key on an empty field and on a save that does not send it; an empty App ID clears it", async () => {
    expect((await server.api("PUT", { githubAppId: "123456", githubAppPrivateKey: "" })).status).toBe(200);
    expect((await server.api("PUT", { includeM365Groups: true })).status).toBe(200);
    expect(JSON.parse(server.file())).toMatchObject({ githubAppId: "123456", githubAppPrivateKey: key.trim() });
    expect((await server.api("PUT", { githubAppId: "" })).status).toBe(200);
    expect(JSON.parse(server.file())).toMatchObject({ githubAppId: "", githubAppPrivateKey: "" });
    expect(await (await server.api()).json()).toMatchObject({ hasGithubAppPrivateKey: false });
  });
});

describe("App ID set by BACKEND_GITHUB_APP_ID, key stored in Settings", () => {
  let server: Awaited<ReturnType<typeof boot>>;
  const key = pem("rsa");
  beforeAll(async () => {
    server = await boot({ BACKEND_GITHUB_APP_ID: "999" });
  }, 20_000);
  afterAll(() => server.stop());

  it("keeps the stored key when a save sends an empty App ID, because the env locks the App ID", async () => {
    expect((await server.api("PUT", { githubAppPrivateKey: key })).status).toBe(200);
    expect((await server.api("PUT", { githubAppId: "" })).status).toBe(200);
    expect(JSON.parse(server.file()).githubAppPrivateKey).toBe(key.trim());
  });
});

describe("set by BACKEND_GITHUB_APP_ID / BACKEND_GITHUB_APP_PRIVATE_KEY", () => {
  let server: Awaited<ReturnType<typeof boot>>;
  const envKey = pem("rsa");
  beforeAll(async () => {
    server = await boot({
      BACKEND_GITHUB_APP_ID: "999",
      BACKEND_GITHUB_APP_PRIVATE_KEY: envKey.trim().replace(/\n/g, "\\n"),
    });
  }, 20_000);
  afterAll(() => server.stop());

  it("wins and locks: GET flags both and returns no key, and a PUT writes neither field to the file", async () => {
    const text = await (await server.api()).text();
    expect(text).not.toContain(body(envKey));
    expect(JSON.parse(text)).toMatchObject({
      githubAppId: "999",
      hasGithubAppPrivateKey: true,
      githubAppIdFromEnv: true,
      githubAppPrivateKeyFromEnv: true,
    });
    const other = pem("rsa");
    expect((await server.api("PUT", { githubAppId: "123", githubAppPrivateKey: other })).status).toBe(200);
    expect(JSON.parse(server.file())).toMatchObject({ githubAppId: "", githubAppPrivateKey: "" });
    expect(server.file()).not.toContain(body(envKey));
  });
});

describe("Anthropic API key stored in Settings (Anthropic key spec 7, 8)", () => {
  let server: Awaited<ReturnType<typeof boot>>;
  const KEY = "sk-ant-api03-test-key";
  /** A Tenant Documentation job set to Claude by Anthropic */
  const job = {
    name: "Docs",
    templateId: "tenant-documentation",
    status: "disabled",
    schedule: { frequency: "manual" },
    parameters: { repositoryUrl: "https://github.com/contoso/docs", folder: "Tenant-Documentation", illustrations: "anthropic", anthropicModel: "claude-opus-5-5" },
  };
  beforeAll(async () => {
    server = await boot({});
  }, 20_000);
  afterAll(() => server.stop());

  it("refuses a job set to Claude by Anthropic while no key is stored", async () => {
    expect(await (await server.api()).json()).toMatchObject({ hasAnthropicApiKey: false, anthropicApiKeyFromEnv: false });
    const res = await server.api("POST", job, "/api/automations");
    expect(res.status).toBe(400);
    expect((await res.json()).error).toMatch(/^No Anthropic API key is stored; add one under Settings → Connection → Claude for illustrations\./);
  });

  it("stores the key trimmed, GET returns only the flag, an empty or absent field keeps it, and the job then saves", async () => {
    expect((await server.api("PUT", { anthropicApiKey: `  ${KEY}  ` })).status).toBe(200);
    const text = await (await server.api()).text();
    expect(text).not.toContain(KEY);
    expect(JSON.parse(text)).toMatchObject({ hasAnthropicApiKey: true });
    expect((await server.api("PUT", { anthropicApiKey: "" })).status).toBe(200);
    expect((await server.api("PUT", { includeM365Groups: true })).status).toBe(200);
    expect(JSON.parse(server.file()).anthropicApiKey).toBe(KEY);
    expect((await server.api("POST", job, "/api/automations")).status).toBe(201);
  });

  it("removes the key on null and refuses a value that is not text", async () => {
    expect((await server.api("PUT", { anthropicApiKey: 42 })).status).toBe(400);
    expect((await server.api("PUT", { anthropicApiKey: null })).status).toBe(200);
    expect(JSON.parse(server.file()).anthropicApiKey).toBe("");
    expect(await (await server.api()).json()).toMatchObject({ hasAnthropicApiKey: false });
  });

  it("without a key, a job already set to Anthropic still saves other changes, while switching a job to Anthropic is refused", async () => {
    const { automations } = await (await server.api("GET", undefined, "/api/automations")).json();
    const anthropicJob = automations.find((a: { name: string }) => a.name === "Docs");
    const folder = await server.api("PUT", { parameters: { folder: "Docs-New" } }, `/api/automations/${anthropicJob.id}`);
    expect(folder.status).toBe(200);
    const foundry = { illustrations: "foundry", foundryEndpoint: "https://res.services.ai.azure.com", foundryDeployment: "claude" };
    const created = await (await server.api("POST", { ...job, name: "Foundry docs", parameters: { ...job.parameters, ...foundry } }, "/api/automations")).json();
    const switched = await server.api("PUT", { parameters: { illustrations: "anthropic" } }, `/api/automations/${created.id}`);
    expect(switched.status).toBe(400);
    expect((await switched.json()).error).toMatch(/^No Anthropic API key is stored/);
  });
});

describe("Anthropic API key set by BACKEND_ANTHROPIC_API_KEY", () => {
  let server: Awaited<ReturnType<typeof boot>>;
  const ENV_KEY = "sk-ant-api03-from-env";
  beforeAll(async () => {
    server = await boot({ BACKEND_ANTHROPIC_API_KEY: ENV_KEY });
  }, 20_000);
  afterAll(() => server.stop());

  it("wins and locks: GET flags it and returns no key, and neither a new key nor null reaches the file", async () => {
    const text = await (await server.api()).text();
    expect(text).not.toContain(ENV_KEY);
    expect(JSON.parse(text)).toMatchObject({ hasAnthropicApiKey: true, anthropicApiKeyFromEnv: true });
    expect((await server.api("PUT", { anthropicApiKey: "sk-ant-other" })).status).toBe(200);
    expect((await server.api("PUT", { anthropicApiKey: null })).status).toBe(200);
    expect(JSON.parse(server.file()).anthropicApiKey).toBe("");
    expect(server.file()).not.toContain(ENV_KEY);
  });
});

describe("Foundry API key stored in Settings (Foundry key spec 2, 3, 8)", () => {
  let server: Awaited<ReturnType<typeof boot>>;
  const KEY = "foundry-test-key";
  const foundry = { illustrations: "foundry", foundryEndpoint: "https://res.services.ai.azure.com", foundryDeployment: "claude" };
  /** A Tenant Documentation job on Foundry with the given authentication */
  const job = (name: string, foundryAuth?: string) => ({
    name,
    templateId: "tenant-documentation",
    status: "disabled",
    schedule: { frequency: "manual" },
    parameters: { repositoryUrl: "https://github.com/contoso/docs", folder: "Tenant-Documentation", ...foundry, ...(foundryAuth ? { foundryAuth } : {}) },
  });
  beforeAll(async () => {
    server = await boot({});
  }, 20_000);
  afterAll(() => server.stop());

  it("saves a Foundry job without a key on the backend identity, also when it names no authentication", async () => {
    expect(await (await server.api()).json()).toMatchObject({ hasFoundryApiKey: false, foundryApiKeyFromEnv: false });
    expect((await server.api("POST", job("Identity"), "/api/automations")).status).toBe(201);
    expect((await server.api("POST", job("Identity explicit", "identity"), "/api/automations")).status).toBe(201);
  });

  it("refuses an unknown authentication and a job on the API key while no key is stored", async () => {
    const unknown = await server.api("POST", job("Bad", "password"), "/api/automations");
    expect(unknown.status).toBe(400);
    expect((await unknown.json()).error).toBe("Foundry authentication must be Backend identity or API key.");
    const res = await server.api("POST", job("Key", "apiKey"), "/api/automations");
    expect(res.status).toBe(400);
    expect((await res.json()).error).toMatch(/^No Foundry API key is stored; add one under Settings → Connection → Claude for illustrations\./);
  });

  it("stores the key trimmed, GET returns only the flag, an empty field keeps it, and the job then saves", async () => {
    expect((await server.api("PUT", { foundryApiKey: `  ${KEY}  ` })).status).toBe(200);
    const text = await (await server.api()).text();
    expect(text).not.toContain(KEY);
    expect(JSON.parse(text)).toMatchObject({ hasFoundryApiKey: true });
    expect((await server.api("PUT", { foundryApiKey: "" })).status).toBe(200);
    expect(JSON.parse(server.file()).foundryApiKey).toBe(KEY);
    expect((await server.api("POST", job("Key", "apiKey"), "/api/automations")).status).toBe(201);
  });

  it("removes the key on null; a job already on the key still saves, switching another to it is refused", async () => {
    expect((await server.api("PUT", { foundryApiKey: 42 })).status).toBe(400);
    expect((await server.api("PUT", { foundryApiKey: null })).status).toBe(200);
    expect(JSON.parse(server.file()).foundryApiKey).toBe("");
    const { automations } = await (await server.api("GET", undefined, "/api/automations")).json();
    const byName = (name: string) => automations.find((a: { name: string }) => a.name === name);
    expect((await server.api("PUT", { parameters: { folder: "Docs-New" } }, `/api/automations/${byName("Key").id}`)).status).toBe(200);
    const switched = await server.api("PUT", { parameters: { foundryAuth: "apiKey" } }, `/api/automations/${byName("Identity").id}`);
    expect(switched.status).toBe(400);
    expect((await switched.json()).error).toMatch(/^No Foundry API key is stored/);
  });
});

describe("Foundry API key set by BACKEND_FOUNDRY_API_KEY", () => {
  let server: Awaited<ReturnType<typeof boot>>;
  const ENV_KEY = "foundry-key-from-env";
  beforeAll(async () => {
    server = await boot({ BACKEND_FOUNDRY_API_KEY: ENV_KEY });
  }, 20_000);
  afterAll(() => server.stop());

  it("wins and locks: GET flags it and returns no key, and neither a new key nor null reaches the file", async () => {
    const text = await (await server.api()).text();
    expect(text).not.toContain(ENV_KEY);
    expect(JSON.parse(text)).toMatchObject({ hasFoundryApiKey: true, foundryApiKeyFromEnv: true });
    expect((await server.api("PUT", { foundryApiKey: "other" })).status).toBe(200);
    expect((await server.api("PUT", { foundryApiKey: null })).status).toBe(200);
    expect(JSON.parse(server.file()).foundryApiKey).toBe("");
    expect(server.file()).not.toContain(ENV_KEY);
  });
});

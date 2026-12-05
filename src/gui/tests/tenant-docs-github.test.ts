/**
 * Tests for the GitHub App sign-in of the Tenant Documentation job
 * (tenant-docs-github.cjs) with a stubbed fetch: the App JWT, the
 * installation lookup and token exchange, and the setup hints of
 * GitHub spec 17–19. No token may appear in a thrown message.
 */
import { describe, it, expect } from "vitest";
import { generateKeyPairSync, createPublicKey, verify } from "node:crypto";
import { createRequire } from "node:module";

// Loaded through require, so TargetError is the instance tenant-docs-github.cjs itself requires.
const require = createRequire(import.meta.url);
const { installationToken, normalizePrivateKey, privateKeyProblem } = require("../tenant-docs-github.cjs");
const { TargetError } = require("../tenant-docs-publisher.cjs");

const { privateKey: PEM } = generateKeyPairSync("rsa", { modulusLength: 2048, privateKeyEncoding: { type: "pkcs1", format: "pem" }, publicKeyEncoding: { type: "spki", format: "pem" } });
const NOW = Date.UTC(2026, 10, 26, 12, 0, 0);
const TOKEN = "ghs_INSTALLATIONTOKEN";

type Call = { url: string; init: { method?: string; headers: Record<string, string>; body?: string; signal?: AbortSignal } };

/** A fetch stub answering the installation lookup and the token exchange with the given statuses */
function stubFetch(lookupStatus = 200, exchangeStatus = 201) {
  const calls: Call[] = [];
  const fetchImpl = async (url: string, init: Call["init"]) => {
    calls.push({ url, init });
    const status = url.endsWith("/installation") ? lookupStatus : exchangeStatus;
    const body = url.endsWith("/installation") ? { id: 4711 } : { token: TOKEN, expires_at: "2026-11-26T13:00:00Z" };
    return { status, ok: status >= 200 && status < 300, json: async () => body };
  };
  return { calls, fetchImpl };
}

const args = (extra = {}) => ({ appId: 123456, privateKey: PEM, owner: "contoso", repo: "docs", now: () => NOW, ...extra });

describe("installationToken", () => {
  it("looks up the installation, exchanges a verifiable RS256 App JWT for the token", async () => {
    const { calls, fetchImpl } = stubFetch();
    expect(await installationToken(args({ fetchImpl }))).toBe(TOKEN);

    expect(calls.map((c) => `${c.init.method ?? "GET"} ${c.url}`)).toEqual([
      "GET https://api.github.com/repos/contoso/docs/installation",
      "POST https://api.github.com/app/installations/4711/access_tokens",
    ]);
    const headers = calls[0].init.headers;
    expect(headers).toMatchObject({ Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28", "User-Agent": "IDemFlow" });
    const [head, claims, sig] = headers.Authorization.replace(/^Bearer /, "").split(".");
    expect(JSON.parse(Buffer.from(head, "base64url").toString())).toEqual({ alg: "RS256", typ: "JWT" });
    expect(JSON.parse(Buffer.from(claims, "base64url").toString())).toEqual({ iat: NOW / 1000 - 60, exp: NOW / 1000 + 540, iss: "123456" });
    expect(verify("RSA-SHA256", Buffer.from(`${head}.${claims}`), createPublicKey(PEM), Buffer.from(sig, "base64url"))).toBe(true);

    // The exchange narrows the token to this repository and Contents: write (GitHub spec 10)
    expect(calls[1].init.headers["Content-Type"]).toBe("application/json");
    expect(JSON.parse(calls[1].init.body!)).toEqual({ repositories: ["docs"], permissions: { contents: "write" } });
    expect(calls.every((c) => c.init.signal instanceof AbortSignal)).toBe(true);
  });

  it("accepts a key whose line breaks arrive as \\n escapes", async () => {
    const { fetchImpl } = stubFetch();
    expect(await installationToken(args({ fetchImpl, privateKey: PEM.trim().replace(/\n/g, "\\n") }))).toBe(TOKEN);
  });

  it.each([
    [{ appId: "" }, "Set up the GitHub App in Settings."],
    [{ privateKey: "" }, "Set up the GitHub App in Settings."],
    [{ privateKey: "not a key" }, "Check the GitHub App ID and private key in Settings."],
  ])("refuses missing or unusable credentials %o before calling GitHub", async (extra, hint) => {
    const { calls, fetchImpl } = stubFetch();
    const err = await installationToken(args({ fetchImpl, ...extra })).catch((e) => e);
    expect(err).toBeInstanceOf(TargetError);
    expect(err.message).toBe(hint);
    expect(calls).toEqual([]);
  });

  it.each([
    [404, 201, "Install the GitHub App on contoso/docs."],
    [401, 201, "Check the GitHub App ID and private key in Settings."],
    [500, 201, "GitHub answered 500 while getting a token for contoso/docs."],
    [200, 401, "Check the GitHub App ID and private key in Settings."],
    [200, 403, "GitHub answered 403 while getting a token for contoso/docs."],
  ])("lookup %i, exchange %i → %s", async (lookup, exchange, hint) => {
    const { fetchImpl } = stubFetch(lookup, exchange);
    const err = await installationToken(args({ fetchImpl })).catch((e) => e);
    expect(err).toBeInstanceOf(TargetError);
    expect(err.message).toBe(hint);
    expect(err.message).not.toContain(TOKEN);
  });
});

describe("installationToken network errors", () => {
  it("turns a timeout into the 120-second hint", async () => {
    const fetchImpl = async () => { throw new DOMException("The operation was aborted due to timeout", "TimeoutError"); };
    const err = await installationToken(args({ fetchImpl })).catch((e) => e);
    expect(err).toBeInstanceOf(TargetError);
    expect(err.message).toBe("GitHub did not answer within 120 seconds while getting a token for contoso/docs.");
  });

  it("lets any other network error through unchanged", async () => {
    const boom = new TypeError("fetch failed");
    const fetchImpl = async () => { throw boom; };
    expect(await installationToken(args({ fetchImpl })).catch((e) => e)).toBe(boom);
  });
});

describe("private key checks", () => {
  it("turns literal \\n escapes into line breaks and trims", () => {
    expect(normalizePrivateKey("  -----BEGIN X-----\\nabc\\n-----END X-----\n ")).toBe("-----BEGIN X-----\nabc\n-----END X-----");
  });

  it("accepts the RSA key, escaped or not", () => {
    expect(privateKeyProblem(PEM)).toBeNull();
    expect(privateKeyProblem(PEM.replace(/\n/g, "\\n"))).toBeNull();
  });

  it("refuses garbage and an EC key", () => {
    expect(privateKeyProblem("garbage")).toMatch(/cannot be read/);
    expect(privateKeyProblem("")).toMatch(/cannot be read/);
    const { privateKey: ec } = generateKeyPairSync("ec", { namedCurve: "P-256", privateKeyEncoding: { type: "pkcs8", format: "pem" }, publicKeyEncoding: { type: "spki", format: "pem" } });
    expect(privateKeyProblem(ec)).toMatch(/not an RSA key/);
  });
});

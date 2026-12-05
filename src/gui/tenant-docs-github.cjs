/**
 * Tenant Documentation — the GitHub App sign-in.
 *
 * Turns the GitHub App's ID and private key from Settings into a short-lived
 * installation token for one repository (GitHub spec 9–10, 17–19): an RS256
 * JWT signed with Node's crypto (no dependency), the installation lookup for
 * the repository, and the token exchange. The token is returned to the caller
 * only; no message thrown here ever carries it. No I/O happens at require time.
 */

const crypto = require("crypto");
const { TargetError } = require("./tenant-docs-publisher.cjs");

const GITHUB_API = "https://api.github.com";
const CHECK_APP = "Check the GitHub App ID and private key in Settings.";
const TIMEOUT_MS = 120_000;

/** Accepts a key pasted or set in an env var with literal "\n" escapes instead of line breaks (GitHub spec 14) */
function normalizePrivateKey(text) {
  return String(text ?? "").replace(/\\n/g, "\n").trim();
}

/** Why a pasted private key cannot sign for the GitHub App, or null; GitHub App keys are RSA (GitHub spec 15) */
function privateKeyProblem(text) {
  let key;
  try {
    key = crypto.createPrivateKey(normalizePrivateKey(text));
  } catch {
    return "The private key cannot be read; paste the whole .pem file GitHub created for the App.";
  }
  return key.asymmetricKeyType === "rsa" ? null : "The private key is not an RSA key; paste the .pem file GitHub created for the App.";
}

/** The App's JWT: issued 60 s in the past against clock skew, valid 9 minutes (GitHub allows 10) */
function appJwt(appId, privateKey, nowMs) {
  const now = Math.floor(nowMs / 1000);
  const part = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
  const input = `${part({ alg: "RS256", typ: "JWT" })}.${part({ iat: now - 60, exp: now + 540, iss: String(appId) })}`;
  return `${input}.${crypto.sign("RSA-SHA256", Buffer.from(input), crypto.createPrivateKey(privateKey)).toString("base64url")}`;
}

/** The run-history sentence for a GitHub API answer other than success */
function answerError(status, where) {
  return new TargetError(status === 401 ? CHECK_APP : `GitHub answered ${status} while getting a token for ${where}.`);
}

/**
 * Gets an installation token for owner/repo: looks up the App's installation
 * on the repository, then exchanges the App JWT for that installation's token.
 * Throws a TargetError whose message names the setup step (GitHub spec 17–19).
 */
async function installationToken({ appId, privateKey, owner, repo, fetchImpl = fetch, now = Date.now }) {
  if (!appId || !privateKey) throw new TargetError("Set up the GitHub App in Settings.");
  const key = normalizePrivateKey(privateKey);
  if (privateKeyProblem(key)) throw new TargetError(CHECK_APP);
  const where = `${owner}/${repo}`;
  const headers = {
    Accept: "application/vnd.github+json",
    "X-GitHub-Api-Version": "2022-11-28",
    "User-Agent": "IDemFlow",
    Authorization: `Bearer ${appJwt(appId, key, now())}`,
  };
  try {
    const lookup = await fetchImpl(`${GITHUB_API}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/installation`, { headers, signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (lookup.status === 404) throw new TargetError(`Install the GitHub App on ${where}.`);
    if (!lookup.ok) throw answerError(lookup.status, where);
    const { id } = await lookup.json();
    // The token may only write contents of this one repository, even if the App is installed on more (GitHub spec 10)
    const exchange = await fetchImpl(`${GITHUB_API}/app/installations/${encodeURIComponent(id)}/access_tokens`, {
      method: "POST",
      headers: { ...headers, "Content-Type": "application/json" },
      body: JSON.stringify({ repositories: [repo], permissions: { contents: "write" } }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!exchange.ok) throw answerError(exchange.status, where);
    return (await exchange.json()).token;
  } catch (err) {
    // A hung GitHub would otherwise hold the run forever (GitHub spec 10); other network errors keep their own message (21b)
    if (err?.name === "TimeoutError") {
      throw new TargetError(`GitHub did not answer within ${TIMEOUT_MS / 1000} seconds while getting a token for ${where}.`);
    }
    throw err;
  }
}

module.exports = { installationToken, normalizePrivateKey, privateKeyProblem };

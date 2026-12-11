/**
 * Tenant Documentation — the Git publisher.
 *
 * Clones the customer's Azure DevOps or GitHub repository, replaces the job's
 * own target folder with the rendered documentation and pushes one commit when
 * something changed (spec decisions 14–18, GitHub spec 3–8, ADR 0015). Every
 * git call runs through execFile (no shell); the token reaches git only through
 * the environment, never the command line, and is scrubbed from every error text.
 * The job validation that guards which host ever sees the token lives here
 * too (decisions 4a, 16a, 26). No I/O happens at require time.
 */

const fs = require("fs");
const os = require("os");
const path = require("path");
const { execFile, execFileSync } = require("child_process");

/** Commit identity of every documentation commit (decision 17) */
const COMMIT_NAME = "IDemFlow";
const COMMIT_EMAIL = "noreply@idemflow.invalid";

/** The file that marks a folder as the job's and stores the picture hashes (decision 22) and the layout version (visuals spec 35) */
const MANIFEST_FILE = ".idemflow-manifest.json";

/** Time limit of a single git call; a hung network call must not hold the run forever */
const GIT_TIMEOUT_MS = 120_000;

/** The repository hosts a token may be sent to (decision 4a, GitHub spec 3–4) */
const REPO_URL_RULE =
  "The repository URL must be an Azure DevOps or GitHub HTTPS address without user name or password: " +
  "https://dev.azure.com/<organization>/<project>/_git/<repository>, " +
  "https://<organization>.visualstudio.com/<project>/_git/<repository> or " +
  "https://github.com/<owner>/<repository>.";
const GITHUB_WIKI_RULE = "The GitHub wiki is not supported; use a repository: https://github.com/<owner>/<repo>.";
const FOUNDRY_URL_RULE =
  "The Foundry endpoint must be an HTTPS address without user name or password of the form " +
  "https://<resource>.services.ai.azure.com.";
/** The providers' names on the job page and in the Dry Run row (Anthropic key spec 2, 18) */
const ILLUSTRATION_LABELS = { foundry: "Claude on Microsoft Foundry", anthropic: "Claude by Anthropic" };

/** Why no illustration can be drawn by Anthropic (Anthropic key spec 7) */
const NO_ANTHROPIC_KEY = "No Anthropic API key is stored; add one under Settings → Connection → Claude for illustrations.";

/** Why no illustration can be drawn on Foundry with an API key (Foundry key spec 9) */
const NO_FOUNDRY_KEY = "No Foundry API key is stored; add one under Settings → Connection → Claude for illustrations.";

/**
 * Who draws the illustrations: "off", "foundry" or "anthropic" as stored,
 * any other stored value as is (validation refuses it); a missing value is "off".
 */
function illustrationProvider(params) {
  return params?.illustrations || "off";
}

/**
 * How a Foundry job signs in: "identity" (the backend identity's token) or
 * "apiKey" (the Foundry API key from Settings) as stored, any other stored
 * value as is (validation refuses it); a missing value is "identity" (Foundry key spec 6, 7).
 */
function foundryAuth(params) {
  return params?.foundryAuth || "identity";
}

/** A failure to reach, read or write the target repository; its message is safe for the run history */
class TargetError extends Error {
  constructor(message) {
    super(message);
    this.name = "TargetError";
  }
}

/** Whether a string parses as an https URL on one of the allowed host patterns, without userinfo or port */
function isAllowedHttpsUrl(value, hostPattern) {
  let url;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  return url.protocol === "https:" && !url.username && !url.password && url.port === "" && hostPattern.test(url.hostname);
}

/**
 * Which platform a repository URL belongs to, or null when it is no allowed
 * target (GitHub spec 3–4). Only the canonical form: git reads
 * "dev.azure.com\@evil" as user@evil where Node sees dev.azure.com (decision 41).
 * `file://` (test harness only) reads as Azure DevOps.
 */
function repositoryTarget(value, { allowFileUrls = false } = {}) {
  const repoUrl = String(value ?? "");
  if (allowFileUrls && repoUrl.startsWith("file://")) return { platform: "azure-devops" };
  if (!isAllowedHttpsUrl(repoUrl, /^(dev\.azure\.com|[a-z0-9][a-z0-9-]*\.visualstudio\.com|github\.com)$/)) return null;
  const url = new URL(repoUrl);
  if (url.href !== repoUrl) return null;
  if (url.hostname !== "github.com") return { platform: "azure-devops" };
  // github.com/<owner>/<repo>[.git] and nothing else; a <repo>.wiki is the wiki, never a target.
  // The owner may carry "_": Enterprise Managed Users accounts are <handle>_<shortcode> (GitHub spec 4).
  const m = /^\/([A-Za-z0-9_-]+)\/([A-Za-z0-9._-]+)$/.exec(url.pathname);
  const repo = m && !url.search && !url.hash ? m[2].replace(/\.git$/, "") : "";
  if (repo === "" || repo === "." || repo === ".." || repo.endsWith(".wiki")) return null;
  return { platform: "github", owner: m[1], repo };
}

/** The repo-relative path of the folder's home page: beside it on Azure DevOps, its README on GitHub (GitHub spec 8) */
function homeFile(folder, platform = "azure-devops") {
  return platform === "github" ? `${folder}/README.md` : `${folder}.md`;
}

/** Why a folder name is unsafe as the job's own folder, or null (decision 16a) */
function folderProblem(folder) {
  const rule =
    "The target folder must be a relative path such as Tenant-Documentation: not empty, no leading or trailing /, " +
    "no backslash, and no segment that is empty, . or .., named .git or starting with -.";
  if (typeof folder !== "string" || folder === "" || folder.includes("\\")) return rule;
  const bad = folder.split("/").some((s) => s === "" || s === "." || s === ".." || s.startsWith("-") || s.toLowerCase() === ".git");
  return bad ? rule : null;
}

/** Why a branch name is unusable, or null; git itself decides (decision 16a) */
function branchProblem(branch) {
  const sentence = `The branch "${branch}" is not a valid Git branch name.`;
  if (typeof branch !== "string" || branch === "") return sentence;
  try {
    // Run outside any repository so "@{-1}" cannot expand to some other branch; the echo must match.
    const out = execFileSync("git", ["check-ref-format", "--branch", branch], {
      cwd: os.tmpdir(), timeout: 10_000, stdio: ["ignore", "pipe", "ignore"], encoding: "utf8",
    });
    return out.trim() === branch ? null : sentence;
  } catch (err) {
    return err.code === "ENOENT" ? "Git is not installed on the IDemFlow server (git 2.32 or later is required, see setup)." : sentence;
  }
}

/**
 * Checks the job's parameters before it is saved and again at every run
 * start. Returns the first problem as a plain sentence, or null. `file://`
 * repositories are accepted only when the test harness asks for it. An empty
 * branch means the repository's default branch (GitHub spec 7).
 */
function validateTenantDocParameters(params, { allowFileUrls = false } = {}) {
  const p = params || {};
  const repoUrl = String(p.repositoryUrl ?? "");
  if (!repositoryTarget(repoUrl, { allowFileUrls })) {
    return /^https:\/\/github\.com\/[^/]+\/[^/]+\.wiki(\.git)?$/.test(repoUrl) ? GITHUB_WIKI_RULE : REPO_URL_RULE;
  }
  const branch = p.branch == null || p.branch === "" ? null : branchProblem(p.branch);
  if (branch) return branch;
  const folder = folderProblem(p.folder);
  if (folder) return folder;
  // The fields of the provider not chosen stay stored and are not checked (Anthropic key spec 4, 6).
  const provider = illustrationProvider(p);
  if (provider === "foundry") {
    const endpoint = String(p.foundryEndpoint ?? "").trim();
    if (!endpoint || !String(p.foundryDeployment ?? "").trim()) {
      return "Set both the Foundry endpoint and the deployment name for Claude on Microsoft Foundry.";
    }
    if (!isAllowedHttpsUrl(endpoint, /^[a-z0-9][a-z0-9-]*\.services\.ai\.azure\.com$/)) return FOUNDRY_URL_RULE;
    const auth = foundryAuth(p);
    if (auth !== "identity" && auth !== "apiKey") return "Foundry authentication must be Backend identity or API key.";
  } else if (provider === "anthropic") {
    if (!String(p.anthropicModel ?? "").trim()) return "Set the model for Claude by Anthropic, for example claude-opus-5-5.";
  } else if (provider !== "off") {
    return `Illustrations must be Off, ${ILLUSTRATION_LABELS.foundry} or ${ILLUSTRATION_LABELS.anthropic}.`;
  }
  return null;
}

/** The value git sends as the Authorization header: GitHub refuses Bearer over git HTTPS (GitHub spec 11) */
function authHeader(token, platform) {
  return platform === "github" ? `Basic ${Buffer.from(`x-access-token:${token}`).toString("base64")}` : `Bearer ${token}`;
}

/**
 * The environment of every git call: no prompt, no credential helper, no
 * redirects (the header must reach the allowlisted host only), the user's
 * global and the system config ignored (an insteadOf there could reroute the
 * header, a signing or hook setting break the commit; GIT_CONFIG_GLOBAL needs
 * git 2.32), and the platform's auth header (16c).
 */
function gitEnv(token, platform = "azure-devops") {
  const config = [["credential.helper", ""], ["http.followRedirects", "false"]];
  if (token) config.push(["http.extraHeader", `Authorization: ${authHeader(token, platform)}`]);
  const env = {
    ...process.env,
    GIT_TERMINAL_PROMPT: "0",
    GIT_CONFIG_GLOBAL: os.devNull,
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_COUNT: String(config.length),
  };
  config.forEach(([key, value], i) => {
    env[`GIT_CONFIG_KEY_${i}`] = key;
    env[`GIT_CONFIG_VALUE_${i}`] = value;
  });
  return env;
}

/** Runs one git command; rejects with { code, stderr } where stderr no longer holds the token in any form */
function runGit(args, { cwd, token, platform, extraEnv } = {}) {
  return new Promise((resolve, reject) => {
    execFile("git", args, { cwd, env: { ...gitEnv(token, platform), ...extraEnv }, timeout: GIT_TIMEOUT_MS, maxBuffer: 16 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (!err) return resolve(stdout);
      const secrets = token ? [token, authHeader(token, "github").slice(6), Buffer.from(token).toString("base64")] : [];
      const scrub = (s) => secrets.reduce((text, secret) => text.split(secret).join("***"), String(s));
      reject({ code: err.code, killed: err.killed, stderr: scrub(stderr || err.message).trim() });
    });
  });
}

/** Turns a failed remote git call into a TargetError naming the setup step (decisions 15, 36; GitHub spec 17–21) */
function remoteError(failure, { branch, tenantLabel, action, platform }) {
  const s = failure.stderr;
  if (failure.code === "ENOENT") return new TargetError("Git is not installed on the IDemFlow server (git 2.32 or later is required, see setup).");
  if (failure.killed) return new TargetError(`Git did not finish the ${action} within ${GIT_TIMEOUT_MS / 1000} seconds.`);
  const missingBranch = /Remote branch .* not found|couldn't find remote ref/i.test(s);
  if (platform === "github") {
    if (missingBranch) return new TargetError(`The branch "${branch}" does not exist in the repository.`);
    if (/protected branch hook declined|\bGH006\b|\bGH013\b/i.test(s)) {
      return new TargetError("The branch is protected. Add the GitHub App to the bypass list, or choose a branch of its own.");
    }
    if (/\b401\b|Authentication failed|could not read Username/i.test(s)) {
      return new TargetError("401 from GitHub: the GitHub App's installation token was refused; check the GitHub App in Settings.");
    }
    if (/\b403\b/.test(s)) return new TargetError("The GitHub App needs the repository permission Contents: Read and write.");
    if (/\b404\b|not found/i.test(s)) {
      return new TargetError("404 from GitHub: the repository does not exist or the GitHub App is not installed on it; check the repository URL and the App's installation.");
    }
  }
  if (missingBranch) {
    return new TargetError(`The branch "${branch}" does not exist in the repository. A project wiki's wikiMain branch exists only once the wiki was created; see setup.`);
  }
  if (/\b401\b|Authentication failed|could not read Username/i.test(s)) {
    return new TargetError(
      `401 from Azure DevOps: the backend identity is not a member of the organization, or the organization is not connected to the home tenant "${tenantLabel}"; see setup.`,
    );
  }
  if (/\b403\b/.test(s)) {
    return new TargetError("403 from Azure DevOps: the backend identity needs the Basic access level and Contribute on the repository; see setup.");
  }
  if (/\b404\b|not found/i.test(s)) {
    return new TargetError("404 from Azure DevOps: the repository does not exist or the backend identity cannot see it; check the repository URL and see setup.");
  }
  if (/\[rejected\]|non-fast-forward|fetch first/i.test(s)) {
    return new TargetError(`The push was rejected because someone else committed to "${branch}" in between; the next run clones afresh.`);
  }
  return new TargetError(`Git ${action} failed: ${s}`);
}

/**
 * Clones `branch` of `repoUrl` (shallow) into a fresh temp directory; an
 * empty branch clones the repository's default branch (GitHub spec 7).
 * Returns the branch actually cloned. A missing branch is never created
 * (decision 16), and a repository without any commit is refused rather than
 * given a first branch (GitHub spec 7). The caller must call cleanup() when
 * done, also after a failure later in the run.
 */
async function openTarget({ repoUrl, branch, token, tenantLabel, platform = "azure-devops" }) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "idemflow-docs-"));
  const cleanup = () => fs.rmSync(root, { recursive: true, force: true });
  const dir = path.join(root, "repo");
  try {
    const pick = branch ? [`--branch=${branch}`] : [];
    await runGit(["clone", "--depth=1", "--single-branch", "--no-tags", ...pick, "--", repoUrl, dir], { token, platform });
    if (branch) return { dir, cleanup, branch }; // a cloned branch always has a commit
    // rev-parse fails on an unborn HEAD, i.e. a repository without any commit
    const cloned = await runGit(["rev-parse", "--abbrev-ref", "HEAD"], { cwd: dir }).catch(() => {
      throw new TargetError("The repository has no commit yet; create one (for example a README) or name a branch.");
    });
    return { dir, cleanup, branch: cloned.trim() };
  } catch (failure) {
    cleanup();
    throw failure instanceof TargetError ? failure : remoteError(failure, { branch, tenantLabel, action: "clone", platform });
  }
}

/** Refuses a folder (or a folder above it) that is a symlink: writing through it would leave the clone */
function assertNoSymlink(dir, folder) {
  let current = dir;
  for (const segment of folder.split("/")) {
    current = path.join(current, segment);
    let stat;
    try {
      stat = fs.lstatSync(current);
    } catch {
      return; // the rest of the path does not exist yet
    }
    if (stat.isSymbolicLink() || !stat.isDirectory()) {
      throw new TargetError(`"${folder}" in the repository is not a plain folder; IDemFlow does not write through it.`);
    }
  }
}

/**
 * Reads the job's manifest from the folder. Returns null when the folder is
 * missing or empty (a first run), and refuses a non-empty folder without a
 * manifest, or (Azure DevOps) a `<folder>.md` page beside a folder without
 * one, deleting nothing (decisions 16a, 41). On GitHub the home page lies
 * inside the folder, so `<folder>.md` is never looked at (GitHub spec 8).
 * Returns { pictures, layoutVersion, version, changedOn } otherwise,
 * layoutVersion null when the manifest has none, and version and changedOn
 * both null unless it holds a valid pair (start page spec 24, 26).
 */
function readManifest(dir, folder, platform = "azure-devops") {
  assertNoSymlink(dir, folder);
  const folderPath = path.join(dir, folder);
  if (!fs.existsSync(folderPath) || fs.readdirSync(folderPath).length === 0) {
    const home = homeFile(folder, platform);
    let homeExists = true;
    try {
      fs.lstatSync(path.join(dir, home)); // lstat: a symlink there counts as a page too
    } catch {
      homeExists = false;
    }
    if (homeExists) {
      throw new TargetError(
        `The page "${home}" exists and IDemFlow did not write it (the folder holds no ${MANIFEST_FILE}); nothing was changed. Choose another folder or delete that page by hand.`,
      );
    }
    return null;
  }
  const manifestPath = path.join(folderPath, MANIFEST_FILE);
  if (!fs.existsSync(manifestPath)) {
    throw new TargetError(
      `The folder "${folder}" holds pages IDemFlow did not write (no ${MANIFEST_FILE}); nothing was changed. Choose another folder or empty this one by hand.`,
    );
  }
  try {
    const { pictures, layoutVersion, version, changedOn } = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
    // Absent before start page spec 24: the next commit is then version 1.
    const stamped = Number.isInteger(version) && version >= 1 && typeof changedOn === "string" && /^\d{4}-\d{2}-\d{2}$/.test(changedOn);
    return {
      pictures: pictures && typeof pictures === "object" ? pictures : {},
      // Absent before visuals spec 35: such a manifest counts as another layout.
      layoutVersion: Number.isInteger(layoutVersion) ? layoutVersion : null,
      version: stamped ? version : null,
      changedOn: stamped ? changedOn : null,
    };
  } catch {
    // The folder is still ours; an unreadable manifest only means every picture is redrawn and the version starts at 1.
    return { pictures: {}, layoutVersion: null, version: null, changedOn: null };
  }
}

/**
 * Replaces the folder's content with exactly `files` (repo-relative path →
 * text or Buffer), which also carries the home page (homeFile). Every other
 * file under the folder is deleted; nothing else is touched.
 */
function writeFolder(dir, folder, files, platform = "azure-devops") {
  const home = homeFile(folder, platform);
  for (const rel of Object.keys(files)) {
    const inside = rel === home || (rel.startsWith(`${folder}/`) && !rel.split("/").some((s) => s === "" || s === "." || s === ".."));
    if (!inside) throw new Error(`writeFolder: "${rel}" lies outside the folder "${folder}"`);
  }
  assertNoSymlink(dir, folder);
  fs.rmSync(path.join(dir, folder), { recursive: true, force: true });
  fs.rmSync(path.join(dir, home), { force: true }); // a symlink there would otherwise be written through; on GitHub already gone with the folder
  for (const [rel, content] of Object.entries(files)) {
    const target = path.join(dir, rel);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, content);
  }
}

/** The repository's own start page, the one file the job writes outside its folder (start page spec 2, 4) */
const ROOT_README = "README.md";

/**
 * Writes the start page as README.md at the repository root, replacing what
 * is there (start page spec 2). A README.md that is no plain file (a symlink,
 * a folder) is refused like a symlinked folder: writing through it would leave
 * the clone. Never deletes it (spec 4).
 */
function writeRootReadme(dir, content) {
  const target = path.join(dir, ROOT_README);
  let stat = null;
  try {
    stat = fs.lstatSync(target);
  } catch {
    // not there yet
  }
  if (stat && !stat.isFile()) throw new TargetError(`"${ROOT_README}" in the repository is not a plain file; IDemFlow does not write through it.`);
  fs.writeFileSync(target, content);
}

/**
 * Whether a repository URL names an Azure DevOps project wiki: its repository
 * name ends in ".wiki", with or without ".git", in any case. Such a wiki gets
 * no root README.md; its home page already is the start page (start page spec 3).
 */
function isProjectWiki(repoUrl) {
  let pathname;
  try {
    pathname = new URL(String(repoUrl ?? "")).pathname;
  } catch {
    return false;
  }
  return /\.wiki(\.git)?$/i.test(pathname.replace(/\/+$/, ""));
}

/** The repo-relative paths that differ from the cloned commit, new and deleted files included */
async function changedFiles(dir) {
  const out = await runGit(["status", "--porcelain=v1", "-z", "--untracked-files=all"], { cwd: dir });
  const entries = out.split("\0");
  const paths = [];
  for (let i = 0; i < entries.length; i++) {
    if (entries[i].length < 4) continue;
    paths.push(entries[i].slice(3));
    if (entries[i][0] === "R" || entries[i][0] === "C") i++; // -z puts a rename's source in the next entry
  }
  return paths.sort();
}

/**
 * Commits every change as IDemFlow and pushes it to `branch`. A rejected push
 * (someone committed in between) fails the run; there is no retry (decision 18).
 * `tenantLabel` names the home tenant in a 401 message.
 */
async function commitAndPush({ dir, branch, message, token, tenantLabel, platform = "azure-devops" }) {
  const identity = { GIT_AUTHOR_NAME: COMMIT_NAME, GIT_AUTHOR_EMAIL: COMMIT_EMAIL, GIT_COMMITTER_NAME: COMMIT_NAME, GIT_COMMITTER_EMAIL: COMMIT_EMAIL };
  try {
    await runGit(["add", "--all", "--", "."], { cwd: dir });
    await runGit(["commit", "--quiet", "--no-verify", `--message=${message}`], { cwd: dir, extraEnv: identity });
  } catch (failure) {
    throw new TargetError(`Git commit failed: ${failure.stderr}`);
  }
  try {
    await runGit(["push", "--quiet", "--", "origin", `HEAD:refs/heads/${branch}`], { cwd: dir, token, platform });
  } catch (failure) {
    throw remoteError(failure, { branch, tenantLabel, action: "push", platform });
  }
}

module.exports = {
  MANIFEST_FILE,
  ROOT_README,
  TargetError,
  repositoryTarget,
  validateTenantDocParameters,
  illustrationProvider,
  foundryAuth,
  ILLUSTRATION_LABELS,
  NO_ANTHROPIC_KEY,
  NO_FOUNDRY_KEY,
  openTarget,
  readManifest,
  writeFolder,
  writeRootReadme,
  isProjectWiki,
  changedFiles,
  commitAndPush,
};

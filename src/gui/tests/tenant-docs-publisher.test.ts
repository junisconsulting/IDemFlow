/**
 * Tests for the Tenant Documentation Git publisher (tenant-docs-publisher.cjs)
 * against a local bare repository reached through file:// — the job's
 * validation rules, the folder guard, what a run writes and deletes, and the
 * commit and push behaviour (spec decisions 4a, 16–18, 26), and the GitHub
 * target: URL rules, README layout, default branch, empty repository, header
 * and hints (GitHub spec 3–8, 11, 20–21).
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtempSync, rmSync, writeFileSync, readFileSync, existsSync, mkdirSync, chmodSync, symlinkSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { tmpdir, devNull } from "node:os";
import { join } from "node:path";
// CommonJS imports — Vitest handles the CJS interop; tests/ is outside tsc -b.
import {
  TargetError,
  repositoryTarget,
  validateTenantDocParameters,
  illustrationProvider,
  openTarget,
  readManifest,
  writeFolder,
  writeRootReadme,
  isProjectWiki,
  changedFiles,
  commitAndPush,
} from "../tenant-docs-publisher.cjs";

const BRANCH = "wikiMain";
const FOLDER = "Tenant-Documentation";
const MANIFEST = `${FOLDER}/.idemflow-manifest.json`;
const GIT_ENV = {
  ...process.env, GIT_CONFIG_GLOBAL: devNull,
  GIT_AUTHOR_NAME: "Seed", GIT_AUTHOR_EMAIL: "seed@example.invalid", GIT_COMMITTER_NAME: "Seed", GIT_COMMITTER_EMAIL: "seed@example.invalid",
};

/** Runs git for the test fixture itself */
function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", args, { cwd, env: GIT_ENV, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
}

let root: string;
let repoUrl: string;
const opened: { cleanup(): void }[] = [];

/** A bare repository whose wikiMain holds a foreign file, the job's folder with a stale page, and its manifest */
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "idemflow-publisher-test-"));
  const bare = join(root, "origin.git");
  git(root, "init", "--quiet", "--bare", `--initial-branch=${BRANCH}`, bare);
  const seed = join(root, "seed");
  git(root, "clone", "--quiet", bare, seed);
  git(seed, "checkout", "--quiet", "-b", BRANCH);
  writeFileSync(join(seed, "README.md"), "outside\n");
  writeFileSync(join(seed, `${FOLDER}.md`), "old home\n");
  mkdirSync(join(seed, FOLDER, ".attachments"), { recursive: true });
  writeFileSync(join(seed, FOLDER, "Stale.md"), "stale\n");
  writeFileSync(join(seed, FOLDER, ".attachments", "stale.png"), "png\n");
  writeFileSync(join(seed, MANIFEST), JSON.stringify({ generator: "IDemFlow", pictures: { home: "abc" } }));
  git(seed, "add", "-A");
  git(seed, "commit", "--quiet", "-m", "seed");
  git(seed, "push", "--quiet", "origin", BRANCH);
  repoUrl = `file://${bare}`;
});

afterEach(() => {
  opened.splice(0).forEach((t) => t.cleanup());
  rmSync(root, { recursive: true, force: true });
});

/** Opens the fixture repository the way the job does, with no token (file:// carries none) */
async function open() {
  const target = await openTarget({ repoUrl, branch: BRANCH, token: null, tenantLabel: "Contoso" });
  opened.push(target);
  return target;
}

/** The files a run writes: home page, .order, one page, manifest */
function pages(body = "page\n") {
  return {
    [`${FOLDER}.md`]: "home\n",
    [`${FOLDER}/.order`]: "Authentication-Methods\n",
    [`${FOLDER}/Authentication-Methods.md`]: body,
    [MANIFEST]: '{\n  "generator": "IDemFlow",\n  "pictures": {}\n}\n',
  };
}

describe("validateTenantDocParameters", () => {
  const good = { repositoryUrl: "https://dev.azure.com/org/proj/_git/proj.wiki", branch: BRANCH, folder: FOLDER, foundryEndpoint: "", foundryDeployment: "" };

  it("accepts both Azure DevOps host forms and a Foundry pair", () => {
    expect(validateTenantDocParameters(good)).toBeNull();
    expect(validateTenantDocParameters({ ...good, repositoryUrl: "https://contoso.visualstudio.com/proj/_git/repo" })).toBeNull();
    expect(validateTenantDocParameters({ ...good, illustrations: "foundry", foundryEndpoint: "https://res-1.services.ai.azure.com", foundryDeployment: "claude" })).toBeNull();
    expect(validateTenantDocParameters({ ...good, folder: "Docs/Tenant Documentation" })).toBeNull();
  });

  it.each([
    "https://user:pw@dev.azure.com/org/proj/_git/r",
    "https://user@dev.azure.com/org/proj/_git/r",
    "http://dev.azure.com/org/proj/_git/r",
    "https://dev.azure.com.evil.com/org/proj/_git/r",
    "https://evil.com/dev.azure.com/",
    "https://dev.azure.com:8443/org/proj/_git/r",
    "https://dev.azure.com\\@attacker.example/o/p/_git/r",
    "https://a.b.visualstudio.com/proj/_git/r",
    "file:///tmp/repo",
    "not a url",
  ])("refuses the repository URL %s", (url) => {
    expect(validateTenantDocParameters({ ...good, repositoryUrl: url })).toMatch(/must be an Azure DevOps or GitHub HTTPS address/);
  });

  it.each([
    ["https://github.com/contoso/docs", "contoso", "docs"],
    ["https://github.com/contoso/docs.git", "contoso", "docs"],
    ["https://github.com/Contoso-IT/tenant.docs_v2", "Contoso-IT", "tenant.docs_v2"],
    ["https://github.com/jdoe_contoso/tenant-docs", "jdoe_contoso", "tenant-docs"],
  ])("accepts the GitHub repository %s", (url, owner, repo) => {
    expect(repositoryTarget(url)).toEqual({ platform: "github", owner, repo });
    expect(validateTenantDocParameters({ ...good, repositoryUrl: url })).toBeNull();
  });

  it("names Azure DevOps for both of its host forms", () => {
    expect(repositoryTarget(good.repositoryUrl)).toEqual({ platform: "azure-devops" });
    expect(repositoryTarget("https://contoso.visualstudio.com/proj/_git/repo")).toEqual({ platform: "azure-devops" });
  });

  it.each([
    "https://github.com/contoso",
    "https://github.com/contoso/docs/",
    "https://github.com/contoso/docs/tree/main",
    "https://github.com/contoso/.git",
    "https://github.com/contoso/..",
    "https://github.com/contoso/docs?tab=1",
    "https://github.com/contoso/docs#readme",
    "https://x-access-token:t@github.com/contoso/docs",
    "https://user@github.com/contoso/docs",
    "https://github.com:443/contoso/docs",
    "https://github.com:8443/contoso/docs",
    "http://github.com/contoso/docs",
    "https://GitHub.com/contoso/docs",
    "https://www.github.com/contoso/docs",
    "https://github.com.evil.com/contoso/docs",
    "https://evilgithub.com/contoso/docs",
    "https://github.com\\@attacker.example/contoso/docs",
    "https://gitlab.com/contoso/docs",
    "https://evil.com/github.com/contoso/docs",
  ])("refuses the GitHub-like URL %s", (url) => {
    expect(repositoryTarget(url)).toBeNull();
    expect(validateTenantDocParameters({ ...good, repositoryUrl: url })).toMatch(/must be an Azure DevOps or GitHub HTTPS address/);
  });

  it.each(["https://github.com/contoso/docs.wiki.git", "https://github.com/contoso/docs.wiki"])("refuses the GitHub wiki %s with its own sentence", (url) => {
    expect(repositoryTarget(url)).toBeNull();
    expect(validateTenantDocParameters({ ...good, repositoryUrl: url })).toBe(
      "The GitHub wiki is not supported; use a repository: https://github.com/<owner>/<repo>.",
    );
  });

  it("accepts an empty or missing branch as the repository's default branch", () => {
    expect(validateTenantDocParameters({ ...good, branch: "" })).toBeNull();
    expect(validateTenantDocParameters({ ...good, branch: undefined })).toBeNull();
  });

  it("accepts file:// only when the test harness allows it", () => {
    expect(validateTenantDocParameters({ ...good, repositoryUrl: "file:///tmp/repo" }, { allowFileUrls: true })).toBeNull();
  });

  it.each(["", "/", "/abs", "a/", "a/../b", "..", "./a", "-x", "a/-x", "a//b", ".git", "a/.GIT", "a\\b", undefined])("refuses the folder %s", (folder) => {
    expect(validateTenantDocParameters({ ...good, folder })).toMatch(/target folder must be/);
  });

  it.each(["-x", "a..b", "a b", "HEAD", "@{-1}", "x.lock"])("refuses the branch %s", (branch) => {
    expect(validateTenantDocParameters({ ...good, branch })).toMatch(/not a valid Git branch name/);
  });

  it("under Claude on Microsoft Foundry needs both Foundry fields; a job without a provider draws nothing (Anthropic key spec 3, 6)", () => {
    const foundry = { ...good, illustrations: "foundry" };
    expect(validateTenantDocParameters({ ...foundry, foundryEndpoint: "https://res.services.ai.azure.com" })).toMatch(/Set both the Foundry endpoint and the deployment name/);
    expect(validateTenantDocParameters({ ...foundry, foundryDeployment: "claude" })).toMatch(/Set both the Foundry endpoint and the deployment name/);
    expect(validateTenantDocParameters({ ...good, foundryEndpoint: "https://res.services.ai.azure.com" })).toBeNull();
    expect(illustrationProvider({ ...good, foundryEndpoint: "https://res.services.ai.azure.com" })).toBe("off");
  });

  it("resolves and checks the illustration provider (Anthropic key spec 2–6)", () => {
    expect(illustrationProvider({ ...good, illustrations: "off", foundryEndpoint: "https://res.services.ai.azure.com", foundryDeployment: "claude" })).toBe("off");
    expect(validateTenantDocParameters({ ...good, illustrations: "anthropic", anthropicModel: "claude-opus-5-5" })).toBeNull();
    expect(validateTenantDocParameters({ ...good, illustrations: "anthropic", anthropicModel: "  " })).toMatch(/Set the model for Claude by Anthropic/);
    expect(validateTenantDocParameters({ ...good, illustrations: "openai" })).toMatch(/Illustrations must be Off, Claude on Microsoft Foundry or Claude by Anthropic/);
    // The provider not chosen keeps its fields unchecked.
    expect(validateTenantDocParameters({ ...good, illustrations: "anthropic", anthropicModel: "m", foundryEndpoint: "http://x" })).toBeNull();
    expect(validateTenantDocParameters({ ...good, illustrations: "foundry", foundryEndpoint: "http://x", foundryDeployment: "c" })).toMatch(/Foundry endpoint must be/);
  });

  it.each([
    "https://res.openai.azure.com",
    "https://res.services.ai.azure.com.evil.com",
    "http://res.services.ai.azure.com",
    "https://k@res.services.ai.azure.com",
    "https://services.ai.azure.com",
  ])("refuses the Foundry endpoint %s", (endpoint) => {
    expect(validateTenantDocParameters({ ...good, illustrations: "foundry", foundryEndpoint: endpoint, foundryDeployment: "claude" })).toMatch(/Foundry endpoint must be/);
  });
});

describe("isProjectWiki (start page spec 3)", () => {
  it.each([
    ["https://dev.azure.com/contoso/docs/_git/docs.wiki", true],
    ["https://dev.azure.com/contoso/docs/_git/Docs.WIKI.git", true],
    ["https://contoso.visualstudio.com/docs/_git/docs.wiki/", true],
    ["https://dev.azure.com/contoso/docs/_git/docs", false],
    ["https://dev.azure.com/contoso/docs.wiki/_git/docs", false],
    ["https://github.com/contoso/docs", false],
    ["not a url", false],
  ])("%s → %s", (url, wiki) => {
    expect(isProjectWiki(url)).toBe(wiki);
  });
});

describe("publisher against a bare repository", () => {
  it("replaces only the folder and the home page, then reports no change on a second identical run", async () => {
    const first = await open();
    expect(readManifest(first.dir, FOLDER)).toEqual({ pictures: { home: "abc" }, layoutVersion: null, version: null, changedOn: null });
    writeFolder(first.dir, FOLDER, pages());
    expect(await changedFiles(first.dir)).toEqual([
      `${FOLDER}.md`, MANIFEST, `${FOLDER}/.attachments/stale.png`, `${FOLDER}/.order`, `${FOLDER}/Authentication-Methods.md`, `${FOLDER}/Stale.md`,
    ].sort());
    await commitAndPush({ dir: first.dir, branch: BRANCH, message: "Tenant documentation: 1 page changed (Authentication Methods)", token: null });

    const second = await open();
    expect(readFileSync(join(second.dir, "README.md"), "utf8")).toBe("outside\n");
    expect(existsSync(join(second.dir, FOLDER, "Stale.md"))).toBe(false);
    expect(existsSync(join(second.dir, FOLDER, ".attachments"))).toBe(false);
    expect(git(second.dir, "log", "-1", "--format=%an <%ae>|%s")).toBe(
      "IDemFlow <noreply@idemflow.invalid>|Tenant documentation: 1 page changed (Authentication Methods)\n",
    );
    writeFolder(second.dir, FOLDER, pages());
    expect(await changedFiles(second.dir)).toEqual([]);
  });

  it("creates a missing folder and reads it as a first run", async () => {
    const t = await open();
    const fresh = "New/Docs";
    expect(readManifest(t.dir, fresh)).toBeNull();
    writeFolder(t.dir, fresh, { [`${fresh}.md`]: "home\n", [`${fresh}/A.md`]: "a\n", [`${fresh}/.attachments/home.png`]: Buffer.from([0x89, 0x50]) });
    expect((await changedFiles(t.dir)).sort()).toEqual([`${fresh}.md`, `${fresh}/.attachments/home.png`, `${fresh}/A.md`].sort());
  });

  it("refuses a non-empty folder without a manifest and deletes nothing", async () => {
    const t = await open();
    rmSync(join(t.dir, MANIFEST));
    expect(() => readManifest(t.dir, FOLDER)).toThrow(TargetError);
    expect(() => readManifest(t.dir, FOLDER)).toThrow(/holds pages IDemFlow did not write/);
    expect(existsSync(join(t.dir, FOLDER, "Stale.md"))).toBe(true);
  });

  it("refuses a home page IDemFlow did not write beside a missing folder and changes nothing", async () => {
    const t = await open();
    const folder = "Security";
    writeFileSync(join(t.dir, `${folder}.md`), "hand-written page\n");
    expect(() => readManifest(t.dir, folder)).toThrow(TargetError);
    expect(() => readManifest(t.dir, folder)).toThrow(/The page "Security.md" exists and IDemFlow did not write it/);
    expect(readFileSync(join(t.dir, `${folder}.md`), "utf8")).toBe("hand-written page\n");
  });

  it("refuses a file key outside the folder", async () => {
    const t = await open();
    expect(() => writeFolder(t.dir, FOLDER, { "README.md": "x" })).toThrow(/outside the folder/);
    expect(() => writeFolder(t.dir, FOLDER, { [`${FOLDER}/../README.md`]: "x" })).toThrow(/outside the folder/);
    expect(readFileSync(join(t.dir, "README.md"), "utf8")).toBe("outside\n");
  });

  it("reads the version and date of the last change from the manifest, and none from an incomplete pair (start page spec 24, 26)", async () => {
    const t = await open();
    const manifest = (m: object) => writeFileSync(join(t.dir, MANIFEST), JSON.stringify({ generator: "IDemFlow", layoutVersion: 3, pictures: {}, ...m }));
    manifest({ version: 4, changedOn: "2026-11-20" });
    expect(readManifest(t.dir, FOLDER)).toEqual({ pictures: {}, layoutVersion: 3, version: 4, changedOn: "2026-11-20" });
    for (const bad of [{ version: 4 }, { version: 0, changedOn: "2026-11-20" }, { version: "4", changedOn: "2026-11-20" }, { version: 4, changedOn: "20.11.2026" }]) {
      manifest(bad);
      expect(readManifest(t.dir, FOLDER)).toMatchObject({ version: null, changedOn: null });
    }
    writeFileSync(join(t.dir, MANIFEST), "{ not json");
    expect(readManifest(t.dir, FOLDER)).toEqual({ pictures: {}, layoutVersion: null, version: null, changedOn: null });
  });

  it("writes the root README.md as the only file outside the folder, and refuses one that is no plain file (start page spec 2, 4)", async () => {
    const t = await open();
    writeFolder(t.dir, FOLDER, pages());
    writeRootReadme(t.dir, "start page\n");
    expect(readFileSync(join(t.dir, "README.md"), "utf8")).toBe("start page\n");
    expect(await changedFiles(t.dir)).toContain("README.md");
    expect((await changedFiles(t.dir)).filter((f) => f !== "README.md" && f !== `${FOLDER}.md` && !f.startsWith(`${FOLDER}/`))).toEqual([]);

    const secret = join(root, "secret.txt");
    writeFileSync(secret, "server file\n");
    rmSync(join(t.dir, "README.md"));
    symlinkSync(secret, join(t.dir, "README.md"));
    expect(() => writeRootReadme(t.dir, "x")).toThrow(TargetError);
    expect(readFileSync(secret, "utf8")).toBe("server file\n");
    rmSync(join(t.dir, "README.md"));
    mkdirSync(join(t.dir, "README.md"));
    expect(() => writeRootReadme(t.dir, "x")).toThrow(/not a plain file/);
  });

  it("fails on a missing branch with the setup hint", async () => {
    await expect(openTarget({ repoUrl, branch: "nope", token: null, tenantLabel: "Contoso" })).rejects.toThrow(/branch "nope" does not exist/);
  });

  it("keeps the token out of every error", async () => {
    const token = "SECRET-TOKEN-123";
    const err = await openTarget({ repoUrl: `file://${root}/missing-${token}`, branch: BRANCH, token, tenantLabel: "Contoso" }).catch((e) => e);
    expect(err).toBeInstanceOf(TargetError);
    expect(err.message).not.toContain(token);
  });

  it("ignores an insteadOf in the system config that would reroute the clone", async () => {
    const systemConfig = join(root, "system.gitconfig");
    writeFileSync(systemConfig, `[url "file://${root}/nowhere.git"]\n\tinsteadOf = ${repoUrl}\n`);
    process.env.GIT_CONFIG_SYSTEM = systemConfig;
    try {
      const t = await open();
      expect(readFileSync(join(t.dir, "README.md"), "utf8")).toBe("outside\n");
    } finally {
      delete process.env.GIT_CONFIG_SYSTEM;
    }
  });

  it("fails a rejected push when someone committed in between", async () => {
    const a = await open();
    const b = await open();
    writeFolder(b.dir, FOLDER, pages("from b\n"));
    await commitAndPush({ dir: b.dir, branch: BRANCH, message: "b", token: null });
    writeFolder(a.dir, FOLDER, pages("from a\n"));
    await expect(commitAndPush({ dir: a.dir, branch: BRANCH, message: "a", token: null })).rejects.toThrow(/push was rejected/);
  });

  it("names the home tenant when the push is refused as unauthenticated", async () => {
    const t = await open();
    // A pre-receive hook stands in for Azure DevOps answering the push with an authentication failure.
    const hook = join(root, "origin.git", "hooks", "pre-receive");
    writeFileSync(hook, "#!/bin/sh\necho 'fatal: Authentication failed' >&2\nexit 1\n");
    chmodSync(hook, 0o755);
    writeFolder(t.dir, FOLDER, pages("new\n"));
    await expect(commitAndPush({ dir: t.dir, branch: BRANCH, message: "m", token: null, tenantLabel: "Contoso" })).rejects.toThrow(
      /401 from Azure DevOps: .*home tenant "Contoso"/,
    );
  });
});

describe("git auth header end to end (GitHub spec 11)", () => {
  const token = "ghs_TEST";
  const basic = Buffer.from(`x-access-token:${token}`).toString("base64");
  const savedPath = process.env.PATH;
  let log: string;

  /** Puts a fake git first on PATH: it logs its command and config values, fails clone and push, passes the rest */
  beforeEach(() => {
    const bin = join(root, "bin");
    mkdirSync(bin);
    log = join(root, "git.log");
    writeFileSync(
      join(bin, "git"),
      `#!/bin/sh\nprintf '%s %s\\n' "$1" "$(env | grep '^GIT_CONFIG_VALUE_' | tr '\\n' '|')" >> '${log}'\ncase "$1" in clone|push) exit 1;; esac\nexit 0\n`,
    );
    chmodSync(join(bin, "git"), 0o755);
    process.env.PATH = `${bin}:${savedPath}`;
  });

  afterEach(() => {
    process.env.PATH = savedPath;
  });

  /** The logged line of one git command */
  const line = (command: string) => readFileSync(log, "utf8").split("\n").find((l) => l.startsWith(`${command} `)) ?? "";

  it("hands git Basic x-access-token for a GitHub clone and push, never Bearer", async () => {
    await expect(openTarget({ repoUrl: "https://github.com/o/r", branch: "main", platform: "github", token })).rejects.toThrow(TargetError);
    await expect(commitAndPush({ dir: root, branch: "main", message: "m", token, platform: "github" })).rejects.toThrow(TargetError);
    expect(line("clone")).toContain(`Authorization: Basic ${basic}`);
    expect(line("push")).toContain(`Authorization: Basic ${basic}`);
    expect(readFileSync(log, "utf8")).not.toContain("Bearer");
  });

  it("hands git Bearer for an Azure DevOps clone", async () => {
    await expect(openTarget({ repoUrl: "https://dev.azure.com/o/p/_git/r", branch: "main", token })).rejects.toThrow(TargetError);
    expect(line("clone")).toContain(`Authorization: Bearer ${token}`);
  });
});

describe("token scrubbing", () => {
  const token = "ghs_SECRET123";
  const basic = Buffer.from(`x-access-token:${token}`).toString("base64");

  it.each([token, basic, Buffer.from(token).toString("base64")])("keeps the token form %s out of a GitHub clone error", async (form) => {
    const err = await openTarget({ repoUrl: `file://${root}/missing-${form}`, branch: BRANCH, token, tenantLabel: "Contoso", platform: "github" }).catch((e) => e);
    expect(err).toBeInstanceOf(TargetError);
    expect(err.message).toContain("missing-***");
    expect(err.message).not.toContain(token);
    expect(err.message).not.toContain(basic);
  });
});

describe("publisher against a bare repository, GitHub layout", () => {
  const GH = "github";

  it("writes the home page as the folder's README and never touches <folder>.md beside it", async () => {
    const t = await open();
    expect(readManifest(t.dir, FOLDER, GH)).toEqual({ pictures: { home: "abc" }, layoutVersion: null, version: null, changedOn: null });
    writeFolder(t.dir, FOLDER, {
      [`${FOLDER}/README.md`]: "home\n",
      [`${FOLDER}/Authentication-Methods.md`]: "page\n",
      [`${FOLDER}/.attachments/home.png`]: Buffer.from([0x89, 0x50]),
      [MANIFEST]: "{}\n",
    }, GH);
    expect(await changedFiles(t.dir)).toEqual([
      MANIFEST, `${FOLDER}/.attachments/home.png`, `${FOLDER}/.attachments/stale.png`, `${FOLDER}/Authentication-Methods.md`, `${FOLDER}/README.md`, `${FOLDER}/Stale.md`,
    ].sort());
    expect(readFileSync(join(t.dir, `${FOLDER}.md`), "utf8")).toBe("old home\n");
    expect(() => writeFolder(t.dir, FOLDER, { [`${FOLDER}.md`]: "x" }, GH)).toThrow(/outside the folder/);
  });

  it("reads a missing folder as a first run although a <folder>.md lies beside it", async () => {
    const t = await open();
    writeFileSync(join(t.dir, "Security.md"), "hand-written page\n");
    expect(readManifest(t.dir, "Security", GH)).toBeNull();
  });

  it("refuses a folder holding a README.md without a manifest and deletes nothing", async () => {
    const t = await open();
    mkdirSync(join(t.dir, "Docs"));
    writeFileSync(join(t.dir, "Docs", "README.md"), "hand-written\n");
    expect(() => readManifest(t.dir, "Docs", GH)).toThrow(/The folder "Docs" holds pages IDemFlow did not write/);
    expect(readFileSync(join(t.dir, "Docs", "README.md"), "utf8")).toBe("hand-written\n");
  });

  it("clones the default branch when the branch is empty and pushes to it", async () => {
    const bare = join(root, "trunk.git");
    git(root, "init", "--quiet", "--bare", "--initial-branch=trunk", bare);
    const seed = join(root, "trunk-seed");
    git(root, "clone", "--quiet", bare, seed);
    git(seed, "checkout", "--quiet", "-b", "trunk");
    writeFileSync(join(seed, "README.md"), "outside\n");
    git(seed, "add", "-A");
    git(seed, "commit", "--quiet", "-m", "seed");
    git(seed, "push", "--quiet", "origin", "trunk");

    const t = await openTarget({ repoUrl: `file://${bare}`, branch: "", token: null, tenantLabel: "Contoso", platform: GH });
    opened.push(t);
    expect(t.branch).toBe("trunk");
    writeFolder(t.dir, FOLDER, { [`${FOLDER}/README.md`]: "home\n", [MANIFEST]: "{}\n" }, GH);
    await commitAndPush({ dir: t.dir, branch: t.branch, message: "docs", token: null, platform: GH });
    expect(git(bare, "log", "-1", "--format=%s", "trunk")).toBe("docs\n");
    expect(git(bare, "branch", "--list")).toBe("* trunk\n");
  });

  it("refuses a repository without any commit when no branch is named", async () => {
    const empty = join(root, "empty.git");
    git(root, "init", "--quiet", "--bare", empty);
    await expect(openTarget({ repoUrl: `file://${empty}`, branch: "", token: null, tenantLabel: "Contoso", platform: GH })).rejects.toThrow(
      "The repository has no commit yet; create one (for example a README) or name a branch.",
    );
  });

  it("returns the branch it was given", async () => {
    expect((await open()).branch).toBe(BRANCH);
  });

  it("fails on a missing branch without the Azure DevOps wiki hint", async () => {
    const err = await openTarget({ repoUrl, branch: "nope", token: null, tenantLabel: "Contoso", platform: GH }).catch((e) => e);
    expect(err.message).toBe('The branch "nope" does not exist in the repository.');
  });

  it.each([
    ["remote: error: GH006: Protected branch update failed for refs/heads/wikiMain.", "The branch is protected. Add the GitHub App to the bypass list, or choose a branch of its own."],
    [
      "remote: error: GH013: Repository rule violations found for refs/heads/main.\n ! [remote rejected] HEAD -> main (push declined due to repository rule violations)",
      "The branch is protected. Add the GitHub App to the bypass list, or choose a branch of its own.",
    ],
    ["remote: Permission to o/r.git denied.\nfatal: unable to access: The requested URL returned error: 403", "The GitHub App needs the repository permission Contents: Read and write."],
    ["fatal: could not read Username for 'https://github.com': terminal prompts disabled", "401 from GitHub: the GitHub App's installation token was refused; check the GitHub App in Settings."],
    ["remote: Repository not found.", "404 from GitHub: the repository does not exist or the GitHub App is not installed on it; check the repository URL and the App's installation."],
  ])("names the GitHub setup step when the push answers %s", async (stderr, hint) => {
    const t = await open();
    // A pre-receive hook stands in for GitHub refusing the push.
    const hook = join(root, "origin.git", "hooks", "pre-receive");
    writeFileSync(hook, `#!/bin/sh\nprintf '%s\\n' ${JSON.stringify(stderr)} >&2\nexit 1\n`);
    chmodSync(hook, 0o755);
    writeFolder(t.dir, FOLDER, pages("new\n"));
    await expect(commitAndPush({ dir: t.dir, branch: BRANCH, message: "m", token: null, tenantLabel: "Contoso", platform: GH })).rejects.toThrow(hint);
  });
});

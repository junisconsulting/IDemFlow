/**
 * Tests for the "Tenant Documentation" job (runTenantDocumentation in
 * automation-engine.cjs).
 *
 * Two layers. With fake modules: the run status per spec 35a, that a failed
 * read never contacts Azure DevOps, and the failed/recovered mails of spec 37
 * (once each, partial counting as success). Against a local bare Git
 * repository with the real publisher, renderer, picture checks and PDF
 * builder: what a Live run commits, that an unchanged run commits nothing and
 * draws nothing, that Dry Run neither pushes nor draws nor builds the PDF, and
 * what a failed drawing and a switched-off PDF leave in the folder. GitHub
 * (spec .scratch/tenant-documentation-github): the App's token instead of the
 * Azure DevOps one, the README layout, the default branch, and each failure of
 * GitHub spec 17–21 as a failed run with its hint and no token. Start page
 * (spec .scratch/tenant-documentation-start-page): version and date stamping,
 * the root README.md (only when switched on, never in a project wiki, never
 * deleted), badges with their emoji fallback, and the logo with its warning
 * row and kept file.
 */
import { describe, it, expect, afterAll, beforeEach } from "vitest";
import { execFileSync } from "node:child_process";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  customerNameOf,
  readTenantDocumentation,
  renderTenantDocDiagram,
  renderTenantDocumentation,
  startPageFacts,
  statusBadgeFileName,
  statusBadgeSvg,
  TENANT_DOC_LAYOUT_VERSION,
  tenantDocPagePaths,
  type TenantDocModel,
} from "@/lib/baselines/backendEntry";
import { GraphApiError } from "@/lib/errors";

// The template store path is resolved at module load, so DATA_DIR must point
// at a throwaway directory first — hence require() rather than an import.
const dir = mkdtempSync(join(tmpdir(), "idemflow-tenant-docs-job-"));
process.env.DATA_DIR = dir;
const { runTenantDocumentation } = require("../automation-engine.cjs");
const realPublisher = require("../tenant-docs-publisher.cjs");
const realPictures = require("../tenant-docs-pictures.cjs");
const realPdf = require("../tenant-docs-pdf.cjs");

afterAll(() => rmSync(dir, { recursive: true, force: true }));

const TENANT = "00000000-0000-4000-8000-00000000aaaa";
/** An app-only token as far as the engine looks at it: only `tid` is read */
const TOKEN = ["e30", Buffer.from(JSON.stringify({ tid: TENANT })).toString("base64url"), "sig"].join(".");
const ACTION_STEP = { type: "action", actionId: "tenant-documentation", templateKey: "tenant-documentation-status" };
const NOW = new Date("2026-11-25T03:00:00Z");
const SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" width="980" height="200"><title>Design</title>' +
  '<rect width="980" height="200" fill="#f4f4f5"/><text x="20" y="60" font-family="Roboto" font-size="20">Design</text></svg>';

type Row = { resourceName: string; resourceIdentifier: string; action: string; result: string; error?: string };
type Run = { status: string; processedCount: number; actions: Row[]; driftState?: { mode: string; state: { failingSince: string | null } } };

/** A small model: a home page and two category pages; `authText` changes one page and its picture input */
function model(authText = "Passkeys are allowed.", readErrors: TenantDocModel["readErrors"] = []): TenantDocModel {
  return {
    tenantLabel: "Contoso",
    tenantName: `Contoso Ltd (contoso.onmicrosoft.com, tenant ID ${TENANT})`,
    tenantId: TENANT,
    version: "9.9.9",
    home: {
      id: "home",
      title: "Tenant Documentation",
      fileName: "",
      status: "",
      // The start page's run-dependent parts as slots, around the contents table (start page spec 6–14)
      blocks: [
        { kind: "slot", name: "logo" },
        { kind: "slot", name: "facts" },
        { kind: "table", columns: ["Category", "Status", "What it covers"], rows: [["Authentication Methods", "In sync", "Sign-in methods"]], statusColumn: 1, pageLinks: ["auth-methods"] },
        { kind: "slot", name: "pdf" },
        { kind: "slot", name: "contacts" },
      ],
    },
    pages: [
      { id: "auth-methods", title: "Authentication Methods", fileName: "Authentication-Methods", status: "In sync", blocks: [{ kind: "paragraph", text: authText }] },
      {
        id: "pim",
        title: "PIM",
        fileName: "PIM",
        status: "Not available: Entra ID P2 missing",
        blocks: [{ kind: "banner", text: "Not available: Entra ID P2 missing" }],
      },
    ],
    readErrors,
    pictureInputs: [
      { pageId: "home", title: "Tenant Documentation", input: { categories: 2 } },
      { pageId: "auth-methods", title: "Authentication Methods", input: { text: authText } },
      { pageId: "pim", title: "PIM", input: { available: false } },
    ],
    diagrams: [],
  };
}

const POLICY_ID = "0f1e2d3c-4b5a-4968-8776-655443322110";

/**
 * model() plus a Conditional Access page with one policy subpage and its
 * diagram, in the shape the reader builds them (visuals spec 17, 31)
 */
function caModel(): TenantDocModel {
  const m = model();
  const policy = {
    id: POLICY_ID,
    displayName: "CA001 Require MFA",
    state: "enabled",
    conditions: { users: { includeUsers: ["All"] }, applications: { includeApplications: ["All"] }, clientAppTypes: ["all"] },
    grantControls: { operator: "OR", builtInControls: ["mfa"] },
  };
  const diagramId = `ca-${POLICY_ID}`;
  m.pages.push({
    id: "conditional-access",
    title: "Conditional Access",
    fileName: "Conditional-Access",
    status: "In sync",
    blocks: [{ kind: "banner", text: "In sync" }],
    subpages: [
      {
        id: `conditional-access/${POLICY_ID}`,
        title: "CA001 Require MFA",
        fileName: "CA001-Require-MFA",
        status: "On",
        blocks: [
          { kind: "heading", text: "CA001 Require MFA" },
          { kind: "diagram", id: diagramId, alt: "Diagram of the Conditional Access policy CA001 Require MFA" },
          { kind: "heading", text: "Policy facts" },
          { kind: "table", columns: ["Field", "Value"], rows: [["State", "On"], ["Policy ID", POLICY_ID]] },
        ],
      },
    ],
  } as TenantDocModel["pages"][number]);
  m.diagrams = [{ id: diagramId, pageId: `conditional-access/${POLICY_ID}`, spec: { kind: "ca-policy", policy, names: {} } }];
  return m;
}

/** A diagram of two parts whose second part takes `fill`, standing in for the bundle's drawing */
function twoPartDiagram(fill = "#ffffff") {
  const part = (colour: string) => ({
    svg: `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="100" viewBox="0 0 1200 100"><rect width="1200" height="100" fill="${colour}"/></svg>`,
    height: 100,
  });
  return () => ({ width: 1200 as const, parts: [part("#f7f7f7"), part(fill)] });
}

type Engine = { renderTenantDocDiagram?: (...args: never[]) => unknown; statusBadgeSvg?: (...args: never[]) => unknown };

/** The bundle's exports the runner uses besides the reader */
const BUNDLE = { renderTenantDocumentation, tenantDocPagePaths, renderTenantDocDiagram, TENANT_DOC_LAYOUT_VERSION, customerNameOf, startPageFacts, statusBadgeSvg, statusBadgeFileName };

/** The bundle as the runner loads it, handing out a fixed model; `engine` replaces parts of it */
function engineWith(m: TenantDocModel, engine: Engine = {}) {
  return () => ({ readTenantDocumentation: async () => m, ...BUNDLE, ...engine });
}

/** A run context recording the mails and the tokens asked for (GitHub ones as "github:<owner>/<repo>") */
function makeContext(overrides: Record<string, unknown> = {}) {
  const mails: { to: string; subject: string; body: string }[] = [];
  const tokens: string[] = [];
  const context = {
    authMode: "app-registration",
    driftState: {},
    readBaselineInputs: () => ({ tenantLabel: "Contoso", activePostures: {}, overrides: {}, caConfig: {} }),
    sendMail: async (mail: { to: string; subject: string; body: string }) => {
      mails.push(mail);
    },
    sendDryRunPreview: false,
    previewRecipients: [],
    senderMailbox: "idemflow@contoso.test",
    teamName: "IAM Team",
    acquireToken: async (resource: string) => {
      tokens.push(resource);
      return `token-for-${resource}`;
    },
    acquireGithubToken: async ({ owner, repo }: { owner: string; repo: string }) => {
      tokens.push(`github:${owner}/${repo}`);
      return GITHUB_TOKEN;
    },
    appVersion: "9.9.9",
    ...overrides,
  };
  return { context, mails, tokens };
}

/** An installation token as GitHub shapes them; it must never reach a row or a mail */
const GITHUB_TOKEN = "ghs_0123456789abcdefSECRET";

const LIVE_PARAMS = {
  repositoryUrl: "https://dev.azure.com/contoso/docs/_git/docs.wiki",
  branch: "wikiMain",
  folder: "Tenant-Documentation",
  foundryEndpoint: "",
  foundryDeployment: "",
  generatePdf: false,
  recipients: "iam-team@contoso.test",
};

/** A publisher that must never be reached past validation */
function untouchedPublisher(calls: string[]) {
  return {
    ...realPublisher,
    openTarget: async () => {
      calls.push("openTarget");
      throw new Error("openTarget must not be called");
    },
  };
}

describe("runTenantDocumentation — status and mail", () => {
  it("fails on a read error without contacting Azure DevOps and mails the failure once", async () => {
    const calls: string[] = [];
    const { context, mails, tokens } = makeContext();
    const run: Run = await runTenantDocumentation({
      actionStep: ACTION_STEP,
      parameters: LIVE_PARAMS,
      token: TOKEN,
      mode: "live",
      context,
      loadEngine: engineWith(model(undefined, [{ category: "PIM", resource: "Role settings", message: "429 Too Many Requests" }])),
      publisher: untouchedPublisher(calls),
      now: NOW,
    });
    expect(run.status).toBe("failed");
    expect(run.actions[0]).toMatchObject({ resourceName: "PIM", resourceIdentifier: "Role settings", result: "failed", error: "429 Too Many Requests" });
    expect(calls).toEqual([]);
    expect(tokens).toEqual([]);
    expect(mails.map((m) => m.subject)).toEqual(["[Tenant documentation] The tenant documentation could not be updated"]);
    // No detail in the mail (spec 37)
    expect(mails[0].body).not.toContain("429");
    expect(run.driftState).toEqual({ mode: "live", state: { failingSince: NOW.toISOString() } });
  });

  it("does not mail again while the job keeps failing", async () => {
    const { context, mails } = makeContext({ driftState: { live: { failingSince: "2026-11-24T03:00:00.000Z" } } });
    const run: Run = await runTenantDocumentation({
      actionStep: ACTION_STEP,
      parameters: { ...LIVE_PARAMS, repositoryUrl: "http://dev.azure.com/contoso/docs/_git/docs" },
      token: TOKEN,
      mode: "live",
      context,
      loadEngine: engineWith(model()),
      now: NOW,
    });
    expect(run.status).toBe("failed");
    expect(run.actions[0].action).toBe("Job settings");
    expect(mails).toEqual([]);
    expect(run.driftState).toBeUndefined();
  });

  it.each([
    ["a repository URL outside the allowlist", { repositoryUrl: "https://dev.azure.com\\@attacker.example/o/p/_git/r" }],
    ["an unsafe folder", { folder: "Docs/../.." }],
  ])("refuses %s at run start with a failed row, before any token or clone", async (_name, bad) => {
    const calls: string[] = [];
    const { context, tokens } = makeContext();
    const run: Run = await runTenantDocumentation({
      actionStep: ACTION_STEP, parameters: { ...LIVE_PARAMS, ...bad }, token: TOKEN, mode: "live", context,
      loadEngine: engineWith(model()), publisher: untouchedPublisher(calls), now: NOW,
    });
    expect(run.status).toBe("failed");
    expect(run.actions[0]).toMatchObject({ resourceName: "System", action: "Job settings", result: "failed" });
    expect(calls).toEqual([]);
    expect(tokens).toEqual([]);
  });

  it("names the setup step when Azure DevOps refuses the identity", async () => {
    const { context, mails } = makeContext();
    const publisher = {
      ...realPublisher,
      openTarget: async () => {
        throw new realPublisher.TargetError("401 from Azure DevOps: the backend identity is not a member of the organization; see setup.");
      },
    };
    const run: Run = await runTenantDocumentation({
      actionStep: ACTION_STEP, parameters: LIVE_PARAMS, token: TOKEN, mode: "live", context,
      loadEngine: engineWith(model()), publisher, now: NOW,
    });
    expect(run.status).toBe("failed");
    expect(run.actions[0]).toMatchObject({ resourceName: "Repository", action: "Publish the documentation", result: "failed" });
    expect(run.actions[0].error).toMatch(/^401 from Azure DevOps/);
    expect(mails).toHaveLength(1);
  });

  it("refuses delegated mode before reading anything", async () => {
    const { context } = makeContext({ authMode: "delegated" });
    const run: Run = await runTenantDocumentation({
      actionStep: ACTION_STEP, parameters: LIVE_PARAMS, token: TOKEN, mode: "live", context,
      loadEngine: () => {
        throw new Error("must not load");
      },
    });
    expect(run.status).toBe("failed");
    expect(run.actions[0].action).toBe("Backend identity check");
  });

  it("follows the engine's Dry Run mail rule: without previews no mail goes out", async () => {
    const { context, mails } = makeContext();
    const run: Run = await runTenantDocumentation({
      actionStep: ACTION_STEP,
      parameters: { ...LIVE_PARAMS, folder: "../escape" },
      token: TOKEN,
      mode: "dry-run",
      context,
      loadEngine: engineWith(model()),
      now: NOW,
    });
    expect(run.status).toBe("failed");
    expect(mails).toEqual([]);
    expect(run.actions.some((r) => r.action.startsWith("[DRY RUN]") && r.action.includes("not sent"))).toBe(true);
    // Nobody got a mail, so the failing state stays unset and a later preview still says "failed" (spec 48)
    expect(run.driftState).toBeUndefined();
  });

  it("sends the Dry Run failure mail to the preview recipients only", async () => {
    const { context, mails } = makeContext({ sendDryRunPreview: true, previewRecipients: ["reviewer@contoso.test"] });
    await runTenantDocumentation({
      actionStep: ACTION_STEP,
      parameters: { ...LIVE_PARAMS, folder: "" },
      token: TOKEN,
      mode: "dry-run",
      context,
      loadEngine: engineWith(model()),
      now: NOW,
    });
    expect(mails.map((m) => m.to)).toEqual(["reviewer@contoso.test"]);
  });
});

const GITHUB_PARAMS = { ...LIVE_PARAMS, repositoryUrl: "https://github.com/contoso/docs", branch: "" };

describe("runTenantDocumentation — GitHub sign-in", () => {
  it.each([
    "Set up the GitHub App in Settings.",
    "Install the GitHub App on contoso/docs.",
    "Check the GitHub App ID and private key in Settings.",
  ])("fails with %j before any clone and mails once (GitHub spec 17–19)", async (hint) => {
    const calls: string[] = [];
    const asked: unknown[] = [];
    const { context, mails, tokens } = makeContext({
      acquireGithubToken: async (target: unknown) => {
        asked.push(target);
        throw new realPublisher.TargetError(hint);
      },
    });
    const run: Run = await runTenantDocumentation({
      actionStep: ACTION_STEP, parameters: GITHUB_PARAMS, token: TOKEN, mode: "live", context,
      loadEngine: engineWith(model()), publisher: untouchedPublisher(calls), now: NOW,
    });
    expect(run.status).toBe("failed");
    expect(run.actions[0]).toMatchObject({ resourceName: "Repository", action: "GitHub token", result: "failed", error: hint });
    expect(asked).toEqual([{ owner: "contoso", repo: "docs" }]);
    // The Azure DevOps token is never asked for a GitHub repository (GitHub spec 5).
    expect(tokens).toEqual([]);
    expect(calls).toEqual([]);
    expect(mails).toHaveLength(1);
  });

  it("names any other token failure as the GitHub App's", async () => {
    const { context } = makeContext({
      acquireGithubToken: async () => {
        throw new Error("getaddrinfo ENOTFOUND api.github.com");
      },
    });
    const run: Run = await runTenantDocumentation({
      actionStep: ACTION_STEP, parameters: GITHUB_PARAMS, token: TOKEN, mode: "live", context,
      loadEngine: engineWith(model()), publisher: untouchedPublisher([]), now: NOW,
    });
    expect(run.actions[0].error).toBe("The GitHub App could not get a token: getaddrinfo ENOTFOUND api.github.com");
  });
});

// ── Against a local bare repository ─────────────────────────

const GIT_ENV = { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t", GIT_CONFIG_GLOBAL: "/dev/null" };

/** Run git and return its trimmed output */
function git(args: string[], cwd?: string): string {
  return execFileSync("git", args, { cwd, env: GIT_ENV, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
}

let bare = "";
let repoUrl = "";
/** The bare repository's default branch, the one the helpers below read */
let head = "wikiMain";

/** A fresh bare repository whose default branch holds one file outside the job's folder; `name` ends in .wiki for a project wiki */
function freshRepository(branch = "wikiMain", name = "bare.git") {
  head = branch;
  const root = mkdtempSync(join(dir, "repo-"));
  bare = join(root, name);
  git(["init", "--quiet", "--bare", `--initial-branch=${branch}`, bare]);
  const seed = join(root, "seed");
  git(["clone", "--quiet", bare, seed]);
  execFileSync("sh", ["-c", "echo '# Wiki' > Home.md"], { cwd: seed });
  git(["add", "."], seed);
  git(["commit", "--quiet", "-m", "seed"], seed);
  git(["push", "--quiet", "origin", `HEAD:refs/heads/${branch}`], seed);
  repoUrl = `file://${bare}`;
}

/** The file content at the default branch, or null when it is not there */
function show(path: string): Buffer | null {
  try {
    return execFileSync("git", ["--git-dir", bare, "show", `${head}:${path}`], { env: GIT_ENV, stdio: ["ignore", "pipe", "ignore"] });
  } catch {
    return null;
  }
}

/** The publisher with file:// allowed, standing in for a platform — the test harness's only difference (spec 4a) */
function publisherFor(platform: "azure-devops" | "github") {
  return {
    ...realPublisher,
    validateTenantDocParameters: (p: unknown) => realPublisher.validateTenantDocParameters(p, { allowFileUrls: true }),
    // file:// reads as Azure DevOps; a GitHub case names a stand-in owner and repository itself.
    repositoryTarget: (url: string) => {
      const target = realPublisher.repositoryTarget(url, { allowFileUrls: true });
      return target && platform === "github" ? { platform: "github", owner: "test", repo: "test" } : target;
    },
  };
}
const filePublisher = publisherFor("azure-devops");

/** The real picture module with the LLM call stubbed and counted; without a credential the real guard answers */
function stubPictures(draw: () => Promise<string>) {
  const calls: string[] = [];
  const args: Record<string, unknown>[] = [];
  return {
    calls,
    args,
    module: {
      ...realPictures,
      drawPicture: async (a: { title: string; credential?: string }) => {
        args.push(a);
        if (!a.credential) return realPictures.drawPicture(a);
        calls.push(a.title);
        return draw();
      },
    },
  };
}

/** The real PDF builder, counted */
function countedPdf() {
  const built: string[] = [];
  const versions: number[] = [];
  const options: Record<string, unknown>[] = [];
  return {
    built,
    versions,
    options,
    module: {
      buildTenantDocPdf: (m: TenantDocModel, opts: { changedOn: string; version: number; pictures: Record<string, Buffer> }) => {
        built.push(opts.changedOn);
        versions.push(opts.version);
        options.push(opts);
        return realPdf.buildTenantDocPdf(m, opts);
      },
    },
  };
}

/** One run against the bare repository */
async function runAgainstRepo(opts: {
  m: TenantDocModel;
  mode?: string;
  llm?: boolean;
  pdf?: boolean;
  draw?: () => Promise<string>;
  driftState?: object;
  loadEngine?: () => unknown;
  publisher?: typeof filePublisher;
  context?: Record<string, unknown>;
  params?: Record<string, unknown>;
  now?: Date;
}) {
  const pictures = stubPictures(opts.draw ?? (async () => SVG));
  const pdf = countedPdf();
  const { context, mails, tokens } = makeContext({ driftState: opts.driftState ?? {}, ...opts.context });
  const run: Run = await runTenantDocumentation({
    actionStep: ACTION_STEP,
    parameters: {
      ...LIVE_PARAMS,
      repositoryUrl: repoUrl,
      illustrations: opts.llm ? "foundry" : "off",
      foundryEndpoint: opts.llm ? "https://contoso.services.ai.azure.com" : "",
      foundryDeployment: opts.llm ? "claude" : "",
      generatePdf: opts.pdf ?? false,
      ...opts.params,
    },
    token: TOKEN,
    mode: opts.mode ?? "live",
    context,
    loadEngine: opts.loadEngine ?? engineWith(opts.m),
    publisher: opts.publisher ?? filePublisher,
    pictures: pictures.module,
    pdf: pdf.module,
    now: opts.now ?? NOW,
  });
  return { run, drawn: pictures.calls, drawArgs: pictures.args, pdfs: pdf.built, pdfVersions: pdf.versions, pdfOptions: pdf.options, mails, tokens };
}

/** Commits one file to the default branch from outside the job, as a person or a tool would */
function commitForeign(path: string, content: string) {
  const seed = mkdtempSync(join(dir, "foreign-"));
  git(["clone", "--quiet", bare, seed]);
  writeFileSync(join(seed, path), content);
  git(["add", "."], seed);
  git(["commit", "--quiet", "-m", "foreign"], seed);
  git(["push", "--quiet", "origin", `HEAD:refs/heads/${head}`], seed);
}

/** Subjects of the commits on the default branch, newest first */
function commits(): string[] {
  return git(["--git-dir", bare, "log", "--format=%s", head]).split("\n");
}

describe("runTenantDocumentation — against a bare repository", () => {
  beforeEach(() => freshRepository());

  it("commits pages, pictures, manifest and PDF, then nothing on an unchanged run", async () => {
    const first = await runAgainstRepo({ m: model(), llm: true, pdf: true });
    expect(first.run.status).toBe("success");
    expect(first.drawn).toHaveLength(3);
    expect(first.pdfs).toEqual(["2026-11-25"]);
    expect(commits()[0]).toBe("Tenant documentation: 3 pages changed (Tenant Documentation, Authentication Methods, PIM)");
    expect(show("Home.md")?.toString()).toBe("# Wiki\n");
    expect(show("Tenant-Documentation.md")?.toString()).toContain("| Generated by | IDemFlow 9.9.9 |");
    expect(show("Tenant-Documentation/.order")?.toString()).toBe("Authentication-Methods\nPIM\n");
    expect(show("Tenant-Documentation/PIM.md")?.toString()).toContain("Not available: Entra ID P2 missing");
    expect(show("Tenant-Documentation/.attachments/auth-methods.png")?.subarray(1, 4).toString()).toBe("PNG");
    expect(show("Tenant-Documentation/.attachments/auth-methods.svg")?.toString()).toBe(SVG);
    expect(show("Tenant-Documentation/tenant-documentation.pdf")?.subarray(0, 5).toString()).toBe("%PDF-");
    const manifest = JSON.parse(show("Tenant-Documentation/.idemflow-manifest.json")!.toString());
    expect(Object.keys(manifest.pictures)).toEqual(["home", "auth-methods", "pim"]);
    expect(first.mails).toEqual([]);
    // The GitHub App is never asked for an Azure DevOps repository (GitHub spec 5).
    expect(first.tokens.filter((t) => t.startsWith("github:"))).toEqual([]);

    const second = await runAgainstRepo({ m: model(), llm: true, pdf: true });
    expect(second.run.status).toBe("success");
    expect(second.drawn).toEqual([]);
    expect(second.pdfs).toEqual([]);
    expect(second.run.actions.map((r) => r.action)).toEqual(["No change since the last run"]);
    expect(commits()).toHaveLength(2);
  });

  it("commits exactly the changed page and redraws only its picture", async () => {
    await runAgainstRepo({ m: model(), llm: true });
    const run = await runAgainstRepo({ m: model("Passkeys and Temporary Access Pass are allowed."), llm: true });
    expect(run.drawn).toEqual(["Authentication Methods"]);
    expect(commits()[0]).toBe("Tenant documentation: 1 page changed (Authentication Methods)");
  });

  it("Dry Run reports what would change and neither pushes, draws nor builds the PDF", async () => {
    await runAgainstRepo({ m: model(), llm: true });
    const before = commits();
    const run = await runAgainstRepo({ m: model("Changed."), mode: "dry-run", llm: true, pdf: true });
    expect(run.run.status).toBe("success");
    expect(run.drawn).toEqual([]);
    expect(run.pdfs).toEqual([]);
    expect(commits()).toEqual(before);
    const actions = run.run.actions.map((r) => r.action);
    // The PDF switch adds the PDF line to the start page, so it changes too.
    expect(actions).toContain("Would commit version 2, changing 2 pages: Tenant Documentation, Authentication Methods");
    expect(actions).toContain("Would draw 1 illustration with Claude on Microsoft Foundry (claude): Authentication Methods");
    expect(run.run.actions.find((r) => r.resourceName === "Illustrations")?.resourceIdentifier).toBe("Claude on Microsoft Foundry");
    expect(actions).toContain("Would build the PDF");
  });

  it("a failed drawing commits the tables with the placeholder, removes the old picture and ends partial", async () => {
    await runAgainstRepo({ m: model(), llm: true });
    const run = await runAgainstRepo({
      m: model("Changed."),
      llm: true,
      draw: async () => {
        throw new realPictures.PictureError("429 from Foundry: the rate limit was reached; the next run tries again.");
      },
    });
    expect(run.run.status).toBe("partial");
    expect(run.run.actions.find((r) => r.result === "failed")?.error).toMatch(/^429 from Foundry/);
    expect(show("Tenant-Documentation/Authentication-Methods.md")?.toString()).toContain("Illustration could not be generated");
    expect(show("Tenant-Documentation/.attachments/auth-methods.png")).toBeNull();
    const manifest = JSON.parse(show("Tenant-Documentation/.idemflow-manifest.json")!.toString());
    expect(Object.keys(manifest.pictures)).toEqual(["home", "pim"]);
  });

  it("Claude by Anthropic draws with the key from Settings and the job's model (Anthropic key spec 3, 13)", async () => {
    const params = { illustrations: "anthropic", anthropicModel: "claude-opus-5-5" };
    const run = await runAgainstRepo({ m: model(), llm: true, params, context: { anthropicApiKey: "sk-ant-test" } });
    expect(run.run.status).toBe("success");
    expect(run.drawn.length).toBeGreaterThan(0);
    expect(run.drawArgs[0]).toMatchObject({ provider: "anthropic", model: "claude-opus-5-5", credential: "sk-ant-test" });
    // The Foundry fields stay stored but unused, and no Foundry token is asked for.
    expect(run.tokens).not.toContain("https://ai.azure.com");
    // Dry Run names Anthropic and the model (Anthropic key spec 18).
    const dry = await runAgainstRepo({ m: model("Changed."), mode: "dry-run", llm: true, params, context: { anthropicApiKey: "sk-ant-test" } });
    const row = dry.run.actions.find((r) => r.resourceName === "Illustrations");
    expect(row).toMatchObject({ resourceIdentifier: "Claude by Anthropic", action: "Would draw 1 illustration with Claude by Anthropic (claude-opus-5-5): Authentication Methods" });
  });

  it("without a stored Anthropic key every picture due fails with the Settings sentence and the run ends partial (Anthropic key spec 7)", async () => {
    const run = await runAgainstRepo({ m: model(), params: { illustrations: "anthropic", anthropicModel: "claude-opus-5-5" } });
    expect(run.run.status).toBe("partial");
    const failed = run.run.actions.filter((r) => r.result === "failed");
    expect(failed.length).toBeGreaterThan(0);
    expect(failed.every((r) => r.error === "No Anthropic API key is stored; add one under Settings → Connection → Claude for illustrations.")).toBe(true);
    expect(show("Tenant-Documentation/Authentication-Methods.md")?.toString()).toContain("Illustration could not be generated");
    // Dry Run shows the same gap instead of promising pictures (Anthropic key spec 23).
    const dry = await runAgainstRepo({ m: model("Changed."), mode: "dry-run", params: { illustrations: "anthropic", anthropicModel: "claude-opus-5-5" } });
    expect(dry.run.status).toBe("partial");
    expect(dry.run.actions.some((r) => r.action.startsWith("Would draw"))).toBe(false);
    expect(dry.run.actions.find((r) => r.resourceName === "Illustrations")).toMatchObject({
      resourceIdentifier: "Claude by Anthropic",
      result: "failed",
      error: "No Anthropic API key is stored; add one under Settings → Connection → Claude for illustrations.",
    });
  });

  it("Foundry with an API key draws with the key from Settings and asks for no token (Foundry key spec 6)", async () => {
    const params = { foundryAuth: "apiKey" };
    const run = await runAgainstRepo({ m: model(), llm: true, params, context: { foundryApiKey: "foundry-key", anthropicApiKey: "sk-ant-test" } });
    expect(run.run.status).toBe("success");
    expect(run.drawArgs[0]).toMatchObject({ provider: "foundry", apiKey: true, credential: "foundry-key", endpoint: "https://contoso.services.ai.azure.com" });
    expect(run.tokens).not.toContain("https://ai.azure.com");
    // The backend identity stays the way of a job that names none (Foundry key spec 7).
    freshRepository();
    const identity = await runAgainstRepo({ m: model(), llm: true, context: { foundryApiKey: "foundry-key" } });
    expect(identity.drawArgs[0]).toMatchObject({ provider: "foundry", apiKey: false });
    expect(identity.drawArgs[0].credential).not.toBe("foundry-key");
    expect(identity.tokens).toContain("https://ai.azure.com");
  });

  it("without a stored Foundry key every picture due fails with the Settings sentence, in Live and Dry Run (Foundry key spec 9)", async () => {
    const params = { illustrations: "foundry", foundryEndpoint: "https://contoso.services.ai.azure.com", foundryDeployment: "claude", foundryAuth: "apiKey" };
    const sentence = "No Foundry API key is stored; add one under Settings → Connection → Claude for illustrations.";
    const run = await runAgainstRepo({ m: model(), params });
    expect(run.run.status).toBe("partial");
    const failed = run.run.actions.filter((r) => r.result === "failed");
    expect(failed.length).toBeGreaterThan(0);
    expect(failed.every((r) => r.error === sentence)).toBe(true);
    expect(run.tokens).not.toContain("https://ai.azure.com");
    const dry = await runAgainstRepo({ m: model("Changed."), mode: "dry-run", params });
    expect(dry.run.status).toBe("partial");
    expect(dry.run.actions.find((r) => r.resourceName === "Illustrations")).toMatchObject({
      resourceIdentifier: "Claude on Microsoft Foundry",
      result: "failed",
      error: sentence,
    });
  });

  it("a stored job without the choice draws with Foundry when both fields are set and not at all otherwise (Anthropic key spec 3)", async () => {
    const foundry = await runAgainstRepo({ m: model(), llm: true });
    expect(foundry.drawArgs[0]).toMatchObject({ provider: "foundry", model: "claude", endpoint: "https://contoso.services.ai.azure.com" });
    freshRepository();
    const off = await runAgainstRepo({ m: model(), params: { anthropicModel: "claude-opus-5-5" }, context: { anthropicApiKey: "sk-ant-test" } });
    expect(off.drawArgs).toEqual([]);
    expect(off.run.status).toBe("success");
  });

  it("names each phase for the jobs pages, every picture due with its count (run progress spec 3)", async () => {
    const steps: string[] = [];
    const run = await runAgainstRepo({ m: model(), llm: true, pdf: true, context: { reportStep: (step: string) => steps.push(step) } });
    expect(run.run.status).toBe("success");
    const pictures = steps.filter((s) => s.startsWith("Drawing illustration"));
    expect(pictures.length).toBe(run.drawn.length);
    expect(pictures[0]).toMatch(new RegExp(`^Drawing illustration 1 of ${run.drawn.length}: `));
    expect(steps.filter((s) => !s.startsWith("Drawing illustration"))).toEqual([
      "Reading the tenant",
      "Cloning the repository",
      "Drawing diagrams",
      "Writing pages",
      "Building the PDF",
      "Pushing the commit",
    ]);
    expect(steps.indexOf(pictures[0])).toBe(2);
    // Nothing to draw the second time: no picture step, and no PDF or push without a change.
    const again: string[] = [];
    await runAgainstRepo({ m: model(), llm: true, pdf: true, context: { reportStep: (step: string) => again.push(step) } });
    expect(again).toEqual(["Reading the tenant", "Cloning the repository", "Drawing diagrams", "Writing pages"]);
  });

  it("refuses an SVG that fails the security check like any other drawing failure", async () => {
    const run = await runAgainstRepo({ m: model(), llm: true, draw: async () => SVG.replace("<title>", '<image href="/etc/passwd"/><title>') });
    expect(run.run.status).toBe("partial");
    expect(show("Tenant-Documentation/.attachments/home.png")).toBeNull();
  });

  it("a partial run after a failed one sends the recovery mail", async () => {
    const run = await runAgainstRepo({
      m: model(),
      llm: true,
      draw: async () => "no svg here",
      driftState: { live: { failingSince: "2026-11-24T03:00:00.000Z" } },
    });
    expect(run.run.status).toBe("partial");
    expect(run.mails.map((m) => m.subject)).toEqual(["[Tenant documentation] The tenant documentation is up to date again"]);
    expect(run.run.driftState).toEqual({ mode: "live", state: { failingSince: null } });
  });

  it("a partial run after a successful one sends no mail and keeps the state", async () => {
    const run = await runAgainstRepo({
      m: model(),
      llm: true,
      draw: async () => "no svg here",
      driftState: { live: { failingSince: null } },
    });
    expect(run.run.status).toBe("partial");
    expect(run.mails).toEqual([]);
    expect(run.run.driftState).toBeUndefined();
  });

  it("builds and commits a missing PDF when the switch goes on, although no page changed", async () => {
    await runAgainstRepo({ m: model() });
    const before = commits().length;
    const run = await runAgainstRepo({ m: model(), pdf: true });
    expect(run.pdfs).toEqual(["2026-11-25"]);
    expect(commits()).toHaveLength(before + 1);
    // The start page gains its PDF line (start page spec 12).
    expect(commits()[0]).toBe("Tenant documentation: 1 page changed (Tenant Documentation)");
    expect(show("Tenant-Documentation/tenant-documentation.pdf")?.subarray(0, 5).toString()).toBe("%PDF-");
  });

  it("commits a tenant without P2 through the real reader, with PIM marked not available", async () => {
    // Every read answers an empty body; the PIM policy read is refused for the licence, and the tenant holds no plans.
    const graphFetch = async (endpoint: string) => {
      if (endpoint.startsWith("/policies/roleManagementPolicies")) {
        throw new GraphApiError(403, { error: { code: "AadPremiumLicenseRequired", message: "P2 required" } });
      }
      if (endpoint === "/organization?$select=assignedPlans") {
        return new Response(JSON.stringify({ value: [{ assignedPlans: [] }] }), { status: 200 });
      }
      return new Response(JSON.stringify({ value: [] }), { status: 200 });
    };
    const labels: unknown[] = [];
    const models: TenantDocModel[] = [];
    const publisher = {
      ...filePublisher,
      commitAndPush: (args: { tenantLabel?: unknown }) => {
        labels.push(args.tenantLabel);
        return filePublisher.commitAndPush(args);
      },
    };
    const run = await runAgainstRepo({
      m: model(),
      loadEngine: () => ({
        readTenantDocumentation: async (input: Parameters<typeof readTenantDocumentation>[0]) => {
          const read = await readTenantDocumentation({ ...input, graphFetch });
          models.push(read);
          return read;
        },
        ...BUNDLE,
      }),
      publisher,
      context: { idemflowUrl: "https://idemflow.contoso.test/" },
    });
    expect(run.run.status).toBe("success");
    expect(run.run.actions.some((r) => r.result === "failed")).toBe(false);
    const pim = show("Tenant-Documentation/PIM-Tier-Compliance.md")?.toString();
    expect(pim).toContain("Not available: Entra ID P2 missing");
    // The IDemFlow URL setting reaches the renderer, without its trailing slash.
    expect(pim).toContain("[IDemFlow → More tools → PIM Overview](https://idemflow.contoso.test/tiering/pim)");
    // The 401 message of a push names the home tenant as the home page does; the organization read failed, so the label (visuals spec 24)
    expect(labels).toEqual([`Contoso (${TENANT})`]);
    // Status words carry their emoji in the Markdown renderer only: the model, and so the PDF, holds none (visuals spec 11)
    expect(JSON.stringify(models[0])).not.toMatch(/\p{Extended_Pictographic}/u);
  });

  it("pushes with an Azure DevOps token acquired after the drawing, not the clone's", async () => {
    let n = 0;
    const pushed: unknown[] = [];
    const publisher = {
      ...filePublisher,
      commitAndPush: (args: { token?: unknown }) => {
        pushed.push(args.token);
        return filePublisher.commitAndPush(args);
      },
    };
    const run = await runAgainstRepo({ m: model(), publisher, context: { acquireToken: async (resource: string) => `${resource}#${++n}` } });
    expect(run.run.status).toBe("success");
    expect(pushed).toEqual(["499b84ac-1321-427f-aa17-267ca6975798#2"]);
  });

  it("runs with Foundry and the PDF off without loading the picture or PDF module", async () => {
    // Stands in for a host where the native renderer or jsPDF cannot load; the badges then fall back to words.
    const Module = require("node:module");
    const load = Module._load;
    Module._load = function (request: string, ...rest: unknown[]) {
      if (/tenant-docs-(pictures|pdf)/.test(request)) throw new Error(`${request} must not be loaded`);
      return load.call(this, request, ...rest);
    };
    try {
      const { context } = makeContext();
      const run: Run = await runTenantDocumentation({
        actionStep: ACTION_STEP, parameters: { ...LIVE_PARAMS, repositoryUrl: repoUrl }, token: TOKEN, mode: "live", context,
        loadEngine: engineWith(model()), publisher: filePublisher, now: NOW,
      });
      expect(run.status).toBe("success");
    } finally {
      Module._load = load;
    }
  });

  it("redraws a picture whose file is no PNG although its hash is in the manifest", async () => {
    await runAgainstRepo({ m: model(), llm: true });
    commitForeign("Tenant-Documentation/.attachments/auth-methods.png", "version https://git-lfs.github.com/spec/v1\noid sha256:00\nsize 1\n");
    const run = await runAgainstRepo({ m: model(), llm: true, pdf: true });
    expect(run.run.status).toBe("success");
    expect(run.drawn).toEqual(["Authentication Methods"]);
    expect(show("Tenant-Documentation/.attachments/auth-methods.png")?.subarray(1, 4).toString()).toBe("PNG");
  });

  it("names the cause when the Foundry token cannot be had, asking for it once", async () => {
    const asked: string[] = [];
    const run = await runAgainstRepo({
      m: model(),
      llm: true,
      context: {
        acquireToken: async (resource: string) => {
          asked.push(resource);
          if (resource === "https://ai.azure.com") throw new Error("ManagedIdentityCredential: no identity is assigned to this resource");
          return `token-for-${resource}`;
        },
      },
    });
    expect(run.run.status).toBe("partial");
    expect(run.drawn).toEqual([]);
    const failed = run.run.actions.filter((r) => r.result === "failed");
    expect(failed).toHaveLength(3);
    expect(failed.every((r) => r.error?.includes("no identity is assigned to this resource"))).toBe(true);
    expect(asked.filter((r) => r === "https://ai.azure.com")).toHaveLength(1);
  });

  it("removes the PDF and the pictures when they are switched off", async () => {
    await runAgainstRepo({ m: model(), llm: true, pdf: true });
    const run = await runAgainstRepo({ m: model() });
    expect(run.run.status).toBe("success");
    expect(show("Tenant-Documentation/tenant-documentation.pdf")).toBeNull();
    expect(show("Tenant-Documentation/.attachments/home.png")).toBeNull();
    expect(show("Tenant-Documentation/Authentication-Methods.md")?.toString()).not.toContain("illustration");
  });

  it("commits the policy subpage, its .order and its diagram, Dry Run reporting it first, then nothing on an unchanged run", async () => {
    const dry = await runAgainstRepo({ m: caModel(), mode: "dry-run" });
    expect(dry.run.status).toBe("success");
    expect(commits()).toEqual(["seed"]);
    // Drawn in Dry Run too (visuals spec 36), so the preview names the subpage.
    expect(dry.run.actions.map((r) => r.action)).toEqual([
      "Would commit version 1, changing 5 pages: Tenant Documentation, Authentication Methods, PIM, Conditional Access, CA001 Require MFA",
    ]);

    const first = await runAgainstRepo({ m: caModel(), pdf: true });
    expect(first.run.status).toBe("success");
    expect(commits()[0]).toBe("Tenant documentation: 5 pages changed (Tenant Documentation, Authentication Methods, PIM, Conditional Access, CA001 Require MFA)");
    const sub = show("Tenant-Documentation/Conditional-Access/CA001-Require-MFA.md")?.toString();
    expect(sub).toContain(`../.attachments/ca-${POLICY_ID}.png`);
    expect(sub).not.toContain("Diagram could not be drawn.");
    expect(show("Tenant-Documentation/Conditional-Access/.order")?.toString()).toBe("CA001-Require-MFA\n");
    const png = show(`Tenant-Documentation/.attachments/ca-${POLICY_ID}.png`);
    expect(png?.subarray(1, 4).toString()).toBe("PNG");
    expect(png?.readUInt32BE(16)).toBe(1200);
    // No SVG of a diagram is committed (visuals spec 15).
    expect(show(`Tenant-Documentation/.attachments/ca-${POLICY_ID}.svg`)).toBeNull();
    const manifest = JSON.parse(show("Tenant-Documentation/.idemflow-manifest.json")!.toString());
    expect(manifest.layoutVersion).toBe(TENANT_DOC_LAYOUT_VERSION);

    const second = await runAgainstRepo({ m: caModel(), pdf: true });
    expect(second.run.status).toBe("success");
    expect(second.pdfs).toEqual([]);
    expect(second.run.actions.map((r) => r.action)).toEqual(["No change since the last run"]);
    expect(commits()).toHaveLength(2);
  });

  it("commits every diagram part and names the subpage when only a part of its diagram changed", async () => {
    await runAgainstRepo({ m: caModel(), loadEngine: engineWith(caModel(), { renderTenantDocDiagram: twoPartDiagram() }) });
    expect(show(`Tenant-Documentation/.attachments/ca-${POLICY_ID}.png`)?.subarray(1, 4).toString()).toBe("PNG");
    expect(show(`Tenant-Documentation/.attachments/ca-${POLICY_ID}-2.png`)?.subarray(1, 4).toString()).toBe("PNG");
    expect(show(`Tenant-Documentation/Conditional-Access/CA001-Require-MFA.md`)?.toString()).toContain(`../.attachments/ca-${POLICY_ID}-2.png`);

    await runAgainstRepo({ m: caModel(), loadEngine: engineWith(caModel(), { renderTenantDocDiagram: twoPartDiagram("#fee2e2") }) });
    expect(commits()[0]).toBe("Tenant documentation: 1 page changed (CA001 Require MFA)");
  });

  it("names at most 10 changed pages, then how many more, in the Dry Run row and the commit message", async () => {
    // model() plus nine pages: twelve changed pages on the first run (visuals spec 57).
    const many = () => {
      const m = model();
      for (let i = 1; i <= 9; i++) m.pages.push({ id: `extra-${i}`, title: `Extra ${i}`, fileName: `Extra-${i}`, status: "In sync", blocks: [] });
      return m;
    };
    const named = "Tenant Documentation, Authentication Methods, PIM, Extra 1, Extra 2, Extra 3, Extra 4, Extra 5, Extra 6, Extra 7, +2 more";
    const dry = await runAgainstRepo({ m: many(), mode: "dry-run" });
    expect(dry.run.actions.map((r) => r.action)).toEqual([`Would commit version 1, changing 12 pages: ${named}`]);
    await runAgainstRepo({ m: many() });
    expect(commits()[0]).toBe(`Tenant documentation: 12 pages changed (${named})`);
  });

  it("names a new page layout in the commit message when the stored layout version differs", async () => {
    await runAgainstRepo({ m: caModel() });
    commitForeign(
      "Tenant-Documentation/.idemflow-manifest.json",
      `${JSON.stringify({ generator: "IDemFlow", layoutVersion: TENANT_DOC_LAYOUT_VERSION - 1, pictures: {} }, null, 2)}\n`,
    );
    const run = await runAgainstRepo({ m: caModel() });
    expect(run.run.status).toBe("success");
    expect(commits()[0]).toBe("Tenant documentation: new page layout (IDemFlow 9.9.9)");
  });

  it("a diagram that cannot be drawn leaves its subpage with the text twin and the placeholder, and ends partial", async () => {
    await runAgainstRepo({ m: caModel() });
    const run = await runAgainstRepo({
      m: caModel(),
      loadEngine: engineWith(caModel(), {
        renderTenantDocDiagram: () => {
          throw new Error("The layout cannot place this policy.");
        },
      }),
    });
    expect(run.run.status).toBe("partial");
    expect(run.run.actions.find((r) => r.result === "failed")).toMatchObject({
      resourceName: "CA001 Require MFA",
      resourceIdentifier: "diagram",
      action: "Draw the diagram",
      error: "The diagram could not be drawn: The layout cannot place this policy.",
    });
    const sub = show("Tenant-Documentation/Conditional-Access/CA001-Require-MFA.md")?.toString();
    expect(sub).toContain("Diagram could not be drawn.");
    expect(sub).toContain("Policy facts");
    expect(show(`Tenant-Documentation/.attachments/ca-${POLICY_ID}.png`)).toBeNull();
    expect(commits()[0]).toBe("Tenant documentation: 1 page changed (CA001 Require MFA)");
  });

  it("refuses a folder that holds pages IDemFlow did not write, deleting nothing", async () => {
    const seed = mkdtempSync(join(dir, "foreign-"));
    git(["clone", "--quiet", bare, seed]);
    execFileSync("sh", ["-c", "mkdir Tenant-Documentation && echo mine > Tenant-Documentation/Notes.md"], { cwd: seed });
    git(["add", "."], seed);
    git(["commit", "--quiet", "-m", "foreign"], seed);
    git(["push", "--quiet", "origin", "HEAD:refs/heads/wikiMain"], seed);
    const run = await runAgainstRepo({ m: model() });
    expect(run.run.status).toBe("failed");
    expect(run.run.actions[0].error).toContain("holds pages IDemFlow did not write");
    expect(show("Tenant-Documentation/Notes.md")?.toString()).toBe("mine\n");
  });
});

/** The manifest at the default branch */
function manifestAtHead() {
  return JSON.parse(show("Tenant-Documentation/.idemflow-manifest.json")!.toString());
}

const LATER = new Date("2026-12-02T03:00:00Z");

describe("runTenantDocumentation — start page (start page spec)", () => {
  beforeEach(() => freshRepository());

  it("stamps version 1 on the first commit, keeps version and date on an unchanged run, bumps both on a change", async () => {
    await runAgainstRepo({ m: model(), pdf: true });
    expect(manifestAtHead()).toMatchObject({ version: 1, changedOn: "2026-11-25" });
    const home = show("Tenant-Documentation.md")!.toString();
    expect(home).toContain("| Version | 1 |");
    expect(home).toContain("| As of | 2026-11-25 |");

    // A week later, nothing changed: no commit, and the start page still says version 1 of 2026-11-25 (spec 24, 27).
    const same = await runAgainstRepo({ m: model(), pdf: true, now: LATER });
    expect(same.run.actions.map((r) => r.action)).toEqual(["No change since the last run"]);
    expect(same.pdfs).toEqual([]);
    expect(manifestAtHead()).toMatchObject({ version: 1, changedOn: "2026-11-25" });

    const changed = await runAgainstRepo({ m: model("Changed."), pdf: true, now: LATER });
    expect(changed.run.status).toBe("success");
    // The new number alone names no page: only the page whose content changed is listed.
    expect(commits()[0]).toBe("Tenant documentation: 1 page changed (Authentication Methods)");
    expect(manifestAtHead()).toMatchObject({ version: 2, changedOn: "2026-12-02" });
    expect(show("Tenant-Documentation.md")!.toString()).toContain("| Version | 2 |");
    expect(changed.pdfs).toEqual(["2026-12-02"]);
    expect(changed.pdfVersions).toEqual([2]);
  });

  it("starts at version 1 when the manifest holds no version, and the Dry Run row names the version a Live run would commit", async () => {
    await runAgainstRepo({ m: model() });
    commitForeign(
      "Tenant-Documentation/.idemflow-manifest.json",
      `${JSON.stringify({ generator: "IDemFlow", layoutVersion: TENANT_DOC_LAYOUT_VERSION, pictures: {} }, null, 2)}\n`,
    );
    const dry = await runAgainstRepo({ m: model(), mode: "dry-run", now: LATER });
    expect(dry.run.actions.map((r) => r.action)).toEqual(["Would commit version 1, changing 1 page: Tenant Documentation"]);
    await runAgainstRepo({ m: model(), now: LATER });
    expect(manifestAtHead()).toMatchObject({ version: 1, changedOn: "2026-12-02" });
  });

  it("writes the root README.md only with startPage on, lists it as the home page, and never deletes it", async () => {
    await runAgainstRepo({ m: model() });
    expect(show("README.md")).toBeNull();

    const on = await runAgainstRepo({ m: model(), params: { startPage: true }, now: LATER });
    expect(on.run.status).toBe("success");
    // A README-only change names the home page, never "only the bookkeeping files" (spec 31), and is a new version (spec 25).
    expect(commits()[0]).toBe("Tenant documentation: 1 page changed (Tenant Documentation)");
    const readme = show("README.md")!.toString();
    expect(readme).toContain("| Version | 2 |");
    // Links from the root reach into the folder (spec 5).
    expect(readme).toContain("Tenant-Documentation/Authentication-Methods.md");
    expect(show("Home.md")?.toString()).toBe("# Wiki\n");

    // Switched off: the README stays as last written, also through a later change (spec 4).
    await runAgainstRepo({ m: model("Changed."), now: LATER });
    expect(show("README.md")?.toString()).toBe(readme);
  });

  it("never writes a root README.md into an Azure DevOps project wiki", async () => {
    freshRepository("wikiMain", "docs.wiki");
    const run = await runAgainstRepo({ m: model(), params: { startPage: true } });
    expect(run.run.status).toBe("success");
    expect(show("README.md")).toBeNull();
    expect(show("Tenant-Documentation.md")?.toString()).toContain("| Version | 1 |");
  });

  it("commits one badge per distinct status and shows them on the start page only", async () => {
    await runAgainstRepo({ m: model() });
    const badge = show("Tenant-Documentation/.attachments/status-in-sync.png");
    expect(badge?.subarray(1, 4).toString()).toBe("PNG");
    expect(badge?.readUInt32BE(20)).toBe(40);
    expect(show("Tenant-Documentation/.attachments/status-not-available-entra-id-p2-missing.png")?.subarray(1, 4).toString()).toBe("PNG");
    expect(show("Tenant-Documentation.md")?.toString()).toContain('<img src="./Tenant-Documentation/.attachments/status-in-sync.png" height="20" alt="In sync">');
  });

  it("falls back to the emoji and word when a badge cannot be drawn, without failing the run", async () => {
    const run = await runAgainstRepo({
      m: model(),
      loadEngine: engineWith(model(), {
        statusBadgeSvg: () => {
          throw new Error("no badge");
        },
      }),
    });
    expect(run.run.status).toBe("success");
    expect(run.run.actions.some((r) => r.result === "failed")).toBe(false);
    expect(show("Tenant-Documentation/.attachments/status-in-sync.png")).toBeNull();
    expect(show("Tenant-Documentation.md")?.toString()).toContain("| ✅ In sync |");
  });

  /** A PNG as the uploaded logo, and the context seam that hands it to the run as readStoredLogo would */
  const PNG = realPictures.svgToPng('<svg xmlns="http://www.w3.org/2000/svg" width="20" height="10"><rect width="20" height="10" fill="#1e40af"/></svg>', { width: 20 });
  const logoContext = (stored: Record<string, unknown>) => ({ customerLogo: { read: () => stored, altText: "Contoso" } });
  const LOGO_CONTEXT = logoContext({ status: "ok", bytes: PNG, kind: "png", contentType: "image/png", width: 20, height: 10 });

  it("commits the stored logo, shows it on the start page and builds it into the PDF", async () => {
    const run = await runAgainstRepo({ m: model(), pdf: true, context: LOGO_CONTEXT, params: { startPage: true } });
    expect(run.run.status).toBe("success");
    expect(show("Tenant-Documentation/.attachments/logo.png")?.equals(PNG)).toBe(true);
    expect(show("README.md")?.toString()).toContain('<p align="center"><img src="./Tenant-Documentation/.attachments/logo.png" height="80" alt="Contoso"></p>');
    expect(run.pdfOptions[0]).toMatchObject({
      logo: PNG,
      customerName: "Contoso",
      facts: expect.arrayContaining([["Version", "1"], ["As of", "2026-11-25"]]),
    });
  });

  it("keeps the committed logo and adds a warning row when the stored file is unreadable", async () => {
    await runAgainstRepo({ m: model(), context: LOGO_CONTEXT });
    const before = commits().length;

    const run = await runAgainstRepo({ m: model(), context: logoContext({ status: "unreadable", reason: "the file could not be read (EIO)" }), now: LATER });
    expect(run.run.status).toBe("success");
    expect(run.run.actions.find((r) => r.resourceName === "Customer logo")).toMatchObject({
      resourceIdentifier: "Settings → Notifications & Communication → Appearance",
      result: "failed",
      error: "The customer logo could not be read: the file could not be read (EIO); the logo committed earlier stays.",
    });
    expect(run.run.actions.map((r) => r.action)).toContain("No change since the last run");
    expect(commits()).toHaveLength(before);
    expect(show("Tenant-Documentation/.attachments/logo.png")?.equals(PNG)).toBe(true);
  });

  it("drops the committed logo when none is stored, without a warning", async () => {
    await runAgainstRepo({ m: model(), context: LOGO_CONTEXT });
    const run = await runAgainstRepo({ m: model(), context: logoContext({ status: "absent" }) });
    expect(run.run.actions.some((r) => r.resourceName === "Customer logo")).toBe(false);
    expect(show("Tenant-Documentation/.attachments/logo.png")).toBeNull();
    expect(commits()[0]).toBe("Tenant documentation: 1 page changed (Tenant Documentation)");
  });
});

describe("runTenantDocumentation — GitHub against a bare repository", () => {
  beforeEach(() => freshRepository("main"));
  const githubPublisher = publisherFor("github");

  it("commits the README layout to the default branch with the App's token, fetched again for the push", async () => {
    git(["--git-dir", bare, "branch", "other", "main"]);
    const other = git(["--git-dir", bare, "rev-parse", "other"]);
    const pushed: unknown[] = [];
    const publisher = {
      ...githubPublisher,
      commitAndPush: (args: { token?: unknown }) => {
        pushed.push(args.token);
        return githubPublisher.commitAndPush(args);
      },
    };
    const first = await runAgainstRepo({ m: model(), publisher, params: { branch: "" } });
    expect(first.run.status).toBe("success");
    expect(first.tokens).toEqual(["github:test/test", "github:test/test"]);
    expect(pushed).toEqual([GITHUB_TOKEN]);
    expect(commits()[0]).toBe("Tenant documentation: 3 pages changed (Tenant Documentation, Authentication Methods, PIM)");
    expect(first.run.actions).toEqual([expect.objectContaining({ resourceName: "Repository", resourceIdentifier: "main", result: "success" })]);
    const home = show("Tenant-Documentation/README.md")?.toString();
    expect(home).toContain("| Generated by | IDemFlow 9.9.9 |");
    expect(home).toContain("./Authentication-Methods.md");
    expect(show("Tenant-Documentation/PIM.md")?.toString()).toContain("Not available: Entra ID P2 missing");
    expect(show("Tenant-Documentation.md")).toBeNull();
    expect(show("Tenant-Documentation/.order")).toBeNull();
    expect(git(["--git-dir", bare, "rev-parse", "other"])).toBe(other);
    expect(JSON.stringify(first.run)).not.toContain(GITHUB_TOKEN);

    // The page paths map back to titles on GitHub too: an unchanged run commits nothing.
    const second = await runAgainstRepo({ m: model(), publisher: githubPublisher, params: { branch: "" } });
    expect(second.run.actions.map((r) => r.action)).toEqual(["No change since the last run"]);
  });

  it("replaces a hand-written root README.md with the start page, linking into the folder (start page spec 2, 5)", async () => {
    commitForeign("README.md", "# Our docs\n");
    const run = await runAgainstRepo({ m: model(), publisher: githubPublisher, params: { branch: "", startPage: true } });
    expect(run.run.status).toBe("success");
    const readme = show("README.md")!.toString();
    expect(readme).toContain("[Authentication Methods](./Tenant-Documentation/Authentication-Methods.md)");
    expect(readme).toContain('<img src="./Tenant-Documentation/.attachments/status-in-sync.png"');
    // The folder's own home page is the same page, linked from inside the folder.
    expect(show("Tenant-Documentation/README.md")?.toString()).toContain("./Authentication-Methods.md");
  });

  it("fails with the bypass hint when branch protection declines the push, mailing once without the token (GitHub spec 21)", async () => {
    const hook = join(bare, "hooks", "pre-receive");
    writeFileSync(hook, '#!/bin/sh\necho "error: GH006: Protected branch update failed for refs/heads/main." >&2\nexit 1\n');
    chmodSync(hook, 0o755);
    const run = await runAgainstRepo({ m: model(), publisher: githubPublisher, params: { branch: "" } });
    expect(run.run.status).toBe("failed");
    expect(run.run.actions[0]).toMatchObject({
      resourceName: "Repository",
      action: "Publish the documentation",
      error: "The branch is protected. Add the GitHub App to the bypass list, or choose a branch of its own.",
    });
    expect(run.mails).toHaveLength(1);
    expect(JSON.stringify([run.run, run.mails])).not.toContain(GITHUB_TOKEN);
    expect(commits()).toEqual(["seed"]);
  });

  it("fails with the permission hint when GitHub refuses the push, mailing once without the token (GitHub spec 20)", async () => {
    // A local remote cannot answer HTTP 403; the publisher's own tests map git's text to this hint.
    const hint = "The GitHub App needs the repository permission Contents: Read and write.";
    const publisher = {
      ...githubPublisher,
      commitAndPush: async () => {
        throw new realPublisher.TargetError(hint);
      },
    };
    const run = await runAgainstRepo({ m: model(), publisher, params: { branch: "" } });
    expect(run.run.status).toBe("failed");
    expect(run.run.actions[0]).toMatchObject({ resourceName: "Repository", action: "Publish the documentation", error: hint });
    expect(run.mails).toHaveLength(1);
    expect(JSON.stringify([run.run, run.mails])).not.toContain(GITHUB_TOKEN);
  });
});

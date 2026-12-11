/**
 * The line under a Tenant Documentation job's repository URL field: which
 * platform the URL's host names and how the job signs in to it (GitHub spec
 * 6, 16b). Only the host and a github.com wiki path are judged here; the
 * backend checks the whole URL when the job is saved and at every run.
 */
export function repositoryTargetHint(url: string, githubAppConfigured: boolean): string | null {
  let host: string;
  let pathname: string;
  try {
    const parsed = new URL(url.trim());
    if (parsed.protocol !== "https:") return null;
    host = parsed.hostname;
    pathname = parsed.pathname;
  } catch {
    return null; // empty or not yet a URL: nothing to say
  }
  if (host === "dev.azure.com" || host.endsWith(".visualstudio.com")) return "Azure DevOps, signed in as the backend identity";
  if (host === "github.com") {
    // Same pattern as the backend's wiki refusal (GitHub spec 4).
    if (/^\/[^/]+\/[^/]+\.wiki(\.git)?$/.test(pathname)) {
      return "The GitHub wiki is not supported; use a repository: https://github.com/<owner>/<repo>.";
    }
    return githubAppConfigured ? "GitHub, signed in as the GitHub App from Settings" : "GitHub: set up the GitHub App in Settings first";
  }
  return null;
}

/**
 * Whether the repository URL names an Azure DevOps project wiki (its
 * repository name ends in ".wiki", with or without ".git", in any case). Its
 * home page already is the start page, so the job's "start page" parameter
 * is not offered for it (start page spec 3); the backend ignores it there too.
 */
export function isAzureDevOpsProjectWiki(url: string): boolean {
  try {
    const parsed = new URL(url.trim());
    const azureDevOps = parsed.hostname === "dev.azure.com" || parsed.hostname.endsWith(".visualstudio.com");
    return azureDevOps && /\.wiki(\.git)?$/i.test(parsed.pathname.replace(/\/+$/, ""));
  } catch {
    return false;
  }
}

/**
 * Who draws a Tenant Documentation job's illustrations: the stored value,
 * "off" when none is stored. Mirrors illustrationProvider in
 * tenant-docs-publisher.cjs, which the backend runs (Anthropic key spec 3).
 */
export function illustrationProvider(params: Record<string, unknown>): string {
  return String(params.illustrations || "off");
}

/**
 * Whether a job page leaves a parameter out because it belongs to the
 * illustration provider not chosen; its value stays stored (Anthropic key
 * spec 4).
 */
export function isOtherProvidersParameter(key: string, params: Record<string, unknown>): boolean {
  const provider = illustrationProvider(params);
  if (key === "foundryEndpoint" || key === "foundryDeployment" || key === "foundryAuth") return provider !== "foundry";
  if (key === "anthropicModel") return provider !== "anthropic";
  return false;
}

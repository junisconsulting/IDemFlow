import { describe, it, expect } from "vitest";
import { illustrationProvider, isAzureDevOpsProjectWiki, isOtherProvidersParameter, repositoryTargetHint } from "./tenantDocTarget";

describe("repositoryTargetHint", () => {
  it.each([
    ["https://dev.azure.com/contoso/docs/_git/docs.wiki", true, "Azure DevOps, signed in as the backend identity"],
    ["https://contoso.visualstudio.com/docs/_git/docs", false, "Azure DevOps, signed in as the backend identity"],
    ["https://github.com/contoso/docs", true, "GitHub, signed in as the GitHub App from Settings"],
    ["https://github.com/contoso/docs.git", false, "GitHub: set up the GitHub App in Settings first"],
    ["https://github.com/contoso/docs.wiki", true, "The GitHub wiki is not supported; use a repository: https://github.com/<owner>/<repo>."],
    ["https://github.com/contoso/docs.wiki.git", false, "The GitHub wiki is not supported; use a repository: https://github.com/<owner>/<repo>."],
  ])("names the platform and sign-in of %s", (url, configured, hint) => {
    expect(repositoryTargetHint(url, configured)).toBe(hint);
  });

  it.each(["", "   ", "github.com/contoso/docs", "http://github.com/contoso/docs", "https://gitlab.com/contoso/docs", "https://github.com.evil.example/x/y"])(
    "says nothing for %j",
    (url) => {
      expect(repositoryTargetHint(url, true)).toBeNull();
    },
  );
});

describe("isAzureDevOpsProjectWiki", () => {
  it.each([
    ["https://dev.azure.com/contoso/docs/_git/docs.wiki", true],
    ["https://dev.azure.com/contoso/docs/_git/Docs.Wiki.git", true],
    ["https://contoso.visualstudio.com/docs/_git/docs.wiki", true],
    ["https://dev.azure.com/contoso/docs/_git/docs", false],
    ["https://github.com/contoso/docs.wiki", false],
    ["", false],
    ["not a url", false],
  ])("%j → %s", (url, wiki) => {
    expect(isAzureDevOpsProjectWiki(url)).toBe(wiki);
  });
});

describe("illustrationProvider and isOtherProvidersParameter (Anthropic key spec 3, 4)", () => {
  const foundryFields = { illustrations: "foundry", foundryEndpoint: "https://res.services.ai.azure.com", foundryDeployment: "claude" };

  it("reads the stored choice, and a missing one as off", () => {
    expect(illustrationProvider(foundryFields)).toBe("foundry");
    expect(illustrationProvider({ ...foundryFields, illustrations: "" })).toBe("off");
    expect(illustrationProvider({ foundryEndpoint: foundryFields.foundryEndpoint, foundryDeployment: "claude" })).toBe("off");
    expect(illustrationProvider({})).toBe("off");
    expect(illustrationProvider({ ...foundryFields, illustrations: "anthropic" })).toBe("anthropic");
  });

  it("leaves out the fields of the provider not chosen", () => {
    expect(isOtherProvidersParameter("anthropicModel", foundryFields)).toBe(true);
    expect(isOtherProvidersParameter("foundryEndpoint", foundryFields)).toBe(false);
    expect(isOtherProvidersParameter("foundryDeployment", { illustrations: "anthropic" })).toBe(true);
    expect(isOtherProvidersParameter("anthropicModel", { illustrations: "anthropic" })).toBe(false);
    // The Foundry authentication shows with Foundry only (Foundry key spec 6).
    expect(isOtherProvidersParameter("foundryAuth", foundryFields)).toBe(false);
    expect(isOtherProvidersParameter("foundryAuth", { illustrations: "anthropic" })).toBe(true);
    expect(isOtherProvidersParameter("foundryAuth", {})).toBe(true);
    expect(isOtherProvidersParameter("foundryEndpoint", { illustrations: "off" })).toBe(true);
    expect(isOtherProvidersParameter("repositoryUrl", { illustrations: "off" })).toBe(false);
  });
});

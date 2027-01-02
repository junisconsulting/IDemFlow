/**
 * Tenant documentation: page model, Markdown and LLM input.
 *
 * Driven through `readTenantDocumentation` with a fake Graph, so the
 * verify engine, the getByIds name read, the page model and the renderer
 * are exercised together the way the backend runs them. The pages must be
 * byte-identical for the same tenant (a commit happens only on change),
 * carry no timestamp, escape tenant text, and the LLM input must carry no
 * name, id or UPN.
 */
import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { readTenantDocumentation, renderTenantDocumentation, tenantDocPagePaths } from "@/lib/baselines/backendEntry";
import {
  buildTenantDocModel,
  customerNameOf,
  startPageFacts,
  wikiFileName,
  type TenantDocModel,
} from "@/lib/baselines/tenantDocumentation/model";
import type { UnifiedCategoryDriftEntry } from "@/lib/baselines/verifyAllCategories";
import { escapeMarkdown, TENANT_DOC_LAYOUT_VERSION } from "@/lib/baselines/tenantDocumentation/markdown";
import { GraphApiError } from "@/lib/errors";
import type { GraphFetch } from "@/lib/graph/executeGraphFetch";

const TENANT_ID = "11111111-1111-4111-8111-111111111111";
const BANNED_PASSWORD = "contoso-secret-word";
const BREAK_GLASS = "22222222-2222-4222-8222-222222222222";
const EXCLUDED_GROUP = "33333333-3333-4333-8333-333333333333";
const MISSING_USER = "44444444-4444-4444-8444-444444444444";
const GLOBAL_ADMIN_ROLE = "62e90394-69f5-4237-9190-012177145e10";
const POLICY_NAME = "CA001 Block | legacy *auth* <now>";

/** Two CA policies, Graph's timestamps included (they must never render). */
const caPolicies = [
  {
    id: "aaaaaaaa-0000-4000-8000-000000000001",
    displayName: POLICY_NAME,
    state: "enabled",
    createdDateTime: "2026-01-02T03:04:05Z",
    modifiedDateTime: "2026-02-03T04:05:06Z",
    conditions: {
      users: {
        includeUsers: ["All"],
        excludeUsers: [BREAK_GLASS, MISSING_USER],
        excludeGroups: [EXCLUDED_GROUP],
        includeRoles: [GLOBAL_ADMIN_ROLE],
      },
      applications: { includeApplications: ["All"] },
      clientAppTypes: ["exchangeActiveSync", "other"],
    },
    grantControls: { operator: "OR", builtInControls: ["block"] },
    sessionControls: null,
  },
  {
    id: "aaaaaaaa-0000-4000-8000-000000000002",
    displayName: "CA002 Require MFA",
    state: "enabledForReportingButNotEnforced",
    createdDateTime: "2026-01-02T03:04:05Z",
    modifiedDateTime: null,
    conditions: { users: { includeUsers: ["All"] }, applications: { includeApplications: ["All"] } },
    grantControls: {
      operator: "OR",
      builtInControls: [],
      authenticationStrength: { id: "00000000-0000-0000-0000-000000000004", displayName: "Phishing-resistant MFA" },
    },
    sessionControls: { signInFrequency: { value: 4, type: "hours", isEnabled: true } },
  },
];

/** The tenant as Graph answers it; `overrides` swaps one endpoint's answer or error. */
function fakeGraph(overrides: Record<string, unknown | Error> = {}, policies = caPolicies): GraphFetch {
  const bodies: Record<string, unknown> = {
    "/policies/authorizationPolicy": {
      blockMsolPowerShell: false,
      allowInvitesFrom: "adminsAndGuestInviters",
      guestUserRoleId: "2af84b1e-32c8-42b7-82bc-daa82404023b",
      allowEmailVerifiedUsersToJoinOrganization: false,
      // Never set, as DEV read it on 2027-01-02.
      allowUserConsentForRiskyApps: null,
      allowedToUseSSPR: false,
      defaultUserRolePermissions: { allowedToCreateApps: false, allowedToCreateTenants: false, allowedToCreateSecurityGroups: false },
    },
    "/policies/adminConsentRequestPolicy": { isEnabled: true, notifyReviewers: true, remindersEnabled: true },
    // Smart lockout stricter than the posture, beside the custom banned password list no page may show.
    "/groupSettings": {
      value: [
        {
          templateId: "5cf42378-d67d-4f36-ba46-e8b86229381d",
          values: [
            { name: "BannedPasswordList", value: BANNED_PASSWORD },
            { name: "LockoutThreshold", value: "5" },
            { name: "LockoutDurationInSeconds", value: "60" },
          ],
        },
      ],
    },
    "/policies/authenticationMethodsPolicy": {
      reportSuspiciousActivitySettings: { state: "enabled", voiceReportingCode: 0, includeTarget: { id: "all_users", targetType: "group" } },
    },
    "/policies/authenticationMethodsPolicy/authenticationMethodConfigurations/Fido2": {
      state: "enabled",
      isAttestationEnforced: true,
      isSelfServiceRegistrationAllowed: true,
      keyRestrictions: { isEnforced: false, enforcementType: "allow", aaGuids: ["cb69481e-8ff7-4039-93ec-0a2729a154a8"] },
      includeTargets: [{ id: "all_users", targetType: "group" }],
    },
    // A tenant with Entra ID P1, so the password setting is read.
    "/organization?$select=assignedPlans": {
      value: [{ assignedPlans: [{ servicePlanId: "41781fb2-bc02-4b7c-bd55-b576c07bb09d", capabilityStatus: "Enabled" }] }],
    },
    "/policies/authenticationStrengthPolicies/00000000-0000-0000-0000-000000000004": {
      displayName: "Phishing-resistant MFA",
      allowedCombinations: ["windowsHelloForBusiness", "fido2", "x509CertificateMultiFactor"],
      createdDateTime: "2021-01-01T00:00:00Z",
    },
    "/identity/conditionalAccess/policies?$top=999": { value: policies },
    "/identity/conditionalAccess/namedLocations": { value: [] },
    [`/users/${BREAK_GLASS}?$select=id,displayName,userPrincipalName`]: {
      displayName: "Break Glass 1",
      userPrincipalName: "bg1@contoso.example",
    },
    [`/users/${BREAK_GLASS}/transitiveMemberOf?$select=id`]: { value: [{ id: EXCLUDED_GROUP }] },
    "/policies/crossTenantAccessPolicy/default": {
      inboundTrust: { isMfaAccepted: true, isCompliantDeviceAccepted: false, isHybridAzureADJoinedDeviceAccepted: false },
      b2bDirectConnectInbound: {
        usersAndGroups: { accessType: "blocked", targets: [{ target: "AllUsers", targetType: "user" }] },
        applications: { accessType: "blocked", targets: [{ target: "AllApplications", targetType: "application" }] },
      },
    },
    // Never configured, as DEV read it on 2026-12-01: only Microsoft's own identifier URI restriction.
    "/policies/defaultAppManagementPolicy": {
      isEnabled: true,
      applicationRestrictions: {
        passwordCredentials: [],
        keyCredentials: [],
        audiences: null,
        identifierUris: {
          nonDefaultUriAddition: null,
          uriAdditionWithoutUniqueTenantIdentifier: { state: "enabled", restrictForAppsCreatedAfterDateTime: "0001-01-01T00:00:00Z" },
        },
      },
      servicePrincipalRestrictions: { credentials: null, passwordCredentials: [], keyCredentials: [] },
    },
    "/directoryObjects/getByIds": {
      value: [
        { id: BREAK_GLASS, "@odata.type": "#microsoft.graph.user", displayName: "Break Glass 1", userPrincipalName: "bg1@contoso.example" },
        { id: EXCLUDED_GROUP, "@odata.type": "#microsoft.graph.group", displayName: "grp_ca-exclude [bg]" },
      ],
    },
  };
  return async (endpoint) => {
    const path = endpoint.startsWith("/policies/roleManagementPolicies") ? "/policies/roleManagementPolicies" : endpoint;
    const answer = path in overrides ? overrides[path] : path === "/policies/roleManagementPolicies" ? { value: [] } : bodies[path];
    if (answer instanceof Error) throw answer;
    // An auth method the fixture leaves out answers disabled.
    const body = answer ?? (path.includes("authenticationMethodConfigurations") ? { state: "disabled" } : undefined);
    if (body === undefined) throw new GraphApiError(404, { error: { code: "Request_ResourceNotFound", message: path } });
    return new Response(JSON.stringify(body), { status: 200 });
  };
}

/** Read the fake tenant into a model. */
function read(graphFetch: GraphFetch): Promise<TenantDocModel> {
  return readTenantDocumentation({
    token: "unused",
    tenantId: TENANT_ID,
    tenantLabel: "Contoso | Prod",
    version: "9.8.7",
    caConfig: { breakGlassUserIds: [BREAK_GLASS] },
    graphFetch,
  });
}

/** A verify entry built by hand: one resource per status, nothing else the page needs. */
function entry(categoryId: string, statuses: ("matches" | "missing")[]): UnifiedCategoryDriftEntry {
  return {
    categoryId,
    postureId: "balanced",
    result: {
      category: { summary: "s" },
      posture: { displayName: "P", style: "balanced", summary: "s", rationale: "", references: [] },
      totalDriftedProperties: 0,
      resources: statuses.map((status, i) => ({
        resource: { displayName: `R${i}`, desired: {} },
        status,
        driftedProperties: [],
        actual: status === "missing" ? null : {},
        errorMessage: status === "missing" ? "Not found" : undefined,
      })),
    },
  } as unknown as UnifiedCategoryDriftEntry;
}

/** The subpage of one policy, read through the fake tenant (visuals spec 17). */
async function caSubpage(policy: Record<string, unknown>): Promise<string> {
  const files = render(await read(fakeGraph({}, [policy as (typeof caPolicies)[number]])));
  return page(files, `Conditional-Access/${wikiFileName(String(policy.displayName))}`);
}

const FOLDER = "Docs/Tenant-Documentation";
/** The manifest's version and date every render takes (start page spec 24). */
const RUN = { version: 7, changedOn: "2026-11-20" };
/** The Azure DevOps file name of POLICY_NAME: "|", "*", "<" and ">" percent-encoded. */
const CA001_FILE = "CA001-Block-%7C-legacy-%2Aauth%2A-%3Cnow%3E";
/** CA001's lead sentence and list as the Markdown page writes them (CA list spec 1-7). */
const CA001_SUMMARY =
  "This policy blocks access.\n\n" +
  "- Users: All users and role Global Administrator\n" +
  `- Except users: user ${MISSING_USER} (not found in this tenant (deleted, or an ID from elsewhere)), user Break Glass 1 and group grp\\_ca-exclude \\[bg\\]\n` +
  "- Resources: All resources\n" +
  "- Client apps: Exchange ActiveSync clients, Other clients";
const render = (model: TenantDocModel, pictures = {}) => renderTenantDocumentation(model, { ...RUN, folder: FOLDER, pictures });
const page = (files: Record<string, string>, name: string) => files[`${FOLDER}/${name}.md`] ?? "";
const renderGithub = (model: TenantDocModel, pictures = {}) => renderTenantDocumentation(model, { ...RUN, folder: FOLDER, pictures, platform: "github" });

describe("tenant documentation", () => {
  it("renders the same bytes for the same tenant, whatever order Graph lists in", async () => {
    const first = render(await read(fakeGraph()));
    const second = render(await read(fakeGraph({}, [...caPolicies].reverse())));
    expect(second).toEqual(first);
  });

  it("writes the home page, the order files, one page per category and one subpage per CA policy", async () => {
    const files = render(await read(fakeGraph()));
    expect(Object.keys(files).sort()).toEqual(
      [
        `${FOLDER}.md`,
        `${FOLDER}/.order`,
        ...["Tenant-Authorization", "Authentication-Methods", "Authentication-Strength", "Conditional-Access", "PIM-Tier-Compliance", "External-Collaboration", "Application-Policies"].map(
          (f) => `${FOLDER}/${f}.md`,
        ),
        `${FOLDER}/Conditional-Access/.order`,
        `${FOLDER}/Conditional-Access/${CA001_FILE}.md`,
        `${FOLDER}/Conditional-Access/CA002-Require-MFA.md`,
        `${FOLDER}/Conditional-Access/Named-locations.md`,
      ].sort(),
    );
    expect(files[`${FOLDER}/.order`]).toBe(
      "Tenant-Authorization\nAuthentication-Methods\nAuthentication-Strength\nConditional-Access\nPIM-Tier-Compliance\nExternal-Collaboration\nApplication-Policies\n",
    );
    expect(files[`${FOLDER}/Conditional-Access/.order`]).toBe(`${CA001_FILE}\nCA002-Require-MFA\nNamed-locations\n`);
    const home = files[`${FOLDER}.md`];
    expect(home).toContain("\n\n**⚠️ 23 deviations** — 5 of 7 areas deviate from the desired state, 23 settings in total.\n\n");
    expect(home).toContain(`| Tenant ID | ${TENANT_ID} |`);
    expect(home).toContain("| Category | Status | What it covers |");
    expect(home).toContain(
      "| [Conditional Access](./Tenant-Documentation/Conditional-Access.md) | ⚠️ 3 deviations | Verifies your Conditional Access policies against your own desired state and two structural rules. |",
    );
    expect(home).toContain("| [Authentication Strength](./Tenant-Documentation/Authentication-Strength.md) | ✅ In sync |");
    expect(home).toContain("| [PIM Tier Compliance](./Tenant-Documentation/PIM-Tier-Compliance.md) | ❔ Not fully checked |");
    expect(home).toContain("| Generated by | IDemFlow 9.8.7 |");
    expect(home).not.toContain("> ");
  });

  it("marks a drifted restriction's row and lists each drifted entry as its own deviation", async () => {
    const page = render(await read(fakeGraph()))[`${FOLDER}/Application-Policies.md`];
    // The array leaf holds three restrictions; each missing one is its own deviation row.
    expect(page).toMatch(/\| Password and secret policies for applications \(IDemFlow wording\)<br>[^\n]*\| ❌ Drift \|/);
    expect(page).toContain("| applicationRestrictions.passwordCredentials\\[passwordLifetime\\] |");
    expect(page).toContain("| applicationRestrictions.passwordCredentials\\[customPasswordAddition\\] |");
    // Microsoft's own identifier URI restriction is enabled for all apps.
    expect(page).toMatch(/uriAdditionWithoutUniqueTenantIdentifier\.state` \| On \| On \| ✅ Matches \|/);
  });

  it("lists a drifted named restriction once, with its note, however many settings it spans", async () => {
    const credentialAddition = {
      state: "enabled",
      restrictForServicePrincipalsCreatedAfterDateTime: "2026-06-01T00:00:00Z",
      excludePasswordCredentials: false,
      excludeKeyCredentials: false,
    };
    const graph = fakeGraph({
      "/policies/defaultAppManagementPolicy": {
        isEnabled: true,
        applicationRestrictions: {},
        servicePrincipalRestrictions: { credentials: { credentialAddition } },
      },
    });
    const model = await readTenantDocumentation({
      token: "unused",
      graphFetch: graph,
      tenantId: TENANT_ID,
      tenantLabel: "Contoso | Prod",
      caConfig: { breakGlassUserIds: [BREAK_GLASS] },
      activePostures: { "app-policies": "hardened" },
      version: "9.8.7",
    });
    const page = render(model)[`${FOLDER}/Application-Policies.md`];
    const rows = page.split("\n").filter((l) => l.startsWith("| servicePrincipalRestrictions.credentials.credentialAddition |"));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toContain("Applies only to service principals created after 2026-06-01T00:00:00Z.");
  });

  it("puts the do-not-edit note on every page but the start page, and never a timestamp", async () => {
    const files = render(await read(fakeGraph()));
    // The start page says it in its purpose paragraph instead (start page spec 8).
    expect(files[`${FOLDER}.md`]).toContain("do not edit it by hand, the next run overwrites any change.");
    for (const [path, text] of Object.entries(files)) {
      if (path.endsWith(".order")) continue;
      if (path !== `${FOLDER}.md`) expect(text.startsWith("_Generated by IDemFlow. Do not edit")).toBe(true);
      expect(text).not.toMatch(/\d{4}-\d{2}-\d{2}T\d{2}:/);
    }
  });

  it("marks drift with a banner and in the table", async () => {
    const authz = page(render(await read(fakeGraph())), "Tenant-Authorization");
    expect(authz).toContain("> ⚠️ **1 deviation from the desired state.**");
    expect(authz).toContain(
      "## Deviations\n\n| Setting | Desired | Live |\n| --- | --- | --- |\n| Block the legacy MSOnline PowerShell module<br>`blockMsolPowerShell` | Yes | No |\n\n## All settings",
    );
    expect(authz).toContain("| Block the legacy MSOnline PowerShell module<br>`blockMsolPowerShell` | Yes | No | ❌ Drift |");
    expect(authz).toContain("| Guest user access restrictions<br>`guestUserRoleId` | Guest user access is restricted");
    expect(authz).toContain("| Users can register applications<br>`defaultUserRolePermissions.allowedToCreateApps` | No | No | ✅ Matches |");
    // A setting nobody ever set reads null in Graph: the page names the default instead of "null".
    expect(authz).toContain("| Users can consent to risky apps (IDemFlow wording)<br>`allowUserConsentForRiskyApps` | No | No (default) | ✅ Matches |");
  });

  it("marks every setting under a live parent that is missing as drift", async () => {
    const authzWithoutParent = {
      blockMsolPowerShell: true,
      allowInvitesFrom: "adminsAndGuestInviters",
      guestUserRoleId: "2af84b1e-32c8-42b7-82bc-daa82404023b",
      allowEmailVerifiedUsersToJoinOrganization: false,
    };
    const authz = page(render(await read(fakeGraph({ "/policies/authorizationPolicy": authzWithoutParent }))), "Tenant-Authorization");
    expect(authz).toContain("| Users can register applications<br>`defaultUserRolePermissions.allowedToCreateApps` | No | (not set) | ❌ Drift |");
    expect(authz).not.toContain("| (not set) | ✅ Matches |");
  });

  it("escapes tenant text and names CA principals with their ids", async () => {
    const files = render(await read(fakeGraph()));
    const ca = page(files, "Conditional-Access");
    expect(escapeMarkdown(POLICY_NAME)).toBe("CA001 Block \\| legacy \\*auth\\* \\<now\\>");
    expect(ca).toContain(
      `| [${escapeMarkdown(POLICY_NAME)}](./Conditional-Access/CA001-Block-%257C-legacy-%252Aauth%252A-%253Cnow%253E.md) | Enforced | All users (+1 more); Block access |`,
    );
    expect(ca).toContain("| [CA002 Require MFA](./Conditional-Access/CA002-Require-MFA.md) | Report-Only | All users; Authentication strength: Phishing-resistant MFA |");
    const ca001 = page(files, `Conditional-Access/${CA001_FILE}`);
    expect(ca001).toContain(`## ${escapeMarkdown(POLICY_NAME)}\n`);
    // The facts start with the policy id (visuals spec 62) and name what the diagram names (spec 58).
    expect(ca001).toContain(
      "| Field | Value |\n| --- | --- |\n| Policy ID | aaaaaaaa-0000-4000-8000-000000000001 |\n| State | Enforced |\n| Last modified | 2026-02-03 |\n" +
        "| Users: include | User: All users (built-in)<br>Role: Global Administrator |\n" +
        `| Users: exclude | User: ${MISSING_USER} (unresolved: not found in this tenant (deleted, or an ID from elsewhere))<br>` +
        "User: Break Glass 1 (bg1@contoso.example)<br>Group: grp\\_ca-exclude \\[bg\\] |",
    );
  });

  it("records a missing licence as not available instead of a read error", async () => {
    const p2 = new GraphApiError(400, { error: { code: "AadPremiumLicenseRequired", message: "x" } });
    const p1 = new GraphApiError(403, { error: { code: "Authentication_RequestFromNonPremiumTenantOrB2CTenant", message: "x" } });
    const model = await read(fakeGraph({ "/policies/roleManagementPolicies": p2, "/identity/conditionalAccess/policies?$top=999": p1 }));
    expect(model.readErrors).toEqual([]);
    expect(model.pages.find((p) => p.id === "pim-tier-compliance")?.status).toBe("Not available: Entra ID P2 missing");
    expect(model.pages.find((p) => p.id === "conditional-access")?.status).toBe("Not available: Entra ID P1 missing");
    expect(page(render(model), "PIM-Tier-Compliance")).toContain("Not available: Entra ID P2 missing.");
    expect(page(render(model), "PIM-Tier-Compliance")).toContain(
      "> ⛔ **Not available: Entra ID P2 is missing, so the settings that need it could not be read.**",
    );
  });

  it("keeps a page's own status when the licence rules out only one of its settings", async () => {
    // Every other authentication method matches the default posture, so the page is in sync apart from Password.
    const model = await read(
      fakeGraph({
        "/organization?$select=assignedPlans": { value: [{ assignedPlans: [] }] },
        "/policies/authenticationMethodsPolicy/authenticationMethodConfigurations/MicrosoftAuthenticator": { state: "enabled", isSoftwareOathEnabled: false },
        "/policies/authenticationMethodsPolicy/authenticationMethodConfigurations/TemporaryAccessPass": {
          state: "enabled",
          isUsableOnce: false,
          minimumLifetimeInMinutes: 60,
          maximumLifetimeInMinutes: 480,
        },
      }),
    );
    expect(model.readErrors).toEqual([]);
    expect(model.pages.find((p) => p.id === "auth-methods")?.status).toBe("In sync");
    expect(page(render(model), "Authentication-Methods")).toContain("Not available: Entra ID P1 missing");
  });

  it("names the tenant by its organization, and falls back to IDemFlow's label when that read fails", async () => {
    const organization = {
      value: [
        {
          displayName: "Contoso Ltd",
          verifiedDomains: [
            { name: "contoso.example", isDefault: true, isInitial: false },
            { name: "contoso.onmicrosoft.com", isDefault: false, isInitial: true },
          ],
        },
      ],
    };
    const named = await read(fakeGraph({ "/organization?$select=displayName,verifiedDomains": organization }));
    expect(render(named)[`${FOLDER}.md`]).toContain("# Contoso Ltd – Microsoft Entra tenant documentation\n");
    expect(render(named)[`${FOLDER}.md`]).toContain("| Organization | Contoso Ltd |");
    expect(named.tenantName).toBe(`Contoso Ltd (contoso.onmicrosoft.com, tenant ID ${TENANT_ID})`);

    const denied = new GraphApiError(403, { error: { code: "Authorization_RequestDenied", message: "denied" } });
    const fallback = await read(fakeGraph({ "/organization?$select=displayName,verifiedDomains": denied }));
    expect(fallback.readErrors).toEqual([]);
    expect(render(fallback)[`${FOLDER}.md`]).toContain("# Contoso \\| Prod – Microsoft Entra tenant documentation\n");
    expect(render(fallback)[`${FOLDER}.md`]).toContain("| Organization | Unknown |");
  });

  it("names IDemFlow pages instead of their paths, linked only when the IDemFlow URL is set", async () => {
    const model = await read(fakeGraph());
    const plain = render(model);
    for (const files of [plain, renderGithub(model)]) {
      const pim = Object.entries(files).find(([path]) => path.endsWith("/PIM-Tier-Compliance.md"))?.[1] ?? "";
      expect(pim).toContain("fix drift on IDemFlow → More tools → PIM Overview.");
      expect(pim).toContain("Configure PIM via IDemFlow → More tools → PIM Overview.");
      expect(pim).not.toContain("/tiering/pim");
      expect(pim).not.toContain("[IDemFlow");
    }
    expect(page(plain, "Conditional-Access")).toContain("Fix drift on IDemFlow → More tools → CA Audit or in the Microsoft Entra admin center.");

    const linked = renderTenantDocumentation(model, { ...RUN, folder: FOLDER, pictures: {}, idemflowUrl: "https://idemflow.contoso.example" });
    expect(page(linked, "PIM-Tier-Compliance")).toContain(
      "fix drift on [IDemFlow → More tools → PIM Overview](https://idemflow.contoso.example/tiering/pim).",
    );
    expect(page(linked, "Conditional-Access")).toContain("[IDemFlow → More tools → CA Audit](https://idemflow.contoso.example/tiering/ca)");
  });

  it("keeps code spans in IDemFlow's own prose and escapes backticks in tenant text", async () => {
    const strength = page(render(await read(fakeGraph())), "Authentication-Strength");
    expect(strength).toContain("Verifies that the built-in `Phishing-resistant MFA` strength");
    const pim = page(render(await read(fakeGraph())), "PIM-Tier-Compliance");
    expect(pim).toContain("`<tier>.<check-id>`");

    // A tenant-controlled name never becomes Markdown: its backticks stay escaped.
    const ca = page(render(await read(fakeGraph({}, [{ ...caPolicies[1], displayName: "CA003 `code` [x](y)" }]))), "Conditional-Access");
    expect(ca).toContain("| CA003 \\`code\\` \\[x\\](y) |");
  });

  it("turns a failed read and a failed name read into read errors", async () => {
    const denied = new GraphApiError(403, { error: { code: "Authorization_RequestDenied", message: "denied" } });
    const model = await read(fakeGraph({ "/policies/crossTenantAccessPolicy/default": denied, "/directoryObjects/getByIds": denied }));
    expect(model.readErrors.map((e) => [e.category, e.resource])).toEqual([
      ["External Collaboration", "Cross-Tenant Access — Default Configuration"],
      ["Conditional Access", "Names of users and groups"],
    ]);
  });

  it("places the picture, its placeholder or nothing", async () => {
    const files = render(await read(fakeGraph()), { home: "image", "auth-methods": "placeholder" });
    expect(files[`${FOLDER}.md`]).toContain(
      "![Tenant Documentation illustration](./Tenant-Documentation/.attachments/home.png)\n\n_AI-generated; the tables are authoritative._",
    );
    expect(page(files, "Authentication-Methods")).toContain("_Illustration could not be generated._");
    const authz = page(files, "Tenant-Authorization");
    expect(authz).not.toContain("illustration");
    expect(authz).not.toContain("Illustration");
  });

  it("shows each PIM check against the tier's target, live values included", async () => {
    const policy = {
      id: `Directory_${TENANT_ID}_aaaaaaaa-0000-4000-8000-0000000000ff_${GLOBAL_ADMIN_ROLE}`,
      scopeId: "/",
      scopeType: "Directory",
      lastModifiedDateTime: "2026-01-01T00:00:00Z",
      rules: [
        {
          "@odata.type": "#microsoft.graph.unifiedRoleManagementPolicyExpirationRule",
          id: "Expiration_EndUser_Assignment",
          isExpirationRequired: true,
          maximumDuration: "PT8H",
        },
      ],
    };
    const pim = page(render(await read(fakeGraph({ "/policies/roleManagementPolicies": { value: [policy] } }))), "PIM-Tier-Compliance");
    expect(pim).toContain("| Max activation duration | ≤ 2h | 8h (worst) | ❌ Drift |");
    expect(pim).toContain("| PIM T0 roles — path to Global Admin: Max activation duration | ≤ 2h | 8h (worst) |");
    expect(pim).toContain("| Permanent active allowed | Only Break Glass accounts |");
    expect(pim).not.toContain("2026-01-01");
  });

  it("encodes wiki file names", () => {
    expect(wikiFileName("Cross-Tenant Access: Default?")).toBe("Cross%2DTenant-Access%3A-Default%3F");
  });

  it("shows the smart lockout values and never the banned password list beside them", async () => {
    const model = await read(fakeGraph());
    const methods = page(render(model), "Authentication-Methods");
    expect(methods).toContain("| Password protection: Lockout threshold<br>`LockoutThreshold` | 10 | 5 | ✅ Matches |");
    // The whole model: its pages, and what the picture of each page is drawn from.
    expect(JSON.stringify(model)).toContain('"LockoutThreshold":5');
    expect(JSON.stringify(model.pictureInputs)).toContain('"AllowGuestsToBeGroupOwner":false');
    expect(JSON.stringify(model)).not.toContain(BANNED_PASSWORD);
  });

  it("pins the Azure DevOps bytes of the current page layout", async () => {
    const files = render(await read(fakeGraph()), { home: "image", "conditional-access": "image", "auth-methods": "placeholder" });
    // A deliberate change to the Azure DevOps output updates this hash, and one that rewrites every page TENANT_DOC_LAYOUT_VERSION too.
    expect(TENANT_DOC_LAYOUT_VERSION).toBe(7);
    // The PIM page names how many roles the tier data puts into each tier; the weekly tier data refresh changes that count.
    const stable = JSON.stringify(files).replace(/any of the \d+ roles classified/g, "any of the N roles classified");
    expect(createHash("sha256").update(stable).digest("hex")).toBe("a7e11cb85b9f93c238d1ffc5b8627431fa3058e2dd9027d2df664a749b379f56");
    expect(renderTenantDocumentation(await read(fakeGraph()), { ...RUN, folder: FOLDER, pictures: {}, platform: "azure-devops" })).toEqual(
      render(await read(fakeGraph())),
    );
  });

  it("lays the folder out for GitHub: README home page, plain names, no order file", async () => {
    const files = renderGithub(await read(fakeGraph()), { home: "image", "conditional-access": "image" });
    expect(Object.keys(files)).toEqual([
      `${FOLDER}/README.md`,
      ...["Tenant-Authorization", "Authentication-Methods", "Authentication-Strength", "Conditional-Access"].map((f) => `${FOLDER}/${f}.md`),
      `${FOLDER}/Conditional-Access/CA001-Block-legacy-auth-now.md`,
      `${FOLDER}/Conditional-Access/CA002-Require-MFA.md`,
      `${FOLDER}/Conditional-Access/Named-locations.md`,
      ...["PIM-Tier-Compliance", "External-Collaboration", "Application-Policies"].map((f) => `${FOLDER}/${f}.md`),
    ]);
    const home = files[`${FOLDER}/README.md`];
    expect(home).toContain("| [Conditional Access](./Conditional-Access.md) | ⚠️ 3 deviations |");
    expect(files[`${FOLDER}/Conditional-Access.md`]).toContain("](./Conditional-Access/CA001-Block-legacy-auth-now.md) |");
    // The sections inside "All settings" are its sub-headings (visuals spec 51).
    expect(files[`${FOLDER}/Conditional-Access.md`]).toContain("## All settings\n\n### Policies\n");
    expect(home).toContain("![Tenant Documentation illustration](./.attachments/home.png)");
    expect(files[`${FOLDER}/Conditional-Access.md`]).toContain("![Conditional Access illustration](./.attachments/conditional-access.png)");
  });

  it("gives GitHub plain names that never leave the folder, and links that reach them", () => {
    const meta = { tenantLabel: "T", tenantId: TENANT_ID, version: "1" };
    const titles = ["Cross-Tenant Access: Default?", "50% / Users", "Users/Groups", "a\\b #1", "GLOBAL - 200 - GRANT"];
    const model = buildTenantDocModel(titles.map((t) => entry(t, ["matches"])), { objects: new Map() }, meta);
    const files = renderGithub(model);
    expect(Object.keys(files)).toEqual([
      `${FOLDER}/README.md`,
      `${FOLDER}/Cross-Tenant-Access-Default.md`,
      `${FOLDER}/50%-Users.md`,
      `${FOLDER}/Users-Groups.md`,
      `${FOLDER}/a-b-1.md`,
      `${FOLDER}/GLOBAL-200-GRANT.md`,
    ]);
    const home = files[`${FOLDER}/README.md`];
    expect(home).toContain("[Cross-Tenant Access: Default?](./Cross-Tenant-Access-Default.md)");
    expect(home).toContain("[50% / Users](./50%25-Users.md)");
    expect(home).toContain("[Users/Groups](./Users-Groups.md)");
    expect(home).toContain("[a\\\\b #1](./a-b-1.md)");
  });

  it("names the same paths in tenantDocPagePaths as the renderer writes", async () => {
    const model = await read(fakeGraph());
    for (const platform of ["azure-devops", "github"] as const) {
      const paths = tenantDocPagePaths(model, { folder: FOLDER, platform });
      expect(Object.keys(paths)).toEqual([model.home.id, ...model.pages.flatMap((p) => [p.id, ...(p.subpages ?? []).map((s) => s.id)])]);
      const written = Object.keys(renderTenantDocumentation(model, { ...RUN, folder: FOLDER, pictures: {}, platform })).filter((f) => f.endsWith(".md"));
      expect(Object.values(paths)).toEqual(written);
    }
  });

  it("gives the LLM design settings only: no id, UPN or name", async () => {
    const model = await read(fakeGraph());
    const sent = JSON.stringify(model.pictureInputs);
    expect(model.pictureInputs.map((p) => p.pageId)).toEqual([
      "home",
      "tenant-authz",
      "auth-methods",
      "auth-strength",
      "conditional-access",
      "pim-tier-compliance",
      "external-collab",
      "app-policies",
    ]);
    expect(sent).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-/i);
    expect(sent).not.toContain("@");
    expect(sent).not.toContain("CA001");
    expect(sent).not.toContain("CA002");
    expect(sent).not.toContain("Break Glass");
    expect(sent).not.toContain("all_users");
    expect(sent).toContain('"guestAccess":"Restricted access"');
    expect(sent).toContain('"authenticationStrength":"Phishing-resistant MFA"');
  });

  it("renders and hashes the same when Graph reorders an array inside a value", async () => {
    const withPlatforms = (platforms: string[]) =>
      caPolicies.map((p) => ({ ...p, conditions: { ...p.conditions, platforms: { includePlatforms: platforms } } }));
    const first = await read(fakeGraph({}, withPlatforms(["android", "iOS"])));
    const second = await read(fakeGraph({}, withPlatforms(["iOS", "android"]).map((p) => ({
      ...p,
      conditions: { ...p.conditions, clientAppTypes: p.conditions.clientAppTypes && [...p.conditions.clientAppTypes].reverse() },
    }))));
    expect(render(second)).toEqual(render(first));
    expect(second.pictureInputs).toEqual(first.pictureInputs);
  });

  it("hashes a reordered live array the same in the picture input", async () => {
    // Verify itself diffs a desired array in order, so only the picture input is compared here.
    const strength = "/policies/authenticationStrengthPolicies/00000000-0000-0000-0000-000000000004";
    const reordered = { allowedCombinations: ["x509CertificateMultiFactor", "fido2", "windowsHelloForBusiness"] };
    const input = async (graph: GraphFetch) => (await read(graph)).pictureInputs.find((p) => p.pageId === "auth-strength");
    expect(await input(fakeGraph({ [strength]: reordered }))).toEqual(await input(fakeGraph()));
  });

  it("gives the PIM picture each tier's live values, never pass, fail or drift", async () => {
    const policy = {
      id: `Directory_${TENANT_ID}_aaaaaaaa-0000-4000-8000-0000000000ff_${GLOBAL_ADMIN_ROLE}`,
      scopeId: "/",
      scopeType: "Directory",
      rules: [
        {
          "@odata.type": "#microsoft.graph.unifiedRoleManagementPolicyExpirationRule",
          id: "Expiration_EndUser_Assignment",
          isExpirationRequired: true,
          maximumDuration: "PT8H",
        },
      ],
    };
    const model = await read(fakeGraph({ "/policies/roleManagementPolicies": { value: [policy] } }));
    const input = model.pictureInputs.find((p) => p.pageId === "pim-tier-compliance")?.input as { live: Record<string, unknown> };
    expect(Object.values(input.live)).toContainEqual(expect.objectContaining({ "Max activation duration": "8h (worst)" }));
    expect(JSON.stringify(input.live)).not.toMatch(/fail|pass|drift|match/i);
  });

  it("says Not fully checked when a check is missing, and In sync on home only when every page is", () => {
    const meta = { tenantLabel: "T", tenantId: TENANT_ID, version: "1" };
    const names = { objects: new Map() };
    const partial = buildTenantDocModel([entry("tenant-authz", ["matches"]), entry("auth-strength", ["matches", "missing"])], names, meta);
    expect(partial.pages.map((p) => p.status)).toEqual(["In sync", "Not fully checked"]);
    expect(partial.home.status).toBe("Not fully checked");
    const full = buildTenantDocModel([entry("tenant-authz", ["matches"]), entry("auth-strength", ["matches"])], names, meta);
    expect(full.home.status).toBe("In sync");
  });

  it("names every condition, grant and session control in the policy facts the way the diagram does", async () => {
    const legacy = await caSubpage({
      ...caPolicies[0],
      displayName: "Block legacy",
      conditions: {
        users: { includeUsers: ["All"] },
        clientApplications: { includeServicePrincipals: ["ServicePrincipalsInMyTenant"] },
        applications: { includeApplications: ["All"], excludeApplications: ["bbbbbbbb-0000-4000-8000-000000000001"] },
        clientAppTypes: ["other", "exchangeActiveSync"],
        userRiskLevels: ["high"],
        insiderRiskLevels: "elevated",
        platforms: { includePlatforms: ["all"], excludePlatforms: ["iOS"] },
        locations: { includeLocations: ["All"], excludeLocations: ["cccccccc-0000-4000-8000-000000000001"] },
        devices: { deviceFilter: { mode: "exclude", rule: 'device.trustType -eq "ServerAD"' } },
        authenticationFlows: { transferMethods: "deviceCodeFlow" },
      },
    });
    expect(legacy).toContain(
      "| Users: include | User: All users (built-in)<br>Workload identity: All owned service principals (built-in) |\n" +
        "| Users: exclude | None |\n" +
        "| Target resources: include | Resource: All resources (built-in) |\n" +
        "| Target resources: exclude | Resource: bbbbbbbb-0000-4000-8000-000000000001 (unresolved: not read) |\n" +
        "| Conditions: include | User risk: High<br>Insider risk: Elevated<br>Client apps: Exchange ActiveSync clients, Other clients<br>" +
        "Device platforms: Any device<br>Locations: Any network or location (built-in)<br>Authentication flows: Device code flow |\n" +
        "| Conditions: exclude | Device platforms: iOS<br>Locations: cccccccc-0000-4000-8000-000000000001 (unresolved: not found in this tenant (deleted, or an ID from elsewhere))<br>" +
        'Device filter: device.trustType -eq "ServerAD" |\n' +
        "| Conditions not configured (applies to all) | sign-in risk |\n| Grant | Block access |\n| Session | None |",
    );

    const sessionOnly = await caSubpage({
      ...caPolicies[0],
      displayName: "Admins sign in every time",
      conditions: { users: { includeUsers: ["All"] }, applications: { includeApplications: ["MicrosoftAdminPortals"] } },
      grantControls: null,
      sessionControls: {
        applicationEnforcedRestrictions: { isEnabled: true },
        cloudAppSecurity: { isEnabled: true, cloudAppSecurityType: "monitorOnly" },
        signInFrequency: { isEnabled: true, frequencyInterval: "everyTime", authenticationType: "primaryAndSecondaryAuthentication" },
        persistentBrowser: { isEnabled: true, mode: "never" },
        secureSignInSession: { isEnabled: true },
        continuousAccessEvaluation: { mode: "strictEnforcement" },
        disableResilienceDefaults: true,
        globalSecureAccessFilteringProfile: { isEnabled: true, profileId: "eeeeeeee-0000-4000-8000-000000000001" },
      },
    });
    expect(sessionOnly).toContain(
      "| Grant | None |\n| Session | Use app enforced restrictions<br>Conditional Access App Control: Monitor only<br>" +
        "Sign-in frequency: Every time<br>Persistent browser session: Never persistent<br>Require token protection for sign-in sessions<br>" +
        "Global Secure Access security profile: eeeeeeee-0000-4000-8000-000000000001 (unresolved: not read)<br>" +
        "Continuous access evaluation: Strict enforcement<br>Disable resilience defaults |",
    );

    const terms = await caSubpage({
      ...caPolicies[0],
      displayName: "Terms",
      grantControls: {
        operator: "AND",
        builtInControls: ["riskRemediation", "mfa", "futureControl"],
        termsOfUse: ["dddddddd-0000-4000-8000-000000000001"],
        customAuthenticationFactors: ["x"],
      },
    });
    // The diagram's label table names documented controls; an unknown one stays raw, marked Unrecognised.
    expect(terms).toContain(
      "| Grant | Require all the selected controls<br>Require multifactor authentication<br>Require risk remediation<br>" +
        "Unrecognised: grantControls.builtInControls: futureControl<br>Terms of use: 1 terms of use<br>" +
        "Custom control: x (unresolved: custom controls have no read API) |",
    );
    expect(terms).not.toContain("dddddddd");
    expect(page(render(await read(fakeGraph({}, [{ ...caPolicies[0], displayName: "Terms", grantControls: { operator: "AND", builtInControls: ["riskRemediation", "mfa"] } }] as typeof caPolicies))), "Conditional-Access")).toContain(
      "| Enforced | All users (+1 more); Require multifactor authentication AND Require risk remediation |",
    );
  });
});

/** Policies whose diagrams name a location, an authentication context, apps and a service principal. */
const LOCATION = "cccccccc-0000-4000-8000-000000000001";
const APP_OK = "bbbbbbbb-0000-4000-8000-000000000001";
const APP_MISSING = "bbbbbbbb-0000-4000-8000-000000000002";
const APP_HIDDEN = "bbbbbbbb-0000-4000-8000-000000000003";
const SERVICE_PRINCIPAL = "dddddddd-0000-4000-8000-000000000001";
const lookupPolicies = [
  {
    ...caPolicies[1],
    id: "aaaaaaaa-0000-4000-8000-00000000000a",
    displayName: "CA010 Admin actions",
    conditions: {
      users: { includeUsers: ["All"] },
      applications: { includeApplications: [APP_OK], includeAuthenticationContextClassReferences: ["c1"] },
      locations: { includeLocations: [LOCATION] },
    },
  },
  {
    ...caPolicies[1],
    id: "aaaaaaaa-0000-4000-8000-00000000000b",
    displayName: "CA011 Workload identities",
    conditions: {
      users: { includeUsers: ["None"] },
      applications: { includeApplications: [APP_MISSING, APP_HIDDEN] },
      clientApplications: { includeServicePrincipals: [SERVICE_PRINCIPAL] },
    },
  },
];

/**
 * The fake tenant plus the diagram lookups: named locations, authentication
 * contexts and a `$batch` answering each app by `apps`; every endpoint is
 * recorded in `calls`, every getByIds id list in `asked`.
 */
function lookupGraph(
  apps: Record<string, number>,
  overrides: Record<string, unknown | Error> = {},
  calls: string[] = [],
  asked: string[][] = [],
): GraphFetch {
  const base = fakeGraph(
    {
      "/identity/conditionalAccess/namedLocations": { value: [{ id: LOCATION, displayName: "Head office [HQ]" }] },
      "/identity/conditionalAccess/authenticationContextClassReferences?$select=id,displayName": {
        value: [{ id: "c1", displayName: "Admin actions" }, { id: "c2", displayName: "Unused" }],
      },
      ...overrides,
    },
    lookupPolicies as unknown as typeof caPolicies,
  );
  return async (endpoint, options) => {
    calls.push(endpoint);
    if (endpoint === "/directoryObjects/getByIds") asked.push((JSON.parse(String(options?.body)) as { ids: string[] }).ids);
    if (endpoint !== "/$batch") return base(endpoint, options);
    const { requests } = JSON.parse(String(options?.body)) as { requests: { id: string; url: string }[] };
    const responses = requests.map((r) => {
      const appId = /appId='([^']+)'/.exec(r.url)?.[1] ?? "";
      const status = apps[appId] ?? 404;
      return { id: r.id, status, body: status === 200 ? { appId, displayName: "Contoso <App>" } : { error: { code: "x" } } };
    });
    return new Response(JSON.stringify({ responses }), { status: 200 });
  };
}

/** The names a model's diagram of one policy carries. */
const namesOf = (model: TenantDocModel, policyId: string) => {
  const spec = model.diagrams.find((d) => d.id === `ca-${policyId}`)?.spec;
  return spec?.kind === "ca-policy" ? spec.names : undefined;
};

/** A hand-built entry with drift and a missing licence. */
function driftEntry(categoryId: string, drifted: number, license?: "P2"): UnifiedCategoryDriftEntry {
  const e = entry(categoryId, ["matches"]);
  const result = e.result as unknown as { totalDriftedProperties: number; resources: Record<string, unknown>[] };
  result.totalDriftedProperties = drifted;
  if (license) result.resources[0].licenseRequired = license;
  return e;
}

describe("tenant documentation: page layout, subpages and diagrams", () => {
  const meta = { tenantLabel: "T", tenantId: TENANT_ID, version: "1" };
  const names = { objects: new Map() };

  it("orders a category page: back link, status box, picture, what it checks, deviations, all settings, then the folds", async () => {
    const authz = page(render(await read(fakeGraph()), { "tenant-authz": "image" }), "Tenant-Authorization");
    const order = [
      "_Generated by IDemFlow.",
      "[Back to Tenant Documentation](../Tenant-Documentation.md)",
      "> ⚠️ **1 deviation from the desired state.**",
      "![Tenant Authorization illustration](./.attachments/tenant-authz.png)",
      "## What this page checks",
      "## Deviations",
      "## All settings",
      "<details>\n<summary>Why this posture</summary>\n\n",
      "\n\n</details>\n\n<details>\n<summary>References</summary>\n\n[Microsoft Learn",
    ];
    const at = order.map((text) => authz.indexOf(text));
    expect(at.every((i) => i >= 0), JSON.stringify(at)).toBe(true);
    expect([...at].sort((a, b) => a - b)).toEqual(at);
    expect(authz.endsWith("\n\n</details>\n")).toBe(true);
    // In sync: no Deviations section at all.
    expect(page(render(await read(fakeGraph())), "Authentication-Strength")).not.toContain("## Deviations");
  });

  it("boxes the status as a GitHub alert by the page's status, and as blockquotes on Azure DevOps", async () => {
    const model = await read(fakeGraph());
    const gh = renderGithub(model);
    expect(gh[`${FOLDER}/Tenant-Authorization.md`]).toContain("\n\n> [!WARNING]\n> **⚠️ 1 deviation from the desired state.**\n\n");
    expect(gh[`${FOLDER}/Authentication-Strength.md`]).toContain("\n\n> [!TIP]\n> **✅ In sync**\n\n");
    expect(gh[`${FOLDER}/PIM-Tier-Compliance.md`]).toContain(
      "\n\n> [!NOTE]\n> **❔ Not fully checked: a check could not run; the sections below say which.**\n\n",
    );
    expect(page(render(model), "Authentication-Strength")).toContain("\n\n> ✅ **In sync**\n\n");

    const both = buildTenantDocModel([driftEntry("pim-tier-compliance", 1, "P2")], names, meta);
    const licence = "Not available: Entra ID P2 is missing, so the settings that need it could not be read.";
    expect(renderGithub(both)[`${FOLDER}/PIM-Tier-Compliance.md`]).toContain(
      `> [!WARNING]\n> **⚠️ 1 deviation from the desired state.**\n>\n> **⛔ ${licence}**\n\n`,
    );
    expect(page(render(both), "PIM-Tier-Compliance")).toContain(`> ⚠️ **1 deviation from the desired state.**\n\n> ⛔ **${licence}**\n\n`);
  });

  it("sums the tenant up in one sentence on the home page", () => {
    const sentence = (entries: UnifiedCategoryDriftEntry[]) =>
      buildTenantDocModel(entries, names, meta).home.blocks.find((b) => b.kind === "paragraph" && b.status !== undefined);
    expect(sentence([entry("tenant-authz", ["matches"]), entry("auth-strength", ["matches"])])).toEqual({
      kind: "paragraph",
      text: "All 2 areas match the desired state.",
      status: "In sync",
    });
    expect(sentence([entry("tenant-authz", ["matches"]), entry("auth-strength", ["missing"])])).toEqual({
      kind: "paragraph",
      text: "No area deviates from the desired state; 1 of 2 could not be fully checked.",
      status: "Not fully checked",
    });
    expect(sentence([driftEntry("tenant-authz", 1), entry("auth-strength", ["missing"])])).toEqual({
      kind: "paragraph",
      text: "1 of 2 areas deviate from the desired state, 1 setting in total.",
      status: "1 deviation",
    });
  });

  it("links each policy's subpage and shows its diagram's parts, or says it could not be drawn", async () => {
    const model = await read(fakeGraph());
    const ca001 = "ca-aaaaaaaa-0000-4000-8000-000000000001";
    expect(model.diagrams.map((d) => [d.id, d.pageId])).toEqual([
      [ca001, "conditional-access/aaaaaaaa-0000-4000-8000-000000000001"],
      ["ca-aaaaaaaa-0000-4000-8000-000000000002", "conditional-access/aaaaaaaa-0000-4000-8000-000000000002"],
      ["cross-tenant-access", "external-collab"],
    ]);
    const diagrams = { [ca001]: 2, "ca-aaaaaaaa-0000-4000-8000-000000000002": "failed" as const, "cross-tenant-access": 1 };
    const alt = `Diagram of the Conditional Access policy ${escapeMarkdown(POLICY_NAME)}`;
    for (const platform of ["azure-devops", "github"] as const) {
      const files = renderTenantDocumentation(model, { ...RUN, folder: FOLDER, pictures: {}, diagrams, platform });
      const paths = tenantDocPagePaths(model, { folder: FOLDER, platform });
      const sub = files[paths["conditional-access/aaaaaaaa-0000-4000-8000-000000000001"]];
      expect(sub).toContain(
        `[Back to Conditional Access](../Conditional-Access.md)\n\n## ${escapeMarkdown(POLICY_NAME)}\n\n${CA001_SUMMARY}\n\n` +
          `![${alt} (part 1 of 2)](../.attachments/${ca001}.png)\n\n![${alt} (part 2 of 2)](../.attachments/${ca001}-2.png)\n\n## Policy facts`,
      );
      expect(files[paths["conditional-access/aaaaaaaa-0000-4000-8000-000000000002"]]).toContain(
        "## CA002 Require MFA\n\n" +
          "Report-Only: logged, not enforced. This policy requires authentication strength (Phishing-resistant MFA).\n\n" +
          "- Users: All users\n- Resources: All resources\n- Session controls: sign-in frequency (Every 4 hours)\n\n" +
          "_Diagram could not be drawn._\n\n## Policy facts",
      );
      const collab = files[paths["external-collab"]];
      expect(collab).toContain(
        "## All settings\n\n![Diagram of the cross-tenant access defaults](./.attachments/cross-tenant-access.png)\n\n" +
          "| Setting | Inbound (from other tenants) | Outbound (to other tenants) |",
      );
      expect(collab.indexOf("| Setting | Inbound")).toBeLessThan(collab.indexOf("| Setting | Desired | Live | Status |"));
    }
    // Without a state, nothing was drawn.
    expect(page(render(model), "External-Collaboration")).toContain("## All settings\n\n_Diagram could not be drawn._");
  });

  it("gives clashing policy names their id, and keeps every name inside the folder", async () => {
    const policy = (id: string, displayName: string) => ({ ...caPolicies[1], id, displayName });
    const policies = [
      policy("b1000000-0000-4000-8000-000000000001", "Same"),
      policy("b2000000-0000-4000-8000-000000000002", "same"),
      policy("b3000000-0000-4000-8000-000000000003", "../../etc/passwd"),
      policy("b4000000-0000-4000-8000-000000000004", "///"),
      policy("b5000000-0000-4000-8000-000000000005", ".hidden\nline ](x) [y]"),
    ];
    const model = await read(fakeGraph({}, policies));
    const sub = (platform: "azure-devops" | "github") =>
      Object.keys(renderTenantDocumentation(model, { ...RUN, folder: FOLDER, pictures: {}, platform }))
        .filter((f) => f.startsWith(`${FOLDER}/Conditional-Access/`))
        .map((f) => f.slice(`${FOLDER}/Conditional-Access/`.length))
        .sort();
    expect(sub("azure-devops")).toEqual(
      [
        ".order",
        "Same-b1000000.md",
        "same-b2000000.md",
        "etc-passwd.md",
        "b4000000%2D0000%2D4000%2D8000%2D000000000004.md",
        "hidden-line-](x)-[y].md",
        "Named-locations.md",
      ].sort(),
    );
    expect(sub("github")).toEqual(
      ["Same-b1000000.md", "same-b2000000.md", "etc-passwd.md", "b4000000-0000-4000-8000-000000000004.md", "hidden-line-](x)-[y].md", "Named-locations.md"].sort(),
    );
    const index = page(render(model), "Conditional-Access");
    expect(index).toContain("| [.hidden<br>line \\](x) \\[y\\]](./Conditional-Access/hidden-line-]%28x%29-[y].md) |");
  });

  it("caps a subpage name at 60 characters and gives a name that still clashes the full policy id", async () => {
    const policy = (id: string, displayName: string) => ({ ...caPolicies[1], id, displayName });
    const subNames = (model: TenantDocModel, platform: "azure-devops" | "github") =>
      Object.keys(renderTenantDocumentation(model, { ...RUN, folder: FOLDER, pictures: {}, platform }))
        .filter((f) => f.startsWith(`${FOLDER}/Conditional-Access/`) && f.endsWith(".md") && !f.endsWith("/Named-locations.md"))
        .map((f) => f.slice(`${FOLDER}/Conditional-Access/`.length))
        .sort();
    const long = await read(fakeGraph({}, [
      policy("c1000000-0000-4000-8000-000000000001", "漢-".repeat(100)),
      policy("c2000000-0000-4000-8000-000000000002", `${"漢-".repeat(100)}x`),
    ]));
    for (const platform of ["azure-devops", "github"] as const) {
      const names = subNames(long, platform);
      expect(names).toHaveLength(2);
      for (const n of names) expect(Buffer.byteLength(n, "utf8")).toBeLessThan(255);
    }

    // "A 11111111" maps to the name the first "A" gets with its 8-character suffix, so both take the full id.
    const clashing = await read(fakeGraph({}, [
      policy("11111111-0000-4000-8000-000000000001", "A"),
      policy("22222222-0000-4000-8000-000000000002", "A"),
      policy("33333333-0000-4000-8000-000000000003", "A 11111111"),
    ]));
    expect(subNames(clashing, "azure-devops")).toEqual(
      [
        "A-11111111%2D0000%2D4000%2D8000%2D000000000001.md",
        "A-22222222.md",
        "A-11111111-33333333%2D0000%2D4000%2D8000%2D000000000003.md",
      ].sort(),
    );
    expect(subNames(clashing, "github")).toEqual(
      ["A-11111111-0000-4000-8000-000000000001.md", "A-22222222.md", "A-11111111-33333333-0000-4000-8000-000000000003.md"].sort(),
    );
  });

  it("turns emoji into spaces and drops a trailing dot in Azure DevOps subpage names", async () => {
    const policy = (id: string, displayName: string) => ({ ...caPolicies[1], id, displayName });
    const model = await read(fakeGraph({}, [
      policy("d1000000-0000-4000-8000-000000000001", "Block 🔒 admins."),
      policy("d2000000-0000-4000-8000-000000000002", "Lone \uD800 surrogate..."),
    ]));
    expect(model.pages.find((p) => p.id === "conditional-access")?.subpages?.map((s) => s.fileName)).toEqual([
      "Block---admins",
      "Lone---surrogate",
      "Named-locations",
    ]);
  });

  it("names locations, authentication contexts and apps for the diagrams, each policy only its own", async () => {
    const calls: string[] = [];
    const asked: string[][] = [];
    const model = await read(lookupGraph({ [APP_OK]: 200, [APP_MISSING]: 404, [APP_HIDDEN]: 403 }, {}, calls, asked));
    expect(model.readErrors).toEqual([]);
    expect(namesOf(model, "aaaaaaaa-0000-4000-8000-00000000000a")).toEqual({
      [`app:${APP_OK}`]: { text: "Contoso <App>", detail: APP_OK },
      "authContext:c1": { text: "Admin actions" },
      [`location:${LOCATION}`]: { text: "Head office [HQ]" },
    });
    expect(namesOf(model, "aaaaaaaa-0000-4000-8000-00000000000b")).toEqual({
      [`app:${APP_MISSING}`]: { unresolved: "no service principal in this tenant" },
      [`app:${APP_HIDDEN}`]: { unresolved: "not readable with the backend identity's permissions" },
      [`object:${SERVICE_PRINCIPAL}`]: { unresolved: "not found in this tenant (deleted, or an ID from elsewhere)" },
    });
    // The text twin names them as the diagram does, unresolved ones by id and marked (visuals spec 58).
    const files = render(model);
    expect(page(files, "Conditional-Access/CA010-Admin-actions")).toContain(
      `| Target resources: include | Resource: Contoso \\<App\\> (${APP_OK})<br>Authentication context: Admin actions |\n` +
        "| Target resources: exclude | None |\n| Conditions: include | Locations: Head office \\[HQ\\] |",
    );
    expect(page(files, "Conditional-Access/CA011-Workload-identities")).toContain(
      `| Users: include | User: No users (built-in)<br>Workload identity: ${SERVICE_PRINCIPAL} (unresolved: not found in this tenant (deleted, or an ID from elsewhere)) |`,
    );
    // The service principal joins the one getByIds read.
    expect(asked.flat()).toContain(SERVICE_PRINCIPAL);
    expect(calls.filter((c) => c === "/$batch")).toHaveLength(1);

    // No policy references any: only the named locations are read, for their own page (CA readability spec 13).
    const plain: string[] = [];
    const graph = fakeGraph();
    await read(async (endpoint, options) => {
      plain.push(endpoint);
      return graph(endpoint, options);
    });
    expect(plain.filter((c) => c.includes("namedLocations") || c.includes("authenticationContext") || c === "/$batch")).toEqual([
      "/identity/conditionalAccess/namedLocations",
    ]);
  });

  it("marks every app unresolved when all are refused, and fails the run on any other failed lookup", async () => {
    const refused = await read(lookupGraph({ [APP_OK]: 403, [APP_MISSING]: 403, [APP_HIDDEN]: 403 }));
    expect(refused.readErrors).toEqual([]);
    expect(namesOf(refused, "aaaaaaaa-0000-4000-8000-00000000000a")?.[`app:${APP_OK}`]).toEqual({
      unresolved: "not readable with the backend identity's permissions",
    });

    const failing = await read(lookupGraph({ [APP_OK]: 200, [APP_MISSING]: 500, [APP_HIDDEN]: 403 }));
    expect(failing.readErrors.map((e) => [e.category, e.resource])).toEqual([["Conditional Access", "Applications"]]);

    const denied = new GraphApiError(403, { error: { code: "Authorization_RequestDenied", message: "denied" } });
    const lists = await read(
      lookupGraph({ [APP_OK]: 200 }, {
        "/identity/conditionalAccess/namedLocations": denied,
        "/identity/conditionalAccess/authenticationContextClassReferences?$select=id,displayName": { value: [] },
      }),
    );
    expect(lists.readErrors.map((e) => [e.category, e.resource])).toEqual([["Conditional Access", "Named locations"]]);
    expect(namesOf(lists, "aaaaaaaa-0000-4000-8000-00000000000a")?.["authContext:c1"]).toEqual({
      unresolved: "not found in this tenant (deleted, or an ID from elsewhere)",
    });
  });
});

describe("tenant documentation: Conditional Access at a glance (CA readability spec)", () => {
  /** The lead sentence between a policy page's title and its list (CA list spec 1). */
  const leadOf = (text: string) => text.split("\n\n")[3];
  /** The list's items after the lead sentence, without their "- ". */
  const listOf = (text: string) => text.split("\n\n")[4].split("\n").map((line) => line.replace(/^- /, ""));
  /** The paragraph after the list: the pointer to the facts, else the diagram. */
  const afterListOf = (text: string) => text.split("\n\n")[5];
  const FACTS_POINTER = "This policy also sets settings IDemFlow does not recognise; see the policy facts.";
  const policy = (over: Record<string, unknown>) => ({ ...caPolicies[1], displayName: "P", ...over });

  it("says what a policy does in a short lead sentence, by state, operator and controls", async () => {
    const disabled = await caSubpage(policy({
      state: "disabled",
      grantControls: { operator: "OR", builtInControls: ["mfa", "compliantDevice"] },
      sessionControls: null,
    }));
    expect(leadOf(disabled)).toBe("Disabled. If enabled, this policy requires device to be marked as compliant or multifactor authentication.");
    expect(listOf(disabled)).toEqual(["Users: All users", "Resources: All resources"]);
    const and = await caSubpage(policy({ state: "enabled", grantControls: { operator: "AND", builtInControls: ["mfa", "compliantDevice"] }, sessionControls: null }));
    expect(leadOf(and)).toBe("This policy requires device to be marked as compliant and multifactor authentication.");
    const many = await caSubpage(policy({ state: "enabled", grantControls: { operator: "OR", builtInControls: ["mfa", "compliantDevice", "passwordChange", "approvedApplication"] }, sessionControls: null }));
    expect(leadOf(many)).toBe("This policy requires approved client app, device to be marked as compliant, multifactor authentication or 1 more.");
    const nothing = await caSubpage(policy({ state: "enabled", grantControls: null, sessionControls: null }));
    expect(leadOf(nothing)).toBe("This policy sets no grant or session control.");
    expect(listOf(nothing)).toEqual(["Users: All users", "Resources: All resources"]);
    const session = await caSubpage(policy({ state: "enabled", grantControls: null }));
    expect(leadOf(session)).toBe("This policy applies only session controls.");
    expect(listOf(session)).toEqual(["Users: All users", "Resources: All resources", "Session controls: sign-in frequency (Every 4 hours)"]);
  });

  it("keeps the lead sentence within 25 words, however many controls the policy sets", async () => {
    const longest = await caSubpage(policy({
      state: "enabledForReportingButNotEnforced",
      grantControls: {
        operator: "AND",
        builtInControls: ["domainJoinedDevice", "compliantDevice", "approvedApplication", "compliantApplication", "passwordChange", "mfa"],
        termsOfUse: ["dddddddd-0000-4000-8000-000000000001"],
      },
    }));
    for (const sentence of leadOf(longest).split(/(?<=[.!?])\s+/)) expect(sentence.split(/\s+/).length).toBeLessThanOrEqual(25);
  });

  it("caps each list at three, always names exclusions, leaves out conditions that mean any, and points to the facts for unknown fields", async () => {
    const ids = ["e1", "e2", "e3", "e4", "e5"].map((n) => `${n}000000-0000-4000-8000-000000000000`);
    const text = await caSubpage(policy({
      state: "enabled",
      conditions: {
        users: { includeUsers: ["All"], excludeUsers: ids },
        applications: { includeApplications: ["All"] },
        locations: { includeLocations: ["All"] },
        futureCondition: { x: 1 },
      },
      grantControls: { operator: "OR", builtInControls: ["block"] },
      sessionControls: null,
    }));
    const gone = "(not found in this tenant (deleted, or an ID from elsewhere))";
    expect(leadOf(text)).toBe("This policy blocks access.");
    // No Locations item: "any location" without an exclusion restricts nothing.
    expect(listOf(text)).toEqual([
      "Users: All users",
      `Except users: user ${ids[0]} ${gone}, user ${ids[1]} ${gone}, user ${ids[2]} ${gone} and 2 more`,
      "Resources: All resources",
    ]);
    expect(afterListOf(text)).toBe(FACTS_POINTER);
  });

  it("reads guest types and the tenants that narrow them as one group, on both sides", async () => {
    const TENANT = "abababab-0000-4000-8000-000000000001";
    const guests = { guestOrExternalUserTypes: "internalGuest,b2bCollaborationGuest", externalTenants: { membershipKind: "enumerated", members: [TENANT] } };
    const include = await caSubpage(policy({ state: "enabled", conditions: { users: { includeGuestsOrExternalUsers: guests }, applications: { includeApplications: ["All"] } } }));
    expect(listOf(include)[0]).toBe(`Users: guests or external users (Local guest users, B2B collaboration guest users) from ${TENANT} (not read)`);
    const exclude = await caSubpage(policy({ state: "enabled", conditions: { users: { includeUsers: ["All"], excludeGuestsOrExternalUsers: guests }, applications: { includeApplications: ["All"] } } }));
    expect(listOf(exclude).slice(0, 2)).toEqual([
      "Users: All users",
      `Except users: guests or external users (Local guest users, B2B collaboration guest users) from ${TENANT} (not read)`,
    ]);
  });

  it("never turns what IDemFlow does not recognise into none or any, and keeps product names capitalised", async () => {
    const unknownUsers = await caSubpage(policy({ state: "enabled", conditions: { users: { includeFutureUsers: ["x"] }, applications: { includeApplications: ["All"] } } }));
    expect(listOf(unknownUsers)[0]).toBe("Users: users IDemFlow does not recognise");
    expect(afterListOf(unknownUsers)).toBe(FACTS_POINTER);
    const noUsers = await caSubpage(policy({ state: "enabled", conditions: { users: {}, applications: {} } }));
    expect(listOf(noUsers).slice(0, 2)).toEqual(["Users: no users", "Resources: no resources"]);
    const unknownPlatform = await caSubpage(policy({
      state: "enabled",
      conditions: { users: { includeUsers: ["All"] }, applications: { includeApplications: ["All"] }, platforms: { includePlatforms: ["visionOS"], excludePlatforms: ["iOS"] } },
    }));
    expect(listOf(unknownPlatform)).toContain("Device platforms: values IDemFlow does not recognise except iOS");
    const unknownState = await caSubpage(policy({ state: "futureState" }));
    expect(afterListOf(unknownState)).toBe(FACTS_POINTER);
    const products = await caSubpage(policy({
      state: "enabled",
      grantControls: { operator: "OR", builtInControls: ["domainJoinedDevice", "compliantDevice", "mfa", "approvedApplication"], termsOfUse: ["dddddddd-0000-4000-8000-000000000001"] },
      sessionControls: { cloudAppSecurity: { isEnabled: true, cloudAppSecurityType: "monitorOnly" } },
    }));
    expect(leadOf(products)).toBe("This policy requires Microsoft Entra hybrid joined device, approved client app, device to be marked as compliant or 2 more.");
    expect(listOf(products)).toContain("Session controls: Conditional Access App Control (Monitor only)");
    const action = await caSubpage(policy({
      state: "enabled",
      conditions: { users: { includeUsers: ["All"] }, applications: { includeUserActions: ["urn:user:registersecurityinfo"] } },
      sessionControls: null,
    }));
    expect(leadOf(action)).toBe("This policy requires authentication strength (Phishing-resistant MFA).");
    expect(listOf(action)).toEqual(["Users: All users", "User action: Register security information"]);
    const actions = await caSubpage(policy({
      state: "enabled",
      conditions: { users: { includeUsers: ["All"] }, applications: { includeUserActions: ["urn:user:registersecurityinfo", "urn:user:registerdevice"] } },
      sessionControls: null,
    }));
    expect(listOf(actions)[1]).toMatch(/^User actions: .+ and .+$/);
    const terms = await caSubpage(policy({ state: "enabled", grantControls: { operator: "OR", builtInControls: [], termsOfUse: ["dddddddd-0000-4000-8000-000000000001"] }, sessionControls: null }));
    expect(leadOf(terms)).toBe("This policy requires acceptance of 1 terms of use.");
    // A grant control IDemFlow cannot name is still enforced: never "only session controls" or "no grant control".
    const unknownGrant = { operator: "OR", builtInControls: ["futureControl"] };
    const unknownWithSession = await caSubpage(policy({ state: "enabled", grantControls: unknownGrant }));
    expect(leadOf(unknownWithSession)).toBe("This policy requires grant controls IDemFlow does not recognise.");
    expect(listOf(unknownWithSession)).toContain("Session controls: sign-in frequency (Every 4 hours)");
    expect(afterListOf(unknownWithSession)).toBe(FACTS_POINTER);
    const unknownAlone = await caSubpage(policy({ state: "enabled", grantControls: unknownGrant, sessionControls: null }));
    expect(leadOf(unknownAlone)).toBe("This policy requires grant controls IDemFlow does not recognise.");
  });

  it("lists excluded resources, an authentication context in the singular, and a condition that only excludes as any except", async () => {
    const text = await caSubpage(policy({
      state: "enabled",
      conditions: {
        users: { includeUsers: ["All"] },
        applications: { includeApplications: ["All"], excludeApplications: ["00000003-0000-0000-c000-000000000000"] },
        platforms: { excludePlatforms: ["iOS"] },
      },
      sessionControls: null,
    }));
    const items = listOf(text);
    expect(items.slice(0, 2)).toEqual(["Users: All users", "Resources: All resources"]);
    expect(items[2]).toMatch(/^Except resources: \S/);
    expect(items[3]).toBe("Device platforms: any except iOS");
    const context = await caSubpage(policy({
      state: "enabled",
      conditions: { users: { includeUsers: ["All"] }, applications: { includeAuthenticationContextClassReferences: ["c1"] } },
      sessionControls: null,
    }));
    expect(listOf(context)[1]).toMatch(/^Authentication context: \S/);
  });

  it("counts the policies by state above the index, with the page's labels", async () => {
    expect(page(render(await read(fakeGraph())), "Conditional-Access")).toContain(
      "### Policies\n\n2 policies: 1 Enforced, 1 Report-Only, 0 Disabled\n\n| Policy | State | Summary |",
    );
    expect(page(render(await read(fakeGraph({}, [caPolicies[0]]))), "Conditional-Access")).toContain("1 policy: 1 Enforced, 0 Report-Only, 0 Disabled");
    expect(page(render(await read(fakeGraph({}, []))), "Conditional-Access")).toContain("0 policies: 0 Enforced, 0 Report-Only, 0 Disabled");
  });

  it("adds the description when there is one and the last change as a UTC date", async () => {
    const described = await caSubpage(policy({ description: "  Blocks risky sign-ins  ", modifiedDateTime: "2026-03-31T23:30:00-02:00" }));
    expect(described).toContain("| State | Report-Only |\n| Description | Blocks risky sign-ins |\n| Last modified | 2026-04-01 |\n");
    const blank = await caSubpage(policy({ description: "   ", modifiedDateTime: null }));
    expect(blank).toContain("| State | Report-Only |\n| Last modified | Not recorded by Entra |\n");
  });

  const IP = "f1000000-0000-4000-8000-000000000001";
  const COUNTRIES = "f2000000-0000-4000-8000-000000000002";
  const LOCATIONS = {
    value: [
      { id: COUNTRIES, "@odata.type": "#microsoft.graph.countryNamedLocation", displayName: "Allowed countries",
        countriesAndRegions: ["US", "DE"], includeUnknownCountriesAndRegions: true, countryLookupMethod: "authenticatorAppGps" },
      { id: IP, "@odata.type": "#microsoft.graph.ipNamedLocation", displayName: "Head office", isTrusted: true,
        ipRanges: [{ cidrAddress: "203.0.113.0/24" }, { cidrAddress: "2001:db8::/48" }] },
      { id: "f3000000-0000-4000-8000-000000000003", "@odata.type": "#microsoft.graph.futureNamedLocation", displayName: "Zz future" },
    ],
  };

  it("documents every named location on its own page, with what it holds and which policies use it", async () => {
    const usesIp = policy({ displayName: "Block outside office", conditions: {
      users: { includeUsers: ["All"] }, applications: { includeApplications: ["All"] },
      locations: { includeLocations: ["All"], excludeLocations: [IP] },
    } });
    const files = render(await read(fakeGraph({ "/identity/conditionalAccess/namedLocations": LOCATIONS }, [usesIp as (typeof caPolicies)[number]])));
    expect(page(files, "Conditional-Access")).toContain(
      "### Named locations\n\n| Page | Contents |\n| --- | --- |\n| [Named locations](./Conditional-Access/Named-locations.md) | 3 named locations |",
    );
    expect(page(files, "Conditional-Access/Named-locations")).toContain(
      "| Name | Type | Trusted | Definition | Used by |\n| --- | --- | --- | --- | --- |\n" +
        "| Allowed countries | Countries | Not applicable | Germany (DE)<br>United States (US)<br>Unknown countries and regions included<br>" +
        "Determined by: GPS of the Authenticator app | No policy |\n" +
        "| Head office | IP ranges | Yes | 203.0.113.0/24<br>2001:db8::/48 | Block outside office |\n" +
        "| Zz future | Unrecognised (#microsoft.graph.futureNamedLocation) |  |  | No policy |",
    );
    // The same read names the location in the policy's list and diagram.
    expect(page(files, "Conditional-Access/Block-outside-office")).toContain("\n- Locations: Any network or location except Head office");
  });

  it("counts a state IDemFlow does not know under its own value", async () => {
    const files = render(await read(fakeGraph({}, [caPolicies[0], { ...caPolicies[1], state: "futureState" } as (typeof caPolicies)[number]])));
    expect(page(files, "Conditional-Access")).toContain("2 policies: 1 Enforced, 0 Report-Only, 0 Disabled, 1 futureState");
  });

  it("names the policies using all trusted locations at every trusted IP location", async () => {
    const allTrusted = policy({ displayName: "MFA outside trusted", conditions: {
      users: { includeUsers: ["All"] }, applications: { includeApplications: ["All"] },
      locations: { includeLocations: ["All"], excludeLocations: ["AllTrusted"] },
    } });
    const files = render(await read(fakeGraph({ "/identity/conditionalAccess/namedLocations": LOCATIONS }, [allTrusted as (typeof caPolicies)[number]])));
    const locations = page(files, "Conditional-Access/Named-locations");
    expect(locations).toContain("| Head office | IP ranges | Yes | 203.0.113.0/24<br>2001:db8::/48 | MFA outside trusted (via all trusted locations) |");
    expect(locations).toContain("Determined by: GPS of the Authenticator app | No policy |");
  });

  it("says when there is no named location, and is not written when the licence is missing", async () => {
    const files = render(await read(fakeGraph()));
    expect(page(files, "Conditional-Access/Named-locations")).toContain("## Named locations\n\nNo named locations are configured.");
    expect(page(files, "Conditional-Access")).toContain("| [Named locations](./Conditional-Access/Named-locations.md) | 0 named locations |");
    const p1 = new GraphApiError(403, { error: { code: "Authentication_RequestFromNonPremiumTenantOrB2CTenant", message: "x" } });
    const unlicensed = await read(fakeGraph({ "/identity/conditionalAccess/namedLocations": p1, "/identity/conditionalAccess/policies?$top=999": p1 }));
    expect(unlicensed.readErrors).toEqual([]);
    expect(unlicensed.pages.find((p) => p.id === "conditional-access")?.subpages ?? []).toEqual([]);
    // Locations readable while the policies are not: no page that would call every location unused.
    const policiesOnly = await read(fakeGraph({ "/identity/conditionalAccess/namedLocations": LOCATIONS, "/identity/conditionalAccess/policies?$top=999": p1 }));
    expect(policiesOnly.pages.find((p) => p.id === "conditional-access")?.subpages ?? []).toEqual([]);
  });
});

describe("tenant documentation: start page", () => {
  const org = { displayName: "Contoso Ltd", initialDomain: "contoso.onmicrosoft.com", defaultDomain: "contoso.example" };
  const meta = { tenantLabel: "T", tenantId: TENANT_ID, version: "1.2.3", organization: org };
  const model = buildTenantDocModel([driftEntry("tenant-authz", 2), entry("auth-strength", ["matches"])], { objects: new Map() }, meta);
  /** The start page as one render writes it, keyed by path. */
  const start = (opts: Partial<Parameters<typeof renderTenantDocumentation>[1]> = {}, m: TenantDocModel = model) =>
    renderTenantDocumentation(m, { ...RUN, folder: FOLDER, pictures: {}, ...opts });

  it("orders its blocks: logo, title, purpose, facts, status, picture, contents, PDF, reading guide, contacts", () => {
    expect(model.home.blocks.map((b) => (b.kind === "slot" ? b.name : b.kind === "heading" ? `${b.kind}:${b.text}` : b.kind))).toEqual([
      "logo",
      "heading:Contoso Ltd – Microsoft Entra tenant documentation",
      "paragraph",
      "facts",
      "paragraph",
      "picture",
      "heading:Contents",
      "table",
      "pdf",
      "heading:How to read the status",
      "bullets",
      "contacts",
    ]);
    const page = start({ logo: { fileName: "logo.png" }, pdf: true, contacts: { itsmIncidentUrl: "https://itsm.example/inc" } }, model)[
      `${FOLDER}.md`
    ];
    const order = ["<p align=\"center\"><img", "# Contoso Ltd", "IDemFlow generates", "| Fact | Value |", "**⚠️ 2 deviations**", "## Contents", "[The whole documentation as one PDF]", "## How to read the status", "- In sync:", "- N deviations:", "- Not fully checked:", "- Not available:", "- Not read:", "## IT contacts"];
    const at = order.map((text) => page.indexOf(text));
    expect(at.every((i) => i >= 0), JSON.stringify(at)).toBe(true);
    expect([...at].sort((a, b) => a - b)).toEqual(at);
  });

  it("names the key facts, and says Unknown for what could not be read", () => {
    expect(startPageFacts(model, { version: 4, changedOn: "2026-11-20" })).toEqual([
      ["Organization", "Contoso Ltd"],
      ["Tenant ID", TENANT_ID],
      ["Primary domain", "contoso.example"],
      ["Version", "4"],
      ["As of", "2026-11-20"],
      ["Generated by", "IDemFlow 1.2.3"],
    ]);
    const unread = buildTenantDocModel([entry("tenant-authz", ["matches"])], { objects: new Map() }, { ...meta, organization: null });
    expect(customerNameOf(unread)).toBe("T");
    expect(startPageFacts(unread, { version: 1, changedOn: "2026-11-20" }).slice(0, 3)).toEqual([
      ["Organization", "Unknown"],
      ["Tenant ID", TENANT_ID],
      ["Primary domain", "Unknown"],
    ]);
    const noDefault = buildTenantDocModel([], { objects: new Map() }, { ...meta, organization: { ...org, defaultDomain: null } });
    expect(startPageFacts(noDefault, RUN)[2]).toEqual(["Primary domain", "Unknown"]);
    expect(start({}, unread)[`${FOLDER}.md`]).toContain("| Organization | Unknown |\n| Tenant ID |");
  });

  it("lists only the contacts that are set, and leaves the section out when none is", () => {
    const some = start({ contacts: { itsmChangeUrl: "https://itsm.example/change (new)", serviceDeskPhone: "+49 30 1234" } })[`${FOLDER}.md`];
    expect(some).toContain(
      "## IT contacts\n\n- ITSM Change Request: [Submit a change](https://itsm.example/change%20%28new%29) — for planned changes\n- Service Desk: +49 30 1234\n",
    );
    expect(some).not.toContain("ITSM Incident");
    expect(some).not.toContain("Microsoft Teams");
    for (const contacts of [undefined, {}, { itsmIncidentUrl: "", teamsSupportUrl: "" }]) {
      expect(start({ contacts })[`${FOLDER}.md`]).not.toContain("IT contacts");
    }
  });

  it("links the PDF only when the job generates one", () => {
    expect(start({ pdf: true })[`${FOLDER}.md`]).toContain("\n\n[The whole documentation as one PDF](./Tenant-Documentation/tenant-documentation.pdf)\n\n");
    expect(start({ pdf: false })[`${FOLDER}.md`]).not.toContain(".pdf");
    expect(start()[`${FOLDER}.md`]).not.toContain(".pdf");
  });

  it("shows a status as its badge, and one without a badge as emoji and word", () => {
    const page = start({ badges: { "2 deviations": "status-2-deviations.png" } })[`${FOLDER}.md`];
    const badge = '<img src="./Tenant-Documentation/.attachments/status-2-deviations.png" height="20" alt="2 deviations">';
    expect(page).toContain(`\n\n${badge} 1 of 2 areas deviate from the desired state, 2 settings in total.\n\n`);
    expect(page).toContain(`| [Tenant Authorization](./Tenant-Documentation/Tenant-Authorization.md) | ${badge} |`);
    expect(page).toContain("| [Authentication Strength](./Tenant-Documentation/Authentication-Strength.md) | ✅ In sync |");
    // Category pages keep their alerts and emoji (start page spec 22).
    expect(start({ badges: { "In sync": "status-in-sync.png" } })[`${FOLDER}/Authentication-Strength.md`]).not.toContain("<img");
  });

  it("writes the root README only on request, with links and images relative to the root", () => {
    expect(start()).not.toHaveProperty(["README.md"]);
    const opts = { startPage: true, logo: { fileName: "logo.png" }, badges: { "In sync": "status-in-sync.png" }, pdf: true };
    for (const [platform, home, page] of [
      ["github", `${FOLDER}/README.md`, "Authentication-Strength.md"],
      ["azure-devops", `${FOLDER}.md`, "Authentication-Strength.md"],
    ] as const) {
      const files = start({ ...opts, platform, pictures: { home: "image" } });
      const root = files["README.md"];
      const fromFolder = platform === "github" ? "./" : "./Tenant-Documentation/";
      // The same page, only the relative paths differ (start page spec 5).
      expect(root).toBe(files[home].split(fromFolder).join("./Docs/Tenant-Documentation/"));
      expect(root).toContain(`(./Docs/Tenant-Documentation/${page})`);
      expect(root).toContain('src="./Docs/Tenant-Documentation/.attachments/logo.png"');
      expect(root).toContain('src="./Docs/Tenant-Documentation/.attachments/status-in-sync.png"');
      expect(root).toContain("(./Docs/Tenant-Documentation/.attachments/home.png)");
      expect(root).toContain("(./Docs/Tenant-Documentation/tenant-documentation.pdf)");
      expect(files[home]).toContain(`(${fromFolder}${page})`);
      expect(files[home]).toContain(`src="${fromFolder}.attachments/logo.png"`);
    }
  });

  it("centres the logo at 80 px with its alt text, else the customer's name", () => {
    expect(start({ logo: { fileName: "logo.jpg" } })[`${FOLDER}.md`].startsWith(
      '<p align="center"><img src="./Tenant-Documentation/.attachments/logo.jpg" height="80" alt="Contoso Ltd logo"></p>\n\n# Contoso Ltd',
    )).toBe(true);
    expect(start({ logo: { fileName: "logo.png", alt: 'Contoso "blue" & <co>' } })[`${FOLDER}.md`]).toContain(
      'height="80" alt="Contoso &#34;blue&#34; &#38; &#60;co&#62;"></p>',
    );
    expect(start()[`${FOLDER}.md`].startsWith("# Contoso Ltd – Microsoft Entra tenant documentation\n\n")).toBe(true);
  });
});

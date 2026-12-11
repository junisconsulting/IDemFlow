/**
 * Tests for the settings export/import rules (src/lib/settings-backup.ts).
 *
 * Two things must never regress here. The export is a file an admin will
 * mail around, so anything credential-shaped has to stay out of it — and
 * the import reads a file from a picker, so a damaged one has to be
 * rejected before a single write request goes out.
 */

import { describe, it, expect } from "vitest";
import {
  buildBackup,
  parseBackup,
  BACKUP_VERSION,
  type BackupSources,
} from "../src/lib/settings-backup";
import { base64ToBytes, bytesToBase64 } from "../src/lib/base64";
import type { Automation } from "../src/types/automation";
import type { NotificationTemplate } from "../src/types/notificationTemplate";
import type { ConnectedTenant } from "../src/types/tenant";

/** Minimal but realistic inputs, as the five endpoints return them. */
function sources(overrides: Partial<BackupSources> = {}): BackupSources {
  return {
    config: {
      backendAuthMode: "app-registration",
      notificationMailbox: "iam@example.com",
      brandPrimary: "#123456",
      // Derived fields the server computes and sends back on every GET.
      hasClientSecret: true,
      clientSecretFromEnv: true,
      clientIdFromEnv: true,
      githubAppId: "123456",
      hasGithubAppPrivateKey: true,
      githubAppIdFromEnv: false,
      githubAppPrivateKeyFromEnv: true,
      hasAnthropicApiKey: true,
      anthropicApiKeyFromEnv: true,
      hasFoundryApiKey: true,
      foundryApiKeyFromEnv: true,
      notificationsEnabled: true,
      brandResolved: { brandPrimary: "#123456" },
      ownAppIds: ["00000000-0000-0000-0000-000000000001"],
    },
    templates: {},
    automations: [],
    postureOverrides: { version: 1, overrides: {}, activePostures: {} },
    caGovernance: { version: 1, tenants: {} },
    tenants: [],
    customerLogo: null,
    appVersion: "1.2.3",
    ...overrides,
  };
}

/** A template as the server returns it, with metadata derived on read. */
function template(key: string, extra: Partial<NotificationTemplate> = {}): NotificationTemplate {
  return {
    key,
    name: key,
    description: "",
    subject: "Subject",
    body: "<html/>",
    content: { intro: "hello" } as NotificationTemplate["content"],
    variables: [],
    ...extra,
  };
}

/** An automation as the server returns it, runtime fields included. */
function automation(extra: Partial<Automation> = {}): Automation {
  return {
    id: "auto-1700000000000",
    name: "Guest cleanup",
    description: "",
    templateId: "inactive-guest-cleanup",
    status: "enabled",
    tier: "t2",
    schedule: { frequency: "daily", timeUtc: 3 },
    executionMode: "dry-run",
    parameters: { inactiveDays: 90 },
    lastRunAt: "2026-08-01T03:00:00.000Z",
    lastRunStatus: "success",
    nextRunAt: "2026-09-01T03:00:00.000Z",
    createdAt: "2026-01-01T00:00:00.000Z",
    ...extra,
  };
}

describe("buildBackup — settings", () => {
  it("carries admin-set config through", () => {
    const backup = buildBackup(sources());
    expect(backup.config.backendAuthMode).toBe("app-registration");
    expect(backup.config.brandPrimary).toBe("#123456");
    expect(backup.config.githubAppId).toBe("123456");
  });

  it("drops the secret flag and server-derived fields", () => {
    const backup = buildBackup(sources());
    expect(backup.config).not.toHaveProperty("hasClientSecret");
    expect(backup.config).not.toHaveProperty("clientSecretFromEnv");
    expect(backup.config).not.toHaveProperty("clientIdFromEnv");
    expect(backup.config).not.toHaveProperty("hasGithubAppPrivateKey");
    expect(backup.config).not.toHaveProperty("githubAppIdFromEnv");
    expect(backup.config).not.toHaveProperty("githubAppPrivateKeyFromEnv");
    expect(backup.config).not.toHaveProperty("hasAnthropicApiKey");
    expect(backup.config).not.toHaveProperty("anthropicApiKeyFromEnv");
    expect(backup.config).not.toHaveProperty("hasFoundryApiKey");
    expect(backup.config).not.toHaveProperty("foundryApiKeyFromEnv");
    expect(backup.config).not.toHaveProperty("notificationsEnabled");
    expect(backup.config).not.toHaveProperty("brandResolved");
    expect(backup.config).not.toHaveProperty("ownAppIds");
  });

  it("never carries a client secret, even if the server started sending one", () => {
    const backup = buildBackup(
      sources({
        config: { backendClientSecret: "super-secret", githubAppPrivateKey: "github-key", anthropicApiKey: "sk-ant-key", foundryApiKey: "foundry-key", teamName: "IAM" },
      }),
    );
    expect(JSON.stringify(backup)).not.toContain("super-secret");
    expect(JSON.stringify(backup)).not.toContain("github-key");
    expect(JSON.stringify(backup)).not.toContain("sk-ant-key");
    expect(JSON.stringify(backup)).not.toContain("foundry-key");
    expect(backup.config.teamName).toBe("IAM");
  });

  it("stamps the current format version", () => {
    expect(buildBackup(sources()).idemflow.version).toBe(BACKUP_VERSION);
  });
});

describe("buildBackup — mail templates", () => {
  it("keeps edited templates and drops untouched ones", () => {
    const backup = buildBackup(
      sources({
        templates: {
          edited: template("edited", { isCustomized: true }),
          untouched: template("untouched", { isCustomized: false }),
        },
      }),
    );
    expect(backup.notificationTemplates.map((t) => t.key)).toEqual(["edited"]);
  });

  it("keeps an untouched template that carries a tenant link", () => {
    // documentUrl sits outside the isCustomized comparison on purpose, so a
    // template whose only change is a link would otherwise be dropped.
    const backup = buildBackup(
      sources({
        templates: {
          linked: template("linked", { isCustomized: false, documentUrl: "https://intra/guide" }),
        },
      }),
    );
    expect(backup.notificationTemplates).toHaveLength(1);
    expect(backup.notificationTemplates[0].documentUrl).toBe("https://intra/guide");
  });
});

describe("buildBackup — automations", () => {
  it("strips runtime state and forces the imported copy to be disabled", () => {
    const [exported] = buildBackup(sources({ automations: [automation()] })).automations;
    expect(exported).not.toHaveProperty("id");
    expect(exported).not.toHaveProperty("lastRunAt");
    expect(exported).not.toHaveProperty("nextRunAt");
    expect(exported).not.toHaveProperty("createdAt");
    expect(exported.status).toBe("disabled");
    // Configuration survives.
    expect(exported.name).toBe("Guest cleanup");
    expect(exported.parameters).toEqual({ inactiveDays: 90 });
  });

  it("drops the drift report's run state, which only means something on this instance", () => {
    const [exported] = buildBackup(
      sources({
        automations: [
          automation({
            driftState: { live: { version: 1, tenantId: "t", categories: {} } },
            driftResult: { checkedAt: "2026-11-29T10:00:00.000Z", checks: [] },
          }),
        ],
      }),
    ).automations;
    expect(exported).not.toHaveProperty("driftState");
    expect(exported).not.toHaveProperty("driftResult");
  });

  it("drops the T0 Rights Watch's record and its server-only holder list", () => {
    const [exported] = buildBackup(
      sources({
        automations: [
          // The holder list is not on the Automation type: the server never hands it out.
          { ...automation({ t0WatchResult: { checkedAt: "2026-12-01T10:00:00.000Z", entries: [], unreadable: [] } }), t0WatchHolders: ["k"] } as Automation,
        ],
      }),
    ).automations;
    expect(exported).not.toHaveProperty("t0WatchResult");
    expect(exported).not.toHaveProperty("t0WatchHolders");
  });
});

describe("buildBackup — tenants", () => {
  it("excludes the home tenant, which every instance bootstraps itself", () => {
    const tenant = (id: string, isHomeTenant: boolean): ConnectedTenant => ({
      id,
      displayName: id,
      cloud: "global",
      clientId: "c-" + id,
      isHomeTenant,
      enabled: true,
      createdAt: "2026-01-01T00:00:00.000Z",
    });
    const backup = buildBackup(
      sources({ tenants: [tenant("home", true), tenant("other", false)] }),
    );
    expect(backup.tenants.map((t) => t.id)).toEqual(["other"]);
  });
});

describe("buildBackup — baselines", () => {
  it("omits an empty slice instead of writing it as {}", () => {
    // The endpoint replaces any slice it receives, so an exported `{}`
    // would wipe the target's posture selection on import.
    const backup = buildBackup(
      sources({ postureOverrides: { version: 1, overrides: {}, activePostures: {} } }),
    );
    expect(backup.postureOverrides).not.toHaveProperty("overrides");
    expect(backup.postureOverrides).not.toHaveProperty("activePostures");
  });

  it("carries a posture selection even when no resource was customized", () => {
    const backup = buildBackup(
      sources({
        postureOverrides: { version: 1, overrides: {}, activePostures: { identity: "restrictive" } },
      }),
    );
    expect(backup.postureOverrides.activePostures).toEqual({ identity: "restrictive" });
    expect(backup.postureOverrides).not.toHaveProperty("overrides");
  });
});

describe("parseBackup", () => {
  const valid = () => JSON.stringify(buildBackup(sources()));

  it("accepts a file this version wrote", () => {
    const result = parseBackup(valid());
    expect("backup" in result).toBe(true);
  });

  it("rejects non-JSON", () => {
    const result = parseBackup("{not json");
    expect(result).toEqual({ error: expect.stringContaining("not valid JSON") });
  });

  it("rejects a JSON file that is not an export", () => {
    expect(parseBackup('{"hello":"world"}')).toHaveProperty("error");
    expect(parseBackup("[1,2,3]")).toHaveProperty("error");
  });

  it("rejects a future format version instead of guessing", () => {
    const result = parseBackup(JSON.stringify({ idemflow: { version: 2 }, config: {} }));
    expect(result).toEqual({ error: expect.stringContaining("version 2") });
  });

  it("rejects a damaged section rather than silently importing fewer items", () => {
    const result = parseBackup(
      JSON.stringify({ idemflow: { version: BACKUP_VERSION }, automations: "oops" }),
    );
    expect(result).toEqual({ error: expect.stringContaining("automations") });
  });

  it("rejects a list holding a non-object, which the import loop would throw on", () => {
    for (const section of ["notificationTemplates", "automations", "tenants"]) {
      const result = parseBackup(
        JSON.stringify({ idemflow: { version: BACKUP_VERSION }, [section]: [null] }),
      );
      expect(result).toHaveProperty("error");
      expect(
        parseBackup(JSON.stringify({ idemflow: { version: BACKUP_VERSION }, [section]: ["nope"] })),
      ).toHaveProperty("error");
    }
  });

  it("tolerates missing sections", () => {
    const result = parseBackup(JSON.stringify({ idemflow: { version: BACKUP_VERSION } }));
    expect("backup" in result).toBe(true);
    if ("backup" in result) {
      expect(result.backup.automations).toEqual([]);
      expect(result.backup.config).toEqual({});
    }
  });
});

describe("Conditional Access governance", () => {
  const tenantConfig = {
    breakGlassUserIds: ["00000000-0000-4000-8000-000000000001"],
    snapshot: { capturedAt: "2026-09-11T10:00:00Z", policies: [] },
  };

  it("omits the section entirely when no tenant configured anything", () => {
    // Present-but-empty would overwrite the target instance's real
    // snapshots and break-glass declarations on import — the same trap
    // the posture slices document above.
    const backup = buildBackup(sources());
    expect(backup.caGovernance).toBeUndefined();
  });

  it("exports each tenant's configuration under its tenant id", () => {
    const backup = buildBackup(
      sources({
        caGovernance: {
          version: 1,
          tenants: { "11111111-1111-1111-1111-111111111111": tenantConfig },
        },
      }),
    );
    expect(backup.caGovernance?.tenants).toEqual({
      "11111111-1111-1111-1111-111111111111": tenantConfig,
    });
  });

  it("round-trips through parseBackup", () => {
    const backup = buildBackup(
      sources({
        caGovernance: {
          version: 1,
          tenants: { "11111111-1111-1111-1111-111111111111": tenantConfig },
        },
      }),
    );
    const parsed = parseBackup(JSON.stringify(backup));
    expect("error" in parsed).toBe(false);
    if ("error" in parsed) return;
    expect(parsed.backup.caGovernance?.tenants).toEqual(backup.caGovernance?.tenants);
  });

  it("still imports a file written before this section existed", () => {
    const backup = buildBackup(sources()) as Record<string, unknown>;
    delete backup.caGovernance;
    const parsed = parseBackup(JSON.stringify(backup));
    expect("error" in parsed).toBe(false);
    if ("error" in parsed) return;
    expect(parsed.backup.caGovernance).toBeUndefined();
  });

  it("rejects a damaged section rather than importing nonsense", () => {
    const backup = buildBackup(sources()) as Record<string, unknown>;
    backup.caGovernance = "not an object";
    const parsed = parseBackup(JSON.stringify(backup));
    expect("error" in parsed).toBe(true);
    if (!("error" in parsed)) return;
    expect(parsed.error).toContain("Conditional Access");
  });
});

describe("Account domains", () => {
  const tenant = (id: string, isHomeTenant: boolean, extra: Partial<ConnectedTenant> = {}): ConnectedTenant => ({
    id,
    displayName: id,
    cloud: "global",
    clientId: "c-" + id,
    isHomeTenant,
    enabled: true,
    createdAt: "2026-01-01T00:00:00.000Z",
    ...extra,
  });

  it("exports each tenant's domains under its tenant id, the home tenant included", () => {
    const backup = buildBackup(
      sources({
        tenants: [
          tenant("home", true, { adminAccountDomain: "admins.contoso.com", cloudUserDomain: "contoso.com" }),
          tenant("other", false, { cloudUserDomain: "fabrikam.com" }),
          tenant("plain", false),
        ],
      }),
    );
    // Through JSON, as the file is written: an absent value stays absent.
    expect(JSON.parse(JSON.stringify(backup)).accountDomains).toEqual({
      home: { adminAccountDomain: "admins.contoso.com", cloudUserDomain: "contoso.com" },
      other: { cloudUserDomain: "fabrikam.com" },
    });
    expect(backup.tenants.map((t) => t.id)).toEqual(["other", "plain"]);
  });

  it("omits the section when no tenant has a domain set", () => {
    // Same rule as caGovernance: nothing to carry, no section.
    const backup = buildBackup(sources({ tenants: [tenant("home", true), tenant("other", false)] }));
    expect(backup).not.toHaveProperty("accountDomains");
  });

  it("round-trips through parseBackup", () => {
    const backup = buildBackup(
      sources({ tenants: [tenant("home", true, { adminAccountDomain: "admins.contoso.com" })] }),
    );
    const parsed = parseBackup(JSON.stringify(backup));
    expect("error" in parsed).toBe(false);
    if ("error" in parsed) return;
    expect(parsed.backup.accountDomains).toEqual({ home: { adminAccountDomain: "admins.contoso.com" } });
  });

  it("still imports a file written before this section existed", () => {
    const parsed = parseBackup(JSON.stringify(buildBackup(sources())));
    expect("error" in parsed).toBe(false);
    if ("error" in parsed) return;
    expect(parsed.backup.accountDomains).toBeUndefined();
  });

  it("rejects a damaged section before anything is written", () => {
    for (const accountDomains of [
      "contoso.com",
      ["contoso.com"],
      { home: null },
      { home: "contoso.com" },
      { home: { adminAccountDomain: 42 } },
      { home: { cloudUserDomain: null } },
    ]) {
      const parsed = parseBackup(JSON.stringify({ idemflow: { version: BACKUP_VERSION }, accountDomains }));
      expect(parsed, JSON.stringify(accountDomains)).toEqual({
        error: "The account domains section of this file is damaged.",
      });
    }
  });
});

describe("Customer logo", () => {
  // A PNG signature plus bytes above 127, so the Base64 round trip is binary-safe.
  const logoBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0xff, 0x00, 0x80]);

  it("round-trips the file's bytes through parseBackup, outside the config section", () => {
    const backup = buildBackup(sources({ customerLogo: bytesToBase64(logoBytes.buffer) }));
    expect(backup.config).not.toHaveProperty("customerLogo");
    const parsed = parseBackup(JSON.stringify(backup));
    expect("error" in parsed).toBe(false);
    if ("error" in parsed) return;
    expect(base64ToBytes(parsed.backup.customerLogo ?? "")).toEqual(logoBytes);
  });

  it("leaves the section out when the instance has no logo, and parses that as none", () => {
    const backup = buildBackup(sources());
    expect(backup).not.toHaveProperty("customerLogo");
    const parsed = parseBackup(JSON.stringify(backup));
    expect("error" in parsed).toBe(false);
    if ("error" in parsed) return;
    expect(parsed.backup.customerLogo).toBeUndefined();
  });

  it("rejects a damaged section before anything is written", () => {
    for (const customerLogo of ["", "not base64!", "abc", 42, null, ["iVBORw=="]]) {
      const parsed = parseBackup(JSON.stringify({ idemflow: { version: BACKUP_VERSION }, customerLogo }));
      expect(parsed, JSON.stringify(customerLogo)).toEqual({
        error: "The customer logo section of this file is damaged.",
      });
    }
  });
});

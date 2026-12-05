import { describe, it, expect } from "vitest";
import {
  classifyConnector,
  describeQuarantineReason,
  evaluateHealth,
  parseGraphDate,
  type HealthInput,
} from "@/lib/scim/scimConnection";

const NOW = new Date("2026-08-22T12:00:00Z");
const daysAgo = (n: number) =>
  new Date(NOW.getTime() - n * 86_400_000).toISOString();

/** A healthy outbound SCIM connection — every test overrides one thing. */
function connection(overrides: Partial<HealthInput> = {}): HealthInput {
  return {
    statusCode: "Active",
    scheduleState: "Active",
    lastSuccessAt: daysAgo(1),
    successiveFailures: 0,
    appEnabled: true,
    assignedPrincipals: 42,
    connectorKind: "outbound-scim",
    now: NOW,
    ...overrides,
  };
}

describe("parseGraphDate", () => {
  it("nulls the zero-date sentinel instead of reading it as year 1", () => {
    expect(parseGraphDate("0001-01-01T00:00:00Z")).toBeNull();
  });

  it("nulls empty and unparseable values", () => {
    expect(parseGraphDate(null)).toBeNull();
    expect(parseGraphDate("")).toBeNull();
    expect(parseGraphDate("not a date")).toBeNull();
  });

  it("passes a real timestamp through unchanged", () => {
    expect(parseGraphDate("2026-08-20T10:00:00Z")).toBe("2026-08-20T10:00:00Z");
  });
});

describe("classifyConnector", () => {
  it("recognises outbound SCIM templates", () => {
    expect(classifyConnector("scim")).toBe("outbound-scim");
    expect(classifyConnector("customappsso")).toBe("outbound-scim");
    expect(classifyConnector("SalesforceOutDelta")).toBe("outbound-scim");
    expect(classifyConnector("BoxOutDelta")).toBe("outbound-scim");
  });

  it("recognises inbound HR templates", () => {
    expect(classifyConnector("Workday2AAD")).toBe("inbound-hr");
    expect(classifyConnector("SuccessFactors2AD")).toBe("inbound-hr");
    expect(classifyConnector("API2AAD")).toBe("inbound-hr");
  });

  it("classifies cloud sync / on-premises templates before the 2AAD rule", () => {
    // "AD2AAD" also ends in "2aad" — the on-premises rule must win.
    expect(classifyConnector("AD2AAD")).toBe("on-prem");
    expect(classifyConnector("AD2AADProvisioning")).toBe("on-prem");
    expect(classifyConnector("OnPremisesEcmaConnector")).toBe("on-prem");
  });

  it("falls back to unknown rather than guessing", () => {
    expect(classifyConnector("SomeVendorThing")).toBe("unknown");
  });
});

describe("evaluateHealth", () => {
  it("reports a running, recently successful connection as healthy", () => {
    expect(evaluateHealth(connection())).toBe("healthy");
  });

  it("reports a disabled app with a configured job as orphaned", () => {
    expect(evaluateHealth(connection({ appEnabled: false }))).toBe("orphaned");
  });

  it("reports an outbound connection with nobody assigned as orphaned", () => {
    expect(evaluateHealth(connection({ assignedPrincipals: 0 }))).toBe("orphaned");
  });

  it("does NOT call an inbound HR connection orphaned for zero assignments", () => {
    // Inbound connectors are scoped by attribute filters, not app assignments.
    expect(
      evaluateHealth(connection({ connectorKind: "inbound-hr", assignedPrincipals: 0 })),
    ).toBe("healthy");
  });

  it("treats an unreadable assignment count as unknown, not zero", () => {
    expect(evaluateHealth(connection({ assignedPrincipals: null }))).toBe("healthy");
  });

  it("reports quarantine", () => {
    expect(evaluateHealth(connection({ statusCode: "Quarantine" }))).toBe("quarantined");
  });

  it("reports a job that has never succeeded as never-run", () => {
    expect(evaluateHealth(connection({ statusCode: "NotRun", lastSuccessAt: null }))).toBe(
      "never-run",
    );
    expect(evaluateHealth(connection({ lastSuccessAt: null }))).toBe("never-run");
  });

  it("reports a paused job and a disabled schedule as paused", () => {
    expect(evaluateHealth(connection({ statusCode: "Paused" }))).toBe("paused");
    expect(evaluateHealth(connection({ scheduleState: "Disabled" }))).toBe("paused");
  });

  it("reports a connection that has not succeeded in over a week as stale", () => {
    expect(evaluateHealth(connection({ lastSuccessAt: daysAgo(8) }))).toBe("stale");
    expect(evaluateHealth(connection({ lastSuccessAt: daysAgo(6) }))).toBe("healthy");
  });

  it("reports consecutive complete failures as stale even when recent", () => {
    expect(evaluateHealth(connection({ successiveFailures: 3 }))).toBe("stale");
  });

  it("prefers orphaned over quarantined when both apply", () => {
    expect(
      evaluateHealth(connection({ appEnabled: false, statusCode: "Quarantine" })),
    ).toBe("orphaned");
  });
});

describe("describeQuarantineReason", () => {
  it("explains the known reasons in plain language", () => {
    expect(describeQuarantineReason("EncounteredQuarantineException")).toContain(
      "credentials",
    );
    expect(describeQuarantineReason("EncounteredEscrowProportionThreshold")).toContain(
      "40%",
    );
  });

  it("passes an unrecognised reason through instead of swallowing it", () => {
    expect(describeQuarantineReason("SomethingNew")).toBe("SomethingNew");
  });

  it("returns null when there is no reason", () => {
    expect(describeQuarantineReason(null)).toBeNull();
  });
});

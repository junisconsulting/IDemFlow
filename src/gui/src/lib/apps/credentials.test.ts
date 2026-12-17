import { describe, it, expect, vi, afterEach } from "vitest";
import {
  credentialStatus,
  buildCredentials,
  federatedSubjectLabel,
  holdsNoCredential,
} from "@/lib/apps/credentials";
import type {
  GraphKeyCredential,
  GraphPasswordCredential,
  GraphFederatedIdentityCredential,
} from "@/lib/apps/credentials";

/** Fixed "now" so the day-boundary cases are not flaky. */
const NOW = new Date("2026-08-18T12:00:00.000Z");

/** Offset from NOW in days, as the ISO string Graph would return. */
function daysFromNow(days: number): string {
  return new Date(NOW.getTime() + days * 86_400_000).toISOString();
}

afterEach(() => {
  vi.useRealTimers();
});

function freezeClock() {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
}

describe("credentialStatus", () => {
  it("reports a past expiry as expired", () => {
    freezeClock();
    expect(credentialStatus(daysFromNow(-1))).toBe("expired");
    expect(credentialStatus(daysFromNow(-365))).toBe("expired");
  });

  it("reports the 30-day window as expiring", () => {
    freezeClock();
    expect(credentialStatus(daysFromNow(30))).toBe("expiring");
    expect(credentialStatus(daysFromNow(1))).toBe("expiring");
    // Just inside the boundary — still expiring, not yet expired.
    expect(credentialStatus(daysFromNow(0.001))).toBe("expiring");
  });

  it("reports anything beyond 30 days as active", () => {
    freezeClock();
    expect(credentialStatus(daysFromNow(31))).toBe("active");
    expect(credentialStatus(daysFromNow(365))).toBe("active");
  });

  it("takes another window when asked (credentials=expiring:<days>)", () => {
    freezeClock();
    expect(credentialStatus(daysFromNow(7), 7)).toBe("expiring");
    expect(credentialStatus(daysFromNow(8), 7)).toBe("active");
    expect(credentialStatus(daysFromNow(60), 90)).toBe("expiring");
    expect(credentialStatus(daysFromNow(-1), 7)).toBe("expired");
  });

  it("treats a missing expiry as active, not unknown", () => {
    // The only credential kind with no endDateTime is a federated credential,
    // which genuinely never expires — so "active" is the correct reading.
    expect(credentialStatus(null)).toBe("active");
    expect(credentialStatus(undefined)).toBe("active");
    expect(credentialStatus("")).toBe("active");
  });
});

describe("buildCredentials", () => {
  const key: GraphKeyCredential = {
    keyId: "key-1",
    displayName: "Signing cert",
    startDateTime: daysFromNow(-10),
    endDateTime: daysFromNow(90),
  };
  const password: GraphPasswordCredential = {
    keyId: "pw-1",
    displayName: "CI secret",
    hint: "abc",
    startDateTime: daysFromNow(-5),
    endDateTime: daysFromNow(-1),
  };
  const federated: GraphFederatedIdentityCredential = {
    id: "fic-1",
    name: "github-main",
    issuer: "https://token.actions.githubusercontent.com",
    subject: "repo:acme/infra:ref:refs/heads/main",
    audiences: ["api://AzureADTokenExchange"],
  };

  it("projects all three collections into one flat list", () => {
    freezeClock();
    const creds = buildCredentials([key], [password], [federated]);

    expect(creds.map((c) => c.type)).toEqual([
      "Certificate",
      "Secret",
      "FederatedIdentity",
    ]);
    expect(creds[0]).toMatchObject({
      keyId: "key-1",
      displayName: "Signing cert",
      expiryDateTime: key.endDateTime,
      status: "active",
    });
    expect(creds[1]).toMatchObject({
      keyId: "pw-1",
      hint: "abc",
      status: "expired",
    });
  });

  it("marks federated credentials active with no expiry", () => {
    // They do not expire: validity lasts as long as the external issuer keeps
    // asserting the subject, so an expiry column must stay empty rather than
    // inventing a date.
    const [fic] = buildCredentials([], [], [federated]);
    expect(fic).toMatchObject({
      type: "FederatedIdentity",
      keyId: "fic-1",
      displayName: "github-main",
      startDateTime: null,
      expiryDateTime: null,
      status: "active",
      issuer: federated.issuer,
      subject: federated.subject,
    });
  });

  it("normalises absent optional fields to null rather than undefined", () => {
    const [cert] = buildCredentials(
      [{ keyId: "k", endDateTime: daysFromNow(90) }],
      [],
      [],
    );
    expect(cert.displayName).toBeNull();
    expect(cert.startDateTime).toBeNull();
  });

  it("returns an empty list when the principal holds no credentials", () => {
    expect(buildCredentials([], [], [])).toEqual([]);
  });

  it("tolerates missing arrays from a $select that omitted them", () => {
    // Graph leaves a collection out entirely when it was not selected; the
    // callers pass that through, so undefined must not throw.
    const missing = undefined as unknown as GraphKeyCredential[];
    expect(buildCredentials(missing, missing as never, missing as never)).toEqual(
      [],
    );
  });
});

describe("federatedSubjectLabel", () => {
  it("names an Azure DevOps service connection with its org and project", () => {
    expect(federatedSubjectLabel("sc://contoso/Payments/prod-deploy")).toBe(
      'Azure DevOps service connection "prod-deploy" in contoso/Payments',
    );
  });

  it("degrades to the bare kind when the ADO subject is malformed", () => {
    expect(federatedSubjectLabel("sc://contoso")).toBe(
      "Azure DevOps service connection",
    );
  });

  it("names a GitHub Actions workflow by its repository", () => {
    expect(federatedSubjectLabel("repo:acme/infra:ref:refs/heads/main")).toBe(
      "GitHub Actions workflow in acme/infra",
    );
    expect(federatedSubjectLabel("repo:acme/infra:environment:prod")).toBe(
      "GitHub Actions workflow in acme/infra",
    );
  });

  it("returns null for anything unrecognised, so the raw subject shows", () => {
    // A wrong guess is worse than no label: the subject is what an admin would
    // paste into the issuer's own console to find the workload.
    expect(federatedSubjectLabel("system:serviceaccount:ns:sa")).toBeNull();
    expect(federatedSubjectLabel("")).toBeNull();
    expect(federatedSubjectLabel("https://example.com/whatever")).toBeNull();
  });
});

describe("holdsNoCredential", () => {
  const APP = "11111111-1111-1111-1111-111111111111";
  const none = { credentials: [], applicationUnreadable: false };
  const one = (type: "Secret" | "FederatedIdentity", status: "active" | "expired") => ({
    credentials: [
      { type, displayName: null, keyId: "k", startDateTime: null, expiryDateTime: null, status },
    ],
    applicationUnreadable: false,
  });

  it("is true for an application principal whose full read found nothing", () => {
    expect(holdsNoCredential("Application", APP, none)).toBe(true);
  });

  it("is false for a managed identity, an agent identity or an unknown type", () => {
    expect(holdsNoCredential("ManagedIdentity", APP, none)).toBe(false);
    expect(holdsNoCredential("ServiceIdentity", APP, none)).toBe(false);
    expect(holdsNoCredential(undefined, APP, none)).toBe(false);
  });

  it("is false when the read failed, the application was unreadable or the appId is missing", () => {
    expect(holdsNoCredential("Application", APP, null)).toBe(false);
    expect(holdsNoCredential("Application", APP, { credentials: [], applicationUnreadable: true })).toBe(false);
    expect(holdsNoCredential("Application", undefined, none)).toBe(false);
  });

  it("counts an expired credential and a federated credential as present", () => {
    expect(holdsNoCredential("Application", APP, one("Secret", "expired"))).toBe(false);
    expect(holdsNoCredential("Application", APP, one("FederatedIdentity", "active"))).toBe(false);
  });
});

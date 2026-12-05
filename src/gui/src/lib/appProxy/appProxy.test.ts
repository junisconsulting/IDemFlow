import { describe, it, expect } from "vitest";
import {
  PREAUTH_LABEL,
  appTypeLabel,
  certStatus,
  enumLabel,
  hasCustomDomain,
  publishingStatus,
  yesNo,
} from "@/lib/appProxy/appProxy";

const daysFromNow = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString();

describe("hasCustomDomain", () => {
  it("is true exactly when Graph returns custom-domain certificate metadata", () => {
    expect(
      hasCustomDomain({ verifiedCustomDomainCertificatesMetadata: { subjectName: "CN=x" } })
    ).toBe(true);
    expect(hasCustomDomain({ verifiedCustomDomainCertificatesMetadata: null })).toBe(false);
    expect(hasCustomDomain(null)).toBe(false);
  });
});

describe("publishingStatus", () => {
  /** A readable, published app — every case overrides one thing. */
  const base = {
    accountEnabled: true,
    appObjectId: "obj-1",
    publishing: { isOnPremPublishingEnabled: true },
  };

  it("a disabled service principal wins over the publishing switch", () => {
    expect(publishingStatus({ ...base, accountEnabled: false })).toBe("app-disabled");
  });

  it("no publishing on a READABLE application is a finding: not configured", () => {
    expect(publishingStatus({ ...base, publishing: null })).toBe("not-configured");
  });

  it("no publishing on an UNREADABLE application is unknown, never active", () => {
    expect(publishingStatus({ ...base, publishing: null, appObjectId: null })).toBe("unknown");
  });

  it("publishing switched off on an enabled app", () => {
    expect(
      publishingStatus({ ...base, publishing: { isOnPremPublishingEnabled: false } })
    ).toBe("publishing-off");
  });

  it("active otherwise", () => {
    expect(publishingStatus(base)).toBe("active");
  });
});

describe("certStatus", () => {
  it("default domain when there is no custom-domain certificate", () => {
    expect(certStatus(null)).toBe("default");
    expect(certStatus({ verifiedCustomDomainCertificatesMetadata: null })).toBe("default");
  });

  it("metadata without an expiry date is unknown, never valid", () => {
    expect(
      certStatus({ verifiedCustomDomainCertificatesMetadata: { subjectName: "CN=x" } })
    ).toBe("unknown");
  });

  it("classifies a custom-domain certificate by its expiry date", () => {
    const withExpiry = (expiryDate: string) => ({
      verifiedCustomDomainCertificatesMetadata: { expiryDate },
    });
    expect(certStatus(withExpiry(daysFromNow(-1)))).toBe("expired");
    expect(certStatus(withExpiry(daysFromNow(10)))).toBe("expiring");
    expect(certStatus(withExpiry(daysFromNow(365)))).toBe("active");
  });
});

describe("labels", () => {
  it("passes unknown enum values through raw and honours the empty marker", () => {
    expect(enumLabel(PREAUTH_LABEL, "somethingNew")).toBe("somethingNew");
    expect(enumLabel(PREAUTH_LABEL, null)).toBe("—");
    expect(enumLabel(PREAUTH_LABEL, null, "")).toBe("");
    expect(yesNo(undefined, "")).toBe("");
  });

  it("defaults the application type to Web app", () => {
    expect(appTypeLabel(null)).toBe("Web app");
    expect(appTypeLabel("somethingNew")).toBe("somethingNew");
  });
});

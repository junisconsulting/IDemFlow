import { describe, expect, it } from "vitest";
import { isOutsideDomains, recipientAddress } from "@/lib/mailRecipients";

describe("recipientAddress", () => {
  it("prefers the mailbox address", () => {
    expect(recipientAddress({ mail: "jane@contoso.com", otherMails: ["jane@private.example"] })).toBe("jane@contoso.com");
  });

  it("falls back to the first alternate address, as for a mailbox-less admin account", () => {
    expect(recipientAddress({ mail: null, otherMails: ["", " jane@contoso.com "] })).toBe("jane@contoso.com");
  });

  it("returns null when the user has neither — the pick is refused, never stored as the UPN", () => {
    expect(recipientAddress({ mail: "  ", otherMails: [] })).toBeNull();
    expect(recipientAddress({})).toBeNull();
  });
});

describe("isOutsideDomains", () => {
  const domains = ["contoso.com", "contoso.onmicrosoft.com"];

  it("flags an address outside the verified domains", () => {
    expect(isOutsideDomains("soc@partner.example", domains)).toBe(true);
  });

  it("accepts the tenant's domains, case-insensitively", () => {
    expect(isOutsideDomains("SecOps@Contoso.com", domains)).toBe(false);
    expect(isOutsideDomains("x@contoso.onmicrosoft.com", domains)).toBe(false);
  });

  it("never warns while the domains are unknown", () => {
    expect(isOutsideDomains("soc@partner.example", null)).toBe(false);
    expect(isOutsideDomains("soc@partner.example", [])).toBe(false);
  });
});

import { describe, it, expect } from "vitest";
import { hasPasskey, matchesMethodsFilter, methodBadges, methodsCell, methodsCsvText, type AuthMethod } from "@/lib/users/signInMethods";

const fido2 = (fields: Partial<AuthMethod>): AuthMethod => ({ "@odata.type": "#microsoft.graph.fido2AuthenticationMethod", ...fields });
const type = (name: string): AuthMethod => ({ "@odata.type": `#microsoft.graph.${name}AuthenticationMethod` });
const labels = (methods: AuthMethod[]) => methodBadges(methods).map((b) => b.label);

describe("methodBadges (spec admin-passkey-read, decisions 18–24, 33, 37–40)", () => {
  it("names Microsoft's own passkeys by their AAGUID", () => {
    expect(labels([fido2({ aaGuid: "90a3ccdf-635c-4729-a248-9b709135078f", passkeyType: "deviceBound" })])).toEqual(["Passkey in Microsoft Authenticator"]);
    expect(labels([fido2({ aaGuid: "08987058-CADC-4b81-b6e1-30de50dcbe96", passkeyType: "deviceBound" })])).toEqual(["Passkey on Windows"]);
    expect(labels([fido2({ aaGuid: "6028b017-b1d4-4c02-b4b3-afcdafc96bb2", passkeyType: "deviceBound" })])).toEqual(["Passkey on Windows (software)"]);
  });

  it("classes a passkey by passkeyType alone, whatever its AAGUID (decisions 6, 37)", () => {
    const [synced] = methodBadges([fido2({ aaGuid: "90a3ccdf-635c-4729-a248-9b709135078f", passkeyType: "synced" })]);
    expect(synced).toMatchObject({ label: "Passkey in Microsoft Authenticator", tone: "synced" });
    expect(methodBadges([fido2({ aaGuid: "90a3ccdf-635c-4729-a248-9b709135078f", passkeyType: null })])[0].tone).toBe("passkey");
  });

  it("names a security key by its model only when it is attested, and a synced passkey with its model where Graph has one", () => {
    // As seen live in DEV 2026-12-06
    expect(labels([fido2({ passkeyType: "deviceBound", model: "YubiKey 5 Series with NFC", attestationLevel: "attested" })])).toEqual(["Security key · YubiKey 5 Series with NFC"]);
    expect(labels([fido2({ passkeyType: "deviceBound", model: "Some key", attestationLevel: "notAttested" })])).toEqual(["Device-bound passkey · Some key"]);
    expect(labels([fido2({ passkeyType: "deviceBound", model: null, attestationLevel: "attested" })])).toEqual(["Device-bound passkey"]);
    expect(labels([fido2({ passkeyType: "synced", model: null, attestationLevel: "notAttested" })])).toEqual(["Synced passkey"]);
    expect(labels([fido2({ passkeyType: "synced", model: "iCloud Keychain" })])).toEqual(["Synced passkey · iCloud Keychain"]);
    expect(labels([fido2({ passkeyType: "unknownFutureValue" })])).toEqual(["Passkey (type unknown)"]);
  });

  it("explains a passkey in its tooltip, and tells a synced one that device-bound is safer", () => {
    const [synced] = methodBadges([fido2({ passkeyType: "synced", aaGuid: "a11a5faa-9f32-4b8c-8c5d-2f7d13e8c942", displayName: "Edge", attestationLevel: "notAttested" })]);
    expect(synced.tooltip).toContain("AAGUID: a11a5faa-9f32-4b8c-8c5d-2f7d13e8c942");
    expect(synced.tooltip).toContain("Name: Edge");
    expect(synced.tooltip).toContain("reported by the authenticator");
    expect(synced.tooltip).toContain("device-bound passkey is safer");
    const [attested] = methodBadges([fido2({ passkeyType: "deviceBound", model: "K", attestationLevel: "attested" })]);
    expect(attested.tooltip).not.toContain("reported by the authenticator");
  });

  it("puts passkeys first, the same ones merged, then the other methods once in a fixed order", () => {
    const methods = [
      type("temporaryAccessPass"),
      type("phone"),
      type("phone"),
      type("password"),
      type("hardwareOath"),
      fido2({ passkeyType: "deviceBound", model: "A", attestationLevel: "attested" }),
      fido2({ passkeyType: "deviceBound", model: "B", attestationLevel: "attested" }),
      fido2({ passkeyType: "deviceBound", model: "A", attestationLevel: "attested" }),
      type("windowsHelloForBusiness"),
      type("microsoftAuthenticator"),
    ];
    expect(labels(methods)).toEqual([
      "Security key · A (2)",
      "Security key · B",
      "Windows Hello for Business",
      "Authenticator",
      "Phone",
      "Password",
      "Temporary Access Pass",
      "hardwareOath",
    ]);
  });

  it("merges Windows Hello registrations into one badge whose tooltip names each device (decision 40)", () => {
    const whfb = (device: string | null): AuthMethod => ({ "@odata.type": "#microsoft.graph.windowsHelloForBusinessAuthenticationMethod", displayName: device });
    expect(methodBadges([whfb("LAPTOP-1")])).toEqual([{ label: "Windows Hello for Business", tone: "deviceBound", tooltip: "Device: LAPTOP-1" }]);
    expect(methodBadges([whfb("LAPTOP-1"), whfb(null)])).toEqual([
      { label: "Windows Hello for Business (2)", tone: "deviceBound", tooltip: "Device: LAPTOP-1\n\nDevice: not reported" },
    ]);
  });

  it("marks a password-only account and an empty list", () => {
    expect(methodBadges([type("password")])).toEqual([{ label: "Password only", tone: "weak" }]);
    expect(methodBadges([])).toEqual([{ label: "No sign-in methods", tone: "weak" }]);
  });
});

describe("hasPasskey (decision 5)", () => {
  it("counts every passkey, synced ones and Windows Hello for Business included", () => {
    expect(hasPasskey([fido2({ passkeyType: "synced" })])).toBe(true);
    expect(hasPasskey([type("windowsHelloForBusiness")])).toBe(true);
    expect(hasPasskey([type("password"), type("microsoftAuthenticator")])).toBe(false);
  });
});

describe("methodsCell and its filter (decisions 14, 15, 34, 35, 37, 44)", () => {
  const read = new Map([
    ["db", { state: "read" as const, methods: [type("windowsHelloForBusiness"), fido2({ passkeyType: "synced" })] }],
    ["sy", { state: "read" as const, methods: [fido2({ passkeyType: "synced" })] }],
    ["un", { state: "read" as const, methods: [fido2({ passkeyType: null })] }],
    ["pw", { state: "read" as const, methods: [type("password")] }],
    ["no", { state: "read" as const, methods: [type("password"), type("phone")] }],
    ["x", { state: "unknown" as const, reason: "Microsoft throttled the read. Try again." }],
  ]);
  const cell = (id: string, userStatus = "enabled") => methodsCell({ id, userStatus }, read);

  it("never reads disabled or deleted accounts, and shows … until the account's outcome is in", () => {
    expect(cell("db", "disabled")).toEqual({ kind: "notRead", text: "Not read (disabled)" });
    expect(cell("db", "deleted")).toEqual({ kind: "notRead", text: "Not read (deleted)" });
    expect(methodsCell({ id: "db", userStatus: "enabled" }, undefined)).toEqual({ kind: "loading" });
    expect(cell("missing")).toEqual({ kind: "loading" });
    expect(cell("x")).toEqual({ kind: "unknown", reason: "Microsoft throttled the read. Try again." });
    expect(methodsCell({ id: "db", userStatus: "enabled" }, { reason: "Needs Global Reader." })).toEqual({ kind: "unknown", reason: "Needs Global Reader." });
  });

  it("filters by the strongest passkey, with No passkey covering password-only accounts", () => {
    const match = (id: string, selected: string[]) => matchesMethodsFilter(cell(id), selected);
    expect(match("db", ["deviceBound"])).toBe(true);
    expect(match("db", ["syncedOnly"])).toBe(false);
    expect(match("sy", ["syncedOnly"])).toBe(true);
    expect(["un", "db", "sy"].some((id) => match(id, ["noPasskey"]))).toBe(false);
    expect(match("un", ["deviceBound"]) || match("un", ["syncedOnly"])).toBe(false);
    expect(match("pw", ["noPasskey"])).toBe(true);
    expect(match("pw", ["passwordOnly"])).toBe(true);
    expect(match("no", ["noPasskey"])).toBe(true);
    expect(match("no", ["passwordOnly"])).toBe(false);
    expect(match("x", ["unknown"])).toBe(true);
    expect(matchesMethodsFilter(cell("db", "disabled"), ["noPasskey", "unknown"])).toBe(false);
    expect(match("x", [])).toBe(true);
    expect(match("missing", ["noPasskey"])).toBe(true);
  });

  it("writes the CSV value: labels, the not-read text, or (unknown)", () => {
    expect(methodsCsvText(cell("db"))).toBe("Windows Hello for Business; Synced passkey");
    expect(methodsCsvText(cell("db", "disabled"))).toBe("Not read (disabled)");
    expect(methodsCsvText(cell("x"))).toBe("(unknown)");
    expect(methodsCsvText(cell("missing"))).toBe("(unknown)");
  });
});

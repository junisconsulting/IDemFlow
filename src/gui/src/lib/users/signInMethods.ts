/**
 * The sign-in methods of an admin account, as `GET /users/{id}/authentication/methods`
 * returns them (ADR 0028): how each method is labelled, whether the account has a
 * passkey, and what its cell in the Admin accounts tab shows. Pure, so the start
 * page and the Users list judge an account the same way.
 */

/** One entry of the methods list: Graph's derived type plus the FIDO2 fields IDemFlow reads. */
export interface AuthMethod {
  "@odata.type": string;
  passkeyType?: string | null;
  model?: string | null;
  aaGuid?: string | null;
  attestationLevel?: string | null;
  displayName?: string | null;
}

/** How one admin account's read came out: its methods, or why they are unknown. */
export type AccountMethods =
  | { state: "read"; methods: readonly AuthMethod[] }
  | { state: "unknown"; reason: string; refused?: boolean };

/** One badge of the Sign-in methods cell. `tone` colours it; `tooltip` explains a passkey. */
export interface MethodBadge {
  label: string;
  tone: "deviceBound" | "synced" | "passkey" | "weak" | "other";
  tooltip?: string;
}

/** The roles Microsoft lets read another admin's methods (ADR 0028). */
export const SIGN_IN_METHOD_ROLES = "Global Reader, Privileged Authentication Administrator or Global Administrator";

// Microsoft's own authenticators, by AAGUID (Microsoft Learn: how-to-enable-authenticator-passkey,
// how-to-authentication-entra-passkeys-on-windows). Facts, no third-party list (backlog I48).
const AUTHENTICATOR_AAGUIDS = new Set(["de1e552d-db1d-4423-a619-566b625cdc84", "90a3ccdf-635c-4729-a248-9b709135078f"]);
const WINDOWS_AAGUIDS = new Set(["08987058-cadc-4b81-b6e1-30de50dcbe96", "9ddd1817-af5a-4672-a2b9-3e3dd95000a9"]);
const WINDOWS_SOFTWARE_AAGUID = "6028b017-b1d4-4c02-b4b3-afcdafc96bb2";

const FIDO2 = "#microsoft.graph.fido2AuthenticationMethod";
const WHFB = "#microsoft.graph.windowsHelloForBusinessAuthenticationMethod";
const PASSWORD = "#microsoft.graph.passwordAuthenticationMethod";

/** The other methods' labels, in the order the cell shows them (spec decision 33). */
const OTHER_LABELS: readonly [string, string][] = [
  ["#microsoft.graph.microsoftAuthenticatorAuthenticationMethod", "Authenticator"],
  ["#microsoft.graph.phoneAuthenticationMethod", "Phone"],
  [PASSWORD, "Password"],
  ["#microsoft.graph.emailAuthenticationMethod", "Email"],
  ["#microsoft.graph.softwareOathAuthenticationMethod", "Software OATH token"],
  ["#microsoft.graph.temporaryAccessPassAuthenticationMethod", "Temporary Access Pass"],
  ["#microsoft.graph.platformCredentialAuthenticationMethod", "Platform credential (macOS)"],
  ["#microsoft.graph.qrCodePinAuthenticationMethod", "QR code PIN"],
  ["#microsoft.graph.externalAuthenticationMethod", "External method"],
];

/** A passkey is a FIDO2 key or Windows Hello for Business, synced or not (decision 5); a platform credential is not counted. */
const isPasskey = (m: AuthMethod) => m["@odata.type"] === FIDO2 || m["@odata.type"] === WHFB;

/**
 * The tooltip of a FIDO2 passkey: its AAGUID, the name its user gave it and its
 * attestation; an unattested key's make is only what the authenticator says.
 */
function passkeyTooltip(m: AuthMethod, extra?: string): string {
  const parts = [
    `AAGUID: ${m.aaGuid || "not reported"}`,
    `Name: ${m.displayName || "none"}`,
    `Attestation: ${m.attestationLevel || "unknown"}`,
  ];
  if (m.attestationLevel !== "attested") parts.push("Make and type are reported by the authenticator.");
  if (extra) parts.push(extra);
  return parts.join("\n");
}

/** Microsoft's own authenticators by AAGUID; the AAGUID names a passkey, never classes it. */
function microsoftName(aaGuid: string | null | undefined): string | undefined {
  const id = aaGuid?.toLowerCase() ?? "";
  if (AUTHENTICATOR_AAGUIDS.has(id)) return "Passkey in Microsoft Authenticator";
  if (WINDOWS_AAGUIDS.has(id)) return "Passkey on Windows";
  if (id === WINDOWS_SOFTWARE_AAGUID) return "Passkey on Windows (software)";
  return undefined;
}

/** One passkey's badge: `passkeyType` decides its tone, the AAGUID or model its name (spec decisions 6, 18–24, 37). */
function passkeyBadge(m: AuthMethod): MethodBadge {
  // Graph names the device a Windows Hello for Business key lives on in displayName
  if (m["@odata.type"] === WHFB) return { label: "Windows Hello for Business", tone: "deviceBound", tooltip: `Device: ${m.displayName || "not reported"}` };
  const name = microsoftName(m.aaGuid);
  if (m.passkeyType === "synced") {
    return {
      label: name ?? (m.model ? `Synced passkey · ${m.model}` : "Synced passkey"),
      tone: "synced",
      tooltip: passkeyTooltip(m, "A device-bound passkey is safer: a synced one can be copied to other devices."),
    };
  }
  if (m.passkeyType === "deviceBound") {
    const label = name ?? (!m.model ? "Device-bound passkey" : m.attestationLevel === "attested" ? `Security key · ${m.model}` : `Device-bound passkey · ${m.model}`);
    return { label, tone: "deviceBound", tooltip: passkeyTooltip(m) };
  }
  return { label: name ?? "Passkey (type unknown)", tone: "passkey", tooltip: passkeyTooltip(m) };
}

/**
 * Passkeys with the same label and tone as one badge, counted when there are
 * several, the tooltip listing each (decision 40): two Windows Hello
 * registrations read as one method on two devices, not as a duplicate.
 */
function mergeSame(badges: readonly MethodBadge[]): MethodBadge[] {
  const groups = new Map<string, MethodBadge[]>();
  for (const b of badges) {
    const key = `${b.tone}|${b.label}`;
    groups.set(key, [...(groups.get(key) ?? []), b]);
  }
  return [...groups.values()].map(([first, ...rest]) =>
    rest.length === 0
      ? first
      : { ...first, label: `${first.label} (${rest.length + 1})`, tooltip: [first, ...rest].map((b) => b.tooltip).join("\n\n") }
  );
}

/**
 * The badges of one account's methods: passkeys first, the same ones merged,
 * then the other methods once per label in a fixed order (spec decisions 33, 38–40).
 */
export function methodBadges(methods: readonly AuthMethod[]): MethodBadge[] {
  if (methods.length === 0) return [{ label: "No sign-in methods", tone: "weak" }];
  if (methods.every((m) => m["@odata.type"] === PASSWORD)) return [{ label: "Password only", tone: "weak" }];
  const badges = mergeSame(methods.filter(isPasskey).map(passkeyBadge));
  const others = new Set(methods.filter((m) => !isPasskey(m)).map((m) => m["@odata.type"]));
  for (const [type, label] of OTHER_LABELS) if (others.delete(type)) badges.push({ label, tone: "other" });
  for (const type of [...others].sort()) {
    badges.push({ label: type.replace("#microsoft.graph.", "").replace(/AuthenticationMethod$/, ""), tone: "other" });
  }
  return badges;
}

/** Whether the account has any passkey, synced ones and Windows Hello for Business included (decision 5). */
export function hasPasskey(methods: readonly AuthMethod[]): boolean {
  return methods.some(isPasskey);
}

/** The filter class of one admin account's cell (decision 34). */
export type MethodsClass = "deviceBound" | "syncedOnly" | "passkeyTypeUnknown" | "noPasskey" | "passwordOnly" | "unknown" | "notRead" | "loading";

/** The filter options of the Sign-in methods column; "No passkey" also covers password-only accounts. */
export const METHODS_FILTER_OPTIONS = [
  { label: "No passkey", value: "noPasskey" },
  { label: "Device-bound passkey", value: "deviceBound" },
  { label: "Synced passkey only", value: "syncedOnly" },
  { label: "Password only", value: "passwordOnly" },
  { label: "Unknown", value: "unknown" },
] as const;

/** What one admin account's cell shows: badges, "…", unknown with a reason, or not read. */
export type MethodsCell =
  | { kind: "loading" }
  | { kind: "notRead"; text: string }
  | { kind: "unknown"; reason: string }
  | { kind: "read"; badges: MethodBadge[]; cls: MethodsClass };

/**
 * The cell of an admin account: disabled and deleted accounts are never read
 * (decision 14); otherwise the account's own outcome, "…" while it is not in yet.
 * `read` is undefined while the read runs, or a reason when it failed as a whole.
 */
export function methodsCell(
  user: { id: string; userStatus: string },
  read: ReadonlyMap<string, AccountMethods> | { reason: string } | undefined
): MethodsCell {
  if (user.userStatus === "disabled") return { kind: "notRead", text: "Not read (disabled)" };
  if (user.userStatus === "deleted") return { kind: "notRead", text: "Not read (deleted)" };
  if (read === undefined) return { kind: "loading" };
  if ("reason" in read) return { kind: "unknown", reason: read.reason };
  const account = read.get(user.id);
  if (!account) return { kind: "loading" };
  if (account.state === "unknown") return { kind: "unknown", reason: account.reason };
  return { kind: "read", badges: methodBadges(account.methods), cls: methodsClass(account.methods) };
}

/** The filter class of a read account (decisions 34, 37, 39, 44). */
function methodsClass(methods: readonly AuthMethod[]): MethodsClass {
  const passkeys = methods.filter(isPasskey);
  if (passkeys.length === 0) return methods.length > 0 && methods.every((m) => m["@odata.type"] === PASSWORD) ? "passwordOnly" : "noPasskey";
  const tones = new Set(passkeys.map((m) => passkeyBadge(m).tone));
  return tones.has("deviceBound") ? "deviceBound" : tones.has("synced") ? "syncedOnly" : "passkeyTypeUnknown";
}

/** A cell in the CSV export: the labels, the not-read text, or "(unknown)" while unknown or loading. */
export function methodsCsvText(cell: MethodsCell): string {
  if (cell.kind === "read") return cell.badges.map((b) => b.label).join("; ");
  return cell.kind === "notRead" ? cell.text : "(unknown)";
}

/** The class a cell filters by: unknown and not-read cells keep their own. */
export function cellClass(cell: MethodsCell): MethodsClass {
  return cell.kind === "read" ? cell.cls : cell.kind;
}

/**
 * Whether a cell matches the selected filter options; "No passkey" covers password-only too
 * (decision 44). A cell still loading passes, so the list narrows once the read is in (decision 35).
 */
export function matchesMethodsFilter(cell: MethodsCell, selected: readonly string[]): boolean {
  if (selected.length === 0 || cell.kind === "loading") return true;
  const cls = cellClass(cell);
  return selected.includes(cls) || (selected.includes("noPasskey") && cls === "passwordOnly");
}

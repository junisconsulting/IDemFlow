/**
 * Tenant documentation diagrams: the Conditional Access policy model.
 *
 * Ported from junis's Conditional Access visualizer (junis-owned, relicensed
 * AGPL-3.0-only), `src/background/model.js`. Turns a conditionalAccessPolicy
 * into four cards of labelled entries, keeps every value it does not know as
 * "Unrecognised", lists the ids to resolve and fills in their names. Changes
 * against the extension (visuals spec 16, 18): no dates, no group member
 * counts, terms of use counted rather than resolved, method names from the
 * label file, and entries sorted so the same policy always draws the same.
 */

import { isGuid } from "@/lib/guid";
import { authMethodCombinationLabel } from "@/lib/baselines/tenantDocumentation/settingLabels";

export type CaRefKind =
  | "user" | "group" | "servicePrincipal" | "agent" | "role" | "app" | "location" | "authContext" | "tenant" | "filteringProfile";
export interface CaRef { kind: CaRefKind; id: string }
export type DiagramName = { text: string; detail?: string } | { unresolved: string };
/** Key `${lookup}:${id}`, lookup ∈ object | role | location | authContext | app | tenant | filteringProfile. */
export type DiagramNames = Readonly<Record<string, DiagramName>>;

/** One drawn line of a card: a label, its text and how it is to be read. */
export interface Entry {
  label: string;
  text: string;
  /** The policy field of an Unrecognised entry. */
  field?: string;
  /** The list an Unrecognised value belongs to, so the flow counts it there. */
  of?: string;
  ref?: CaRef;
  /** The resolved object's id, kept for sorting. */
  id?: string;
  builtIn?: boolean;
  unresolved?: string;
  detail?: string;
  combos?: string[];
  any?: boolean;
  block?: boolean;
  part?: boolean;
}
export interface ScopeCard { title: string; include: Entry[]; exclude: Entry[]; notConfigured?: string[] }
export interface GrantCard { title: string; grant: Entry[]; session: Entry[]; operator: "AND" | "OR" | null; block: boolean }
export interface CaModel { name: string; state: string; cards: [ScopeCard, ScopeCard, ScopeCard, GrantCard]; unrecognised: number }

type Obj = Record<string, unknown>;
type Table = Readonly<Record<string, string>>;

const STATES: Table = { enabled: "On", disabled: "Off", enabledForReportingButNotEnforced: "Report-only" };
const USER_LITERALS: Table = {
  All: "All users", None: "No users (applies to nobody)", GuestsOrExternalUsers: "All guest and external users", AllAgentIdUsers: "All agent users",
};
const APP_LITERALS: Table = {
  All: "All resources", None: "No resources", none: "No resources", Office365: "Office 365",
  MicrosoftAdminPortals: "Microsoft Admin Portals", AllAgentIdResources: "All agent resources",
};
const USER_ACTIONS: Table = {
  "urn:user:registersecurityinfo": "Register security information", "urn:user:registerdevice": "Register or join devices",
};
const LOCATION_LITERALS: Table = {
  All: "Any network or location", AllTrusted: "All trusted networks and locations",
  // Reserved id of the legacy MFA trusted IPs, no named location.
  "00000000-0000-0000-0000-000000000000": "MFA trusted IPs (reserved ID, not yet confirmed)",
};
const DEVICE_LITERALS: Table = { All: "All devices", Compliant: "Device marked as compliant", DomainJoined: "Microsoft Entra hybrid joined device" };
const GUEST_TYPES: Table = {
  internalGuest: "Local guest users", b2bCollaborationGuest: "B2B collaboration guest users",
  b2bCollaborationMember: "B2B collaboration member users", b2bDirectConnectUser: "B2B direct connect users",
  otherExternalUser: "Other external users", serviceProvider: "Service provider users",
};
const RISK: Table = { high: "High", medium: "Medium", low: "Low", none: "No risk", hidden: "Hidden" };
const INSIDER_RISK: Table = { elevated: "Elevated", moderate: "Moderate", minor: "Minor" };
const PLATFORMS: Table = {
  all: "Any device", android: "Android", iOS: "iOS", windows: "Windows", windowsPhone: "Windows Phone", macOS: "macOS", linux: "Linux",
};
const CLIENT_APPS: Table = {
  all: "Any client app", browser: "Browser", mobileAppsAndDesktopClients: "Mobile apps and desktop clients",
  exchangeActiveSync: "Exchange ActiveSync clients", easSupported: "Exchange ActiveSync clients (supported platforms only)", other: "Other clients",
};
const TRANSFER_METHODS: Table = { deviceCodeFlow: "Device code flow", authenticationTransfer: "Authentication transfer" };
// Entra's labels of the built-in grant controls; "block" is handled on its own (visuals spec 58).
const GRANT_CONTROLS: Table = {
  mfa: "Require multifactor authentication", compliantDevice: "Require device to be marked as compliant",
  domainJoinedDevice: "Require Microsoft Entra hybrid joined device", approvedApplication: "Require approved client app",
  compliantApplication: "Require app protection policy", passwordChange: "Require password change",
  riskRemediation: "Require risk remediation",
};
// The values that mean "any", which the diagram mutes because they restrict nothing.
const ANY_VALUES = [["Client apps", "Any client app"], ["Device platforms", "Any device"], ["Locations", "Any network or location"]];
// The conditions the portal offers a user policy, with the field each one is read from.
const CONDITIONS = [["userRiskLevels", "User risk"], ["signInRiskLevels", "Sign-in risk"], ["insiderRiskLevels", "Insider risk"],
  ["platforms", "Device platforms"], ["locations", "Locations"], ["clientAppTypes", "Client apps"], ["devices", "Device filter"],
  ["authenticationFlows", "Authentication flows"]];
const APP_CONTROL: Table = { mcasConfigured: "Use custom policy", monitorOnly: "Monitor only", blockDownloads: "Block downloads" };
const CAE_MODES: Table = { strictEnforcement: "Strict enforcement", disabled: "Disabled", strictLocation: "Strictly enforce location policies" };
const BROWSER_MODES: Table = { always: "Always persistent", never: "Never persistent" };
const AUTH_CONTEXT_ID = /^c[1-9][0-9]?$/;
// Reference kinds that are directory objects, named under the one `object:` lookup.
const OBJECT_KINDS: readonly CaRefKind[] = ["user", "group", "servicePrincipal", "agent"];

/** Labels whose entries are directory objects, counted in their heading ("14 roles"). */
const NOUNS: Readonly<Record<string, [string, string]>> = {
  User: ["user", "users"], Group: ["group", "groups"], Role: ["role", "roles"], Resource: ["resource", "resources"],
  "Workload identity": ["workload identity", "workload identities"], "Agent identity": ["agent identity", "agent identities"],
};
/** Labels a Grant or Session side leaves unheaded at its start. */
export const GENERIC_LABELS = ["Grant", "Session"];
/** The caption and joining word of two or more grant controls, by operator. */
export const OPERATOR_LINES: Readonly<Record<string, [string, string]>> = {
  AND: ["Require all the selected controls", "and"], OR: ["Require one of the selected controls", "or"],
};

/** Whether a table has its own entry for a key: keys can be tenant data, so never the prototype's. */
function has(table: Table, key: unknown): key is string {
  return typeof key === "string" && Object.prototype.hasOwnProperty.call(table, key);
}

/** Not configured: missing, null, '', [] or an object holding nothing but annotations and such values. */
function isEmpty(v: unknown): boolean {
  if (v === undefined || v === null || v === "") return true;
  if (Array.isArray(v)) return v.length === 0;
  if (typeof v === "object") return Object.entries(v as Obj).every(([k, x]) => k.includes("@") || isEmpty(x));
  return false;
}

/** An Unrecognised entry: the field path and the raw value as text. */
function unknown(path: string, value: unknown): Entry {
  return { label: "Unrecognised", field: path, text: typeof value === "string" ? value : JSON.stringify(value) ?? String(value) };
}

/**
 * The object at a path, plus Unrecognised entries for its keys the model does
 * not know. A value that should be an object but is not becomes Unrecognised as a whole.
 */
function fields(value: unknown, known: string[], path: string): { o: Obj; extra: Entry[] } {
  if (isEmpty(value)) return { o: {}, extra: [] };
  if (typeof value !== "object" || Array.isArray(value)) return { o: {}, extra: [unknown(path, value)] };
  const extra = Object.entries(value as Obj)
    .filter(([k, v]) => !k.includes("@") && !known.includes(k) && !isEmpty(v))
    .map(([k, v]) => unknown(`${path}.${k}`, v));
  return { o: value as Obj, extra };
}

/** The values of a list field; a single value counts as a list of one. */
function values(v: unknown): unknown[] {
  return Array.isArray(v) ? v : isEmpty(v) ? [] : [v];
}

/** Whether a value is a GUID string, the shape every directory reference has. */
function guid(v: unknown): boolean {
  return typeof v === "string" && isGuid(v);
}

/**
 * One entry per value of an id list: a literal's label, a reference to
 * resolve, or Unrecognised (with the list's label in `of`). A literal in a
 * list that also holds references is marked built-in, so a tenant-chosen name
 * such as an app called "None" can never pass for it.
 */
function ids(value: unknown, path: string, label: string, kind: CaRefKind | null, literals: Table = {}, isId: (v: unknown) => boolean = guid): Entry[] {
  return values(value).map((v): Entry => {
    if (has(literals, v)) return { label, text: literals[v], builtIn: Boolean(kind) };
    if (kind && isId(v)) return { label, text: String(v), ref: { kind, id: String(v) } };
    return { ...unknown(path, v), of: label };
  });
}

/**
 * One entry naming every known value of an enum list (an array, or a flags
 * string joined by commas) in the table's order, and an Unrecognised entry for
 * each value without a label. `skip` lists values that mean "nothing".
 */
function enums(value: unknown, path: string, label: string, table: Table, skip: string[] = []): Entry[] {
  const all = typeof value === "string" ? value.split(",").map((s) => s.trim()).filter(Boolean) : values(value);
  const list = all.filter((v) => !skip.includes(v as string));
  const known = Object.keys(table).filter((k) => list.includes(k));
  return (known.length ? [{ label, text: known.map((k) => table[k]).join(", ") }] : [])
    .concat(list.filter((v) => !has(table, v)).map((v) => ({ ...unknown(path, v), of: label })));
}

/** A filter rule, placed in Include or Exclude by its mode. */
function filter(value: unknown, path: string, label: string, card: ScopeCard): void {
  const { o, extra } = fields(value, ["mode", "rule"], path);
  card.include.push(...extra);
  if (isEmpty(value)) return;
  const side = o.mode === "include" ? card.include : o.mode === "exclude" ? card.exclude : null;
  if (side && typeof o.rule === "string") side.push({ label, text: o.rule });
  else card.include.push(unknown(path, value));
}

/** The guest and external user condition: user types and external tenants. */
function guests(value: unknown, path: string): Entry[] {
  const { o, extra } = fields(value, ["guestOrExternalUserTypes", "externalTenants"], path);
  const out = enums(o.guestOrExternalUserTypes, `${path}.guestOrExternalUserTypes`, "Guests or external users", GUEST_TYPES, ["none"]);
  const tPath = `${path}.externalTenants`;
  const { o: t, extra: tExtra } = fields(o.externalTenants, ["membershipKind", "members"], tPath);
  // The tenants narrow the guest types (both must match), so their labels say so.
  if (t.membershipKind === "all") out.push({ label: "Guests from", text: "All external tenants" });
  else if (!isEmpty(t.membershipKind) && t.membershipKind !== "enumerated") out.push(unknown(`${tPath}.membershipKind`, t.membershipKind));
  out.push(...ids(t.members, `${tPath}.members`, "Guests only from tenant", "tenant"), ...tExtra);
  return out.concat(extra);
}

/** Users, workload identities and agent identities, included and excluded. */
function usersCard(c: Obj): ScopeCard {
  const card: ScopeCard = { title: "Users", include: [], exclude: [] };
  const p = "conditions.users";
  const { o: u, extra } = fields(c.users, ["includeUsers", "excludeUsers", "includeGroups", "excludeGroups",
    "includeRoles", "excludeRoles", "includeGuestsOrExternalUsers", "excludeGuestsOrExternalUsers"], p);
  const q = "conditions.clientApplications";
  const { o: a, extra: aExtra } = fields(c.clientApplications, ["includeServicePrincipals", "excludeServicePrincipals",
    "servicePrincipalFilter", "includeAgentIdServicePrincipals", "excludeAgentIdServicePrincipals", "agentIdServicePrincipalFilter"], q);
  for (const side of ["include", "exclude"] as const) {
    card[side].push(
      ...ids(u[`${side}Users`], `${p}.${side}Users`, "User", "user", USER_LITERALS),
      ...guests(u[`${side}GuestsOrExternalUsers`], `${p}.${side}GuestsOrExternalUsers`),
      ...ids(u[`${side}Groups`], `${p}.${side}Groups`, "Group", "group"),
      ...ids(u[`${side}Roles`], `${p}.${side}Roles`, "Role", "role"),
      ...ids(a[`${side}ServicePrincipals`], `${q}.${side}ServicePrincipals`, "Workload identity", "servicePrincipal",
        { ServicePrincipalsInMyTenant: "All owned service principals" }),
      ...ids(a[`${side}AgentIdServicePrincipals`], `${q}.${side}AgentIdServicePrincipals`, "Agent identity", "agent",
        { All: "All agent identities" }),
    );
  }
  filter(a.servicePrincipalFilter, `${q}.servicePrincipalFilter`, "Workload identity filter", card);
  filter(a.agentIdServicePrincipalFilter, `${q}.agentIdServicePrincipalFilter`, "Agent identity filter", card);
  card.include.push(...extra, ...aExtra);
  return card;
}

/** Target resources: apps, user actions and authentication contexts. */
function resourcesCard(c: Obj): ScopeCard {
  const card: ScopeCard = { title: "Target resources", include: [], exclude: [] };
  const p = "conditions.applications";
  const { o: a, extra } = fields(c.applications, ["includeApplications", "excludeApplications", "includeUserActions",
    "includeAuthenticationContextClassReferences", "applicationFilter"], p);
  for (const side of ["include", "exclude"] as const) {
    card[side].push(...ids(a[`${side}Applications`], `${p}.${side}Applications`, "Resource", "app", APP_LITERALS));
  }
  card.include.push(
    ...ids(a.includeUserActions, `${p}.includeUserActions`, "User action", null, USER_ACTIONS),
    ...ids(a.includeAuthenticationContextClassReferences, `${p}.includeAuthenticationContextClassReferences`,
      "Authentication context", "authContext", {}, (v) => typeof v === "string" && AUTH_CONTEXT_ID.test(v)),
  );
  filter(a.applicationFilter, `${p}.applicationFilter`, "Resource filter", card);
  card.include.push(...extra);
  return card;
}

/**
 * Conditions: risk, platforms, locations, client apps, devices and
 * authentication flows. Values that mean "any" are marked, and the conditions
 * without an entry are listed as not configured.
 */
function conditionsCard(c: Obj): ScopeCard {
  const card: ScopeCard = { title: "Conditions", include: [], exclude: [] };
  card.include.push(
    ...enums(c.userRiskLevels, "conditions.userRiskLevels", "User risk", RISK),
    ...enums(c.signInRiskLevels, "conditions.signInRiskLevels", "Sign-in risk", RISK),
    ...enums(c.servicePrincipalRiskLevels, "conditions.servicePrincipalRiskLevels", "Service principal risk", RISK),
    ...enums(c.agentIdRiskLevels, "conditions.agentIdRiskLevels", "Agent risk", RISK),
    ...enums(c.insiderRiskLevels, "conditions.insiderRiskLevels", "Insider risk", INSIDER_RISK),
    ...enums(c.clientAppTypes, "conditions.clientAppTypes", "Client apps", CLIENT_APPS),
  );
  const { o: pl, extra: plExtra } = fields(c.platforms, ["includePlatforms", "excludePlatforms"], "conditions.platforms");
  const { o: loc, extra: locExtra } = fields(c.locations, ["includeLocations", "excludeLocations"], "conditions.locations");
  const { o: dev, extra: devExtra } = fields(c.devices, ["includeDevices", "excludeDevices", "includeDeviceStates",
    "excludeDeviceStates", "deviceFilter"], "conditions.devices");
  const { o: ds, extra: dsExtra } = fields(c.deviceStates, ["includeStates", "excludeStates"], "conditions.deviceStates");
  for (const side of ["include", "exclude"] as const) {
    card[side].push(
      ...enums(pl[`${side}Platforms`], `conditions.platforms.${side}Platforms`, "Device platforms", PLATFORMS),
      ...ids(loc[`${side}Locations`], `conditions.locations.${side}Locations`, "Locations", "location", LOCATION_LITERALS),
      ...ids(dev[`${side}Devices`], `conditions.devices.${side}Devices`, "Devices", null, DEVICE_LITERALS),
      ...ids(dev[`${side}DeviceStates`], `conditions.devices.${side}DeviceStates`, "Device state", null, DEVICE_LITERALS),
      ...ids(ds[`${side}States`], `conditions.deviceStates.${side}States`, "Device state", null, DEVICE_LITERALS),
    );
  }
  card.include.push(...plExtra, ...locExtra, ...devExtra, ...dsExtra);
  filter(dev.deviceFilter, "conditions.devices.deviceFilter", "Device filter", card);
  const { o: flows, extra: flowsExtra } = fields(c.authenticationFlows, ["transferMethods"], "conditions.authenticationFlows");
  card.include.push(...enums(flows.transferMethods, "conditions.authenticationFlows.transferMethods",
    "Authentication flows", TRANSFER_METHODS, ["none"]), ...flowsExtra);
  // Only the model's own labels have text before names are applied, so a tenant name cannot be marked.
  for (const e of card.include) if (!e.ref && ANY_VALUES.some(([l, t]) => e.label === l && e.text === t)) e.any = true;
  const entries = [...card.include, ...card.exclude];
  card.notConfigured = CONDITIONS.filter(([field, label]) => !entries.some((e) =>
    e.label === label || (e.label === "Unrecognised" && `${e.field}.`.startsWith(`conditions.${field}.`)))).map(([, label]) => label.toLowerCase());
  return card;
}

/**
 * The authentication strength the policy GET returns inline: its name and
 * allowed combinations by Microsoft's method names, sorted.
 */
function strength(value: unknown, path: string): Entry[] {
  if (isEmpty(value)) return [];
  const { o, extra } = fields(value, ["id", "createdDateTime", "modifiedDateTime", "deletedDateTime", "displayName",
    "description", "policyType", "requirementsSatisfied", "allowedCombinations", "combinationConfigurations"], path);
  const combos = values(o.allowedCombinations).map((c) => authMethodCombinationLabel(String(c))).sort(byString);
  const entry: Entry = typeof o.displayName === "string"
    ? { label: "Authentication strength", text: o.displayName, combos }
    : { label: "Authentication strength", text: String(o.id), unresolved: "its name was not returned" };
  const restrictions = isEmpty(o.combinationConfigurations) ? []
    : [{ label: "Authentication strength restrictions", text: JSON.stringify(o.combinationConfigurations) }];
  // The rest belongs to the strength: never a grant control of its own, so never joined by "or".
  return [entry, ...[...restrictions, ...extra].map((e) => ({ ...e, part: true }))];
}

/**
 * A session control that is on (isEnabled true), described by `describe`.
 * Only isEnabled false, or nothing set, means not configured; any other
 * isEnabled shows the control as Unrecognised.
 */
function session(value: unknown, path: string, known: string[], describe: (o: Obj) => Entry): Entry[] {
  const { o, extra } = fields(value, ["isEnabled", ...known], path);
  if (o.isEnabled === true) return [describe(o), ...extra];
  if (o.isEnabled === false || isEmpty(value)) return extra;
  return [unknown(path, value), ...extra];
}

/** An enum value's label, or Unrecognised. */
function enumLabel(table: Table, v: unknown, path: string, prefix: string): Entry {
  return has(table, v) ? { label: prefix, text: table[v] } : unknown(path, v);
}

/** Grant (block, or controls with their operator) and session controls. */
function grantCard(policy: Obj): GrantCard {
  const card: GrantCard = { title: "Grant & Session", grant: [], session: [], operator: null, block: false };
  const g = "grantControls";
  const { o: gc, extra } = fields(policy.grantControls, ["operator", "builtInControls", "customAuthenticationFactors",
    "termsOfUse", "authenticationStrength"], g);
  const block = values(gc.builtInControls).includes("block");
  card.block = block;
  if (!block && !isEmpty(gc.operator)) {
    if (gc.operator === "AND" || gc.operator === "OR") card.operator = gc.operator;
    else card.grant.push(unknown(`${g}.operator`, gc.operator));
  }
  for (const v of values(gc.builtInControls)) {
    if (v === "block") card.grant.push({ label: "Grant", text: "Block access", block: true });
    else card.grant.push(has(GRANT_CONTROLS, v) ? { label: "Grant", text: GRANT_CONTROLS[v] } : unknown(`${g}.builtInControls`, v));
  }
  // Terms of use are counted, never named: they have no read the backend identity holds (visuals spec 18).
  const terms = values(gc.termsOfUse).length;
  card.grant.push(
    ...strength(gc.authenticationStrength, `${g}.authenticationStrength`),
    ...(terms ? [{ label: "Terms of use", text: `${terms} terms of use` }] : []),
    ...values(gc.customAuthenticationFactors).map((v) => ({
      label: "Custom control", text: String(v), unresolved: "custom controls have no read API" })),
    ...extra,
  );
  const s = "sessionControls";
  const { o: sc, extra: sExtra } = fields(policy.sessionControls, ["applicationEnforcedRestrictions", "cloudAppSecurity",
    "signInFrequency", "persistentBrowser", "continuousAccessEvaluation", "disableResilienceDefaults",
    "secureSignInSession", "globalSecureAccessFilteringProfile"], s);
  card.session.push(
    ...session(sc.applicationEnforcedRestrictions, `${s}.applicationEnforcedRestrictions`, [],
      () => ({ label: "Session", text: "Use app enforced restrictions" })),
    ...session(sc.cloudAppSecurity, `${s}.cloudAppSecurity`, ["cloudAppSecurityType"], (o) =>
      enumLabel(APP_CONTROL, o.cloudAppSecurityType, `${s}.cloudAppSecurity.cloudAppSecurityType`, "Conditional Access App Control")),
    ...session(sc.signInFrequency, `${s}.signInFrequency`, ["type", "value", "authenticationType", "frequencyInterval"],
      (o) => frequency(o, `${s}.signInFrequency`)),
    ...session(sc.persistentBrowser, `${s}.persistentBrowser`, ["mode"], (o) =>
      enumLabel(BROWSER_MODES, o.mode, `${s}.persistentBrowser.mode`, "Persistent browser session")),
    ...session(sc.secureSignInSession, `${s}.secureSignInSession`, [],
      () => ({ label: "Session", text: "Require token protection for sign-in sessions" })),
    ...session(sc.globalSecureAccessFilteringProfile, `${s}.globalSecureAccessFilteringProfile`, ["profileId"], (o) =>
      (typeof o.profileId === "string" && ids(o.profileId, `${s}.globalSecureAccessFilteringProfile.profileId`,
        "Global Secure Access security profile", "filteringProfile")[0]) || unknown(`${s}.globalSecureAccessFilteringProfile`, o)),
  );
  const { o: cae, extra: caeExtra } = fields(sc.continuousAccessEvaluation, ["mode"], `${s}.continuousAccessEvaluation`);
  if (!isEmpty(cae.mode)) card.session.push(enumLabel(CAE_MODES, cae.mode, `${s}.continuousAccessEvaluation.mode`, "Continuous access evaluation"));
  if (sc.disableResilienceDefaults === true) card.session.push({ label: "Session", text: "Disable resilience defaults" });
  else if (![undefined, null, false].includes(sc.disableResilienceDefaults as undefined)) {
    card.session.push(unknown(`${s}.disableResilienceDefaults`, sc.disableResilienceDefaults));
  }
  card.session.push(...caeExtra, ...sExtra);
  // An operator joins controls: with fewer than two there is nothing to join, so every reader may trust it
  if (card.grant.filter((e) => !e.part).length < 2) card.operator = null;
  return card;
}

/** The sign-in frequency: every time, or every n hours or days, and for which authentication. */
function frequency(o: Obj, path: string): Entry {
  if (![undefined, null, "primaryAndSecondaryAuthentication", "secondaryAuthentication"].includes(o.authenticationType as string)
    || ![undefined, null, "timeBased", "everyTime"].includes(o.frequencyInterval as string)) return unknown(path, o);
  const factor = o.authenticationType === "secondaryAuthentication" ? " (secondary authentication only)" : "";
  if (o.frequencyInterval === "everyTime") return { label: "Sign-in frequency", text: `Every time${factor}` };
  if ((o.type === "hours" || o.type === "days") && Number.isInteger(o.value)) {
    return { label: "Sign-in frequency", text: `Every ${o.value} ${o.type}${factor}` };
  }
  return unknown(path, o);
}

/** The model of one policy: its name, state, four cards and the count of Unrecognised entries. */
export function buildModel(policy: unknown): CaModel {
  const { o: p, extra } = fields(policy, ["id", "displayName", "state", "description", "createdDateTime",
    "modifiedDateTime", "deletedDateTime", "templateId", "conditions", "grantControls", "sessionControls"], "policy");
  const { o: c, extra: cExtra } = fields(p.conditions, ["users", "clientApplications", "applications", "userRiskLevels",
    "signInRiskLevels", "servicePrincipalRiskLevels", "agentIdRiskLevels", "insiderRiskLevels", "clientAppTypes",
    "platforms", "locations", "devices", "deviceStates", "authenticationFlows"], "conditions");
  const scopes: [ScopeCard, ScopeCard, ScopeCard] = [usersCard(c), resourcesCard(c), conditionsCard(c)];
  scopes[2].include.push(...cExtra, ...extra);
  // Conditions that are not an object at all are Unrecognised as a whole, so none reads as not configured.
  if (cExtra.some((e) => e.field === "conditions")) scopes[2].notConfigured = [];
  // An unknown exclude* field is an exclusion: under Include it would stand beside "Exclude: none".
  const excluding = (e: Entry) => e.label === "Unrecognised" && /\.exclude[^.]*$/.test(e.field ?? "");
  for (const card of scopes) {
    card.exclude.push(...card.include.filter(excluding));
    card.include = card.include.filter((e) => !excluding(e));
  }
  // "applies to nobody" is false once anything else is included (workload or agent identities, guests).
  const none = scopes[0].include.find((e) => e.label === "User" && e.text === USER_LITERALS.None);
  if (none && scopes[0].include.length > 1) none.text = "No users";
  const state = has(STATES, p.state) ? STATES[p.state] : null;
  const model: CaModel = {
    name: typeof p.displayName === "string" ? p.displayName : "",
    state: state ?? `Unrecognised: ${JSON.stringify(p.state) ?? "undefined"}`,
    cards: [...scopes, grantCard(p)],
    unrecognised: 0,
  };
  model.unrecognised = entriesOf(model).filter((e) => e.label === "Unrecognised").length + (state ? 0 : 1);
  return model;
}

/** Every entry of a model, in card order. */
function entriesOf(model: CaModel): Entry[] {
  const [u, r, c, g] = model.cards;
  return [u, r, c].flatMap((card) => [...card.include, ...card.exclude]).concat(g.grant, g.session);
}

/** Compare two strings by code unit, the same on every host (localeCompare is not). */
export function byString(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Every distinct reference a policy's diagram would name, sorted by kind then id. */
export function caPolicyRefs(policy: unknown): CaRef[] {
  const seen = new Map<string, CaRef>();
  for (const e of entriesOf(buildModel(policy))) if (e.ref) seen.set(`${e.ref.kind}:${e.ref.id}`, e.ref);
  return [...seen.values()].sort((a, b) => byString(a.kind, b.kind) || byString(a.id, b.id));
}

/**
 * The entries of one side with each run of one label sorted by text, then id
 * (or field), so the order a Graph list came in never changes the drawing. A
 * strength's part entries form runs of their own, so they stay directly after it.
 */
function sortRuns(entries: Entry[]): Entry[] {
  const out: Entry[] = [];
  const sameRun = (a: Entry, b: Entry) => a.label === b.label && Boolean(a.part) === Boolean(b.part);
  for (let i = 0; i < entries.length;) {
    let j = i;
    while (j < entries.length && sameRun(entries[j], entries[i])) j++;
    out.push(...entries.slice(i, j).sort((a, b) => byString(a.text, b.text) || byString(a.id ?? a.field ?? "", b.id ?? b.field ?? "")));
    i = j;
  }
  return out;
}

/**
 * The model with every reference replaced by its name and detail, or kept as
 * its id with the reason it is unresolved ("not read" when `names` lacks it),
 * and every side sorted. A group gets no detail: its member count changes
 * with every membership change (visuals spec 16).
 */
export function applyNames(model: CaModel, names: DiagramNames): CaModel {
  const name = (e: Entry): Entry => {
    if (!e.ref) return e;
    const { kind, id } = e.ref;
    const key = `${OBJECT_KINDS.includes(kind) ? "object" : kind}:${id}`;
    const found: DiagramName = Object.prototype.hasOwnProperty.call(names, key) ? names[key] : { unresolved: "not read" };
    if ("unresolved" in found) return { label: e.label, text: id, id, unresolved: found.unresolved };
    return { label: e.label, text: found.text, id, ...(kind !== "group" && found.detail !== undefined ? { detail: found.detail } : {}) };
  };
  const side = (entries: Entry[]) => sortRuns(entries.map(name));
  const [u, r, c, g] = model.cards;
  const scope = (card: ScopeCard): ScopeCard => ({ ...card, include: side(card.include), exclude: side(card.exclude) });
  return { ...model, cards: [scope(u), scope(r), scope(c), { ...g, grant: side(g.grant), session: side(g.session) }] };
}

/**
 * The heading of the run of entries with one label that starts at entry i, or
 * null where none starts: a typed count for directory objects ("1 user"); at
 * the start of its side none for a run of built-in values, which name their
 * kind ("All users"), and none for a Grant or Session entry; else the label.
 * The bands and the flow both use it, so their counts cannot differ.
 */
export function heading(entries: Entry[], i: number): string | null {
  const { label } = entries[i];
  if (i && label === entries[i - 1].label) return null;
  let end = i;
  while (end < entries.length && entries[end].label === label) end++;
  const run = entries.slice(i, end);
  if (GENERIC_LABELS.includes(label)) return i ? label : null;
  if (!Object.prototype.hasOwnProperty.call(NOUNS, label)) return label;
  if (run.every((e) => e.builtIn)) return i ? label : null;
  return `${run.length} ${NOUNS[label][run.length === 1 ? 0 : 1]}`;
}

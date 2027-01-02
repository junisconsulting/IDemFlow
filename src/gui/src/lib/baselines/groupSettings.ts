/**
 * The `group-settings` comparison rule: tenant-wide settings Microsoft Graph
 * keeps as objects of name/value pairs in `/groupSettings`, every value a
 * string.
 *
 * `desired` and the live state verify keeps are flat: setting name → typed
 * value. `watchedGroupSettings` reduces Graph's answer to the settings listed
 * in RULES right after the read, because the same object holds the tenant's
 * custom banned password list, which must reach no result, export, document,
 * mail or log.
 *
 * A tenant has no such object until somebody changes a setting; Microsoft's
 * template defaults apply until then. An empty list proves that only to a
 * caller that may read it: Graph answered 200 with an empty list to an app
 * without the permission too (DEV 2027-01-02), so the backend checks its
 * token first (`holdsGroupSettingsRead`).
 *
 * Pure and Node-safe: the backend bundle runs it.
 */
import type { DriftedProperty } from "@/types/baselines";

type Json = Record<string, unknown>;

export const GROUP_SETTINGS_ENDPOINT = "/groupSettings";

/** What a refused read says: the general 403 text names no permission. */
export const GROUP_SETTINGS_REFUSED =
  "The group settings could not be read. IDemFlow needs the Microsoft Graph permission GroupSettings.Read.All on the backend identity, or Directory.Read.All in the browser, with admin consent.";

/** The application permissions Microsoft Learn lists for reading `/groupSettings`. */
const READ_ROLES = ["GroupSettings", "Directory", "Group"].flatMap((name) => [`${name}.Read.All`, `${name}.ReadWrite.All`]);

/** Whether an app-only token may read `/groupSettings`, by its `roles` claim. A token that cannot be decoded may not. */
export function holdsGroupSettingsRead(token: string): boolean {
  try {
    const payload = token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/");
    const { roles } = JSON.parse(atob(payload)) as { roles?: unknown };
    return Array.isArray(roles) && roles.some((role) => READ_ROLES.includes(role as string));
  } catch {
    return false;
  }
}

/** One watched setting: the template its object comes from, the default while unset, and when a live value is compliant. */
interface SettingRule {
  templateId: string;
  unset: number | boolean;
  compliant: (live: number | boolean, desired: unknown) => boolean;
}

const PASSWORD_RULE_SETTINGS = "5cf42378-d67d-4f36-ba46-e8b86229381d";
const GROUP_UNIFIED = "62375ab9-6b52-47ed-826b-58e47e0e304b";

/** Every setting this rule may read. Defaults as `/groupSettingTemplates` returns them (DEV 2027-01-02). */
const RULES: ReadonlyMap<string, SettingRule> = new Map<string, SettingRule>([
  // Fewer attempts are stricter; 0 attempts is no threshold at all.
  ["LockoutThreshold", { templateId: PASSWORD_RULE_SETTINGS, unset: 10, compliant: (live, desired) => Number(live) >= 1 && Number(live) <= Number(desired) }],
  ["LockoutDurationInSeconds", { templateId: PASSWORD_RULE_SETTINGS, unset: 60, compliant: (live, desired) => Number(live) >= Number(desired) }],
  ["AllowGuestsToBeGroupOwner", { templateId: GROUP_UNIFIED, unset: false, compliant: (live, desired) => live === false || live === desired }],
]);

/** A setting's string as the type of its default ("10" → 10, "True" → true); anything else stays as Graph sent it. */
function typed(value: unknown, like: number | boolean): unknown {
  const text = String(value).trim().toLowerCase();
  if (typeof like === "number") return /^\d+$/.test(text) ? Number(text) : value;
  return text === "true" ? true : text === "false" ? false : value;
}

/**
 * Graph's answer reduced to the watched settings `desired` names, unset ones
 * as their default. Throws on an answer that is not a list, which the caller
 * reports as a failed read.
 */
export function watchedGroupSettings(desired: Json, body: unknown): Json {
  const objects = (body as { value?: unknown } | null)?.value;
  if (!Array.isArray(objects)) throw new Error("Microsoft Graph returned no list of group settings.");
  const settings = objects as { templateId?: string; values?: { name?: string; value?: unknown }[] }[];
  return Object.fromEntries(
    [...RULES].filter(([name]) => name in desired).map(([name, { templateId, unset }]) => {
      const pairs = settings.find((s) => s.templateId?.toLowerCase() === templateId)?.values;
      const pair = pairs?.find((p) => p.name === name);
      return [name, pair ? typed(pair.value, unset) : unset];
    }),
  );
}

/**
 * Compare the reduced live settings with the desired ones; a stricter live
 * value is compliant. A setting only an override names (another one of the
 * object, or a typo) was never read, so it is a finding, never a match.
 */
export function compareGroupSettings(desired: Json, live: Json): DriftedProperty[] {
  return Object.entries(desired).flatMap(([name, desiredValue]) => {
    const rule = RULES.get(name);
    const value = live[name];
    const drift = { propertyName: name, desiredValue, currentValue: value };
    if (!rule) return [{ ...drift, note: "IDemFlow does not check this setting." }];
    // Both sides: an override may hold any JSON, and Number(null) is 0, which every duration meets.
    if (typeof value !== typeof rule.unset || typeof desiredValue !== typeof rule.unset) return [{ ...drift, note: "Value cannot be evaluated." }];
    return rule.compliant(value as number | boolean, desiredValue) ? [] : [drift];
  });
}

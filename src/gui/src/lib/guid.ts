/** Canonical 8-4-4-4-12 GUID shape, case-insensitive */
const GUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Whether a string is a GUID. Microsoft Graph mixes GUIDs with keyword
 * values in the same arrays — Conditional Access stores "All", "None" and
 * "GuestsOrExternalUsers" next to user ids — and an id lookup must only
 * ever be sent the GUIDs.
 */
export function isGuid(value: string): boolean {
  return GUID_PATTERN.test(value);
}

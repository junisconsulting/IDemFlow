/**
 * UPN (UserPrincipalName) sanitization and validation for admin accounts.
 *
 * Valid UPN local part characters per Microsoft Entra ID:
 * Letters (a-z), digits (0-9), dash (-), period (.), underscore (_), tilde (~)
 * See: https://learn.microsoft.com/en-us/entra/identity/users/groups-dynamic-membership
 *
 * The admin-account suffix is tenant-configurable via
 * Settings → Governance → Naming Conventions. A generic `_admin` default
 * is seeded so the app works out of the box; each tenant sets its own
 * suffix in Settings, which is always preferred over the default.
 */

// Characters allowed in the UPN local part (before @)
const VALID_UPN_CHARS = /^[a-z0-9.\-_~]+$/;

// Characters that are not allowed (for user-facing error messages)
const INVALID_UPN_CHARS = /[^a-zA-Z0-9.\-_~]/g;

/**
 * Generic default suffix, used only as a fallback when the tenant has not
 * configured one. New code should read the active suffix list from
 * `useSettings().settings.namingConventions.adminAccount.suffixes` — the
 * configured value is always preferred over this constant.
 */
export const ADMIN_ACCOUNT_UPN_SUFFIX_DEFAULT = "_admin";

/**
 * Converts a name part (first or last name) into a UPN-safe string.
 * - Lowercases everything
 * - Replaces spaces with hyphens (for double names like "Daniel Test" -> "daniel-test")
 * - Strips any remaining characters that are invalid in UPNs
 */
function sanitizeUpnPart(name: string): string {
  return name
    .trim()
    .toLowerCase()
    .replace(/\s+/g, "-")
    .replace(INVALID_UPN_CHARS, "");
}

/**
 * Builds the full UPN local part from first and last name using the given
 * admin-account suffix.
 * Format: `[{prefix}.]firstname.lastname{suffix}`
 *
 * The optional prefix marks an account belonging to an external employee
 * (configured in Settings → Governance → Naming Conventions). Empty prefix
 * = internal account, the default for every existing caller.
 */
export function buildUpnLocal(
  givenName: string,
  surname: string,
  suffix: string,
  prefix = "",
): string {
  const given = sanitizeUpnPart(givenName);
  const last = sanitizeUpnPart(surname);
  if (!given || !last) return "";
  return `${prefix ? `${prefix}.` : ""}${given}.${last}${suffix}`;
}

/**
 * Validates a UPN local part and returns any issues found.
 * Returns null if valid, or an error message string if invalid.
 *
 * The suffix parameter is stripped before validating the name part so a
 * legitimate suffix character (like the underscore in `_admin`) is not
 * mistaken for an invalid leading character on the name.
 */
export function validateUpnLocal(upnLocal: string, suffix: string): string | null {
  if (!upnLocal) return null;

  // Remove the admin-account suffix for validation of the name part
  const suffixPattern = new RegExp(`${escapeRegExp(suffix)}$`);
  const namePart = upnLocal.replace(suffixPattern, "");

  if (!namePart) {
    return "UPN cannot be empty";
  }

  if (!VALID_UPN_CHARS.test(upnLocal)) {
    // Find the offending characters for a helpful message
    const invalid = upnLocal.match(INVALID_UPN_CHARS);
    const unique = [...new Set(invalid)];
    return `UPN contains invalid characters: ${unique.map((c) => `"${c}"`).join(", ")}`;
  }

  if (namePart.startsWith(".") || namePart.endsWith(".")) {
    return "Name part cannot start or end with a period";
  }

  if (namePart.includes("..")) {
    return "Name part cannot contain consecutive periods";
  }

  return null;
}

/** Escape regex metacharacters so a suffix containing "." or "-" is matched literally. */
function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

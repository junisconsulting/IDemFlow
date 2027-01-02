/**
 * Human-readable annotations for opaque baseline / drift property values.
 *
 * Some properties carry well-known GUIDs whose meaning is not derivable
 * from the value itself. `guestUserRoleId` is the canonical example: a
 * drift from `10dae51f-…` to `2af84b1e-…` tells the admin nothing, but
 * "Limited access (default)" → "Restricted access" tells them exactly
 * what changed.
 *
 * This module maps those values to the labels Microsoft uses in the
 * Entra admin center, so the drift diff can show the label as the
 * primary text and keep the GUID as muted secondary text — the UX rule
 * "never a raw ID without a human-readable label" (src/gui/CLAUDE.md).
 *
 * Adding a new annotated property = one branch in describePropertyValue.
 */

// ── guestUserRoleId — guest permission level ─────────────────────────
//
// Role-template GUIDs for the `authorizationPolicy.guestUserRoleId`
// field. Stable and tenant-agnostic. Source: Microsoft Learn —
// https://learn.microsoft.com/en-us/entra/identity/users/users-restrict-guest-permissions

/** Guests have the same directory access as full members (least restrictive). */
const GUEST_USER_ROLE_SAME_AS_MEMBER =
  "a0b1b346-4d3e-4e8b-98f8-753987be4970";
/** Guests can see membership of all non-hidden groups — the Entra default. */
const GUEST_USER_ROLE_LIMITED = "10dae51f-b6af-4016-8d66-8c2a99b929b3";
/** Guests can't see membership of any group (most restrictive). */
export const GUEST_USER_ROLE_RESTRICTED =
  "2af84b1e-32c8-42b7-82bc-daa82404023b";

/** A human-readable description of one opaque property value. */
export interface ValueDescription {
  /** Short label — matches what the admin sees in the Entra admin center. */
  label: string;
  /** One-line explanation of the security implication, shown on hover. */
  detail: string;
}

/** guestUserRoleId GUID → label, in least- to most-restrictive order. */
const GUEST_USER_ROLE_LABELS: Record<string, ValueDescription> = {
  [GUEST_USER_ROLE_SAME_AS_MEMBER]: {
    label: "Same as member users",
    detail:
      "Guests have the same access to directory resources as full members — the least restrictive level.",
  },
  [GUEST_USER_ROLE_LIMITED]: {
    label: "Limited access (default)",
    detail:
      "Guests can see the membership of all non-hidden groups. This is the Microsoft Entra default.",
  },
  [GUEST_USER_ROLE_RESTRICTED]: {
    label: "Restricted access",
    detail:
      "Guests can view only their own profile and can't see the membership of any group — the most restrictive level.",
  },
};

/**
 * Resolve a human-readable description for an opaque property value.
 *
 * Returns null when the (property, value) pair has no known annotation —
 * the caller then renders the raw value unchanged. Both the property
 * name and the value are matched case-insensitively (GUIDs round-trip
 * in either case).
 */
export function describePropertyValue(
  propertyName: string,
  value: unknown,
): ValueDescription | null {
  if (typeof value !== "string") return null;
  if (propertyName.trim().toLowerCase() !== "guestuserroleid") return null;
  return GUEST_USER_ROLE_LABELS[value.trim().toLowerCase()] ?? null;
}

/**
 * What an admin loses by writing the desired value, shown next to Fix and in
 * the Fix all dialog. Null for a write without such a consequence.
 */
export function fixConsequence(propertyName: string, desiredValue: unknown): string | null {
  return propertyName === "allowedToUseSSPR" && desiredValue === false
    ? "After this fix, administrators can no longer reset their own password. Another administrator must reset it."
    : null;
}

/**
 * Pure parsing of an Entra directory-role scope (`directoryScopeId`) into a
 * scope level + optional Administrative Unit id.
 *
 * Graph returns `directoryScopeId` as:
 *   - "/"                              → tenant-wide
 *   - "/administrativeUnits/{auId}"    → scoped to an Administrative Unit
 *   - "/{appId}" and other forms       → app-scoped / unrecognised (kept as "other")
 *
 * Kept pure (no React, no Graph) so it is unit-testable and reused by the
 * resolver hook. Azure scope parsing (`parseAzureScope`) lands alongside this
 * in Phase 2.
 */

import type { AccessScopeLevel } from "@/types/access";

export interface ParsedDirectoryScope {
  level: Extract<AccessScopeLevel, "tenant" | "administrativeUnit" | "other">;
  /** The AU objectId when level is "administrativeUnit". */
  administrativeUnitId?: string;
}

/** Parse a Graph `directoryScopeId` into a scope level (+ AU id when scoped). */
export function parseDirectoryScope(directoryScopeId: string): ParsedDirectoryScope {
  if (directoryScopeId === "/") {
    return { level: "tenant" };
  }

  const auPrefix = "/administrativeUnits/";
  if (directoryScopeId.startsWith(auPrefix)) {
    const id = directoryScopeId.slice(auPrefix.length);
    // Guard against a trailing-slash-only value that would yield an empty id.
    if (id.length > 0) {
      return { level: "administrativeUnit", administrativeUnitId: id };
    }
  }

  return { level: "other" };
}

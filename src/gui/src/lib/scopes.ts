/**
 * Matching between the permission catalog and what Entra actually reports.
 *
 * The two sides spell non-Graph delegated permissions differently:
 *   - the catalog (ALL_PERMISSION_SCOPES) declares the full resource URI,
 *     e.g. "https://management.azure.com/user_impersonation", because that is
 *     the form a token request / consent needs;
 *   - Entra reports the granted scope by its bare value, e.g.
 *     "user_impersonation".
 *
 * Comparing the two verbatim made every non-Graph permission show as "Missing"
 * even when it was configured and consented. Compare on the bare value instead.
 */

/** Reduce a declared or granted scope to its comparable bare value. */
export function normalizePermissionScope(scope: string): string {
  const bare = scope.includes("://")
    ? scope.slice(scope.lastIndexOf("/") + 1)
    : scope;
  return bare.trim().toLowerCase();
}

/** True when a catalog entry and a granted scope name denote the same permission. */
export function scopeMatches(declared: string, granted: string): boolean {
  return normalizePermissionScope(declared) === normalizePermissionScope(granted);
}

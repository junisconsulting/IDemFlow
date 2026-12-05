import { useEffect, useRef, useState } from "react";
import { useGraphFetch } from "@/hooks/useGraphFetch";
import { useTenantVerifiedDomains } from "@/hooks/useTenantDomain";
import { chunkOrFilter } from "@/lib/adminAccounts/accountDomain";

/**
 * Fetches the number of tenant users whose UPN ends with any of the given
 * admin-account suffixes, on ANY verified domain of the active tenant — an
 * admin account may have been created on, or moved to, any of them. Used in
 * the Settings → Naming Conventions card
 * to give the admin live feedback ("12 admin accounts match this
 * convention") before they save a new suffix.
 *
 * Debounced 400ms so typing into the chip-input doesn't fire a Graph
 * request per keystroke.
 *
 * Returns the count per suffix as a map so the UI can show breakdowns
 * (e.g. "_admin: 10, _adm: 2"). A `null` value for a suffix means the
 * query is still pending or failed — distinguished from `0` so the UI can
 * show a skeleton instead of "0 matches".
 */
export function useAdminAccountSuffixPreview(suffixes: string[]) {
  const graphFetch = useGraphFetch();
  const { domains, error: domainsError } = useTenantVerifiedDomains();
  const [counts, setCounts] = useState<Record<string, number | null>>({});
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const debounceTimer = useRef<ReturnType<typeof setTimeout>>();

  useEffect(() => {
    if (suffixes.length === 0) {
      setCounts({});
      setIsLoading(false);
      setError(null);
      return;
    }
    // Without the domain list nothing can be counted — unknown, never 0.
    if (!domains) {
      setCounts({});
      setIsLoading(!domainsError);
      setError(domainsError ? "Preview unavailable: the tenant's verified domains could not be read." : null);
      return;
    }

    if (debounceTimer.current) clearTimeout(debounceTimer.current);
    setIsLoading(true);
    setError(null);

    debounceTimer.current = setTimeout(async () => {
      try {
        // Per suffix: one endsWith term per verified domain, OR-joined and
        // split into filters Graph accepts by length; one $count per filter,
        // summed (the terms are disjoint, so nothing is counted twice).
        // The Graph $count endpoint with endsWith filter requires
        // ConsistencyLevel: eventual.
        const results = await Promise.all(
          suffixes.map(async (suffix) => {
            const filters = chunkOrFilter(
              domains.map((d) => `endsWith(userPrincipalName,'${suffix}@${d.name.toLowerCase()}')`),
            );
            const perFilter = await Promise.all(
              filters.map(async (filter) => {
                const response = await graphFetch(
                  `/users/$count?$filter=${encodeURIComponent(filter)}`,
                  { headers: { ConsistencyLevel: "eventual" } },
                );
                const count = Number.parseInt(await response.text(), 10);
                return Number.isFinite(count) ? count : null;
              }),
            );
            const total = perFilter.some((c) => c === null)
              ? null
              : perFilter.reduce((sum: number, c) => sum + (c ?? 0), 0);
            return [suffix, total] as const;
          }),
        );
        const next: Record<string, number | null> = {};
        for (const [suffix, count] of results) next[suffix] = count;
        setCounts(next);
      } catch {
        // Don't surface the raw Graph error in the preview block — the
        // admin can still save; the preview is purely informational.
        setError("Preview unavailable. Permissions may not allow $count queries.");
        setCounts({});
      } finally {
        setIsLoading(false);
      }
    }, 400);

    return () => {
      if (debounceTimer.current) clearTimeout(debounceTimer.current);
    };
  }, [suffixes, graphFetch, domains, domainsError]);

  // Over the suffixes, not the map: a suffix not counted yet is unknown.
  const total = suffixes.reduce<number | null>((sum, suffix) => {
    const value = counts[suffix];
    return sum === null || value === undefined || value === null ? null : sum + value;
  }, 0);

  return { counts, total, isLoading, error };
}

import { useState, useEffect, useRef } from "react";
import { useGraphFetch } from "@/hooks/useGraphFetch";

/** Configuration for one debounced Graph typeahead search. */
interface DebouncedGraphSearchOptions<TRaw, T> {
  /**
   * Build the full Graph endpoint (incl. $search/$filter/$select) for a query.
   * The query arrives URL-encoded, without double quotes and cut at a "#", ready to sit inside a `$search` "…" term.
   */
  endpoint: (query: string) => string;
  /** Delegated scopes for the request; omit to use the default scopes. */
  scopes?: string[];
  /** Minimum characters before a request fires (results clear below this). */
  minChars: number;
  /** Map the raw Graph `value` array into the domain shape the UI consumes. */
  map: (value: TRaw[]) => T[];
  /**
   * Extra effect dependencies for `map`/`endpoint` closures that read
   * changing outside values (e.g. tenant-configured suffix lists). The
   * search re-fires when these change, mirroring a plain useEffect dep.
   */
  deps?: unknown[];
}

/**
 * The typed text as a `$search` term. $search refuses a "#" even encoded (400, DEV 2026-12-04), and a
 * guest's sign-in name holds "#EXT#": the part before it still finds the guest. A quote would end the term.
 * The minimum length counts this, so "#" alone sends nothing.
 */
export const searchTerm = (query: string): string => query.split("#")[0].replace(/"/g, "");

/**
 * Shared machine behind all typeahead search hooks (users, groups, app
 * registrations): a debounced Graph `$search` request with the advanced-query
 * requirements (`ConsistencyLevel: eventual` + `$count=true` belong in the
 * endpoint), mapped into a domain shape.
 *
 * Behaviour shared by every consumer:
 * - below `minChars` (counted without a "#" and what follows, and without quotes) no request fires and results are cleared
 * - 300 ms debounce so the admin can type without flooding Graph
 * - errors clear the results silently — the admin retries by typing more
 */
export function useDebouncedGraphSearch<TRaw, T>(
  options: DebouncedGraphSearchOptions<TRaw, T>,
) {
  const graphFetch = useGraphFetch();
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<T[]>([]);
  const [isSearching, setIsSearching] = useState(false);

  // Keep the latest closures without making their identity an effect dep —
  // otherwise every render would restart the debounce timer.
  const optionsRef = useRef(options);
  optionsRef.current = options;

  useEffect(() => {
    const cleaned = searchTerm(query);
    if (cleaned.length < optionsRef.current.minChars) {
      setResults([]);
      setIsSearching(false);
      return;
    }

    setIsSearching(true);

    const timer = setTimeout(async () => {
      const { endpoint, scopes, map } = optionsRef.current;
      try {
        // Encoded for "+" and "&".
        const response = await graphFetch(endpoint(encodeURIComponent(cleaned)), {
          headers: { ConsistencyLevel: "eventual" },
          ...(scopes ? { scopes } : {}),
        });
        const data: { value: TRaw[] } = await response.json();
        setResults(map(data.value));
      } catch {
        // Silently handle search errors — the admin can retry by typing more
        setResults([]);
      } finally {
        setIsSearching(false);
      }
    }, 300);

    return () => clearTimeout(timer);
    // endpoint/map/minChars are read via optionsRef, deliberately not deps.
  }, [query, graphFetch, ...(options.deps ?? [])]);

  /** Clear the query + results (used after picking a candidate) */
  const clear = () => {
    setQuery("");
    setResults([]);
  };

  return { query, setQuery, results, isSearching, clear };
}

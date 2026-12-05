import { useEffect, useState } from "react";
import { useGraphFetch } from "@/hooks/useGraphFetch";
import { APP_READ_SCOPES } from "@/config/authConfig";

/** Display-name lookup result keyed by lower-cased appId */
export type AppNameMap = Record<string, string>;

interface GraphApp {
  appId: string;
  displayName: string;
}

/**
 * Resolve display names for a list of app registration appIds (GUIDs).
 *
 * Used by the ExcludedAppsPicker to render human-readable chips for
 * exclusion entries that were saved as raw GUIDs in a previous session.
 * Without this lookup, an admin who reloads the page sees nothing but
 * GUIDs in the chip list and cannot tell which app is which.
 *
 * Batches up to 15 GUIDs per Graph API call using a chained `$filter`
 * with OR clauses. 15 keeps the URL well below the 8 KiB practical limit
 * for Microsoft Graph's request line.
 */
export function useAppLookupByAppIds(appIds: string[]): {
  nameMap: AppNameMap;
  isLoading: boolean;
} {
  const graphFetch = useGraphFetch();
  const [nameMap, setNameMap] = useState<AppNameMap>({});
  const [isLoading, setIsLoading] = useState(false);

  // Sort + dedupe so the effect dependency is stable across re-renders
  // even if the caller passes a freshly-built array on every render.
  const key = Array.from(new Set(appIds.map((id) => id.toLowerCase())))
    .sort()
    .join(",");

  useEffect(() => {
    if (!key) {
      setNameMap({});
      return;
    }
    const ids = key.split(",");
    let cancelled = false;
    setIsLoading(true);

    (async () => {
      const result: AppNameMap = {};
      const BATCH = 15;
      for (let i = 0; i < ids.length; i += BATCH) {
        const slice = ids.slice(i, i + BATCH);
        const filter = slice.map((id) => `appId eq '${id}'`).join(" or ");
        try {
          const response = await graphFetch(
            `/applications?$filter=${encodeURIComponent(filter)}&$select=appId,displayName&$top=${BATCH}`,
            { scopes: APP_READ_SCOPES }
          );
          const data: { value: GraphApp[] } = await response.json();
          for (const app of data.value) {
            if (app.appId && app.displayName) {
              result[app.appId.toLowerCase()] = app.displayName;
            }
          }
        } catch {
          // Best-effort: missing entries fall back to the raw GUID in the chip
        }
      }
      if (!cancelled) {
        setNameMap(result);
        setIsLoading(false);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [key, graphFetch]);

  return { nameMap, isLoading };
}

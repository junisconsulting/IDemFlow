import { useQuery } from "@tanstack/react-query";
import { CircleAlert, Info, Loader2 } from "lucide-react";
import { Card, CardContent } from "@/components/ui/card";
import { useGraphFetch } from "@/hooks/useGraphFetch";
import { useActiveTenantId, useTenantContext } from "@/contexts/TenantContext";
import { CLOUDS } from "@/config/clouds";
import { defaultPolicyExemptions, readCustomAppPolicies } from "@/lib/baselines/appPolicyExceptions";

/**
 * Information below the Application Policies verify result, never drift
 * (spec application-policies 20–22): which custom app management policies
 * override the default for which apps, and which restrictions of the
 * default exempt objects through custom security attributes. A failed read
 * leaves the verify result alone and says so here.
 */
export function AppPolicyExceptions({ defaultPolicy, verifiedAt }: { defaultPolicy: unknown; verifiedAt: string }) {
  const graphFetch = useGraphFetch();
  const tenantId = useActiveTenantId();
  const { activeTenant } = useTenantContext();
  const betaBase = CLOUDS[activeTenant?.cloud ?? "global"].graphBetaUrl;
  // Keyed by the verify run, so every Re-check reads the exceptions again.
  const query = useQuery({
    queryKey: ["app-policy-exceptions", tenantId, verifiedAt],
    // Information only: never redirect for consent, never toast a refusal; the card says it.
    queryFn: () => readCustomAppPolicies((url, options) => graphFetch(url, { ...options, interactive: false }), betaBase),
    staleTime: Infinity,
    retry: false,
    meta: { silentRefusal: true },
  });
  const exemptions = defaultPolicyExemptions(defaultPolicy);

  return (
    <Card>
      <CardContent className="space-y-3 p-4 text-sm">
        <div className="flex items-center gap-2 font-semibold">
          <Info className="h-4 w-4 text-muted-foreground" />
          Exceptions (information, not drift)
        </div>

        {query.isPending && (
          <div className="flex items-center gap-2 text-xs text-muted-foreground">
            <Loader2 className="h-3 w-3 animate-spin" /> Reading custom app management policies…
          </div>
        )}
        {query.isError && (
          <div className="flex items-center gap-2 text-xs text-amber-700 dark:text-amber-400">
            <CircleAlert className="h-3 w-3" /> Exceptions could not be read.
          </div>
        )}
        {query.data && query.data.length === 0 && (
          <p className="text-xs text-muted-foreground">No custom app management policy overrides the default.</p>
        )}
        {query.data && query.data.length > 0 && (
          <ul className="space-y-2">
            {query.data.map((p) => (
              <li key={p.id} className="rounded border p-2">
                <div className="flex flex-wrap items-center gap-2 text-xs">
                  <span className="font-medium">{p.displayName ?? "(no name)"}</span>
                  {p.displayName === null && <span className="text-muted-foreground">{p.id}</span>}
                  {!p.isEnabled && <span className="text-muted-foreground">(disabled)</span>}
                  <span className="text-muted-foreground">
                    applies to {p.appliesTo.length} {p.appliesTo.length === 1 ? "object" : "objects"}
                  </span>
                </div>
                <details className="mt-1 text-xs">
                  <summary className="cursor-pointer text-muted-foreground">Restrictions and assigned objects</summary>
                  <pre className="mt-1 overflow-x-auto rounded bg-muted/30 p-2 font-mono text-[11px]">
                    {JSON.stringify(p.restrictions, null, 2)}
                  </pre>
                  <ul className="mt-1 space-y-0.5">
                    {p.appliesTo.map((o) => (
                      <li key={o.id}>
                        {o.displayName ?? "(no name)"} <span className="text-muted-foreground">({o.kind})</span>
                        {o.displayName === null && <span className="ml-1 text-muted-foreground">{o.id}</span>}
                      </li>
                    ))}
                  </ul>
                </details>
              </li>
            ))}
          </ul>
        )}

        {exemptions.length > 0 && (
          <details className="text-xs">
            <summary className="cursor-pointer">
              {exemptions.length} {exemptions.length === 1 ? "restriction" : "restrictions"} of the default policy exempt objects by custom security attribute
            </summary>
            <ul className="mt-1 space-y-1">
              {exemptions.map((e) => (
                <li key={e.restriction}>
                  <div className="font-mono text-[11px]">{e.restriction}</div>
                  <pre className="overflow-x-auto rounded bg-muted/30 p-2 font-mono text-[11px]">
                    {JSON.stringify(e.excludeActors, null, 2)}
                  </pre>
                </li>
              ))}
            </ul>
          </details>
        )}
      </CardContent>
    </Card>
  );
}

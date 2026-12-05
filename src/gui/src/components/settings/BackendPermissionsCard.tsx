import { useMemo } from "react";
import { AlertTriangle, CheckCircle, RefreshCw, XCircle } from "lucide-react";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { useSettings } from "@/contexts/SettingsContext";
import { useAutomations } from "@/hooks/useAutomations";
import { useBackendIdentity } from "@/hooks/useBackendIdentity";
import { getAuthConfig } from "@/config/runtimeConfig";
import { compareBackendPermissions } from "@/lib/backendPermissions";
import { TierBadge } from "@/components/tiering/TierBadge";

const GRANTED_BADGE =
  "bg-emerald-100 text-emerald-800 dark:bg-emerald-900/30 dark:text-emerald-300";
const MISSING_BADGE = "bg-red-100 text-red-800 dark:bg-red-900/30 dark:text-red-300";

/**
 * Application permissions of the backend identity: what the deployed
 * automations need versus what the identity's token carries right now.
 *
 * The backend identity is configured under Notifications & Communication →
 * Sending, but its permissions belong next to the sign-in app's delegated
 * ones — "what can this instance do" should be answered in one place. The
 * permissions are read from the token itself (GET /api/backend-identity),
 * so they are what an automation run really holds.
 */
export function BackendPermissionsCard() {
  const { settings } = useSettings();
  const {
    automations,
    templates,
    templatesLoaded,
    templatesError,
    isLoading: automationsLoading,
    error: automationsError,
  } = useAutomations();
  const { data, isLoading, isFetching, error, refetch } = useBackendIdentity([
    settings.backendAuthMode,
    settings.backendClientId,
    settings.managedIdentityClientId,
  ]);

  const identity = data?.identity ?? null;
  // Compare only once the automations and their templates are known: an
  // empty list while loading (or after a failed load) would read as "no
  // automation needs anything" and advise removing permissions in use.
  // A failed template load leaves the list empty, which would call every grant unused.
  const automationsReady = !automationsLoading && !automationsError && templatesLoaded && !templatesError;
  const comparison = useMemo(
    () =>
      identity && automationsReady
        ? compareBackendPermissions(identity.roles, automations, templates)
        : null,
    [identity, automationsReady, automations, templates],
  );
  // Nothing may be called unused while any automation's needs are unknown.
  const extraIsReliable = !!comparison && comparison.unresolved.length === 0;
  const grantedCount = comparison?.required.filter((r) => r.status !== "missing").length ?? 0;
  // The confusion this card exists to prevent: the sign-in app used as
  // backend identity. It is a public client whose ID ships in the bundle.
  const isSignInApp =
    !!identity?.appId && identity.appId.toLowerCase() === getAuthConfig().clientId.toLowerCase();

  return (
    <Card>
      <CardHeader>
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <CardTitle className="text-base">Application API Permissions (backend identity)</CardTitle>
            {comparison && comparison.required.length > 0 && (
              <Badge
                className={
                  grantedCount === comparison.required.length
                    ? GRANTED_BADGE
                    : "bg-amber-100 text-amber-900 dark:bg-amber-900/30 dark:text-amber-300"
                }
              >
                {grantedCount} / {comparison.required.length} granted
              </Badge>
            )}
          </div>
          <Button variant="outline" size="sm" onClick={() => refetch()} disabled={isFetching}>
            <RefreshCw className={`mr-1.5 h-3.5 w-3.5 ${isFetching ? "animate-spin" : ""}`} />
            {isFetching ? "Checking…" : "Re-check"}
          </Button>
        </div>
        <CardDescription>
          Microsoft Graph application permissions of the identity configured under Notifications
          &amp; Communication → Sending. Scheduled automations run with these — no signed-in user.
          Read from the token the backend holds right now.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {isLoading || (identity && !automationsReady && !automationsError && !templatesError) ? (
          <div className="space-y-2">
            {[1, 2, 3].map((i) => (
              <div key={i} className="h-8 animate-pulse rounded bg-muted" />
            ))}
            <p className="text-xs text-muted-foreground">Checking the backend identity and the deployed automations…</p>
          </div>
        ) : error ? (
          <p className="text-sm text-red-700 dark:text-red-400">
            Could not read the backend identity: {error.message}
          </p>
        ) : identity && (automationsError || templatesError) ? (
          <p className="text-sm text-red-700 dark:text-red-400">
            The backend identity holds {identity.roles.length} application permission(s), but the
            automations or their templates could not be loaded ({automationsError || templatesError}),
            so it is unknown which of them are needed.
          </p>
        ) : !identity ? (
          <p className="text-sm text-muted-foreground">
            {data?.mode === "delegated"
              ? "The backend runs in delegated mode: it holds no identity of its own, and automations run only via Run Now, with your delegated token. Application permissions do not apply."
              : "No backend identity is configured, so notifications and automations are off. Choose Managed Identity or App Registration under Notifications & Communication → Sending."}
          </p>
        ) : (
          <>
            <p className="text-sm">
              <span className="text-muted-foreground">Identity: </span>
              <span className="font-medium">
                {data?.mode === "managed-identity" ? "Managed Identity" : "App Registration"}
              </span>
              {identity.appId && (
                <span className="block font-mono text-xs text-muted-foreground">
                  Client ID {identity.appId}
                </span>
              )}
            </p>

            {isSignInApp && (
              <div className="flex items-start gap-2 rounded-md border border-red-200 bg-red-50 p-3 text-sm text-red-800 dark:border-red-800 dark:bg-red-900/20 dark:text-red-300">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                <span>
                  This is the <b>sign-in app registration</b>. It is a public client whose ID ships
                  in the browser bundle; giving it a secret and application permissions turns it
                  into a tenant-wide app-only credential. Use a separate app registration or a
                  managed identity as backend identity.
                </span>
              </div>
            )}

            {data?.mode === "managed-identity" && (
              <p className="text-xs text-muted-foreground">
                Azure caches managed-identity tokens for around 24 hours, and a refresh cannot be
                forced. A permission granted just now can take several hours to show here — and
                to work in a run.
              </p>
            )}

            {comparison!.unresolved.length > 0 && (
              <p className="text-sm text-amber-700 dark:text-amber-400">
                The template of {comparison!.unresolved.join(", ")} could not be resolved, so the
                list below is incomplete and no permission is reported as unused.
              </p>
            )}

            {comparison!.required.length === 0 && comparison!.unresolved.length === 0 ? (
              <p className="text-sm text-muted-foreground">
                No automation is deployed yet, so no application permission is required.
              </p>
            ) : (
              <div className="rounded-md border">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Permission</TableHead>
                      <TableHead className="hidden md:table-cell">Needed by</TableHead>
                      <TableHead className="w-16">Tier</TableHead>
                      <TableHead className="w-28 text-center">Status</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {comparison!.required.map((row) => (
                      <TableRow key={row.permission}>
                        <TableCell className="font-mono text-xs">
                          {row.permission}
                          {row.coveredBy && (
                            <span className="block font-sans text-muted-foreground">
                              via {row.coveredBy}
                              {row.broaderThanNeeded && (
                                <span className="text-amber-700 dark:text-amber-400">
                                  {" "}— broader than needed: grant {row.permission} instead
                                </span>
                              )}
                            </span>
                          )}
                        </TableCell>
                        <TableCell className="hidden md:table-cell text-xs text-muted-foreground">
                          {row.neededBy.join(", ")}
                        </TableCell>
                        <TableCell>
                          <TierBadge tier={row.tier} />
                        </TableCell>
                        <TableCell className="text-center">
                          {row.status === "missing" ? (
                            <Badge className={MISSING_BADGE}>
                              <XCircle className="h-3 w-3" />
                              Missing
                            </Badge>
                          ) : (
                            <Badge className={GRANTED_BADGE}>
                              <CheckCircle className="h-3 w-3" />
                              Granted
                            </Badge>
                          )}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            )}

            {extraIsReliable && comparison!.prepared.length > 0 && (
              <div className="space-y-2">
                <p className="text-sm font-medium">Granted, ready for automations not set up yet</p>
                <ul className="space-y-1">
                  {comparison!.prepared.map((row) => (
                    <li key={row.permission} className="flex flex-wrap items-center gap-2 text-sm">
                      <span className="font-mono text-xs">{row.permission}</span>
                      <TierBadge tier={row.tier} />
                      <span className="text-xs text-muted-foreground">{row.preparedFor.join(", ")}</span>
                    </li>
                  ))}
                </ul>
                <p className="text-xs text-muted-foreground">
                  Unused until that job is set up, yet each widens what a leaked credential of this
                  identity can do. Remove those for jobs you do not plan to run.
                </p>
              </div>
            )}

            {extraIsReliable && comparison!.extra.length > 0 && (
              <div className="space-y-2">
                <p className="text-sm font-medium">Granted, needed by no IDemFlow automation</p>
                <ul className="space-y-2">
                  {comparison!.extra.map((row) => (
                    <li key={row.permission} className="text-sm">
                      <span className="flex items-center gap-2">
                        <span className="font-mono text-xs">{row.permission}</span>
                        <TierBadge tier={row.tier} />
                      </span>
                      {row.warning && (
                        <span className="mt-1 flex items-start gap-2 text-xs text-red-700 dark:text-red-400">
                          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                          {row.warning}
                        </span>
                      )}
                    </li>
                  ))}
                </ul>
                <p className="text-xs text-muted-foreground">
                  Every permission here widens what a leaked credential of this identity can do,
                  and no automation uses it. Remove it.
                </p>
              </div>
            )}

            <p className="text-xs text-muted-foreground">
              <code>scripts/Initialize-IdemFlowBackendIdentity.ps1</code> grants the permissions of the
              jobs its <code>-Automations</code> parameter names. Grant the other jobs&apos;
              permissions by hand, as <b>Application</b> permissions with admin consent on this
              identity — never on the sign-in app. Only a ReadWrite permission is recognised
              as covering its Read counterpart; a read covered some other way (e.g. by
              Directory.Read.All) shows as missing although the run may succeed — the run history
              is the proof. Sending mail is authorized by Exchange Online, which this token does
              not show: use &quot;Send test email&quot; under Sending for that.
            </p>
          </>
        )}
      </CardContent>
    </Card>
  );
}

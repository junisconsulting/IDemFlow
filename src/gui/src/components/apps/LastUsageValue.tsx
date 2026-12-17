import { Info } from "lucide-react";
import { useQuery } from "@tanstack/react-query";

import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { useActiveTenantKey } from "@/contexts/TenantContext";
import { useGraphFetch } from "@/hooks/useGraphFetch";
import { CREDENTIAL_CHECK_KEY, readCredentialCheck } from "@/lib/access/resolvers/credentials";
import { formatDate, formatRelativeTime, daysSince } from "@/lib/dateUtils";
import { rebookAppOnlyAsDelegated } from "@/lib/graph/appSignInActivity";
import type { AppActivitySummary, SharedSignInWindow } from "@/types/enterpriseApp";

/** The note under a rebooked "Delegated" value; the Access Analyzer says the same. */
export const REBOOKED_NOTE =
  "Microsoft books this as app-only; the app holds no credential, so it cannot sign in as itself.";

/**
 * An app whose "App-only auth" value may be a user's: one of this tenant's
 * application service principals whose list row shows no credential. The
 * tooltip reads its credentials to tell. `servicePrincipalId` is undefined
 * when the list knows no service principal for the app, which cannot be read.
 */
export interface CredentialCheckTarget {
  servicePrincipalId: string | undefined;
  appId: string;
  servicePrincipalType: string;
}

/**
 * The tooltip line under a value that lies in a shared sign-in window: the
 * fact, no verdict. In UTC with its date, as the report writes it, since the
 * date above is local. The count is of report rows, deleted apps included.
 */
function windowText(w: SharedSignInWindow): string {
  const start = new Date(w.start).toISOString();
  const end = new Date(w.end).toISOString();
  return `${w.count} apps in the sign-in report share this sign-in window (${start.slice(0, 10)} ${start.slice(11, 16)}–${end.slice(11, 16)} UTC)`;
}

/**
 * The Last Usage cell of App Registrations and Enterprise Apps for an app
 * with known activity: the newest value, coloured by age (amber after 90
 * days, red after 180), and every sign-in type in the tooltip. An info icon
 * follows the value when that newest value lies in a shared sign-in window,
 * so an admin does not take a burst Microsoft wrote for thousands of apps at
 * once for real use. The value itself stays: it is what every decision uses.
 * With `credentialCheck`, an "App-only auth" value is shown as "Delegated"
 * once the tooltip has proven the app holds no credential (spec
 * app-usage-rebooking); the date never changes.
 */
export function LastUsageValue({
  activity,
  credentialCheck,
}: {
  activity: AppActivitySummary;
  credentialCheck?: CredentialCheckTarget;
}) {
  const days = daysSince(activity.lastActivityDateTime);
  const newestShared = activity.breakdown[0]?.sharedWindow;
  const checkTarget = activity.breakdown.some((b) => b.type === "App-only auth") ? credentialCheck : undefined;
  // Its own provider: no skip delay, so after one tooltip has opened, sweeping
  // the pointer down the column does not open (and read) every row passed.
  return (
    <TooltipProvider delayDuration={500} skipDelayDuration={0}>
      <Tooltip>
        <TooltipTrigger asChild>
          <span
            tabIndex={0}
            className={`inline-flex items-center gap-1 cursor-default text-sm ${
              days !== null && days > 180
                ? "text-red-600 font-medium"
                : days !== null && days > 90
                  ? "text-amber-600 font-medium"
                  : "text-muted-foreground"
            }`}
          >
            {formatRelativeTime(activity.lastActivityDateTime)}
            {newestShared && (
              <Info
                className="h-3 w-3 shrink-0 text-muted-foreground"
                role="img"
                aria-label="Many service principals share this sign-in time"
              />
            )}
          </span>
        </TooltipTrigger>
        <TooltipContent className="max-w-[320px]">
          <p className="font-medium mb-1">{formatDate(activity.lastActivityDateTime)}</p>
          {checkTarget ? (
            <CheckedBreakdown activity={activity} target={checkTarget} />
          ) : (
            <Breakdown activity={activity} />
          )}
        </TooltipContent>
      </Tooltip>
    </TooltipProvider>
  );
}

/** Every sign-in type with its date, and the shared-window line under a marked value. */
function Breakdown({ activity }: { activity: AppActivitySummary }) {
  return (
    <>
      {activity.breakdown.map((b) => (
        <div key={b.type} className="text-xs">
          <p>
            {b.type}: {formatDate(b.lastDateTime)}
          </p>
          {b.sharedWindow && <p className="pl-2 opacity-80">{windowText(b.sharedWindow)}</p>}
        </div>
      ))}
    </>
  );
}

/**
 * The breakdown of an app whose "App-only auth" value may be a user's. Mounted
 * only while the tooltip is open, so its credential read runs on open, once
 * per app and session; Microsoft's label stays until the read proves the app
 * holds no credential.
 */
function CheckedBreakdown({
  activity,
  target,
}: {
  activity: AppActivitySummary;
  target: CredentialCheckTarget;
}) {
  const graphFetch = useGraphFetch();
  const tenantKey = useActiveTenantKey();
  const { servicePrincipalId, appId, servicePrincipalType } = target;
  const { data } = useQuery({
    queryKey: [CREDENTIAL_CHECK_KEY, tenantKey, appId],
    queryFn: () => readCredentialCheck(graphFetch, servicePrincipalId!, appId, servicePrincipalType),
    enabled: servicePrincipalId !== undefined,
    // A verdict holds for the session; an unknown is read again a minute later.
    staleTime: (query) => (query.state.data === "unknown" ? 60_000 : Infinity),
    gcTime: Infinity,
    retry: false,
  });

  const verdict = servicePrincipalId === undefined ? "unknown" : data;
  if (verdict === "none") {
    return (
      <>
        <Breakdown activity={rebookAppOnlyAsDelegated(activity)} />
        <p className="text-xs mt-1 opacity-80">{REBOOKED_NOTE}</p>
      </>
    );
  }
  return (
    <>
      <Breakdown activity={activity} />
      {verdict === undefined && (
        <p className="text-xs mt-1 opacity-80">Checking whether the app holds a credential…</p>
      )}
      {verdict === "unknown" && (
        <p className="text-xs mt-1 opacity-80">Could not check whether the app holds a credential.</p>
      )}
    </>
  );
}

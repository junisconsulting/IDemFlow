import { CheckCircle, Ban, Trash2 } from "lucide-react";
import { useQuery } from "@tanstack/react-query";
import { Badge } from "@/components/ui/badge";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { useActiveTenantKey } from "@/contexts/TenantContext";
import { useGraphFetch } from "@/hooks/useGraphFetch";
import { formatDate, formatDateTime, formatRelativeTime } from "@/lib/dateUtils";
import {
  DISABLED_SINCE_KEY,
  purgeDate,
  readDisabledSince,
  type AuditTargetKind,
} from "@/lib/lifecycle/disabledSince";

/** Lifecycle status shared by users, devices, apps and admin accounts. */
export type LifecycleStatus = "enabled" | "disabled" | "deleted";

/** The object behind a badge, for the "since when" tooltip. */
export interface LifecycleSince {
  /** Directory object id — the id the audit log names as the target. */
  objectId: string;
  /** Object type, which decides what counts as switched off. */
  kind: AuditTargetKind;
  /** When the object was soft-deleted; read for the Deleted badge. */
  deletedDateTime?: string | null;
}

interface LifecycleStatusBadgeProps {
  status: LifecycleStatus;
  /**
   * Given, Disabled and Deleted explain since when on hover and on keyboard
   * focus. Left out (SCIM), the badge is plain.
   */
  since?: LifecycleSince;
}

/**
 * Color-coded badge showing the lifecycle status of a directory resource.
 * One shared component so the same lifecycle states read identically
 * across resource types (Users, Devices, App Registrations, Enterprise
 * Apps, admin accounts):
 *   - emerald = active / sign-in allowed
 *   - amber   = blocked but recoverable (sign-in disabled)
 *   - red     = terminal state (soft-deleted, recoverable for 30 days)
 * Reserving red for the terminal "deleted" state keeps the color
 * hierarchy meaningful — disabled is not a destructive endpoint.
 */
export function LifecycleStatusBadge({ status, since }: LifecycleStatusBadgeProps) {
  if (status === "enabled") {
    return (
      <Badge className="bg-emerald-100 text-emerald-700 hover:bg-emerald-100 border-emerald-200 dark:bg-emerald-900/30 dark:text-emerald-300 dark:border-emerald-800">
        <CheckCircle className="mr-1 h-3 w-3" />
        Enabled
      </Badge>
    );
  }

  const badge =
    status === "disabled" ? (
      <Badge
        tabIndex={since ? 0 : undefined}
        className="bg-amber-100 text-amber-700 hover:bg-amber-100 border-amber-200 dark:bg-amber-900/30 dark:text-amber-300 dark:border-amber-800"
      >
        <Ban className="mr-1 h-3 w-3" />
        Disabled
      </Badge>
    ) : (
      // deleted — soft-deleted, recoverable for 30 days
      <Badge
        tabIndex={since ? 0 : undefined}
        className="bg-red-100 text-red-700 hover:bg-red-100 border-red-200 dark:bg-red-900/30 dark:text-red-300 dark:border-red-800"
      >
        <Trash2 className="mr-1 h-3 w-3" />
        Deleted
      </Badge>
    );
  if (!since) return badge;

  // Its own provider: no skip delay, so after one tooltip has opened, sweeping
  // the pointer down the column does not open (and read) every row passed.
  return (
    <TooltipProvider delayDuration={500} skipDelayDuration={0}>
      <Tooltip>
        <TooltipTrigger asChild>{badge}</TooltipTrigger>
        <TooltipContent className="max-w-xs">
          {status === "disabled" ? (
            <DisabledSinceText objectId={since.objectId} kind={since.kind} />
          ) : (
            <DeletedSinceText deletedDateTime={since.deletedDateTime} />
          )}
        </TooltipContent>
      </Tooltip>
    </TooltipProvider>
  );
}

/**
 * Since when the object is disabled, read from the audit log. Mounted only
 * while the tooltip is open, so the read runs on open; opens of the same
 * object share it.
 */
function DisabledSinceText({ objectId, kind }: { objectId: string; kind: AuditTargetKind }) {
  const graphFetch = useGraphFetch();
  const tenantKey = useActiveTenantKey();
  const { data } = useQuery({
    queryKey: [DISABLED_SINCE_KEY, tenantKey, objectId],
    queryFn: () => readDisabledSince(graphFetch, objectId, kind),
    // A found time holds for the session; an unknown (throttled, not logged
    // yet, …) is read again when the tooltip opens a minute later.
    staleTime: (query) => (query.state.data && "reason" in query.state.data ? 60_000 : Infinity),
    gcTime: Infinity,
    retry: false,
  });

  if (!data) return <>Looking up since when it is disabled…</>;
  if ("reason" in data) return <>Disabled since: unknown. {data.reason}</>;
  return (
    <>
      {data.atCreation ? "Disabled since creation on " : "Disabled since "}
      {formatDateTime(data.at)} ({formatRelativeTime(data.at)})
      {data.by && <> by {data.by}</>}
    </>
  );
}

/** Since when the object is deleted, and when the recycle bin lets it go. */
function DeletedSinceText({ deletedDateTime }: { deletedDateTime?: string | null }) {
  if (!deletedDateTime) return <>Deleted (time unknown)</>;
  return (
    <>
      Deleted on {formatDateTime(deletedDateTime)} ({formatRelativeTime(deletedDateTime)}).
      Permanently deleted on {formatDate(purgeDate(deletedDateTime))}.
    </>
  );
}

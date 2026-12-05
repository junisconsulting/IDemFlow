import { createColumnHelper } from "@tanstack/react-table";
import type { FilterFn } from "@tanstack/react-table";
import { AlertCircle, AppWindow, CheckCircle2, Hourglass, MailWarning, PowerOff, UserX } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { KpiCard } from "@/components/dashboard/KpiCard";
import { DataTable, DataTableSearch } from "@/components/data-table";
import { useEntityTable } from "@/hooks/useEntityTable";
import { useAppAttestationCampaign } from "@/hooks/useAppAttestationCampaign";
import { getEntraAppRegistrationUrl } from "@/lib/urls";
import { formatDateTime } from "@/lib/dateUtils";
import type {
  AttestationApp,
  AttestationAppStatus,
  AttestationOwnerReason,
} from "@/types/appAttestation";

/** Label and badge colours per status — shared with the owner page. */
export const STATUS_UI: Record<AttestationAppStatus, { label: string; badge: string }> = {
  pending: {
    label: "Pending",
    badge: "border-sky-200 bg-sky-50 text-sky-800 dark:border-sky-800 dark:bg-sky-900/30 dark:text-sky-300",
  },
  "no-reachable-owner": {
    label: "No reachable owner",
    badge: "border-amber-300 bg-amber-100 text-amber-900 dark:border-amber-700 dark:bg-amber-900/30 dark:text-amber-300",
  },
  kept: {
    label: "Still needed",
    badge: "border-emerald-200 bg-emerald-50 text-emerald-800 dark:border-emerald-800 dark:bg-emerald-900/30 dark:text-emerald-300",
  },
  "deactivated-by-owner": {
    label: "Deactivated by owner",
    badge: "border-zinc-300 bg-zinc-100 text-zinc-700 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-300",
  },
  "deactivated-no-answer": {
    label: "Deactivated by the campaign",
    badge: "border-orange-200 bg-orange-50 text-orange-800 dark:border-orange-800 dark:bg-orange-900/30 dark:text-orange-300",
  },
};

/** Why an owner was not asked, in the words the identity-team mail uses. */
const REASON_LABEL: Record<AttestationOwnerReason, string> = {
  "service principal": "service principal",
  disabled: "disabled",
  "no address": "no address",
  unreadable: "account status unreadable",
};

/** Stable empty list, so the table does not see new data on every render. */
const NO_APPS: AttestationApp[] = [];

/**
 * "2026-10-17" → "Oct 17, 2026". Campaign days are UTC calendar days, so
 * this formats in UTC: a local time zone west of UTC would show the day before.
 */
export function formatDay(day: string): string {
  return new Date(`${day}T00:00:00Z`).toLocaleDateString("en-US", {
    year: "numeric",
    month: "short",
    day: "numeric",
    timeZone: "UTC",
  });
}

const columnHelper = createColumnHelper<AttestationApp>();

/** Columns: the app (linked to Entra, appId below), its owners, its status and who answered when. */
const campaignColumns = [
  columnHelper.accessor("displayName", {
    header: "App",
    cell: ({ row }) => {
      const app = row.original;
      return (
        <div className="flex min-w-0 flex-col">
          <div className="flex flex-wrap items-center gap-2">
            <a
              href={getEntraAppRegistrationUrl(app.appId)}
              target="_blank"
              rel="noopener noreferrer"
              className="text-sm font-medium text-primary hover:underline"
            >
              {app.displayName}
            </a>
          </div>
          <span className="font-mono text-xs text-muted-foreground">{app.appId}</span>
          {app.multiTenant && (
            <span className="text-xs text-amber-700 dark:text-amber-400">
              Multi-tenant: deactivating affects every tenant
            </span>
          )}
        </div>
      );
    },
  }),

  // Reachable owners in full colour, the others muted with why they were not
  // asked. A reachable owner without an accepted mail is retried next run.
  columnHelper.accessor((a) => a.owners.map((o) => o.displayName).join(", "), {
    id: "owners",
    header: "Owners",
    cell: ({ row }) => {
      const { owners } = row.original;
      if (owners.length === 0) return <span className="text-sm text-muted-foreground">No owner</span>;
      return (
        <ul className="space-y-0.5 text-sm">
          {owners.map((o) =>
            o.reachable ? (
              <li key={o.id} title={o.mailedAt ? `First mailed ${formatDateTime(o.mailedAt)}` : undefined}>
                {o.displayName}
                {!o.mailedAt && <span className="text-xs text-muted-foreground"> · not mailed yet</span>}
              </li>
            ) : (
              <li key={o.id} className="text-muted-foreground">
                {o.displayName} <span className="text-xs">({o.reason ? REASON_LABEL[o.reason] : "not reachable"})</span>
              </li>
            ),
          )}
        </ul>
      );
    },
  }),

  columnHelper.accessor((a) => STATUS_UI[a.status].label, {
    id: "status",
    header: "Status",
    cell: ({ row }) => {
      const { status, answer } = row.original;
      const ui = STATUS_UI[status];
      return (
        <div className="flex flex-col items-start gap-1">
          <Badge className={`${ui.badge} text-xs`}>{ui.label}</Badge>
          {answer && (
            <span className="text-xs text-muted-foreground">
              by {answer.byName}, {formatDateTime(answer.at)}
            </span>
          )}
        </div>
      );
    },
  }),
];

/** Search box: app name, appId, owner names, status and who answered. */
const campaignGlobalFilter: FilterFn<AttestationApp> = (row, _columnId, value: string) => {
  const needle = value.toLowerCase();
  const a = row.original;
  return [a.displayName, a.appId, STATUS_UI[a.status].label, a.answer?.byName ?? "", ...a.owners.map((o) => o.displayName)]
    .some((text) => text.toLowerCase().includes(needle));
};

/**
 * The Campaign tab of an App Owner Attestation job: the running campaign's
 * dates, counters and every app with its owners and status. Owns its query,
 * so it reads the backend only while the tab is open, and again after each run.
 */
export function AppAttestationCampaignTab({
  automationId,
  lastRunAt,
}: {
  automationId: string;
  lastRunAt: string | null;
}) {
  const { data, error } = useAppAttestationCampaign(automationId, lastRunAt);
  const campaign = data?.campaign ?? null;

  const { table, globalFilter, setGlobalFilter } = useEntityTable({
    data: campaign?.apps ?? NO_APPS,
    columns: campaignColumns,
    getRowId: (a) => a.id,
    storageName: "app-attestation-campaign",
    initialSorting: [{ id: "displayName", desc: false }],
    globalFilterFn: campaignGlobalFilter,
  });

  if (error) {
    return (
      <div className="space-y-2 rounded-lg border border-red-200 bg-red-50 p-6 dark:border-red-800 dark:bg-red-900/20">
        <p className="flex items-center gap-2 font-semibold text-red-900 dark:text-red-200">
          <AlertCircle className="h-4 w-4" />
          Failed to load the campaign
        </p>
        <p className="text-sm text-red-800 dark:text-red-300">{error.message}</p>
      </div>
    );
  }

  // Not read yet: placeholders only, never a zero that reads as "none".
  if (!data) {
    return (
      <div className="space-y-4" aria-busy="true">
        <span className="sr-only">Loading campaign…</span>
        <Skeleton className="h-4 w-80" />
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {[0, 1, 2, 3, 4, 5].map((i) => (
            <Skeleton key={i} className="h-24" />
          ))}
        </div>
        <Skeleton className="h-64" />
      </div>
    );
  }

  if (!campaign) {
    return (
      <div className="rounded-lg border border-dashed p-12 text-center text-sm text-muted-foreground">
        No campaign yet. The first Live run starts one; a Dry Run only previews it.
      </div>
    );
  }

  const { counts } = campaign;
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap gap-x-6 gap-y-2 text-sm text-muted-foreground">
        <span>
          Started <span className="font-medium text-foreground">{formatDay(campaign.startedOn)}</span>
        </span>
        <span>
          Answer by <span className="font-medium text-foreground">{formatDay(campaign.deadlineOn)}</span>
        </span>
        <span>
          Deactivation{" "}
          <span className="font-medium text-foreground">
            {campaign.paused
              ? "paused (no scheduled Live run)"
              : campaign.deactivationOn
                ? formatDay(campaign.deactivationOn)
                : "not automatic"}
          </span>
        </span>
        <span>
          Next campaign <span className="font-medium text-foreground">{formatDay(campaign.nextCampaignOn)}</span>
        </span>
      </div>

      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        <KpiCard title="Apps in the campaign" value={counts.apps} icon={AppWindow} />
        <KpiCard title="Pending" value={counts.pending} subtitle="Waiting for an owner's answer" icon={Hourglass} />
        <KpiCard
          title="Answered"
          value={counts.kept + counts.deactivatedByOwner}
          subtitle={`${counts.kept} still needed · ${counts.deactivatedByOwner} deactivated by owner`}
          icon={CheckCircle2}
        />
        <KpiCard
          title="Deactivated by the campaign"
          value={counts.deactivatedNoAnswer}
          subtitle="Nobody confirmed them by the deadline"
          icon={PowerOff}
        />
        <KpiCard
          title="Without reachable owner"
          value={counts.noReachableOwner}
          subtitle="Listed for the identity team"
          icon={UserX}
        />
        <KpiCard
          title="Owners still to be mailed"
          value={counts.ownersPending}
          subtitle={`${counts.ownersMailed} mailed · retried on the next run`}
          icon={MailWarning}
        />
      </div>

      <DataTableSearch placeholder="Search app, appId, owner..." value={globalFilter} onChange={setGlobalFilter} />
      <DataTable
        table={table}
        emptyMessage={globalFilter ? "No app matches your search." : "This campaign has no app registrations."}
      />
    </div>
  );
}

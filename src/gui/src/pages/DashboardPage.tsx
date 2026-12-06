import { useCallback, useMemo } from "react";
import { RefreshCw } from "lucide-react";
import { useQueryClient } from "@tanstack/react-query";
import { PageHeader } from "@/components/layout/PageHeader";
import { Button } from "@/components/ui/button";
import { NeedsAttention } from "@/components/dashboard/NeedsAttention";
import { DashboardNotice } from "@/components/dashboard/DashboardNotice";
import { StatusTile } from "@/components/dashboard/StatusTile";
import { AutomateCard } from "@/components/dashboard/AutomateCard";
import { useCloudUsers } from "@/hooks/useCloudUsers";
import { useAppRegistrations } from "@/hooks/useAppRegistrations";
import { useEnterpriseApps } from "@/hooks/useEnterpriseApps";
import { useGroups } from "@/hooks/useGroups";
import { useT0Protection } from "@/hooks/useT0Protection";
import { useAdminAccounts } from "@/hooks/useAdminAccounts";
import { useAutomations } from "@/hooks/useAutomations";
import { useAdminAuthMethods } from "@/hooks/useAdminAuthMethods";
import { useAdminAccountSuffixes } from "@/hooks/useNamingConvention";
import { useActiveTenantKey } from "@/contexts/TenantContext";
import { useSettings } from "@/contexts/SettingsContext";
import { getErrorMessage } from "@/lib/errors";
import { getAccountCategory } from "@/types/cloudUser";
import type { AppType } from "@/lib/apps/appType";
import { buildDashboard, type DashboardInput, type SourceKey } from "@/lib/dashboard/tiles";
import { jobsSource, type Source, type SourceState } from "@/lib/dashboard/jobs";

/**
 * The application types of Enterprise Apps' full application read: the same
 * selection App Registrations' grants read makes, so both share one read.
 */
const APPLICATION_TYPES: readonly AppType[] = ["myOrg", "microsoft", "thirdParty"];

/**
 * A list read as the start page takes it: read once it has a read time (a
 * refresh that failed keeps the older value and names its failure, decision
 * 25), else failed with its reason, else loading ("loading" means never read,
 * decision 22).
 */
function source<T>(value: T, updatedAt: number, error: string | null, fetching: boolean): Source<T> {
  // A reload still running is not failed yet: the old error stays set until it succeeds.
  if (updatedAt > 0) return error && !fetching ? { state: "ok", value, refreshFailed: error } : { state: "ok", value };
  return error ? { state: "failed", reason: error } : { state: "loading" };
}

/** "as of 14:05" (24-hour clock, local time). */
function asOfText(updatedAt: number): string {
  return `as of ${new Date(updatedAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hourCycle: "h23" })}`;
}

/**
 * The start page (spec dashboard-priorities; reads and metrics of spec
 * ui-refocus 10-14, 18-24, 27): "Needs attention" on top, the notice naming
 * what could not be checked, five status tiles and the Automate card. Every
 * source is read live in the browser on its own, so nothing waits for another
 * read; the reads are the list pages' own, shared through the cache. Open to
 * every user who reaches the app: a source they may not read is named in the
 * notice.
 */
export function DashboardPage() {
  const queryClient = useQueryClient();
  const tenantKey = useActiveTenantKey();
  // Decision 22: the guests' sponsors, no manager read.
  const users = useCloudUsers({ guestSponsorsOnly: true });
  // Its activity sweep is the App Registrations list's, cached for the session.
  const appRegistrations = useAppRegistrations();
  // No sign-in activity: the tiles use none from Enterprise Apps.
  const enterpriseApps = useEnterpriseApps(APPLICATION_TYPES, { activity: false });
  // Decision 22: the groups' owners, no member count.
  const groups = useGroups({ ownersOnly: true });
  // Decision 10b: Azure is read without a sign-in prompt; T0 Protection asks for one.
  const t0 = useT0Protection({ silentAzure: true });
  const automations = useAutomations();
  const adminAccountSuffixes = useAdminAccountSuffixes();
  const { serverConfig } = useSettings();
  // ADR 0027: admin accounts by their T0/T1 roles too, synced ones included.
  const adminAccounts = useAdminAccounts(users.dataUpdatedAt > 0 ? users.users : undefined);
  const { roles } = adminAccounts;

  // The enabled admin accounts' UPNs for the passkey read: Microsoft's report
  // leaves out disabled users. Undefined holds the read until the users, the
  // instance's admin-account naming and the roles are read, so it runs once.
  const adminUpns = useMemo(
    () =>
      users.dataUpdatedAt > 0 && adminAccountSuffixes && roles.state !== "loading"
        ? [...users.users, ...(roles.state === "ok" ? roles.extraUsers : [])]
            .filter((u) => u.userStatus === "enabled" && getAccountCategory(u, adminAccountSuffixes, roles) === "Admin Account")
            .map((u) => u.userPrincipalName)
        : undefined,
    [users.users, users.dataUpdatedAt, adminAccountSuffixes, roles]
  );
  const authMethods = useAdminAuthMethods(adminUpns);

  // The jobs hook keeps no read time of its own: the time its lists last arrived.
  const jobsReadAt = useMemo(
    () => (automations.isLoading || automations.error ? 0 : Date.now()),
    [automations.isLoading, automations.error, automations.automations, automations.templates]
  );

  // Computed on every render: the hooks hand out new objects on each, and the
  // rules are cheap next to the reads that trigger a render.
  const input = ((): DashboardInput => {
    const failedActivity = appRegistrations.diagnostics.filter((d) => d.status === "error");
    const appActivity: SourceState =
      failedActivity.length > 0
        // Both sources fail alike without a role or licence: one sentence, not two.
        ? { state: "failed", reason: [...new Set(failedActivity.map((d) => d.hint ?? d.errorMessage))].join(" ") }
        : appRegistrations.activityLoading
          ? { state: "loading" }
          : { state: "ok" };
    // A sweep that ended without an app's final value (it threw) leaves that
    // app at undefined, which the tiles read as still loading: mark it unread,
    // so it counts as unknown with the sweep's failure instead of "…" forever.
    const apps =
      appActivity.state === "failed" && !appRegistrations.activityLoading
        ? appRegistrations.apps.map((a) => (a.lastActivity === undefined ? { ...a, lastActivity: null } : a))
        : appRegistrations.apps;
    const grantsRead = enterpriseApps.typeStates[0];
    return {
      now: new Date(),
      t0: t0.protection
        ? t0.error && !t0.isFetching
          ? { state: "ok", value: t0.protection, refreshFailed: getErrorMessage(t0.error) }
          : { state: "ok", value: t0.protection }
        : t0.error && !t0.isFetching
          ? { state: "failed", reason: getErrorMessage(t0.error) }
          : { state: "loading" },
      appRegistrations: source(apps, appRegistrations.dataUpdatedAt, appRegistrations.error, appRegistrations.isRefetching),
      appActivity,
      enterpriseApps: enterpriseApps.tenantKnown
        ? source(enterpriseApps.apps, grantsRead.hasData ? grantsRead.dataUpdatedAt : 0, grantsRead.error, grantsRead.isFetching)
        : { state: "failed", reason: "The tenant's id is unknown, so its enterprise apps cannot be read." },
      users: source(users.users, users.dataUpdatedAt, users.error, users.isRefetching),
      adminAccountSuffixes: adminAccountSuffixes
        ? { state: "ok", value: adminAccountSuffixes }
        : serverConfig.status === "unreadable"
          ? { state: "failed", reason: `The admin-account naming could not be read: ${serverConfig.message}` }
          : { state: "loading" },
      adminRoles: roles,
      adminRegistrations:
        authMethods.status === "ok"
          ? { state: "ok", value: authMethods.rows }
          : authMethods.status === "refused"
            ? { state: "refused", reason: `Needs ${authMethods.needs}.` }
            : authMethods.status === "failed"
              ? { state: "failed", reason: authMethods.reason }
              : { state: "loading" },
      groups: source(groups.groups, groups.dataUpdatedAt, groups.error, groups.isRefetching),
      jobs: jobsSource(automations),
      // While the tenant registry loads, every read goes to the home tenant, as the key says.
      homeTenantActive: tenantKey === "home",
    };
  })();

  const dashboard = buildDashboard(input);

  // Reloads of each source. A source still loading is joined, not reloaded:
  // its reload would cancel the running read and start it again. App
  // Registrations' reload also reloads Enterprise Apps' full application read
  // (its grants) and joins a running activity sweep itself (cancelRefetch: false).
  const reloadAuthMethods = useCallback(
    () => void queryClient.invalidateQueries({ queryKey: ["adminAuthMethods", tenantKey] }),
    [queryClient, tenantKey]
  );
  const loading = {
    t0: t0.isFetching,
    apps: false,
    users: users.isLoading || users.isRefetching,
    groups: groups.isLoading || groups.isRefetching,
    jobs: automations.isLoading,
    // Not started while the users or the naming are unread: nothing is running then.
    authMethods: authMethods.status === "loading" && adminUpns !== undefined,
  };
  const reload: Record<keyof typeof loading, () => void> = {
    // Also re-reads the synced admin accounts; the roles come from T0 Protection's read itself.
    t0: () => {
      t0.refetch();
      adminAccounts.refetch();
    },
    apps: appRegistrations.refetch,
    users: users.refetch,
    groups: groups.refetch,
    jobs: () => {
      void automations.refetch();
      void automations.refetchTemplates();
    },
    authMethods: reloadAuthMethods,
  };
  /** Reload one source unless it is still loading. */
  const reloadSource = (k: keyof typeof loading) => {
    if (!loading[k]) reload[k]();
  };

  /**
   * Decision 26: the page is "as of" the oldest read among the sources that
   * have been read; none before the first read.
   */
  const readTimes = [
    t0.dataUpdatedAt,
    appRegistrations.dataUpdatedAt,
    enterpriseApps.dataUpdatedAt,
    users.dataUpdatedAt,
    groups.dataUpdatedAt,
    authMethods.dataUpdatedAt,
    jobsReadAt,
  ].filter((t) => t > 0);
  const asOf = readTimes.length > 0 ? asOfText(Math.min(...readTimes)) : "…";

  // One Refresh for every source, no polling (ui-refocus decisions 25, 25a).
  const refreshAll = () => (Object.keys(reload) as (keyof typeof loading)[]).forEach(reloadSource);
  const busy = Object.values(loading).some(Boolean) || appRegistrations.isLoading || appRegistrations.isRefetching;

  return (
    <div className="space-y-6">
      <PageHeader
        title="Dashboard"
        actions={
          <>
            <span className="text-xs text-foreground/75">{asOf}</span>
            <Button variant="outline" size="sm" onClick={refreshAll}>
              <RefreshCw className={`mr-2 h-4 w-4 ${busy ? "animate-spin" : ""}`} aria-hidden="true" />
              Refresh
            </Button>
          </>
        }
      />
      <NeedsAttention levels={dashboard.levels} />
      <DashboardNotice causes={dashboard.notice} onRetry={(key: SourceKey) => reloadSource(key)} />
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-5">
        {dashboard.tiles.map((tile) => (
          <StatusTile key={tile.id} tile={tile} />
        ))}
      </div>
      <AutomateCard automate={dashboard.automate} />
    </div>
  );
}

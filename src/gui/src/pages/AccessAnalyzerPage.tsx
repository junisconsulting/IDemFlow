import { useState, useEffect, useMemo } from "react";
import { useSearchParams } from "react-router-dom";
import {
  useReactTable,
  getCoreRowModel,
  getSortedRowModel,
  getFilteredRowModel,
} from "@tanstack/react-table";
import type { SortingState, ColumnFiltersState } from "@tanstack/react-table";
import {
  Play,
  ShieldCheck,
  ShieldAlert,
  Users,
  Users2,
  Layers,
  Cloud,
  Mail,
  KeyRound,
  Share2,
  BarChart3,
  Receipt,
  Info,
  KeySquare,
  UserCog,
  Activity,
} from "lucide-react";
import { PageHeader } from "@/components/layout/PageHeader";
import { KpiCard } from "@/components/dashboard/KpiCard";
import { DataTable } from "@/components/data-table/DataTable";
import { AsyncSearchCombobox } from "@/components/shared/AsyncSearchCombobox";
import { Button } from "@/components/ui/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { accessColumns } from "@/components/access/AccessColumns";
import {
  appObjectColumns,
  ownedGroupColumns,
  ownedDeviceColumns,
} from "@/components/access/OwnedObjectColumns";
import { groupMembershipColumns } from "@/components/access/GroupMembershipColumns";
import {
  appPermissionColumns,
  delegatedGrantColumns,
} from "@/components/access/AppPermissionColumns";
import { credentialColumns } from "@/components/access/CredentialColumns";
import { ApiDiagnosticsPanel } from "@/components/apps/ApiDiagnosticsPanel";
import { AccessComparison } from "@/components/access/AccessComparison";
import { AccessExportMenu } from "@/components/access/AccessExportMenu";
import {
  renderPrincipalKindBadge,
  principalSubtitle,
} from "@/components/access/PrincipalBadge";
import { useTenantContext } from "@/contexts/TenantContext";
import { useAccessAnalysis } from "@/hooks/useAccessAnalysis";
import { useAccessPrincipalSearch } from "@/hooks/useAccessPrincipalSearch";
import { useGraphFetch } from "@/hooks/useGraphFetch";
import { visibleSections } from "@/lib/access/principal";
import { holdsNoCredential } from "@/lib/apps/credentials";
import { rebookAppOnlyAsDelegated } from "@/lib/graph/appSignInActivity";
import { REBOOKED_NOTE } from "@/components/apps/LastUsageValue";
import { sharePointReachFromPermissions } from "@/lib/access/sharePointReach";
import { highestTierText } from "@/lib/access/accessExport";
import { tierText } from "@/lib/tiers";
import { cn } from "@/lib/utils";
import type { AccessPrincipal, AccessSection } from "@/types/access";

/**
 * The service a section belongs to. Everything owned — app registrations,
 * service principals, groups, devices — is an Entra directory object, so it
 * rides along with the Entra roles rather than getting its own entry.
 * SharePoint is its own service even though its rows are reached through
 * Microsoft 365 groups: the access being reported lives in SharePoint.
 */
type ServiceFilter =
  | "all"
  | "entra"
  | "azure"
  | "exchange"
  | "sharepoint"
  | "fabric"
  | "defender"
  | "billing";

/** The per-service filter options, in the order the sections appear below. */
const SERVICE_OPTIONS: { value: Exclude<ServiceFilter, "all">; label: string }[] =
  [
    { value: "entra", label: "Entra ID" },
    { value: "azure", label: "Azure" },
    { value: "exchange", label: "Exchange Online" },
    { value: "sharepoint", label: "SharePoint" },
    { value: "fabric", label: "Fabric" },
    { value: "defender", label: "Defender" },
    { value: "billing", label: "Azure Billing" },
  ];

/**
 * Access Analyzer (/access) — a per-principal privilege lookup.
 *
 * Top-level tool (not part of the Tiering group): pick a user,
 * service principal or managed identity (admin accounts included) → Analyze →
 * see everything it holds across Entra, Azure, Exchange, SharePoint, Fabric,
 * Defender and Billing, plus — for applications — its API permissions,
 * credentials and last sign-in. Which sections appear depends on the principal
 * kind (see lib/access/principal.ts). Loaded on demand, never preloaded.
 */
export function AccessAnalyzerPage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const [selectedUser, setSelectedUser] = useState<AccessPrincipal | null>(null);
  const [selectedUserB, setSelectedUserB] = useState<AccessPrincipal | null>(null);
  const [service, setService] = useState<ServiceFilter>("all");
  // Comparison view: show only the differing rows (the point of the feature).
  const [diffOnly, setDiffOnly] = useState(true);
  // The tenant being analyzed — used only to label the export report header.
  const { activeTenant } = useTenantContext();
  const { result, isLoading, error, sectionErrors, analyze, reset } =
    useAccessAnalysis();
  // Second, optional analysis for the user-vs-user comparison. Calling the hook
  // twice gives two independent results; the comparison is a pure client-side
  // merge of them — no extra Graph call.
  const analyzerB = useAccessAnalysis();
  const graphFetch = useGraphFetch();

  // Table state
  const [sorting, setSorting] = useState<SortingState>([]);
  const [columnFilters, setColumnFilters] = useState<ColumnFiltersState>([]);
  const [azureSorting, setAzureSorting] = useState<SortingState>([]);
  const [exchangeSorting, setExchangeSorting] = useState<SortingState>([]);
  const [sharePointSorting, setSharePointSorting] = useState<SortingState>([]);
  const [fabricSorting, setFabricSorting] = useState<SortingState>([]);
  const [defenderSorting, setDefenderSorting] = useState<SortingState>([]);
  const [billingSorting, setBillingSorting] = useState<SortingState>([]);
  const [appRegSorting, setAppRegSorting] = useState<SortingState>([]);
  const [spSorting, setSpSorting] = useState<SortingState>([]);
  const [ownedGroupSorting, setOwnedGroupSorting] = useState<SortingState>([]);
  const [ownedDeviceSorting, setOwnedDeviceSorting] = useState<SortingState>([]);
  const [membershipSorting, setMembershipSorting] = useState<SortingState>([]);
  const [appPermSorting, setAppPermSorting] = useState<SortingState>([]);
  const [delegatedSorting, setDelegatedSorting] = useState<SortingState>([]);
  const [credentialSorting, setCredentialSorting] = useState<SortingState>([]);

  // Deep-link: /access?principal={id} (from a principal in the flat role
  // list). Resolve the identity and analyze automatically — the click in the
  // list IS the manual trigger.
  const urlPrincipalId = searchParams.get("principal");
  useEffect(() => {
    if (!urlPrincipalId || selectedUser?.id === urlPrincipalId) return;
    let cancelled = false;
    (async () => {
      try {
        // One kind-agnostic read: /directoryObjects returns whatever the id
        // names and says so in @odata.type, which beats guessing /users first
        // and retrying /servicePrincipals on the 404. No $select — the
        // collection is heterogeneous.
        const res = await graphFetch(`/directoryObjects/${urlPrincipalId}`);
        const o = (await res.json()) as {
          id: string;
          "@odata.type"?: string;
          displayName?: string;
          userPrincipalName?: string;
          appId?: string;
          servicePrincipalType?: string;
        };
        if (cancelled) return;
        const isUser = o["@odata.type"] === "#microsoft.graph.user";
        const principal: AccessPrincipal = {
          id: o.id,
          displayName: o.displayName ?? o.userPrincipalName ?? o.id,
          kind: isUser
            ? "user"
            : o.servicePrincipalType === "ManagedIdentity"
              ? "managedIdentity"
              : "servicePrincipal",
          ...(isUser
            ? { userPrincipalName: o.userPrincipalName ?? "" }
            : {
                appId: o.appId,
                servicePrincipalType: o.servicePrincipalType,
              }),
        };
        setSelectedUser(principal);
        analyze(principal);
      } catch {
        // Ignore — the admin can still pick a principal via the combobox.
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [urlPrincipalId, selectedUser?.id, graphFetch, analyze]);

  const entra = useMemo(() => result?.entra ?? [], [result]);
  const azure = useMemo(() => result?.azure ?? [], [result]);
  const exchange = useMemo(() => result?.exchange ?? [], [result]);
  const exchangeInherited = useMemo(
    () => result?.exchangeInherited ?? null,
    [result],
  );
  const sharepoint = useMemo(() => result?.sharepoint ?? [], [result]);
  // What this application reaches in SharePoint, read off the app roles already
  // resolved. Not a plane: SharePoint has no reverse lookup for applications,
  // so there is nothing to query — see lib/access/sharePointReach.ts.
  const sharePointReach = useMemo(
    () => sharePointReachFromPermissions(result?.appPermissions ?? []),
    [result],
  );
  const fabric = useMemo(() => result?.fabric ?? [], [result]);
  const defender = useMemo(() => result?.defender ?? [], [result]);
  const billing = useMemo(() => result?.billing ?? [], [result]);
  const appPermissions = useMemo(() => result?.appPermissions ?? [], [result]);
  const delegatedGrants = useMemo(
    () => result?.delegatedGrants ?? [],
    [result],
  );
  const credentials = useMemo(() => result?.credentials ?? [], [result]);
  // An application that provably holds no credential cannot sign in as
  // itself, so the report's "App-only auth" value is a user's: shown as
  // "Delegated", with a note (spec app-usage-rebooking). Same rule as the
  // Last Usage tooltip, from the credentials this analysis already read.
  const signInRebooked = useMemo(
    () =>
      !!result?.signInActivity?.breakdown.some((b) => b.type === "App-only auth") &&
      result.principal.kind === "servicePrincipal" &&
      holdsNoCredential(
        result.principal.servicePrincipalType,
        result.principal.appId,
        // A run in flight has cleared the old result's section errors, so a
        // failed credential read would look like "none" until it ends.
        sectionErrors.credentials || isLoading ? null : result,
      ),
    [result, sectionErrors.credentials, isLoading],
  );
  const signInActivity = useMemo(() => {
    const activity = result?.signInActivity ?? null;
    return activity && signInRebooked ? rebookAppOnlyAsDelegated(activity) : activity;
  }, [result, signInRebooked]);
  const ownership = useMemo(() => result?.ownership ?? [], [result]);
  const groupMemberships = useMemo(
    () => result?.groupMemberships ?? [],
    [result],
  );
  // What the analyzed principal kind can have at all. Keyed off the RESULT,
  // not the picker, so changing the combobox never reshapes a result that is
  // still on screen.
  const analyzedSections = useMemo(
    () => visibleSections(result?.principal.kind ?? "user"),
    [result],
  );

  // How the empty-state sentences name the analyzed principal. Keyed off the
  // RESULT for the same reason as `analyzedSections` above — an empty table
  // must not switch from "This application ..." to "This user ..." because the
  // picker changed while the result is still on screen. "application" rather
  // than "service principal" so it matches the kind badge in the picker.
  const subject =
    result?.principal.kind === "servicePrincipal"
      ? "application"
      : result?.principal.kind === "managedIdentity"
        ? "managed identity"
        : "user";
  // Several sections are shared between kinds but resolved from a different
  // permission system per kind, so their heading and footnote have to say which
  // one produced the rows.
  const isApplication = subject !== "user";

  // One section per kind: a shared table would need a Type column that is
  // constant within every group of rows.
  const ownedAppRegs = useMemo(
    () => ownership.filter((o) => o.kind === "appRegistration"),
    [ownership],
  );
  const ownedSps = useMemo(
    () => ownership.filter((o) => o.kind === "servicePrincipal"),
    [ownership],
  );
  const ownedGroups = useMemo(
    () => ownership.filter((o) => o.kind === "group"),
    [ownership],
  );
  const ownedDevices = useMemo(
    () => ownership.filter((o) => o.kind === "device"),
    [ownership],
  );

  const table = useReactTable({
    data: entra,
    columns: accessColumns,
    state: { sorting, columnFilters },
    onSortingChange: setSorting,
    onColumnFiltersChange: setColumnFilters,
    getCoreRowModel: getCoreRowModel(),
    getSortedRowModel: getSortedRowModel(),
    getFilteredRowModel: getFilteredRowModel(),
    getRowId: (row) => row.key,
  });

  const azureTable = useReactTable({
    data: azure,
    columns: accessColumns,
    state: { sorting: azureSorting },
    onSortingChange: setAzureSorting,
    getCoreRowModel: getCoreRowModel(),
    getSortedRowModel: getSortedRowModel(),
    getRowId: (row) => row.key,
  });

  const exchangeTable = useReactTable({
    data: exchange,
    columns: accessColumns,
    state: { sorting: exchangeSorting },
    onSortingChange: setExchangeSorting,
    getCoreRowModel: getCoreRowModel(),
    getSortedRowModel: getSortedRowModel(),
    getRowId: (row) => row.key,
  });

  const sharePointTable = useReactTable({
    data: sharepoint,
    columns: accessColumns,
    state: { sorting: sharePointSorting },
    onSortingChange: setSharePointSorting,
    getCoreRowModel: getCoreRowModel(),
    getSortedRowModel: getSortedRowModel(),
    getRowId: (row) => row.key,
  });

  const fabricTable = useReactTable({
    data: fabric,
    columns: accessColumns,
    state: { sorting: fabricSorting },
    onSortingChange: setFabricSorting,
    getCoreRowModel: getCoreRowModel(),
    getSortedRowModel: getSortedRowModel(),
    getRowId: (row) => row.key,
  });

  const defenderTable = useReactTable({
    data: defender,
    columns: accessColumns,
    state: { sorting: defenderSorting },
    onSortingChange: setDefenderSorting,
    getCoreRowModel: getCoreRowModel(),
    getSortedRowModel: getSortedRowModel(),
    getRowId: (row) => row.key,
  });

  const billingTable = useReactTable({
    data: billing,
    columns: accessColumns,
    state: { sorting: billingSorting },
    onSortingChange: setBillingSorting,
    getCoreRowModel: getCoreRowModel(),
    getSortedRowModel: getSortedRowModel(),
    getRowId: (row) => row.key,
  });

  // Own column sets: an API permission is not a role on a scope, so via/state/
  // scope would all be constants, and the two kinds differ in their last
  // column — tier for application permissions, consent breadth for delegated
  // ones. See AppPermissionColumns.
  const appPermTable = useReactTable({
    data: appPermissions,
    columns: appPermissionColumns,
    state: { sorting: appPermSorting },
    onSortingChange: setAppPermSorting,
    getCoreRowModel: getCoreRowModel(),
    getSortedRowModel: getSortedRowModel(),
    getRowId: (row) => row.key,
  });

  const delegatedTable = useReactTable({
    data: delegatedGrants,
    columns: delegatedGrantColumns,
    state: { sorting: delegatedSorting },
    onSortingChange: setDelegatedSorting,
    getCoreRowModel: getCoreRowModel(),
    getSortedRowModel: getSortedRowModel(),
    getRowId: (row) => row.key,
  });

  const credentialTable = useReactTable({
    data: credentials,
    columns: credentialColumns,
    state: { sorting: credentialSorting },
    onSortingChange: setCredentialSorting,
    getCoreRowModel: getCoreRowModel(),
    getSortedRowModel: getSortedRowModel(),
    getRowId: (row) => row.keyId,
  });

  // Own column sets: ownership is not a role, so role/via/state/tier would all
  // be constants. See OwnedObjectColumns.
  const appRegTable = useReactTable({
    data: ownedAppRegs,
    columns: appObjectColumns,
    state: { sorting: appRegSorting },
    onSortingChange: setAppRegSorting,
    getCoreRowModel: getCoreRowModel(),
    getSortedRowModel: getSortedRowModel(),
    getRowId: (row) => row.key,
  });

  const spTable = useReactTable({
    data: ownedSps,
    columns: appObjectColumns,
    state: { sorting: spSorting },
    onSortingChange: setSpSorting,
    getCoreRowModel: getCoreRowModel(),
    getSortedRowModel: getSortedRowModel(),
    getRowId: (row) => row.key,
  });

  const ownedGroupTable = useReactTable({
    data: ownedGroups,
    columns: ownedGroupColumns,
    state: { sorting: ownedGroupSorting },
    onSortingChange: setOwnedGroupSorting,
    getCoreRowModel: getCoreRowModel(),
    getSortedRowModel: getSortedRowModel(),
    getRowId: (row) => row.key,
  });

  const ownedDeviceTable = useReactTable({
    data: ownedDevices,
    columns: ownedDeviceColumns,
    state: { sorting: ownedDeviceSorting },
    onSortingChange: setOwnedDeviceSorting,
    getCoreRowModel: getCoreRowModel(),
    getSortedRowModel: getSortedRowModel(),
    getRowId: (row) => row.key,
  });

  const membershipTable = useReactTable({
    data: groupMemberships,
    columns: groupMembershipColumns,
    state: { sorting: membershipSorting },
    onSortingChange: setMembershipSorting,
    getCoreRowModel: getCoreRowModel(),
    getSortedRowModel: getSortedRowModel(),
    getRowId: (row) => row.key,
  });

  // KPI summary (spans all planes where sensible)
  const summary = useMemo(() => {
    const eligible = entra.filter((a) => a.state === "eligible").length;
    const active = entra.length - eligible;
    // SharePoint and Fabric are deliberately excluded, for opposite reasons:
    // every SharePoint site row is held via a group by construction and would
    // swamp the signal, while every Fabric row reads as direct because the
    // artifactAccess API never names the principal. Either way they would
    // distort what this KPI exists for — how much ROLE privilege comes from
    // group membership rather than a direct assignment.
    const viaGroup = [...entra, ...azure, ...exchange].filter(
      (a) => a.via.kind === "group",
    ).length;
    // Owned applications count towards the highest tier: a user who owns an app
    // whose principal holds RoleManagement.ReadWrite.Directory can add
    // credentials, authenticate as it and assign themselves Global Admin. A
    // top-line "Highest Tier: —" next to that would be actively misleading.
    //
    // The same applies to a service principal's OWN application permissions,
    // and more directly: it does not need to authenticate as anything else.
    // Shared with the PDF, which must say exactly the same.
    const topTier = highestTierText({ entra, ownership, appPermissions });
    return { eligible, active, viaGroup, highestTier: topTier };
  }, [entra, azure, exchange, ownership, appPermissions]);

  /**
   * The KPI strip, as data rather than JSX.
   *
   * Which cards make sense depends on the principal kind, and a card counting
   * a section this principal cannot have would read as "none found" instead of
   * "not applicable". Gating a list is one filter; gating eleven hand-written
   * blocks would not be. `section: null` marks the two cards that summarise the
   * result as a whole and therefore always apply.
   */
  const kpis = useMemo(() => {
    const cards: {
      section: AccessSection | null;
      title: string;
      value: number | string;
      subtitle: string;
      icon: typeof ShieldCheck;
    }[] = [
      {
        section: "entra",
        title: "Entra Roles",
        value: entra.length,
        subtitle: `${summary.active} active · ${summary.eligible} eligible`,
        icon: ShieldCheck,
      },
      {
        section: "appPermissions",
        title: "App Permissions",
        value: appPermissions.length,
        subtitle: "Apply with no signed-in user",
        icon: KeySquare,
      },
      {
        section: "delegatedGrants",
        title: "Delegated Grants",
        value: delegatedGrants.length,
        subtitle: "Bounded by the user's rights",
        icon: UserCog,
      },
      {
        section: "credentials",
        title: "Credentials",
        value: credentials.length,
        subtitle: "Anyone holding one IS this principal",
        icon: KeyRound,
      },
      {
        section: "signInActivity",
        title: "Last Sign-in",
        value: signInActivity
          ? signInActivity.lastActivityDateTime.slice(0, 10)
          : "—",
        subtitle: signInActivity
          ? (signInActivity.breakdown[0]?.type ?? "Authenticated")
          : "Not recorded — see the note below",
        icon: Activity,
      },
      {
        section: "azure",
        title: "Azure Assignments",
        value: azure.length,
        subtitle: "Management-plane RBAC",
        icon: Cloud,
      },
      {
        section: "exchange",
        title: "Exchange Roles",
        value: exchange.length,
        subtitle: isApplication ? "Application RBAC" : "Management roles",
        icon: Mail,
      },
      {
        section: "sharepoint",
        title: "SharePoint",
        value: sharepoint.length,
        subtitle: "Admin roles · group sites",
        icon: Share2,
      },
      {
        section: "fabric",
        title: "Fabric",
        value: fabric.length,
        subtitle: "Workspaces · capacities · models",
        icon: BarChart3,
      },
      {
        section: "defender",
        title: "Defender Roles",
        value: defender.length,
        subtitle: "Unified RBAC assignments",
        icon: ShieldAlert,
      },
      {
        section: "billing",
        title: "Azure Billing",
        value: billing.length,
        subtitle: "Billing account roles",
        icon: Receipt,
      },
      {
        section: "ownership",
        title: "Owned Objects",
        value: ownership.length,
        subtitle: "Apps · groups · devices",
        icon: KeyRound,
      },
      {
        section: "membership",
        title: "Group Memberships",
        value: groupMemberships.length,
        subtitle: "Direct memberships",
        icon: Users2,
      },
      {
        section: null,
        title: "Inherited via Groups",
        value: summary.viaGroup,
        subtitle: "Entra, Azure and Exchange",
        icon: Users,
      },
      {
        section: null,
        title: "Highest Tier",
        value: summary.highestTier,
        // Azure levels sit on their own scale and never count here.
        subtitle: "Entra roles, owned apps and permissions",
        icon: Layers,
      },
    ];
    return cards.filter((c) => c.section === null || analyzedSections.has(c.section));
  }, [
    analyzedSections,
    isApplication,
    summary,
    entra,
    appPermissions,
    delegatedGrants,
    credentials,
    signInActivity,
    azure,
    exchange,
    sharepoint,
    fabric,
    defender,
    billing,
    ownership,
    groupMemberships,
  ]);

  /** Pick a user — does NOT auto-run; the admin clicks Analyze explicitly. */
  const handlePick = (user: AccessPrincipal | null) => {
    setSelectedUser(user);
    setCompareKindWarning(null);
    reset();
    setColumnFilters([]);
    if (user) {
      setSearchParams({ principal: user.id }, { replace: true });
    } else {
      setSearchParams({}, { replace: true });
    }
  };

  /**
   * Pick the second principal to compare against — also manual, no deep-link.
   *
   * Refuses a different KIND than side A. A user-vs-application diff is 100%
   * differences by construction (a user has no application permissions, an
   * application has no SharePoint sites), so every row would be flagged and
   * none of it would be a finding — noise dressed as one.
   */
  const [compareKindWarning, setCompareKindWarning] = useState<string | null>(
    null,
  );
  const handlePickB = (user: AccessPrincipal | null) => {
    if (user && selectedUser && user.kind !== selectedUser.kind) {
      setSelectedUserB(null);
      analyzerB.reset();
      setCompareKindWarning(
        "Comparison works within one principal type — a user and an application have almost no sections in common, so every row would read as a difference.",
      );
      return;
    }
    setCompareKindWarning(null);
    setSelectedUserB(user);
    analyzerB.reset();
  };

  /** Analyze A, and B too when a comparison partner is picked. */
  const runAnalysis = () => {
    if (!selectedUser) return;
    analyze(selectedUser);
    if (selectedUserB) analyzerB.analyze(selectedUserB);
  };

  const setColumnFilter = (id: string, value: string) =>
    setColumnFilters((prev) => {
      const rest = prev.filter((f) => f.id !== id);
      return value === "all" ? rest : [...rest, { id, value }];
    });

  const hasRun = result !== null;
  // Either analysis still in flight → keep the skeletons up until both land, so
  // the comparison never renders half-populated.
  const busy = isLoading || analyzerB.isLoading;
  // Comparison mode: a second user is picked and both analyses have landed.
  const isCompare =
    selectedUserB !== null && result !== null && analyzerB.result !== null;
  // The Service filter hides whole sections — a "Service" column would be
  // constant within every table, so there is nothing to filter per row.
  // Two independent gates: `analyzedSections` (above) is what this principal
  // kind can have at all — a service principal has no SharePoint rows, so that
  // section is absent rather than empty — and the service filter is what the
  // admin chose to look at within that.
  const inService = (s: ServiceFilter) => service === "all" || service === s;
  const showEntra = analyzedSections.has("entra") && inService("entra");
  const showAzure = analyzedSections.has("azure") && inService("azure");
  const showExchange = analyzedSections.has("exchange") && inService("exchange");
  const showSharePoint =
    analyzedSections.has("sharepoint") && inService("sharepoint");
  const showFabric = analyzedSections.has("fabric") && inService("fabric");
  const showDefender = analyzedSections.has("defender") && inService("defender");
  const showBilling = analyzedSections.has("billing") && inService("billing");
  // API permissions are Entra directory facts, so they ride the Entra service
  // filter rather than adding two more entries to a dropdown of services.
  const showAppPermissions =
    analyzedSections.has("appPermissions") && inService("entra");
  const showDelegatedGrants =
    analyzedSections.has("delegatedGrants") && inService("entra");
  const showCredentials =
    analyzedSections.has("credentials") && inService("entra");
  // The same gate as a Set, for the comparison view — which renders one section
  // per entry rather than reading a boolean per section.
  const comparisonSections = useMemo(
    () =>
      new Set(
        [...analyzedSections].filter((sec) =>
          sec === "ownership" || sec === "membership" ||
          sec === "appPermissions" || sec === "delegatedGrants" ||
          sec === "credentials" || sec === "signInActivity"
            ? inService("entra")
            : inService(sec as ServiceFilter),
        ),
      ),
    // inService closes over `service`; analyzedSections over the result.
    [analyzedSections, service],
  );
  const showSignInActivity =
    analyzedSections.has("signInActivity") && inService("entra");

  return (
    <div className="space-y-6">
      <PageHeader
        title="Access Analyzer"
        count={hasRun && !isCompare ? entra.length : undefined}
        filteredCount={
          hasRun && !isCompare
            ? table.getFilteredRowModel().rows.length
            : undefined
        }
        actions={
          hasRun && !busy && !isCompare && result ? (
            <AccessExportMenu
              result={result}
              tenantName={activeTenant?.displayName ?? "Unknown tenant"}
              tenantId={activeTenant?.id ?? ""}
            />
          ) : undefined
        }
      />

      {/* User picker + Analyze — the manual, per-user trigger. A second,
          optional picker turns the results into a two-user comparison. */}
      <div className="flex flex-wrap items-end gap-3">
        <div className="w-80">
          <label className="mb-1.5 block text-sm font-medium">Principal</label>
          <AsyncSearchCombobox<AccessPrincipal>
            value={selectedUser}
            onChange={handlePick}
            useSearch={useAccessPrincipalSearch}
            placeholder="Search for a user or application…"
            inputPlaceholder="Type at least 3 characters…"
            emptyText="No principals found."
            itemDetail={principalSubtitle}
            itemBadge={renderPrincipalKindBadge}
          />
          {/* Reserve the subtitle line's height whether or not a principal is
              picked, so selecting one never shifts the row (flex is items-end). */}
          <p className="mt-1 h-4 truncate text-xs text-muted-foreground">
            {selectedUser ? principalSubtitle(selectedUser) : ""}
          </p>
        </div>
        <div className="w-80">
          <label className="mb-1.5 block text-sm font-medium">
            Compare with{" "}
            <span className="font-normal text-muted-foreground">(optional)</span>
          </label>
          <AsyncSearchCombobox<AccessPrincipal>
            value={selectedUserB}
            onChange={handlePickB}
            useSearch={useAccessPrincipalSearch}
            placeholder="Search for a second principal…"
            inputPlaceholder="Type at least 3 characters…"
            emptyText="No principals found."
            itemDetail={principalSubtitle}
            itemBadge={renderPrincipalKindBadge}
          />
          <p
            className={cn(
              "mt-1 h-4 truncate text-xs",
              compareKindWarning ? "text-amber-700" : "text-muted-foreground",
            )}
            title={compareKindWarning ?? undefined}
          >
            {compareKindWarning
              ? "Pick the same principal type as above."
              : selectedUserB
                ? principalSubtitle(selectedUserB)
                : ""}
          </p>
        </div>
        <div>
          <Button onClick={runAnalysis} disabled={!selectedUser || busy}>
            <Play
              className={`mr-1.5 h-4 w-4 ${busy ? "animate-pulse" : ""}`}
            />
            {busy ? "Analyzing…" : "Analyze"}
          </Button>
          {/* Mirror the pickers' reserved caption line so items-end lines the
              button up with the comboboxes, not with their UPN captions. */}
          <p className="mt-1 h-4" aria-hidden="true" />
        </div>
      </div>

      {/* Error */}
      {error && (
        <div className="rounded-md border border-red-200 bg-red-50 p-4 text-sm text-red-800 dark:border-red-800 dark:bg-red-900/20 dark:text-red-300">
          {error}
        </div>
      )}

      {/* Second user's fatal error — the comparison cannot render without it. */}
      {selectedUserB && analyzerB.error && (
        <div className="rounded-md border border-red-200 bg-red-50 p-4 text-sm text-red-800 dark:border-red-800 dark:bg-red-900/20 dark:text-red-300">
          {selectedUserB.displayName}: {analyzerB.error}
        </div>
      )}

      {/* KPI strip — single-user only; comparison shows per-section diff counts */}
      {hasRun && !isCompare && (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
          {kpis.map((k) => (
            <KpiCard
              key={k.title}
              title={k.title}
              value={k.value}
              subtitle={k.subtitle}
              icon={k.icon}
            />
          ))}
        </div>
      )}

      {/* Filters */}
      {hasRun && (
        <div className="flex flex-wrap items-center gap-3">
          <Select
            value={service}
            onValueChange={(v) => setService(v as ServiceFilter)}
          >
            <SelectTrigger className="w-44">
              <SelectValue placeholder="All services" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All services</SelectItem>
              {/* Only the services the analyzed principal can actually have —
                  offering a filter that can only ever yield nothing reads as a
                  broken filter, not as an absent service. */}
              {SERVICE_OPTIONS.filter((o) => analyzedSections.has(o.value)).map(
                (o) => (
                  <SelectItem key={o.value} value={o.value}>
                    {o.label}
                  </SelectItem>
                ),
              )}
            </SelectContent>
          </Select>

          {/* Comparison: toggle between all rows and only the differing ones. */}
          {isCompare && (
            <div
              role="radiogroup"
              aria-label="Comparison rows"
              className="inline-flex items-center rounded-md border bg-muted p-0.5"
            >
              {[
                { key: false, label: "All" },
                { key: true, label: "Differences only" },
              ].map((option) => (
                <button
                  key={String(option.key)}
                  role="radio"
                  aria-checked={diffOnly === option.key}
                  onClick={() => setDiffOnly(option.key)}
                  className={cn(
                    "rounded-sm px-3 py-1.5 text-xs font-medium transition-colors",
                    diffOnly === option.key
                      ? "bg-background text-foreground shadow-sm"
                      : "text-muted-foreground hover:text-foreground",
                  )}
                >
                  {option.label}
                </button>
              ))}
            </div>
          )}

          {/* The remaining three filter the single-user Entra roles table only —
              hidden in comparison mode and when that table is not on screen. */}
          {!isCompare && showEntra && entra.length > 0 && (
            <>
              <Select
                value={
                  (columnFilters.find((f) => f.id === "state")?.value as string) ??
                  "all"
                }
                onValueChange={(v) => setColumnFilter("state", v)}
              >
                <SelectTrigger className="w-40">
                  <SelectValue placeholder="All states" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All states</SelectItem>
                  <SelectItem value="active-permanent">Permanent</SelectItem>
                  <SelectItem value="active-pim">PIM (active)</SelectItem>
                  <SelectItem value="eligible">PIM (eligible)</SelectItem>
                </SelectContent>
              </Select>

              <Select
                value={
                  (columnFilters.find((f) => f.id === "via")?.value as string) ??
                  "all"
                }
                onValueChange={(v) => setColumnFilter("via", v)}
              >
                <SelectTrigger className="w-40">
                  <SelectValue placeholder="All sources" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All sources</SelectItem>
                  <SelectItem value="direct">Direct</SelectItem>
                  <SelectItem value="group">Via group</SelectItem>
                </SelectContent>
              </Select>

              <Select
                value={
                  (columnFilters.find((f) => f.id === "tier")?.value as string) ??
                  "all"
                }
                onValueChange={(v) => setColumnFilter("tier", v)}
              >
                <SelectTrigger className="w-28">
                  <SelectValue placeholder="All tiers" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All tiers</SelectItem>
                  {/* The Tier column filters on its cell text (assignmentTierText). */}
                  <SelectItem value={tierText("t0")}>T0</SelectItem>
                  <SelectItem value={tierText("t1")}>T1</SelectItem>
                  <SelectItem value={tierText("t2")}>T2</SelectItem>
                </SelectContent>
              </Select>
            </>
          )}
        </div>
      )}

      {/* Results */}
      {busy ? (
        <div className="space-y-2">
          {[1, 2, 3, 4, 5].map((i) => (
            <div
              key={i}
              className="h-12 animate-pulse rounded-md border bg-muted"
            />
          ))}
        </div>
      ) : !hasRun ? (
        <div className="rounded-md border border-dashed p-10 text-center text-sm text-muted-foreground">
          Pick a user and click <span className="font-medium">Analyze</span> to
          see their Entra and Azure role assignments.
        </div>
      ) : isCompare ? (
        <AccessComparison
          resultA={result!}
          resultB={analyzerB.result!}
          nameA={selectedUser?.displayName ?? "User A"}
          nameB={selectedUserB?.displayName ?? "User B"}
          sections={comparisonSections}
          diffOnly={diffOnly}
        />
      ) : (
        <>
          {/* Entra plane */}
          {showEntra && (
            <div className="space-y-2">
              <h3 className="text-sm font-semibold text-muted-foreground">
                Entra ID directory roles
              </h3>
              <DataTable
                table={table}
                emptyMessage={`No Entra directory roles found for this ${subject}.`}
              />
              {/* PIM availability. Both states produce the same empty PIM data,
                  but they mean opposite things, so they get opposite treatments:
                  no licence is a FACT about the tenant (muted footnote — the
                  table above is complete), while an unreadable PIM is a GAP in
                  this result (amber — the table may be wrong, not just short). */}
              {result?.pimStatus === "unlicensed" && (
                <p className="flex items-start gap-2 text-xs text-muted-foreground">
                  <Info className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                  <span>
                    This tenant has no <strong>Entra ID P2 or Entra ID
                    Governance</strong> license, so Privileged Identity
                    Management is not available here. The roles above are
                    complete — without PIM there are no eligible (just-in-time)
                    assignments to miss, and every assignment is standing.
                  </span>
                </p>
              )}
              {result?.pimStatus === "unreadable" && (
                <div className="flex items-start gap-2 rounded-md border border-amber-200 bg-amber-50 p-3 text-sm text-amber-800 dark:border-amber-800 dark:bg-amber-900/20 dark:text-amber-300">
                  <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" />
                  <span>
                    <strong>
                      Privileged Identity Management could not be read
                    </strong>{" "}
                    — this tenant is licensed for it, so this list is
                    incomplete in two ways: eligible (just-in-time) assignments
                    are missing entirely, and a role that is currently{" "}
                    <em>activated</em> through PIM is shown as permanent. Check
                    that <code className="text-[11px]">
                      RoleManagement.Read.Directory
                    </code>{" "}
                    is consented and that your account holds a role allowed to
                    read PIM (activate it first if it is PIM-eligible).
                  </span>
                </div>
              )}
            </div>
          )}

          {/* Azure plane (management plane RBAC) */}
          {showAzure && (
            <div className="space-y-2">
              <h3 className="text-sm font-semibold text-muted-foreground">
                Azure RBAC role assignments (management plane)
              </h3>
              {sectionErrors.azure ? (
                <div className="flex items-start gap-2 rounded-md border border-amber-200 bg-amber-50 p-3 text-sm text-amber-800 dark:border-amber-800 dark:bg-amber-900/20 dark:text-amber-300">
                  <Cloud className="mt-0.5 h-4 w-4 shrink-0" />
                  <span>{sectionErrors.azure}</span>
                </div>
              ) : (
                <DataTable
                  table={azureTable}
                  emptyMessage="No Azure role assignments found in scopes you can read."
                />
              )}
              <p className="text-xs text-muted-foreground">
                Reflects scopes the signed-in account can read; management-group-level
                assignments require read at the management group. Data plane (e.g.
                blob or secret access) is excluded by design. Rows labelled{" "}
                <strong>Access policy</strong> come from Key Vault&apos;s legacy,
                per-vault permission model, which predates Azure RBAC — they are
                read from each vault&apos;s own configuration rather than from{" "}
                <code>Microsoft.Authorization</code>, which is exactly why the
                Azure RBAC query cannot see them. Vaults switched to Azure RBAC
                are excluded even where stale access-policy entries remain on
                them, because those entries grant nothing. A role activated or
                assigned for a limited time through PIM looks the same as a
                standing one, and PIM-eligible Azure roles are not shown.
              </p>
            </div>
          )}

          {/* Exchange plane — one section, two permission systems: a user's
              management roles from the admin API, an application's from
              Exchange application RBAC (see lib/access/principal.ts). */}
          {showExchange && (
            <div className="space-y-2">
              <h3 className="text-sm font-semibold text-muted-foreground">
                {isApplication
                  ? "Exchange Online application RBAC"
                  : "Exchange Online management roles"}
              </h3>
              {sectionErrors.exchange ? (
                <div className="flex items-start gap-2 rounded-md border border-amber-200 bg-amber-50 p-3 text-sm text-amber-800 dark:border-amber-800 dark:bg-amber-900/20 dark:text-amber-300">
                  <Mail className="mt-0.5 h-4 w-4 shrink-0" />
                  <span>{sectionErrors.exchange}</span>
                </div>
              ) : (
                <>
                  {/* Roles inherited via a directory role (Global/Exchange Admin
                      → Organization Management) are summarised here, not listed
                      row-by-row, so the explicit assignments below stay readable. */}
                  {exchangeInherited && (
                    <div className="flex items-start gap-2 rounded-md border border-blue-200 bg-blue-50 p-3 text-sm text-blue-900 dark:border-blue-800 dark:bg-blue-900/20 dark:text-blue-200">
                      <Info className="mt-0.5 h-4 w-4 shrink-0" />
                      <span>
                        <strong>{exchangeInherited.directoryRoles.join(" / ")}</strong>{" "}
                        {exchangeInherited.directoryRoles.length > 1
                          ? "grant"
                          : "grants"}{" "}
                        the full <strong>{exchangeInherited.roleGroup}</strong> role
                        group in Exchange — all {exchangeInherited.roleCount} built-in
                        management roles, organization-wide. Inherited roles are
                        summarised here, not listed individually; the table below
                        shows explicitly-assigned Exchange roles only.
                      </span>
                    </div>
                  )}
                  <DataTable
                    table={exchangeTable}
                    emptyMessage={
                      exchangeInherited
                        ? "No explicitly-assigned Exchange roles — see the inherited summary above."
                        : isApplication
                          ? "No Exchange application RBAC roles assigned to this principal."
                          : "No Exchange management roles found for this user."
                    }
                  />
                </>
              )}
              {isApplication ? (
                <p className="text-xs text-muted-foreground">
                  Exchange Online <strong>application</strong> RBAC — roles
                  granted to this principal <em>inside Exchange</em>. A{" "}
                  <strong>different permission system</strong> from the Entra
                  application permissions above, and the two{" "}
                  <strong>add up</strong>: an app reaches a mailbox because
                  Exchange gave it a management role <em>or</em> because the
                  tenant consented <code>Mail.Read</code>. What is listed are the
                  configured grants this API exposes — not a statement of
                  effective access.{" "}
                  <strong>
                    An empty result does not mean the application cannot reach
                    Exchange.
                  </strong>{" "}
                  Invisible to every API: <code>ApplicationAccessPolicy</code>{" "}
                  (which narrows an Entra permission down to specific mailboxes —
                  superseded by application RBAC but still enforced) and mailbox
                  delegation granted straight to a service principal (Full
                  Access, Send As). Whether a role reaches one{" "}
                  <em>particular</em> mailbox is answered only by{" "}
                  <code>Test-ServicePrincipalAuthorization -Resource</code> in
                  Exchange Online PowerShell; this page shows the configured
                  scope, not the evaluation against a single mailbox.{" "}
  A management scope&apos;s filter names its
                  target by <strong>Exchange</strong> recipient id — a mailbox
                  carries three different GUIDs and this is not the one Entra
                  knows — so those ids are resolved through Exchange itself. An
                  id still shown raw means either that Exchange did not
                  recognise it, or that this tenant has not consented the
                  Exchange permission (see Settings); resolve it by hand with{" "}
                  <code>Get-Recipient -Identity &lt;guid&gt;</code>. Exchange
                  caches permission changes for 30 minutes to 2 hours, so the
                  configuration here is current while its effect may not be yet.
                  An empty section can also simply mean application RBAC was
                  never set up for this principal.{" "}
                  <strong>
                    Role-group membership is not a gap but an impossibility:
                  </strong>{" "}
                  Microsoft excludes applications from role groups outright.
                </p>
              ) : (
                <p className="text-xs text-muted-foreground">
                  Direct and inherited assignments (Exchange resolves role-group
                  membership itself). Mailbox delegation — Full Access, Send As, Send
                  on Behalf, folder rights — is excluded by design: it has no reverse
                  index and would mean scanning every mailbox.
                </p>
              )}
            </div>
          )}

          {/* SharePoint plane — the tenant-wide admin roles plus the sites
              behind the user's Microsoft 365 groups. */}
          {showSharePoint && (
            <div className="space-y-2">
              <h3 className="text-sm font-semibold text-muted-foreground">
                SharePoint access
              </h3>
              {sectionErrors.sharepoint ? (
                <div className="flex items-start gap-2 rounded-md border border-amber-200 bg-amber-50 p-3 text-sm text-amber-800 dark:border-amber-800 dark:bg-amber-900/20 dark:text-amber-300">
                  <Share2 className="mt-0.5 h-4 w-4 shrink-0" />
                  <span>{sectionErrors.sharepoint}</span>
                </div>
              ) : (
                <DataTable
                  table={sharePointTable}
                  emptyMessage="No SharePoint access found along the paths this tool can query."
                />
              )}
              <p className="text-xs text-muted-foreground">
                Site rows are derived from Microsoft 365 group membership and
                ownership — group owners hold Full Control on the connected
                site, members hold Edit. A SharePoint or Global Administrator is
                listed separately, with access to every site. Where a site is
                shown under its <em>group</em> name and without a link, the site
                itself could not be opened: SharePoint grants you only what your
                own account may read, and you are not a member of that group —
                the access being reported is the analyzed user's, and is
                unaffected.{" "}
                <strong>An empty result does not mean no access:</strong>{" "}
                permissions granted directly on a site, classic SharePoint
                groups, broken inheritance, item-level rights and sharing links
                are not shown — SharePoint offers no way to query them per user.
              </p>
            </div>
          )}

          {/* Fabric plane — workspace roles, capacity admin rights and apps,
              from the per-user reverse index the admin API provides. */}
          {showFabric && (
            <div className="space-y-2">
              <h3 className="text-sm font-semibold text-muted-foreground">
                Fabric access
              </h3>
              {/* Note AND table, not either/or: a read that failed part-way
                  still returns real rows, and hiding them would understate
                  the user's access. */}
              {sectionErrors.fabric && (
                <div className="flex items-start gap-2 rounded-md border border-amber-200 bg-amber-50 p-3 text-sm text-amber-800 dark:border-amber-800 dark:bg-amber-900/20 dark:text-amber-300">
                  <BarChart3 className="mt-0.5 h-4 w-4 shrink-0" />
                  <span>{sectionErrors.fabric}</span>
                </div>
              )}
              {(!sectionErrors.fabric || fabric.length > 0) && (
                <DataTable
                  table={fabricTable}
                  emptyMessage="No Fabric workspaces, capacities or models found for this user."
                />
              )}
              <p className="text-xs text-muted-foreground">
                Workspaces, capacities, apps — a capacity admin and a workspace
                admin are separate permissions on the same platform, and a user
                can hold either without the other — plus{" "}
                <strong>semantic models</strong>, because that is where the data
                itself sits: <em>Explore</em> lets someone build their own
                content on a model and <em>Reshare</em> lets them pass that
                access on. Personal workspaces are listed too, since Fabric
                reports the ones belonging to other people as well.{" "}
                <strong>Not shown:</strong> reports and dashboards — sharing a
                report grants read on its semantic model, so the model row
                already covers it — and rights on individual Lakehouses,
                Notebooks and Warehouses, which this API does not expose.
                Fabric reports what a user can reach without saying through
                which principal, so every row reads as direct even where the
                access came from a group.
              </p>
            </div>
          )}

          {/* Defender plane — Microsoft Defender XDR Unified RBAC role
              assignments (portal-managed), the one Defender access path the
              Entra plane does not surface. Best-effort. */}
          {showDefender && (
            <div className="space-y-2">
              <h3 className="text-sm font-semibold text-muted-foreground">
                Microsoft Defender XDR (Unified RBAC)
              </h3>
              {sectionErrors.defender ? (
                <div className="flex items-start gap-2 rounded-md border border-amber-200 bg-amber-50 p-3 text-sm text-amber-800 dark:border-amber-800 dark:bg-amber-900/20 dark:text-amber-300">
                  <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" />
                  <span>{sectionErrors.defender}</span>
                </div>
              ) : (
                <DataTable
                  table={defenderTable}
                  emptyMessage="No Defender Unified RBAC roles found for this user."
                />
              )}
              <p className="text-xs text-muted-foreground">
                Portal-managed <strong>Defender XDR Unified RBAC</strong>{" "}
                assignments only (security.microsoft.com), direct or via a
                security group. The privileged Entra roles that also grant
                Defender access — Security Administrator, Security Operator,
                Security Reader, Global Reader/Administrator — are shown under{" "}
                <strong>Entra ID directory roles</strong> above, not here.{" "}
                <strong>An empty result does not mean no Defender access:</strong>{" "}
                a tenant that has not activated Unified RBAC, legacy per-workload
                roles (Defender for Endpoint device groups, Defender for Identity
                and Cloud Apps scoped roles) and Purview-governed experiences
                (DLP, Insider Risk) are not read here.
              </p>
            </div>
          )}

          {/* Billing plane — Azure Billing RBAC, the billing-account scope that
              sits beside the management-group tree and uses its own RBAC system,
              so the Azure plane above never sees it. Best-effort. */}
          {showBilling && (
            <div className="space-y-2">
              <h3 className="text-sm font-semibold text-muted-foreground">
                Azure billing accounts
              </h3>
              {sectionErrors.billing ? (
                <div className="flex items-start gap-2 rounded-md border border-amber-200 bg-amber-50 p-3 text-sm text-amber-800 dark:border-amber-800 dark:bg-amber-900/20 dark:text-amber-300">
                  <Receipt className="mt-0.5 h-4 w-4 shrink-0" />
                  <span>{sectionErrors.billing}</span>
                </div>
              ) : (
                <DataTable
                  table={billingTable}
                  emptyMessage={`No Azure billing role assignments found for this ${subject}.`}
                />
              )}
              <p className="text-xs text-muted-foreground">
                The billing account scope is <strong>separate from Azure
                resource roles</strong> above — its own RBAC system, beside the
                management-group hierarchy. Rows span the billing account and,
                per contract type, its sub-scopes: <strong>MCA</strong> billing
                profiles and invoice sections, <strong>EA</strong> departments
                and enrollment accounts, <strong>MPA/CSP</strong> customers.{" "}
                <strong>An empty result does not mean no billing access:</strong>{" "}
                only scopes the signed-in account can read are shown, and
                Microsoft Online Services Program (pay-as-you-go) accounts have
                no billing-RBAC API.
              </p>
            </div>
          )}

          {/* Application permissions — the app-role assignments granted to a
              service principal. The most consequential thing on this page:
              they apply with no signed-in user at all. */}
          {showAppPermissions && (
            <div className="space-y-2">
              <h3 className="text-sm font-semibold text-muted-foreground">
                Application permissions
              </h3>
              {sectionErrors.appPermissions ? (
                <div className="flex items-start gap-2 rounded-md border border-amber-200 bg-amber-50 p-3 text-sm text-amber-800 dark:border-amber-800 dark:bg-amber-900/20 dark:text-amber-300">
                  <KeySquare className="mt-0.5 h-4 w-4 shrink-0" />
                  <span>{sectionErrors.appPermissions}</span>
                </div>
              ) : (
                <DataTable
                  table={appPermTable}
                  emptyMessage="No application permissions granted to this principal."
                />
              )}
              <p className="text-xs text-muted-foreground">
                API permissions the tenant has granted to this principal. These
                apply <strong>without any signed-in user</strong> — an app-only
                token carrying <code>Mail.Read</code> reads every mailbox in the
                tenant. The tier is the escalation path the permission opens,
                not a severity score.{" "}
                <strong>
                  Group membership does not grant application permissions:
                </strong>{" "}
                Microsoft does not add app roles to the token when they would
                come through a group, so every row here is a direct grant and
                nothing in Group memberships below contributes to this list.{" "}
                <strong>An empty result does not mean the app is harmless:</strong>{" "}
                resource-specific consent (Teams RSC), grants made in other
                Microsoft clouds, and permissions whose publishing resource
                could not be read are not shown. A permission that is not on
                IDemFlow&apos;s classification list shows as unclassified rather
                than being assumed safe.
                {sharePointReach.length > 0 &&
                  " What the SharePoint-relevant permissions among them actually reach is spelled out below."}{" "}
                Microsoft Defender XDR Unified RBAC does not accept a service
                principal as an assignee, so there is no Defender section for
                this principal — an application reaches Defender data through
                app roles on <strong>WindowsDefenderATP</strong> and{" "}
                <strong>Microsoft Threat Protection</strong>, which appear above.
              </p>
            </div>
          )}

          {/* SharePoint reach — an interpretation of the app roles above, not a
              plane. SharePoint has no reverse lookup for applications, so there
              is nothing to query; rides the Entra service filter like the other
              sections derived from directory facts. */}
          {showAppPermissions && sharePointReach.length > 0 && (
            <div className="space-y-2">
              <h3 className="text-sm font-semibold text-muted-foreground">
                SharePoint reach
              </h3>
              <ul className="space-y-1.5 rounded-md border p-3">
                {sharePointReach.map((r) => (
                  <li key={r.permission} className="flex flex-wrap gap-x-2 text-sm">
                    <code className="text-xs leading-5">
                      {r.permission}
                    </code>
                    <span className="text-muted-foreground">{r.reach}</span>
                  </li>
                ))}
              </ul>
              <p className="text-xs text-muted-foreground">
                What this application can reach in SharePoint, derived from its
                Entra app roles — <strong>not</strong> from a site enumeration.
                For the tenant-wide roles that is the <strong>complete</strong>{" "}
                answer: <code>Sites.ReadWrite.All</code> means every site, and a
                list would add nothing to it.
                {sharePointReach.some((r) => r.permission === "Sites.Selected") && (
                  <>
                    {" "}
                    <strong>
                      With Sites.Selected a gap remains that no tool closes
                      easily.
                    </strong>{" "}
                    The application then reaches only the sites an admin granted
                    it explicitly — and which ones cannot be retrieved:{" "}
                    <code>/sites/&#123;id&#125;/permissions</code> requires{" "}
                    <code>Sites.FullControl.All</code>, i.e. write access to
                    every site and every OneDrive in the tenant, and Microsoft
                    documents no lower-privileged alternative. IDemFlow does not
                    request that scope. Check the grants in the SharePoint admin
                    centre or with <code>Get-PnPEntraIDAppSitePermission</code>.
                  </>
                )}{" "}
                <strong>Not covered:</strong> classic SharePoint add-ins and ACS
                principals (ACS authentication was switched off on 2026-04-02,
                but orphaned grants can remain) and resource-specific consent for
                Teams and chats.
              </p>
            </div>
          )}

          {/* Delegated permissions — bounded by the signed-in user's own
              rights, which is the distinction that matters most against the
              application permissions above. */}
          {showDelegatedGrants && (
            <div className="space-y-2">
              <h3 className="text-sm font-semibold text-muted-foreground">
                Delegated permissions
              </h3>
              {sectionErrors.delegatedGrants ? (
                <div className="flex items-start gap-2 rounded-md border border-amber-200 bg-amber-50 p-3 text-sm text-amber-800 dark:border-amber-800 dark:bg-amber-900/20 dark:text-amber-300">
                  <UserCog className="mt-0.5 h-4 w-4 shrink-0" />
                  <span>{sectionErrors.delegatedGrants}</span>
                </div>
              ) : (
                <DataTable
                  table={delegatedTable}
                  emptyMessage="No delegated permissions consented for this application."
                />
              )}
              <p className="text-xs text-muted-foreground">
                Permissions this application can exercise{" "}
                <strong>only on behalf of a signed-in user</strong>, so the
                effective access is the intersection of the permission and that
                user&apos;s own rights — never more. Tenant-wide rows apply to
                every user; per-user rows apply only to the users who consented
                themselves, and a long tail of those is worth reviewing on its
                own. No tier is shown: the same permission name carries
                different risk delegated than as an application permission, and
                one badge for both would flatten that distinction.{" "}
                <strong>An empty result does not mean no delegated access</strong>{" "}
                — consents recorded in other tenants, for a multi-tenant
                application, are not visible from here.
              </p>
            </div>
          )}

          {/* Credentials — the keys to this principal. Managed identities show
              only federated ones; their certificates are Azure-internal. */}
          {showCredentials && (
            <div className="space-y-2">
              <h3 className="text-sm font-semibold text-muted-foreground">
                {result?.principal.kind === "managedIdentity"
                  ? "Federated credentials"
                  : "Credentials"}
              </h3>
              {sectionErrors.credentials ? (
                <div className="flex items-start gap-2 rounded-md border border-amber-200 bg-amber-50 p-3 text-sm text-amber-800 dark:border-amber-800 dark:bg-amber-900/20 dark:text-amber-300">
                  <KeyRound className="mt-0.5 h-4 w-4 shrink-0" />
                  <span>{sectionErrors.credentials}</span>
                </div>
              ) : (
                <DataTable
                  table={credentialTable}
                  emptyMessage={
                    result?.principal.kind === "managedIdentity"
                      ? "No federated identity credentials on this managed identity."
                      : "No credentials found on this principal or its application."
                  }
                />
              )}
              {result?.principal.kind === "managedIdentity" ? (
                <p className="text-xs text-muted-foreground">
                  Managed identities have{" "}
                  <strong>no admin-managed credentials.</strong> Azure issues and
                  rotates their certificates internally (90-day lifetime, renewed
                  at 45) and nobody — including you — can read, add or remove
                  them, so they are deliberately not listed: an expiry date here
                  would be a governance signal that does not exist.{" "}
                  <strong>User-assigned</strong> identities can carry federated
                  identity credentials, listed above when present;{" "}
                  <strong>system-assigned</strong> identities do not support them
                  at all.
                </p>
              ) : (
                <p className="text-xs text-muted-foreground">
                  Every credential that can authenticate as this principal —
                  client secrets, certificates and federated identity
                  credentials — read from both the service principal{" "}
                  <em>and</em> its application object, because a secret added
                  directly to the service principal is a common blind spot.{" "}
                  <strong>Anyone holding one of these IS the principal.</strong>{" "}
                  Expiry applies to secrets and certificates only: a federated
                  credential does not expire, it stays valid as long as the
                  external issuer keeps asserting the subject.
                  {result?.applicationUnreadable && (
                    <>
                      {" "}
                      <strong>
                        The application object behind this principal could not be
                        read,
                      </strong>{" "}
                      so any credentials held there are not listed. That is
                      normal for a multi-tenant application registered in another
                      tenant — an empty result is not proof this principal cannot
                      authenticate.
                    </>
                  )}
                </p>
              )}
            </div>
          )}

          {/* Sign-in activity — the counterweight to every section above: what
              this principal is entitled to versus whether it is used at all. */}
          {showSignInActivity && (
            <div className="space-y-2">
              <h3 className="text-sm font-semibold text-muted-foreground">
                Sign-in activity
              </h3>
              <ApiDiagnosticsPanel
                diagnostics={result?.activityDiagnostics ?? []}
              />
              {signInActivity ? (
                <div className="flex flex-wrap gap-4 rounded-md border p-3">
                  {signInActivity.breakdown.map((b) => (
                    <div key={b.type} className="flex flex-col">
                      <span className="text-xs text-muted-foreground">
                        {b.type}
                      </span>
                      <span className="text-sm font-medium">
                        {b.lastDateTime.slice(0, 10)}
                      </span>
                    </div>
                  ))}
                </div>
              ) : (
                <p className="rounded-md border p-3 text-sm text-muted-foreground">
                  No sign-in recorded for this principal.
                </p>
              )}
              {signInRebooked && (
                <p className="text-xs text-muted-foreground">{REBOOKED_NOTE}</p>
              )}
              <p className="text-xs text-muted-foreground">
                When this principal last actually authenticated.{" "}
                <strong>App-only auth</strong> should be the principal signing
                in as itself with a credential, no user involved, but
                Microsoft&apos;s report also books some user sign-ins there.{" "}
                <strong>A blank result is not proof of disuse</strong> — the
                report covers a limited retention window, is unavailable in the
                US Government and 21Vianet clouds, and needs the signed-in
                account to hold a directory role such as Reports Reader,
                Security Reader or Global Reader. Any failure is reported above
                rather than silently swallowed. Do not disable or delete a
                principal on the strength of a blank cell alone.
              </p>
            </div>
          )}

          {/* Ownership plane — owned directory objects, not role assignments.
              One section per kind: the fields worth showing differ, and a shared
              table would carry a Type column that is constant in every block. */}
          {showEntra && sectionErrors.ownership && (
            <div className="flex items-start gap-2 rounded-md border border-amber-200 bg-amber-50 p-3 text-sm text-amber-800 dark:border-amber-800 dark:bg-amber-900/20 dark:text-amber-300">
              <KeyRound className="mt-0.5 h-4 w-4 shrink-0" />
              <span>{sectionErrors.ownership}</span>
            </div>
          )}

          {showEntra && !sectionErrors.ownership && (
            <>
              <div className="space-y-2">
                <h3 className="text-sm font-semibold text-muted-foreground">
                  Owned app registrations
                </h3>
                <DataTable
                  table={appRegTable}
                  emptyMessage={`This ${subject} owns no app registrations.`}
                />
                <p className="text-xs text-muted-foreground">
                  <strong>App privilege</strong> is the tier of what the
                  application may do — its directory roles and application
                  permissions — because an owner can add credentials and then
                  authenticate as it. Permissions that are not on the
                  classification list show as "no privileged permissions" rather
                  than being assumed harmless. Soft-deleted apps are not shown —
                  the recycle bin cannot be queried per user, so an app the
                  admin deleted but still owns will be missing here.
                </p>
              </div>

              <div className="space-y-2">
                <h3 className="text-sm font-semibold text-muted-foreground">
                  Owned service principals
                </h3>
                <DataTable
                  table={spTable}
                  emptyMessage={`This ${subject} owns no service principals.`}
                />
                <p className="text-xs text-muted-foreground">
                  A service principal and its app registration are separate
                  objects — owning the registration additionally allows adding
                  credentials, which owning the principal alone does not.
                </p>
              </div>

              <div className="space-y-2">
                <h3 className="text-sm font-semibold text-muted-foreground">
                  Owned groups
                </h3>
                <DataTable
                  table={ownedGroupTable}
                  emptyMessage={`This ${subject} owns no groups.`}
                />
                <p className="text-xs text-muted-foreground">
                  Owning a role-assignable group is flagged because its owner can
                  add themselves and inherit the directory role the group
                  carries.
                </p>
              </div>

              <div className="space-y-2">
                <h3 className="text-sm font-semibold text-muted-foreground">
                  Owned devices
                </h3>
                <DataTable
                  table={ownedDeviceTable}
                  emptyMessage={`This ${subject} owns no devices.`}
                />
                <p className="text-xs text-muted-foreground">
                  Ownership is always direct — Entra does not support groups as
                  owners of any of these object types.
                </p>
              </div>
            </>
          )}

          {/* Group memberships — the DIRECT groups the user is in, as a section
              of their own. The superset behind the "via group" role rows: where
              a group actually grants access is only enumerated where a plane
              above queries it. */}
          {showEntra && sectionErrors.membership && (
            <div className="flex items-start gap-2 rounded-md border border-amber-200 bg-amber-50 p-3 text-sm text-amber-800 dark:border-amber-800 dark:bg-amber-900/20 dark:text-amber-300">
              <Users2 className="mt-0.5 h-4 w-4 shrink-0" />
              <span>{sectionErrors.membership}</span>
            </div>
          )}

          {showEntra && !sectionErrors.membership && (
            <div className="space-y-2">
              <h3 className="text-sm font-semibold text-muted-foreground">
                Group memberships
              </h3>
              <DataTable
                table={membershipTable}
                emptyMessage={`This ${subject} is a direct member of no groups.`}
              />
              <p className="text-xs text-muted-foreground">
                Direct group memberships only; nested (transitive) memberships
                are not listed. This is the superset behind the "via group" role
                rows above — <strong>where a group actually grants access</strong>{" "}
                (app/SSO assignment, group-based licensing, Conditional Access,
                on-premises resources, access packages, third-party SaaS) is not
                resolved by this tool, so a membership here can carry access this
                analysis does not otherwise show.
              </p>
            </div>
          )}
        </>
      )}
    </div>
  );
}

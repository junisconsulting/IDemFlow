import { Fragment, type ReactNode } from "react";
import { BrowserRouter, Routes, Route, Navigate, useLocation } from "react-router-dom";
import { QueryClient, QueryClientProvider, QueryCache } from "@tanstack/react-query";
import { notifyGraphRefusal } from "@/lib/graphErrorToast";
import { GraphApiError } from "@/lib/errors";
import { TooltipProvider } from "@/components/ui/tooltip";
import { AuthGuard } from "@/components/auth/AuthGuard";
import { useIsIdemflowAdmin } from "@/hooks/useIsIdemflowAdmin";
import { AppShell } from "@/components/layout/AppShell";
import { ThemeProvider } from "@/contexts/ThemeContext";
import { SettingsProvider } from "@/contexts/SettingsContext";
import { TenantProvider } from "@/contexts/TenantContext";
import { DashboardPage } from "@/pages/DashboardPage";
import { UsersPage } from "@/pages/UsersPage";
import { GroupsPage } from "@/pages/GroupsPage";
import { AppRegistrationsPage } from "@/pages/AppRegistrationsPage";
import { DevicesPage } from "@/pages/DevicesPage";
import { EnterpriseAppsPage } from "@/pages/EnterpriseAppsPage";
import { ScimPage } from "@/pages/ScimPage";
import { AppProxyPage } from "@/pages/AppProxyPage";
import { SettingsPage } from "@/pages/SettingsPage";
import { TenantsPage } from "@/pages/TenantsPage";
import { AutomationsPage } from "@/pages/AutomationsPage";
import { AutomationDetailPage } from "@/pages/AutomationDetailPage";
import { GuestAccessReviewPage } from "@/pages/GuestAccessReviewPage";
import { TieringOverviewPage } from "@/pages/TieringOverviewPage";
import { TieringRolesPage } from "@/pages/TieringRolesPage";
import { TieringProtectionPage } from "@/pages/TieringProtectionPage";
import { TieringPimPage } from "@/pages/TieringPimPage";
import { TieringCaPage } from "@/pages/TieringCaPage";
import { TieringRoleAssignmentsPage } from "@/pages/TieringRoleAssignmentsPage";
import { AccessAnalyzerPage } from "@/pages/AccessAnalyzerPage";
import { PermissionCheckPage } from "@/pages/PermissionCheckPage";
import { PermissionWatchPage } from "@/pages/PermissionWatchPage";
import { TemplateDeployPage } from "@/pages/TemplateDeployPage";
// Baselines and Drift Overview pages — replace the former TCM module.
// The pivot to direct Microsoft Graph (Verify + Apply) means there's no
// TCM SP setup, no snapshot lifecycle, and no monitor/drift TCM resources
// any more. The source of truth is the Posture Catalog and the unified
// Drift Overview.
import { DriftOverviewPage } from "@/pages/DriftOverviewPage";
import { BaselinesPage } from "@/pages/BaselinesPage";

/**
 * Remounts a list when its URL query changes. The lists read their filters
 * from the URL only when they open (spec ui-refocus, decision 28), so a new
 * link to the same list — or the plain sidebar link — must open it afresh.
 */
function RemountOnSearch({ children }: { children: ReactNode }) {
  const { search } = useLocation();
  return <Fragment key={search}>{children}</Fragment>;
}

const queryClient = new QueryClient({
  // Global safety net: a Graph call the tenant REFUSED (401/403) becomes a
  // toast, so a missing role or consent can never look like "nothing
  // happened". Only errors that reach this boundary are shown — the many
  // reads that catch their own failures and degrade on purpose never reject,
  // so their documented fallbacks stay silent. A query that is advisory by
  // design opts out with `meta: { silentRefusal: true }`.
  queryCache: new QueryCache({
    onError: (error, query) => {
      if (query.meta?.silentRefusal === true) return;
      notifyGraphRefusal(error);
    },
  }),
  defaultOptions: {
    queries: {
      // Keep data in cache for 30s before marking it stale
      staleTime: 30_000,
      // Don't refetch on window focus by default (background polling handles it)
      refetchOnWindowFocus: false,
      // One retry for transient failures — but not after a 429: the Graph
      // engine already retried the read with backoff (a POST read opts in
      // via retryThrottled), and re-running the whole queryFn would re-read
      // every page of a list the tenant is throttling.
      retry: (failureCount, error) =>
        failureCount < 1 && !(error instanceof GraphApiError && error.status === 429),
    },
  },
});

/**
 * Routes reserved for IDemFlow instance admins. Hiding the sidebar entry is
 * not enough — an admin can type the URL — so the route itself redirects.
 * The backend enforces the same rule on the endpoints behind these pages.
 */
function AdminRoute({ children }: { children: React.ReactNode }) {
  return useIsIdemflowAdmin() ? <>{children}</> : <Navigate to="/" replace />;
}

/**
 * Every page inside the app shell (sidebar, header, tenant switcher). The
 * paths stay absolute: this <Routes> sits under the "/*" parent in App,
 * whose base is "/", so a descendant route matches the full URL as before.
 */
function ShellRoutes() {
  return (
    <TenantProvider>
      <AppShell>
        <Routes>
          <Route path="/" element={<DashboardPage />} />
          <Route path="/users" element={<RemountOnSearch><UsersPage /></RemountOnSearch>} />
          <Route path="/app-registrations" element={<RemountOnSearch><AppRegistrationsPage /></RemountOnSearch>} />
          <Route path="/devices" element={<DevicesPage />} />
          <Route path="/enterprise-applications" element={<RemountOnSearch><EnterpriseAppsPage /></RemountOnSearch>} />
          <Route path="/scim" element={<ScimPage />} />
          <Route path="/app-proxy" element={<AppProxyPage />} />
          <Route path="/groups" element={<RemountOnSearch><GroupsPage /></RemountOnSearch>} />
          <Route path="/tenants" element={<AdminRoute><TenantsPage /></AdminRoute>} />
          <Route path="/access" element={<AccessAnalyzerPage />} />
          <Route path="/permission-check" element={<PermissionCheckPage />} />
          <Route path="/permission-watch" element={<PermissionWatchPage />} />
          <Route path="/automations" element={<AutomationsPage />} />
          <Route path="/automations/access-reviews" element={<GuestAccessReviewPage />} />
          <Route path="/automations/templates/:templateId/deploy" element={<TemplateDeployPage />} />
          <Route path="/automations/:automationId" element={<AutomationDetailPage />} />
          <Route path="/tiering" element={<TieringOverviewPage />} />
          <Route path="/tiering/roles" element={<TieringRolesPage />} />
          <Route path="/tiering/protection" element={<TieringProtectionPage />} />
          <Route path="/tiering/pim" element={<TieringPimPage />} />
          <Route path="/tiering/assignments" element={<TieringRoleAssignmentsPage />} />
          <Route path="/tiering/ca" element={<TieringCaPage />} />
          <Route path="/configuration" element={<DriftOverviewPage />} />
          <Route path="/configuration/baselines" element={<BaselinesPage />} />
          <Route path="/settings" element={<AdminRoute><SettingsPage /></AdminRoute>} />
          {/* Redirect unknown routes to dashboard */}
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </AppShell>
    </TenantProvider>
  );
}

/**
 * App root of the admin shell. The auth guard wraps everything, so a deep link
 * shows the sign-in splash at its own URL, and MSAL returns there after the
 * redirect sign-in. The owner page of App Owner Attestation is not here: it
 * lives in the self-service shell on `/me/apps` (SelfServiceApp.tsx), which
 * main.tsx picks by path at page load — so a link to it from this shell must
 * be a full page load (`<a href>`), never router navigation.
 */
export default function App() {
  return (
    <BrowserRouter>
      <QueryClientProvider client={queryClient}>
        <TooltipProvider>
          <ThemeProvider>
            <AuthGuard>
              {/* Inside AuthGuard: GET /api/config needs a signed-in user. */}
              <SettingsProvider>
                <Routes>
                  <Route path="/*" element={<ShellRoutes />} />
                </Routes>
              </SettingsProvider>
            </AuthGuard>
          </ThemeProvider>
        </TooltipProvider>
      </QueryClientProvider>
    </BrowserRouter>
  );
}

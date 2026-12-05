import { useState } from "react";
import { RefreshCw } from "lucide-react";
import { PageHeader } from "@/components/layout/PageHeader";
import { Button } from "@/components/ui/button";
import { AppProxyTable } from "@/components/app-proxy/AppProxyTable";
import { DataAge } from "@/components/shared/DataAge";
import { useAppProxyApps } from "@/hooks/useAppProxyApps";

/**
 * Tenant-wide inventory of applications published through Microsoft Entra
 * Application Proxy — what is exposed (external URL), where it goes
 * (internal URL) and how it is protected (pre-authentication, SSO mode,
 * assignment requirement, custom-domain certificate). The Entra portal
 * answers this one app at a time; this page answers it for the whole tenant.
 */
export function AppProxyPage() {
  const { apps, isLoading, isRefetching, error, dataUpdatedAt, refetch } = useAppProxyApps();
  const [filteredCount, setFilteredCount] = useState<number | undefined>(undefined);

  return (
    <div className="space-y-6">
      <PageHeader
        title="Application Proxy"
        // No count while loading or after a failure — "0" next to an error
        // block would read as "no apps" when nothing was loaded.
        count={isLoading || error ? undefined : apps.length}
        filteredCount={filteredCount}
        actions={
          <>
            <DataAge updatedAt={dataUpdatedAt} />
            <Button
              variant="outline"
              size="sm"
              onClick={refetch}
              disabled={isLoading || isRefetching}
            >
              <RefreshCw className={`mr-2 h-4 w-4 ${isRefetching ? "animate-spin" : ""}`} />
              Refresh
            </Button>
          </>
        }
      />
      <AppProxyTable
        apps={apps}
        isLoading={isLoading}
        error={error}
        onRetry={refetch}
        onFilteredCountChange={setFilteredCount}
      />
    </div>
  );
}

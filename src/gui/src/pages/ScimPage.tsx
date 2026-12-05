import { useCallback, useState } from "react";
import { RefreshCw } from "lucide-react";
import { PageHeader } from "@/components/layout/PageHeader";
import { Button } from "@/components/ui/button";
import { ScimConnectionTable } from "@/components/scim/ScimConnectionTable";
import { ApiDiagnosticsPanel } from "@/components/apps/ApiDiagnosticsPanel";
import { DataAge } from "@/components/shared/DataAge";
import { useScimConnections } from "@/hooks/useScimConnections";

/**
 * Tenant-wide list of SCIM / provisioning connections — every enterprise
 * application with a synchronization job, and whether that job is still
 * delivering or has gone orphaned. The Entra portal answers this one app at a
 * time; this page answers it for the whole tenant at once.
 */
export function ScimPage() {
  const { connections, diagnostics, isLoading, isRefetching, error, dataUpdatedAt, refetch } =
    useScimConnections();
  const [filteredCount, setFilteredCount] = useState<number | undefined>(undefined);

  const handleFilteredCountChange = useCallback((count: number) => {
    setFilteredCount(count);
  }, []);

  return (
    <div className="space-y-6">
      <PageHeader
        title="SCIM Provisioning"
        count={isLoading ? undefined : connections.length}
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
      {!isLoading && <ApiDiagnosticsPanel diagnostics={diagnostics} />}
      <ScimConnectionTable
        connections={connections}
        isLoading={isLoading}
        error={error}
        onRetry={refetch}
        onFilteredCountChange={handleFilteredCountChange}
      />
    </div>
  );
}

import { useCallback, useMemo } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useCustomRoleVerdicts } from "@/hooks/useCustomRoleVerdicts";
import { useGraphFetch } from "@/hooks/useGraphFetch";
import { useGroupNamingConvention } from "@/hooks/useNamingConvention";
import { useActiveTenantKey, useTenantContext } from "@/contexts/TenantContext";
import { useSettings } from "@/contexts/SettingsContext";
import { CLOUDS } from "@/config/clouds";
import { getErrorMessage } from "@/lib/errors";
import { runResourceGraphQuery, type ArmSession } from "@/lib/graph/arm";
import { buildT0Protection, type Read, type T0Protection } from "@/lib/tiering/t0Protection";
import { readAzureGrants, readDirectoryFacts, type AzureFacts } from "@/lib/tiering/t0ProtectionReads";

/** Azure Resource Manager is reachable for global Azure tenants only (arm.ts). */
const AZURE_GLOBAL_ONLY: Read<AzureFacts> = {
  ok: false,
  reason: "Azure Resource Graph is available for global Azure tenants only, so this tenant's Azure groups cannot be read.",
};

/**
 * T0 Protection's data for the active tenant: the Microsoft Graph facts and the Azure Resource
 * Graph read as two queries, so Azure (its own token, maybe a consent popup) never holds up
 * the directory rows. The rules run in the browser on the cached facts, so the instance's
 * naming convention arriving later re-applies without a re-read.
 *
 * Used by T0 Protection and the Tiering overview, which share the cache. The start page passes
 * `silentAzure` (decision 10b): it reads Azure without a sign-in prompt, under a key of its own,
 * so its "needs sign-in" outcome never reaches T0 Protection, whose own read may ask. That outcome
 * is stale at once, so the start page reads again silently once the admin signed in there.
 * `skipAzure` never starts the Azure query: the admin accounts (`useAdminAccounts`, ADR 0027)
 * need only the account rows, which come from the directory facts alone.
 */
export function useT0Protection({
  silentAzure = false,
  skipAzure = false,
}: { silentAzure?: boolean; skipAzure?: boolean } = {}): {
  protection: T0Protection | undefined;
  isLoading: boolean;
  isFetching: boolean;
  /** Why the directory read failed, while it holds no rows (the start page's Tier 0 tile). */
  error: unknown;
  /** When the directory facts were read (ms), 0 before the first read. */
  dataUpdatedAt: number;
  refetch: () => void;
} {
  const graphFetch = useGraphFetch();
  const { activeTenant, resolveActiveSession } = useTenantContext();
  const tenantKey = useActiveTenantKey();
  const convention = useGroupNamingConvention();
  const { configHold, serverConfig } = useSettings();
  const queryClient = useQueryClient();
  const cloud = activeTenant?.cloud ?? "global";

  // A full read is a few dozen calls plus three batched sub-requests per admin account, all on
  // the tenant's shared Graph budget: keep it for a while.
  const staleTime = 5 * 60 * 1000;
  const directory = useQuery({
    queryKey: ["t0Protection", tenantKey, "directory"],
    queryFn: () => readDirectoryFacts(graphFetch, CLOUDS[cloud].graphBetaUrl),
    staleTime,
  });
  // Joined on every render, never copied into the directory facts: Role Assignments and Role Classification share it.
  const verdicts = useCustomRoleVerdicts();
  const azure = useQuery({
    queryKey: ["t0Protection", tenantKey, silentAzure ? "azureSilent" : "azure"],
    queryFn: async (): Promise<Read<AzureFacts>> => {
      if (cloud !== "global") return AZURE_GLOBAL_ONLY;
      let session: ArmSession;
      try {
        // The flag rides on the session down to executeArmFetch (decision 10b: no sign-in prompt).
        session = { ...(await resolveActiveSession()), silentOnly: silentAzure };
      } catch (err) {
        return { ok: false, reason: `Azure Resource Graph could not be read: ${getErrorMessage(err)}` };
      }
      // The tenant root management group is named with the tenant id.
      const rootMg = session.account?.tenantId || session.tenant.id;
      return readAzureGrants((query, mg, filter) => runResourceGraphQuery(session, query, [mg], filter), rootMg, graphFetch);
    },
    staleTime: (query) => (query.state.data?.ok === false && query.state.data.signInRequired ? 0 : staleTime),
    enabled: !skipAzure,
  });

  const pending = serverConfig.status === "loading";
  const protection = useMemo(
    () =>
      directory.data &&
      verdicts.data &&
      buildT0Protection(
        {
          ...directory.data,
          customRoles: verdicts.data,
          // A refused Azure read is the outcome of both parts; otherwise each part carries its own.
          azure: azure.data && (azure.data.ok ? { ok: true, value: azure.data.value.grants } : azure.data),
          azurePreconditions: azure.data && (azure.data.ok ? azure.data.value.preconditions : azure.data),
        },
        configHold ? { hold: configHold, pending } : { convention },
      ),
    [directory.data, verdicts.data, azure.data, configHold, pending, convention],
  );

  const refetch = useCallback(
    () => {
      void queryClient.invalidateQueries({ queryKey: ["customRoleVerdicts", tenantKey] });
      void queryClient.invalidateQueries({ queryKey: ["t0Protection", tenantKey] });
    },
    [queryClient, tenantKey],
  );

  return {
    protection,
    isLoading: directory.isLoading || verdicts.isLoading,
    isFetching: directory.isFetching || verdicts.isFetching || azure.isFetching,
    error: directory.error ?? verdicts.error,
    dataUpdatedAt: directory.dataUpdatedAt,
    refetch,
  };
}

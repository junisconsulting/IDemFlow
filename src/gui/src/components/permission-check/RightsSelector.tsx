import { useMemo, useState } from "react";
import type { ReactNode } from "react";
import { Loader2, ShieldAlert } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { AsyncSearchCombobox } from "@/components/shared/AsyncSearchCombobox";
import { RightsChecklist } from "@/components/permission-check/RightsChecklist";
import type { ChecklistItem } from "@/components/permission-check/RightsChecklist";
import { useAccessServicePrincipalSearch } from "@/hooks/useAccessServicePrincipalSearch";
import { useApiCatalog, useRoleOptions } from "@/hooks/usePermissionCheck";
import { WELL_KNOWN_RESOURCE_APIS } from "@/lib/apps/apiPermissions";
import { presetPermissionNames, presetRoleIds, sitesHint } from "@/lib/access/permissionCheck";
import { getErrorMessage } from "@/lib/errors";
import type { AccessPrincipal } from "@/types/access";
import type { PermissionCheckCategory, PermissionCheckRequest } from "@/types/permissionCheck";

interface RightsSelectorProps {
  /**
   * Renders what acts on the selection — "Run check" on Permission Check,
   * "Add to watch" in a watch. Receives the selection as a Permission Check
   * request, or null while nothing is picked yet.
   */
  children: (request: PermissionCheckRequest | null) => ReactNode;
}

/**
 * Pick the rights to check or watch: the permissions of one API, or a set of
 * Entra roles. The one picker behind Permission Check and Permission Watch,
 * so a watch can never cover rights the page cannot check, nor the reverse.
 */
export function RightsSelector({ children }: RightsSelectorProps) {
  const [category, setCategory] = useState<PermissionCheckCategory>("apiPermissions");
  const [appId, setAppId] = useState<string | null>(null);
  const [names, setNames] = useState<Set<string>>(new Set());
  const [roleIds, setRoleIds] = useState<Set<string>>(new Set());

  const catalog = useApiCatalog(appId);
  const roles = useRoleOptions(category === "entraRoles");

  // A new API has other permissions; a selection carried over would be stale.
  const pickApi = (next: string) => {
    setAppId(next);
    setNames(new Set());
  };

  const options = useMemo(() => catalog.data?.options ?? [], [catalog.data]);
  const permissionItems = useMemo<ChecklistItem[]>(
    () => options.map((o) => ({ id: o.name, label: o.name, tier: o.tier })),
    [options],
  );
  const permissionPresets = useMemo(
    () => [
      { label: "T0", ids: presetPermissionNames(options, "t0") },
      { label: "T0+T1", ids: presetPermissionNames(options, "t0t1") },
    ],
    [options],
  );

  const roleList = useMemo(() => roles.data ?? [], [roles.data]);
  const roleItems = useMemo<ChecklistItem[]>(
    () => roleList.map((r) => ({ id: r.id, label: r.displayName, tier: r.tier, note: r.isBuiltIn ? undefined : "Custom" })),
    [roleList],
  );
  const rolePresets = useMemo(
    () => [
      { label: "T0", ids: presetRoleIds(roleList, "t0") },
      { label: "T0+T1", ids: presetRoleIds(roleList, "t0t1") },
    ],
    [roleList],
  );

  const otherSharePointApi = catalog.data ? sitesHint(catalog.data.resource.appId, [...names]) : null;

  const request = useMemo<PermissionCheckRequest | null>(() => {
    if (category === "apiPermissions") {
      if (!catalog.data || names.size === 0) return null;
      return {
        category,
        resource: catalog.data.resource,
        permissions: options.filter((o) => names.has(o.name)),
      };
    }
    if (roleIds.size === 0) return null;
    const picked = roleList.filter((r) => roleIds.has(r.id));
    return picked.length > 0 ? { category, roles: picked } : null;
  }, [category, catalog.data, names, options, roleIds, roleList]);

  return (
    <div className="space-y-6">
      <div className="flex gap-2">
        <Button
          variant={category === "apiPermissions" ? "default" : "outline"}
          size="sm"
          onClick={() => setCategory("apiPermissions")}
        >
          API permissions
        </Button>
        <Button
          variant={category === "entraRoles" ? "default" : "outline"}
          size="sm"
          onClick={() => setCategory("entraRoles")}
        >
          Entra roles
        </Button>
      </div>

      {category === "apiPermissions" && (
        <section className="space-y-3">
          <div className="flex flex-wrap items-end gap-4">
            <div className="space-y-1.5">
              <Label>Common APIs</Label>
              <div className="flex flex-wrap gap-2">
                {WELL_KNOWN_RESOURCE_APIS.map((api) => (
                  <Button
                    key={api.appId}
                    variant={appId === api.appId ? "default" : "outline"}
                    size="sm"
                    onClick={() => pickApi(api.appId)}
                  >
                    {api.displayName}
                  </Button>
                ))}
              </div>
            </div>
            <div className="w-80 space-y-1.5">
              <Label>Or search for an API</Label>
              <AsyncSearchCombobox<AccessPrincipal>
                value={null}
                onChange={(sp) => {
                  if (sp?.appId) pickApi(sp.appId);
                }}
                useSearch={useAccessServicePrincipalSearch}
                placeholder="Search by name…"
                inputPlaceholder="At least 3 characters"
                emptyText="No service principal found."
                itemDetail={(sp) => sp.appId}
              />
            </div>
          </div>

          {catalog.isLoading && (
            <p className="flex items-center gap-2 text-sm text-muted-foreground">
              <Loader2 className="h-4 w-4 animate-spin" />
              Reading the API's permissions…
            </p>
          )}
          {catalog.error && (
            <Alert variant="destructive">
              <AlertDescription>{getErrorMessage(catalog.error)}</AlertDescription>
            </Alert>
          )}
          {catalog.data === null && (
            <p className="text-sm text-muted-foreground">
              This API has no service principal in this tenant, so nobody here can hold its permissions.
            </p>
          )}
          {catalog.data && (
            <div className="space-y-2">
              <p className="text-sm">
                Permissions of <strong>{catalog.data.resource.displayName}</strong>
                <span className="ml-2 font-mono text-xs text-muted-foreground">{catalog.data.resource.appId}</span>
              </p>
              <RightsChecklist
                items={permissionItems}
                selected={names}
                onChange={setNames}
                presets={permissionPresets}
                filterPlaceholder="Filter permissions…"
                emptyText={`${catalog.data.resource.displayName} publishes no permissions.`}
                mono
              />
            </div>
          )}
          {otherSharePointApi && (
            <p className="flex items-start gap-2 rounded-md border border-amber-200 bg-amber-50 p-3 text-sm text-amber-800 dark:border-amber-800 dark:bg-amber-900/20 dark:text-amber-300">
              <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" />
              <span>
                SharePoint permissions exist twice, on Microsoft Graph and on Office 365 SharePoint Online (the
                one PnP and CSOM tools use). This check covers one API — run it for{" "}
                <strong>{otherSharePointApi}</strong> too, or holders there are missing.
              </span>
            </p>
          )}
        </section>
      )}

      {category === "entraRoles" && (
        <section className="space-y-3">
          {roles.isLoading && (
            <p className="flex items-center gap-2 text-sm text-muted-foreground">
              <Loader2 className="h-4 w-4 animate-spin" />
              Reading the tenant's role definitions…
            </p>
          )}
          {roles.error && (
            <Alert variant="destructive">
              <AlertDescription>{getErrorMessage(roles.error)}</AlertDescription>
            </Alert>
          )}
          {roles.data && (
            <RightsChecklist
              items={roleItems}
              selected={roleIds}
              onChange={setRoleIds}
              presets={rolePresets}
              filterPlaceholder="Filter roles…"
              emptyText="No role definitions found."
            />
          )}
        </section>
      )}

      {children(request)}
    </div>
  );
}

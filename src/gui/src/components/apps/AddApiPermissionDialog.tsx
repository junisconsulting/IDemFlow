/**
 * Two-step picker for adding API permissions: choose the resource API, then
 * choose permissions from what that API actually publishes.
 *
 * The picker only ever offers ids read from the resource service principal.
 * A typed permission name cannot be turned into a valid grant — Entra keys
 * permissions by GUID — so free text would only produce a 400 the admin cannot
 * act on.
 *
 * Both permission types are offered for an app registration AND for an
 * ordinary service principal — a gallery or multi-tenant app has no local app
 * registration (its application object lives in the publisher's tenant) yet
 * routinely holds delegated permissions through admin consent. Only a managed
 * identity is locked to application permissions, with the reason shown rather
 * than the choice silently missing.
 */

import { useMemo, useState } from "react";
import { Loader2, Search } from "lucide-react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Checkbox } from "@/components/ui/checkbox";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { AsyncSearchCombobox } from "@/components/shared/AsyncSearchCombobox";
import { useAccessServicePrincipalSearch } from "@/hooks/useAccessServicePrincipalSearch";
import { useGraphFetch } from "@/hooks/useGraphFetch";
import { fetchCatalogByAppId } from "@/lib/apps/resourceApiCatalog";
import {
  leanerPermissionHint,
  tierForPermission,
  WELL_KNOWN_RESOURCE_APIS,
} from "@/lib/apps/apiPermissions";
import { TierBadge } from "@/components/tiering/TierBadge";
import { MICROSOFT_GRAPH_APP_ID } from "@/lib/tiering/roleTiering";
import { getErrorMessage } from "@/lib/errors";
import type { AccessPrincipal } from "@/types/access";
import type {
  ApiPermissionDefinition,
  ManagedApiPermission,
  PermissionRef,
  PermissionType,
  ResourceApiCatalog,
} from "@/types/apiPermission";

/** App IDs are GUIDs — same local check AddTenantDialog and ExcludedAppsPicker make. */
const GUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

interface AddApiPermissionDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Service principals hold app roles only — no delegated consent to declare. */
  applicationPermissionsOnly: boolean;
  /** Rows already present, so nothing can be added twice. */
  existing: ManagedApiPermission[];
  onAdd: (permissions: PermissionRef[]) => void;
}

export function AddApiPermissionDialog({
  open,
  onOpenChange,
  applicationPermissionsOnly,
  existing,
  onAdd,
}: AddApiPermissionDialogProps) {
  const graphFetch = useGraphFetch();

  const [catalog, setCatalog] = useState<ResourceApiCatalog | null>(null);
  const [isLoadingCatalog, setIsLoadingCatalog] = useState(false);
  const [catalogError, setCatalogError] = useState<string | null>(null);
  const [manualAppId, setManualAppId] = useState("");
  // Delegated is the default: it is what most grants are, and it is the safer
  // of the two — a delegated permission never exceeds the signed-in user's own
  // rights, while an application permission applies with no user at all. A
  // managed identity is the one principal that cannot hold delegated
  // permissions, so it starts on the only kind that means anything for it.
  const defaultType: PermissionType = applicationPermissionsOnly ? "Application" : "Delegated";
  const [type, setType] = useState<PermissionType>(defaultType);
  const [filter, setFilter] = useState("");
  const [selected, setSelected] = useState<Set<string>>(new Set());

  const reset = () => {
    setCatalog(null);
    setCatalogError(null);
    setManualAppId("");
    setType(defaultType);
    setFilter("");
    setSelected(new Set());
  };

  /** Load what one resource API publishes, by its client id. */
  const loadCatalog = async (appId: string) => {
    setIsLoadingCatalog(true);
    setCatalogError(null);
    setSelected(new Set());
    try {
      const trimmed = appId.trim();
      // The value goes straight into a Graph $filter, where anything that is
      // not a GUID comes back as a raw 400 the admin cannot act on. Checked
      // here so the dialog answers in its own words instead.
      if (!GUID_RE.test(trimmed)) {
        setCatalogError(
          `That is not a valid App ID. It is a GUID, like ${MICROSOFT_GRAPH_APP_ID}.`,
        );
        return;
      }
      const result = await fetchCatalogByAppId(graphFetch, trimmed);
      if (!result) {
        setCatalogError(
          "No service principal for that App ID exists in this tenant, so its permissions cannot be granted here.",
        );
        return;
      }
      setCatalog(result);
    } catch (err) {
      setCatalogError(getErrorMessage(err));
    } finally {
      setIsLoadingCatalog(false);
    }
  };

  /** Ids already declared or granted on this object, per type. */
  const existingIds = useMemo(() => {
    const ids = new Set<string>();
    for (const row of existing) {
      if (row.resourceAppId === catalog?.appId && row.type === type) {
        ids.add(row.permissionId || row.name);
      }
    }
    return ids;
  }, [existing, catalog?.appId, type]);

  const definitions: ApiPermissionDefinition[] = useMemo(() => {
    if (!catalog) return [];
    const pool = type === "Application" ? catalog.appRoles : catalog.delegatedScopes;
    const needle = filter.trim().toLowerCase();
    const matched = needle
      ? pool.filter(
          (d) =>
            d.name.toLowerCase().includes(needle) ||
            (d.displayName ?? "").toLowerCase().includes(needle),
        )
      : pool;
    return [...matched].sort((a, b) => a.name.localeCompare(b.name));
  }, [catalog, type, filter]);

  const toggle = (id: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const handleAdd = () => {
    if (!catalog) return;
    const pool = type === "Application" ? catalog.appRoles : catalog.delegatedScopes;
    const refs: PermissionRef[] = pool
      .filter((d) => selected.has(d.id))
      .map((d) => ({
        resourceAppId: catalog.appId,
        resourceId: catalog.id,
        resourceDisplayName: catalog.displayName,
        permissionId: d.id,
        name: d.name,
        type,
      }));
    onAdd(refs);
    reset();
  };

  const handleOpenChange = (next: boolean) => {
    if (!next) reset();
    onOpenChange(next);
  };

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent className="flex max-h-[85vh] flex-col sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>Add API permissions</DialogTitle>
          <DialogDescription>
            {catalog
              ? `Choose the permissions to add from ${catalog.displayName}.`
              : "Choose the API whose permissions you want to add."}
          </DialogDescription>
        </DialogHeader>

        {/* ── Step 1: which API ─────────────────────────────────────── */}
        {!catalog && (
          <div className="space-y-4 overflow-y-auto">
            <div className="space-y-2">
              <Label>Common APIs</Label>
              <div className="flex flex-wrap gap-2">
                {WELL_KNOWN_RESOURCE_APIS.map((api) => (
                  <Button
                    key={api.appId}
                    variant="outline"
                    size="sm"
                    disabled={isLoadingCatalog}
                    onClick={() => loadCatalog(api.appId)}
                  >
                    {api.displayName}
                  </Button>
                ))}
              </div>
            </div>

            <div className="space-y-2">
              <Label>Search for an API</Label>
              <AsyncSearchCombobox<AccessPrincipal>
                value={null}
                onChange={(sp) => {
                  if (sp?.appId) loadCatalog(sp.appId);
                }}
                useSearch={useAccessServicePrincipalSearch}
                placeholder="Search by name…"
                inputPlaceholder="At least 3 characters"
                emptyText="No service principal found."
                itemDetail={(sp) => sp.appId}
              />
            </div>

            <div className="space-y-2">
              <Label htmlFor="manual-app-id">Or enter the API's App ID</Label>
              <div className="flex gap-2">
                <Input
                  id="manual-app-id"
                  value={manualAppId}
                  placeholder={MICROSOFT_GRAPH_APP_ID}
                  onChange={(e) => setManualAppId(e.target.value)}
                  className="font-mono text-xs"
                />
                <Button
                  variant="outline"
                  disabled={!manualAppId.trim() || isLoadingCatalog}
                  onClick={() => loadCatalog(manualAppId)}
                >
                  Load
                </Button>
              </div>
            </div>

            {isLoadingCatalog && (
              <p className="flex items-center gap-2 text-sm text-muted-foreground">
                <Loader2 className="h-4 w-4 animate-spin" />
                Reading the API's permissions…
              </p>
            )}
            {catalogError && (
              <Alert variant="destructive">
                <AlertDescription>{catalogError}</AlertDescription>
              </Alert>
            )}
          </div>
        )}

        {/* ── Step 2: which permissions ─────────────────────────────── */}
        {catalog && (
          <div className="flex min-h-0 flex-1 flex-col gap-3">
            <div className="flex items-center gap-2">
              <Button
                variant={type === "Delegated" ? "default" : "outline"}
                size="sm"
                disabled={applicationPermissionsOnly}
                onClick={() => {
                  setType("Delegated");
                  setSelected(new Set());
                }}
              >
                Delegated permissions
              </Button>
              <Button
                variant={type === "Application" ? "default" : "outline"}
                size="sm"
                onClick={() => {
                  setType("Application");
                  setSelected(new Set());
                }}
              >
                Application permissions
              </Button>
            </div>

            {applicationPermissionsOnly && (
              <p className="text-xs text-muted-foreground">
                A managed identity has no user sign-in flow — it only ever gets
                app-only tokens — so a delegated permission could never be
                exercised. Application permissions are the only kind that means
                anything here.
              </p>
            )}

            <div className="relative">
              <Search className="absolute top-2.5 left-2.5 h-4 w-4 text-muted-foreground" />
              <Input
                value={filter}
                onChange={(e) => setFilter(e.target.value)}
                placeholder="Filter permissions…"
                className="pl-8"
              />
            </div>

            <div className="min-h-0 flex-1 space-y-0.5 overflow-y-auto rounded-md border p-1">
              {definitions.length === 0 && (
                <p className="p-3 text-sm text-muted-foreground">
                  {filter
                    ? "No permission matches that filter."
                    : `${catalog.displayName} publishes no ${type === "Application" ? "application" : "delegated"} permissions.`}
                </p>
              )}
              {definitions.map((definition) => {
                const alreadyPresent = existingIds.has(definition.id);
                const leanerHint = leanerPermissionHint(catalog.appId, definition.name, type);

                return (
                  <label
                    key={definition.id}
                    className={`flex cursor-pointer items-start gap-2 rounded p-2 hover:bg-muted/50 ${
                      alreadyPresent ? "cursor-not-allowed opacity-60" : ""
                    }`}
                  >
                    <Checkbox
                      className="mt-0.5"
                      checked={alreadyPresent || selected.has(definition.id)}
                      disabled={alreadyPresent}
                      onCheckedChange={() => toggle(definition.id)}
                    />
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="text-sm font-medium">{definition.name}</span>
                        {/* Tier applies to application permissions only — a delegated
                            permission never exceeds the signed-in user's own rights. */}
                        {type === "Application" && (
                          <TierBadge tier={tierForPermission(catalog.appId, definition, type)} />
                        )}
                        {alreadyPresent && (
                          <Badge variant="outline" className="text-muted-foreground">
                            already added
                          </Badge>
                        )}
                      </div>
                      {definition.description && (
                        <p className="text-xs text-muted-foreground line-clamp-2">
                          {definition.description}
                        </p>
                      )}
                      {leanerHint && (
                        <p className="text-xs text-muted-foreground">
                          {/* Neutral on purpose: amber is the T1 colour and would read as a tier. */}
                          <span className="font-medium text-foreground">Least privilege: </span>
                          {leanerHint}
                        </p>
                      )}
                    </div>
                  </label>
                );
              })}
            </div>
          </div>
        )}

        <DialogFooter>
          {catalog && (
            <Button variant="outline" onClick={() => setCatalog(null)}>
              Back
            </Button>
          )}
          <Button variant="outline" onClick={() => handleOpenChange(false)}>
            Cancel
          </Button>
          <Button disabled={!catalog || selected.size === 0} onClick={handleAdd}>
            Add {selected.size > 0 ? `${selected.size} permission${selected.size === 1 ? "" : "s"}` : ""}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

import { useState, type ReactNode } from "react";
import { toast } from "sonner";
import {
  Plus,
  RefreshCw,
  Trash2,
  LogIn,
  CheckCircle2,
  Home,
  AlertCircle,
} from "lucide-react";
import { PageHeader } from "@/components/layout/PageHeader";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import { AddTenantDialog } from "@/components/tenants/AddTenantDialog";
import { useTenantContext } from "@/contexts/TenantContext";
import { CLOUDS } from "@/config/clouds";
import type { ConnectedTenant } from "@/types/tenant";

/**
 * Tenants page — the multi-tenant connector control surface.
 *
 * Every connected tenant is used DELEGATED: the admin signs in, and
 * their own Entra role is the authorization boundary. There is no
 * per-tenant stored credential — every Graph call IDemFlow makes flows
 * through the signed-in admin's token.
 */
export function TenantsPage() {
  const {
    tenants,
    activeTenant,
    isLoading,
    error,
    setActiveTenantId,
    addTenant,
    removeTenant,
    signInTenant,
    isTenantSignedIn,
    refreshTenants,
  } = useTenantContext();

  const [addOpen, setAddOpen] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);

  const handleSignIn = async (tenant: ConnectedTenant) => {
    setBusyId(tenant.id);
    try {
      await signInTenant(tenant.id);
      toast.success(`Signed in to ${tenant.displayName}`);
    } catch (err) {
      toast.error(
        err instanceof Error ? err.message : "Sign-in was cancelled.",
      );
    } finally {
      setBusyId(null);
    }
  };

  const handleRemove = async (tenant: ConnectedTenant) => {
    // Destructive action — confirm with the tenant name. Removing a
    // connection only stops IDemFlow managing it; nothing changes
    // inside the tenant itself.
    if (
      !confirm(
        `Remove the connected tenant "${tenant.displayName}"? ` +
          `IDemFlow will stop managing it. Nothing changes inside the ` +
          `tenant itself.`,
      )
    ) {
      return;
    }
    setBusyId(tenant.id);
    try {
      await removeTenant(tenant.id);
      toast.success(`Removed ${tenant.displayName}`);
    } catch (err) {
      toast.error(
        err instanceof Error ? err.message : "Could not remove the tenant.",
      );
    } finally {
      setBusyId(null);
    }
  };

  /** Delegated sign-in status — the only status line now. */
  const renderSignInStatus = (
    tenant: ConnectedTenant,
    signedIn: boolean,
  ): ReactNode => {
    if (tenant.isHomeTenant) return "Signed in via the app login.";
    return signedIn ? (
      <span className="text-emerald-600 dark:text-emerald-400">
        <CheckCircle2 className="mr-1 inline h-3 w-3" />
        Signed in
      </span>
    ) : (
      "Not signed in yet — sign in to manage this tenant."
    );
  };

  return (
    <div className="space-y-6">
      <PageHeader
        title="Tenants"
        count={tenants.length}
        actions={
          <>
            <Button variant="outline" size="sm" onClick={() => refreshTenants()}>
              <RefreshCw className="mr-1.5 h-4 w-4" />
              Refresh
            </Button>
            <Button size="sm" onClick={() => setAddOpen(true)}>
              <Plus className="mr-1.5 h-4 w-4" />
              Connect tenant
            </Button>
          </>
        }
      />

      <p className="max-w-3xl text-sm text-muted-foreground">
        Connect additional Entra ID tenants to manage their users, groups
        and applications from this one place. Everything is delegated: you sign in to each tenant, and
        your own Entra role decides what you can do.
      </p>

      {error && (
        <div className="flex items-center gap-2 rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive">
          <AlertCircle className="h-4 w-4 shrink-0" />
          {error}
        </div>
      )}

      {isLoading ? (
        <p className="text-sm text-muted-foreground">
          Loading connected tenants…
        </p>
      ) : (
        <div className="space-y-3">
          {tenants.map((tenant) => {
            const isActive = activeTenant?.id === tenant.id;
            const signedIn = isTenantSignedIn(tenant.id);
            const busy = busyId === tenant.id;
            return (
              <Card
                key={tenant.id}
                className="flex flex-col gap-3 p-4 sm:flex-row sm:items-center sm:justify-between"
              >
                <div className="space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-semibold">{tenant.displayName}</span>
                    {tenant.isHomeTenant && (
                      <Badge variant="secondary">
                        <Home className="mr-1 h-3 w-3" />
                        Home
                      </Badge>
                    )}
                    {isActive && <Badge>Active</Badge>}
                    <Badge variant="outline">
                      {CLOUDS[tenant.cloud].displayName}
                    </Badge>
                  </div>
                  {/* UX rule: the GUID is shown only as muted secondary text */}
                  <p className="font-mono text-xs text-muted-foreground">
                    {tenant.id}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    {renderSignInStatus(tenant, signedIn)}
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  {!isActive && (
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => setActiveTenantId(tenant.id)}
                    >
                      Set active
                    </Button>
                  )}

                  {/* Delegated sign-in for non-home tenants. */}
                  {!tenant.isHomeTenant && !signedIn && (
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={busy}
                      onClick={() => handleSignIn(tenant)}
                    >
                      <LogIn className="mr-1.5 h-4 w-4" />
                      {busy ? "Signing in…" : "Sign in"}
                    </Button>
                  )}

                  {!tenant.isHomeTenant && (
                    <Button
                      variant="ghost"
                      size="sm"
                      disabled={busy}
                      className="text-destructive hover:text-destructive"
                      onClick={() => handleRemove(tenant)}
                      title="Remove this connected tenant"
                    >
                      <Trash2 className="h-4 w-4" />
                    </Button>
                  )}
                </div>
              </Card>
            );
          })}
        </div>
      )}

      <AddTenantDialog
        open={addOpen}
        onOpenChange={setAddOpen}
        onAdd={async (input) => {
          await addTenant(input);
        }}
      />
    </div>
  );
}

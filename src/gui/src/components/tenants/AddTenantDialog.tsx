import { useMemo, useState } from "react";
import { toast } from "sonner";
import { Copy, Check } from "lucide-react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { ALL_PERMISSION_SCOPES } from "@/config/authConfig";
import { CLOUDS, type CloudId } from "@/config/clouds";
import type { NewTenantInput } from "@/types/tenant";

/** GUID shape for tenant ids and app-registration client ids. */
const GUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

interface AddTenantDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Persist the new tenant. Throws on failure; the dialog surfaces it. */
  onAdd: (input: NewTenantInput) => Promise<void>;
}

/**
 * Onboarding dialog for connecting an additional Entra ID tenant.
 *
 * Each connected tenant uses its OWN dedicated app registration, created
 * inside that tenant. The dialog generates a Microsoft.Graph PowerShell
 * script the admin runs in the target tenant to create that app
 * registration; the admin then pastes back the resulting client id.
 *
 * Phase 1 connects tenants with delegated (interactive) auth in Azure
 * Global. The service-principal path and Azure China arrive in later
 * phases — the backend already accepts them, this UI does not yet.
 */
export function AddTenantDialog({ open, onOpenChange, onAdd }: AddTenantDialogProps) {
  const [displayName, setDisplayName] = useState("");
  const [tenantId, setTenantId] = useState("");
  const [clientId, setClientId] = useState("");
  const [cloud, setCloud] = useState<CloudId>("global");
  const [submitting, setSubmitting] = useState(false);
  const [copied, setCopied] = useState(false);

  // The setup script the admin runs in the TARGET tenant to create that
  // tenant's dedicated app registration. It registers a single-page-
  // application platform whose redirect URI is this IDemFlow
  // deployment's origin, so the delegated browser sign-in works. An
  // optional app-only credential for the unattended areas (scheduled
  // jobs, drift monitor) is added later from the tenant list.
  const setupScript = useMemo(() => {
    const tid = tenantId || "<TENANT-ID>";
    const origin = window.location.origin;
    const scopes = ALL_PERMISSION_SCOPES.map((s) => s.scope).join(", ");
    return [
      "# Run this in the TARGET tenant — the tenant you want to connect.",
      "# Requires the Microsoft.Graph PowerShell module and an account",
      "# that can create app registrations (Application Administrator+).",
      "",
      `Connect-MgGraph -TenantId "${tid}" -Scopes "Application.ReadWrite.All"`,
      "",
      "$app = New-MgApplication `",
      '  -DisplayName "app-idemflow-connector" `',
      '  -SignInAudience "AzureADMyOrg" `',
      `  -Spa @{ RedirectUris = @("${origin}") }`,
      "",
      'Write-Host "Client ID: $($app.AppId)  <-- paste this below"',
      "",
      "# IDemFlow requests these delegated Microsoft Graph permissions;",
      "# a tenant admin consents to them on first sign-in:",
      `#   ${scopes}`,
    ].join("\n");
  }, [tenantId]);

  const reset = () => {
    setDisplayName("");
    setTenantId("");
    setClientId("");
    setCloud("global");
  };

  const idValid = GUID_RE.test(tenantId.trim());
  const clientValid = GUID_RE.test(clientId.trim());
  const canSubmit =
    displayName.trim().length > 0 && idValid && clientValid && !submitting;

  const handleSubmit = async () => {
    if (!canSubmit) return;
    setSubmitting(true);
    try {
      await onAdd({
        id: tenantId.trim().toLowerCase(),
        displayName: displayName.trim(),
        cloud,
        clientId: clientId.trim().toLowerCase(),
      });
      toast.success(`Connected tenant: ${displayName.trim()}`);
      reset();
      onOpenChange(false);
    } catch (err) {
      toast.error(
        err instanceof Error ? err.message : "Could not connect the tenant.",
      );
    } finally {
      setSubmitting(false);
    }
  };

  const copyScript = async () => {
    try {
      await navigator.clipboard.writeText(setupScript);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      toast.error("Could not copy to the clipboard.");
    }
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        if (!o) reset();
        onOpenChange(o);
      }}
    >
      <DialogContent className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>Connect a tenant</DialogTitle>
          <DialogDescription>
            Each connected tenant uses its own dedicated app registration,
            created inside that tenant. Create it with the setup script
            below, then enter the tenant details.
          </DialogDescription>
        </DialogHeader>

        {/* min-w-0: keeps the long unbreakable line in the setup-script <pre>
            from widening the dialog past its box (needed while DialogContent
            was a grid; harmless in its flex body). */}
        <div className="min-w-0 space-y-4">
          <div className="space-y-1.5">
            <Label htmlFor="tenant-name">Display name</Label>
            <Input
              id="tenant-name"
              value={displayName}
              onChange={(e) => setDisplayName(e.target.value)}
              placeholder="Contoso Production"
            />
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="tenant-cloud">Cloud</Label>
            <Select value={cloud} onValueChange={(v) => setCloud(v as CloudId)}>
              <SelectTrigger id="tenant-cloud">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="global">{CLOUDS.global.displayName}</SelectItem>
                <SelectItem value="china" disabled>
                  {CLOUDS.china.displayName} — available in a later phase
                </SelectItem>
              </SelectContent>
            </Select>
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="tenant-id">Tenant ID</Label>
            <Input
              id="tenant-id"
              value={tenantId}
              onChange={(e) => setTenantId(e.target.value)}
              placeholder="00000000-0000-0000-0000-000000000000"
              className={tenantId && !idValid ? "border-destructive" : ""}
            />
            {tenantId && !idValid && (
              <p className="text-xs text-destructive">
                Must be a valid GUID.
              </p>
            )}
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="client-id">App registration — Client ID</Label>
            <Input
              id="client-id"
              value={clientId}
              onChange={(e) => setClientId(e.target.value)}
              placeholder="00000000-0000-0000-0000-000000000000"
              className={clientId && !clientValid ? "border-destructive" : ""}
            />
            {clientId && !clientValid && (
              <p className="text-xs text-destructive">
                Must be a valid GUID.
              </p>
            )}
          </div>

          <div className="space-y-1.5">
            <div className="flex items-center justify-between">
              <Label>Setup script — create the app registration</Label>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={copyScript}
              >
                {copied ? (
                  <Check className="mr-1.5 h-3.5 w-3.5" />
                ) : (
                  <Copy className="mr-1.5 h-3.5 w-3.5" />
                )}
                {copied ? "Copied" : "Copy"}
              </Button>
            </div>
            <pre className="max-h-56 overflow-auto rounded-md bg-muted p-3 text-xs leading-relaxed">
              {setupScript}
            </pre>
          </div>
        </div>

        <DialogFooter>
          <Button
            variant="outline"
            onClick={() => onOpenChange(false)}
            disabled={submitting}
          >
            Cancel
          </Button>
          <Button onClick={handleSubmit} disabled={!canSubmit}>
            {submitting ? "Connecting…" : "Connect tenant"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

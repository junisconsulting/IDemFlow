/**
 * Account-domain section of the Admin Onboarding card (Settings →
 * Governance): which verified domain of the ACTIVE tenant new admin accounts
 * and new cloud-only users are created on.
 *
 * One table of every verified domain, classified by `classifyDomains` — the
 * same rule the create flows resolve against, so a domain selectable here is
 * one Create Admin Account and the bulk import accept. Both values live on
 * the tenant's record; "" (absent) means the initial onmicrosoft.com domain.
 * Only IDemFlow Admins change them; everyone else sees the table read-only.
 */

import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { Globe, Loader2 } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Alert, AlertDescription } from "@/components/ui/alert";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { useTenantContext } from "@/contexts/TenantContext";
import { useTenantVerifiedDomains } from "@/hooks/useTenantDomain";
import { useIsIdemflowAdmin } from "@/hooks/useIsIdemflowAdmin";
import { classifyDomains } from "@/lib/adminAccounts/accountDomain";
import { getErrorMessage } from "@/lib/errors";

const WARNING_CLASS =
  "border-amber-200 bg-amber-50 text-amber-800 dark:border-amber-800 dark:bg-amber-900/30 dark:text-amber-300";

/** Shows and edits the active tenant's two account domains. */
export function AccountDomainTable() {
  const { activeTenant, isLoading: tenantsLoading, error: tenantsError, updateTenant } =
    useTenantContext();
  const { domains, error: domainsError, isLoading: domainsLoading } = useTenantVerifiedDomains();
  const isAdmin = useIsIdemflowAdmin();

  const storedAdmin = activeTenant?.adminAccountDomain ?? "";
  const storedCloud = activeTenant?.cloudUserDomain ?? "";

  // Draft until Save, in the stored form ("" = initial domain). Re-seeded
  // when the record loads, the active tenant switches or a save lands, so a
  // draft never carries over to another tenant.
  const [adminDraft, setAdminDraft] = useState(storedAdmin);
  const [cloudDraft, setCloudDraft] = useState(storedCloud);
  const [isSaving, setIsSaving] = useState(false);
  useEffect(() => {
    setAdminDraft(storedAdmin);
    setCloudDraft(storedCloud);
  }, [activeTenant?.id, storedAdmin, storedCloud]);

  const rows = useMemo(() => (domains ? classifyDomains(domains) : null), [domains]);
  const initialName = rows?.find((r) => r.isInitial)?.name;

  // The initial domain ("") or a row the create flows would accept.
  const isSelectable = (value: string) =>
    value === "" || !!rows?.some((r) => r.name === value && !r.blockedReason);

  const columns = [
    { key: "admin", label: "Admin accounts", stored: storedAdmin, draft: adminDraft, setDraft: setAdminDraft },
    { key: "cloud", label: "Cloud-only users", stored: storedCloud, draft: cloudDraft, setDraft: setCloudDraft },
  ];

  const readable = !tenantsLoading && !domainsLoading && !tenantsError && !!activeTenant && !!rows;
  const dirty = adminDraft !== storedAdmin || cloudDraft !== storedCloud;
  // A changed value must be selectable, so Save never writes a new unusable
  // domain; an unchanged broken one is re-sent as is and keeps its warning.
  const canSave =
    readable &&
    isAdmin &&
    dirty &&
    !isSaving &&
    columns.every((c) => c.draft === c.stored || isSelectable(c.draft));

  // Writes both values to the tenant's record. A refusal keeps the stored
  // values, so the radios fall back to them and the toast says why.
  const handleSave = async () => {
    if (!activeTenant) return;
    setIsSaving(true);
    try {
      await updateTenant(activeTenant.id, {
        adminAccountDomain: adminDraft,
        cloudUserDomain: cloudDraft,
      });
      toast.success(`Account domains saved for ${activeTenant.displayName}.`);
    } catch (err) {
      toast.error(getErrorMessage(err));
      setAdminDraft(storedAdmin);
      setCloudDraft(storedCloud);
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <section className="space-y-3 border-t pt-4">
      <div className="space-y-1">
        <Label className="flex items-center gap-2 text-sm font-medium">
          <Globe className="h-4 w-4" />
          Account domains
          {activeTenant && <> in {activeTenant.displayName}</>}
        </Label>
        <p className="text-xs text-muted-foreground">
          The verified domain of the <strong>active tenant</strong> that new
          admin accounts and new cloud-only users are created on. Existing
          accounts are not moved.
        </p>
      </div>

      {tenantsLoading || domainsLoading ? (
        <p className="flex items-center gap-2 text-xs text-muted-foreground">
          <Loader2 className="h-3 w-3 animate-spin" />
          Reading the tenant&rsquo;s verified domains…
        </p>
      ) : tenantsError || !activeTenant ? (
        <p className="text-xs text-destructive">
          The tenant&rsquo;s stored account domains could not be read, so
          they cannot be shown or changed. {tenantsError}
        </p>
      ) : !rows ? (
        <div className="space-y-1 text-xs">
          {columns.map((c) => (
            <p key={c.key}>
              {c.label}: <strong>{c.stored || "the initial onmicrosoft.com domain"}</strong>
            </p>
          ))}
          <p className="text-destructive">
            The tenant&rsquo;s verified domains could not be read from
            Microsoft Graph, so the domains cannot be changed. {domainsError}
          </p>
        </div>
      ) : (
        <>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Domain</TableHead>
                <TableHead>Sign-in</TableHead>
                {columns.map((c) => (
                  <TableHead key={c.key} className="text-center">
                    {c.label}
                  </TableHead>
                ))}
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((row) => (
                <TableRow key={row.name}>
                  <TableCell>
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="font-mono text-sm">{row.name}</span>
                      {row.isInitial && (
                        <Badge variant="secondary" className="text-[10px]">
                          Initial
                        </Badge>
                      )}
                      {row.isDefault && (
                        <Badge variant="outline" className="text-[10px]">
                          Default
                        </Badge>
                      )}
                    </div>
                    {row.blockedReason && (
                      <p className="text-xs text-muted-foreground">{row.blockedReason}</p>
                    )}
                  </TableCell>
                  <TableCell className="text-sm">{row.type}</TableCell>
                  {columns.map((c) => (
                    <TableCell key={c.key} className="text-center">
                      <input
                        type="radio"
                        name={`account-domain-${c.key}`}
                        aria-label={`${c.label}: ${row.name}`}
                        checked={(c.draft || initialName) === row.name}
                        disabled={!isAdmin || isSaving || row.blockedReason !== null}
                        onChange={() => c.setDraft(row.isInitial ? "" : row.name)}
                      />
                    </TableCell>
                  ))}
                </TableRow>
              ))}
            </TableBody>
          </Table>

          {columns
            .filter((c) => !isSelectable(c.stored))
            .map((c) => (
              <Alert key={c.key} className={WARNING_CLASS}>
                <AlertDescription className="text-xs">
                  {c.label} are set to <strong>{c.stored}</strong>, which is
                  not a managed domain of this tenant any more (removed, or
                  federated since). Nothing is created on it until another
                  domain is chosen here.
                </AlertDescription>
              </Alert>
            ))}

          <p className="text-xs text-muted-foreground">
            If a domain chosen here is federated later, no account on it can
            sign in any more. Before that, move admin accounts back to the
            onmicrosoft.com domain with{" "}
            <code className="font-mono">Switch-AdminAccountDomain.ps1 -Revert</code>{" "}
            and rename cloud-only users on it in Microsoft Entra.
          </p>
        </>
      )}

      {!isAdmin && (
        <p className="text-xs text-muted-foreground">
          Only IDemFlow Admins can change the account domains.
        </p>
      )}

      <div className="flex justify-end">
        <Button type="button" size="sm" disabled={!canSave} onClick={handleSave}>
          {isSaving && <Loader2 className="mr-2 h-3 w-3 animate-spin" />}
          Save
        </Button>
      </div>
    </section>
  );
}

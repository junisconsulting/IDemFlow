/**
 * The API-permission surface for one app registration or service principal.
 *
 * One component serves both object types on purpose. They hold different
 * things — an app registration DECLARES permissions, a service principal HOLDS
 * the grants — and the whole value of this sheet is showing that difference in
 * one place. Two components would drift, and the drift would be exactly the
 * distinction the admin needs.
 *
 * Changes are never bulk across objects: this sheet is opened for exactly one
 * app or one service principal, and there is no path from a multi-row
 * selection into it. Within one object, several permissions of one API may be
 * confirmed together — that is what an admin setting up a new app actually
 * does, and each one is still listed individually in the confirmation.
 */

import { useMemo, useState } from "react";
import { AlertTriangle, Info, KeyRound, Loader2, MoreHorizontal, Plus } from "lucide-react";
import { toast } from "sonner";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Alert, AlertDescription } from "@/components/ui/alert";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { TierBadge } from "@/components/tiering/TierBadge";
import {
  buildConsentPlan,
  planGrants,
  tierForPermission,
  toPermissionRef,
} from "@/lib/apps/apiPermissions";
import {
  useAppApiPermissions,
  type ApiPermissionTarget,
} from "@/hooks/useAppApiPermissions";
import {
  useApiPermissionActions,
  type ApiPermissionContext,
} from "@/hooks/useApiPermissionActions";
import { useConsentedScopes } from "@/hooks/useConsentedScopes";
import { scopeMatches } from "@/lib/scopes";
import { AddApiPermissionDialog } from "@/components/apps/AddApiPermissionDialog";
import {
  ApiPermissionChangeDialog,
  type ApiPermissionChangeRequest,
} from "@/components/apps/ApiPermissionChangeDialog";
import type {
  ManagedApiPermission,
  PermissionOperationResult,
  PermissionRef,
} from "@/types/apiPermission";

interface ApiPermissionsSheetProps {
  /** A non-null target opens the sheet; null closes it. */
  target: ApiPermissionTarget | null;
  onOpenChange: (open: boolean) => void;
  /** Called after a change lands, so the list page can refresh its row. */
  onChanged?: () => void;
}

/** Group rows by resource API, preserving the sort the merge already applied. */
function groupByResource(
  permissions: ManagedApiPermission[],
): { resource: string; rows: ManagedApiPermission[] }[] {
  const groups: { resource: string; rows: ManagedApiPermission[] }[] = [];
  for (const row of permissions) {
    const last = groups[groups.length - 1];
    if (last && last.resource === row.resourceDisplayName) {
      last.rows.push(row);
      continue;
    }
    groups.push({ resource: row.resourceDisplayName, rows: [row] });
  }
  return groups;
}

/**
 * Application vs delegated, told apart by shape as well as by word.
 *
 * An application permission applies with no signed-in user at all; a delegated
 * one never exceeds the rights of the person using the app. That is the single
 * most consequential distinction on this screen, so it gets a filled badge
 * versus an outlined one rather than two words in the same grey.
 */
function PermissionTypeBadge({ type }: { type: ManagedApiPermission["type"] }) {
  if (type === "Application") {
    return (
      <Tooltip>
        <TooltipTrigger asChild>
          <Badge className="bg-violet-100 text-violet-900 border-violet-300 dark:bg-violet-900/30 dark:text-violet-300 dark:border-violet-700">
            Application
          </Badge>
        </TooltipTrigger>
        <TooltipContent>
          Applies with no signed-in user — the app acts on its own.
        </TooltipContent>
      </Tooltip>
    );
  }
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Badge variant="outline">Delegated</Badge>
      </TooltipTrigger>
      <TooltipContent>
        Acts on behalf of a signed-in user, and never exceeds that user's own rights.
      </TooltipContent>
    </Tooltip>
  );
}

/** Where a permission stands: declared, granted, or granted without being declared. */
function StatusBadge({ row }: { row: ManagedApiPermission }) {
  if (row.status === "granted") {
    return (
      <Badge className="bg-emerald-100 text-emerald-800 border-emerald-300 dark:bg-emerald-900/30 dark:text-emerald-300 dark:border-emerald-700">
        Granted
      </Badge>
    );
  }
  if (row.status === "configured") {
    return (
      <Tooltip>
        <TooltipTrigger asChild>
          <Badge variant="outline" className="text-muted-foreground">
            Not granted
          </Badge>
        </TooltipTrigger>
        <TooltipContent>
          The app declares this permission, but nobody has consented to it — it
          grants nothing yet.
        </TooltipContent>
      </Tooltip>
    );
  }
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Badge className="bg-amber-100 text-amber-900 border-amber-300 dark:bg-amber-900/30 dark:text-amber-300 dark:border-amber-700">
          <AlertTriangle className="mr-1 h-3 w-3" />
          Granted, not declared
        </Badge>
      </TooltipTrigger>
      <TooltipContent className="max-w-xs">
        This permission is in effect, but the app registration does not list it.
        It will not show up in the app's own permission list in the Entra portal.
      </TooltipContent>
    </Tooltip>
  );
}

export function ApiPermissionsSheet({
  target,
  onOpenChange,
  onChanged,
}: ApiPermissionsSheetProps) {
  const { permissions, servicePrincipalId, appRegistrationName, isLoading, error, refetch } =
    useAppApiPermissions(target);
  const { apply, isApplying, progressIndex } = useApiPermissionActions();
  // Gated on the sheet being open: this hook reads our own app registration
  // and its grants, and the sheet is mounted unconditionally by both list
  // pages. Ungated it would spend those calls on every visit to a page whose
  // permission surface nobody opened.
  const {
    scopes: consentedScopes,
    isLoading: scopesLoading,
    error: scopeCheckError,
  } = useConsentedScopes(target !== null);

  const [addOpen, setAddOpen] = useState(false);
  const [request, setRequest] = useState<ApiPermissionChangeRequest | null>(null);

  const groups = useMemo(() => groupByResource(permissions), [permissions]);

  /**
   * Declared permissions that "grant consent for all" can actually act on.
   *
   * A delegated permission whose API has no service principal in this tenant
   * cannot be consented at all, and planGrants drops it. Counting it here
   * would put a number on the button that the plan then never delivers.
   * Application permissions stay in: they reach the plan and report their own
   * skip reason, which is feedback rather than a silent difference.
   */
  const pending = useMemo(
    () =>
      permissions.filter(
        (p) =>
          p.status === "configured" && (p.type === "Application" || p.resourceId !== null),
      ),
    [permissions],
  );

  const isApplicationTarget = target?.kind === "application";
  const isManagedIdentity =
    target?.kind === "servicePrincipal" && target.servicePrincipalType === "ManagedIdentity";

  /**
   * Whether IDemFlow itself may perform a write.
   *
   * Disabled with a stated reason rather than hidden: a hidden button reads as
   * "not supported", a disabled one says which consent is missing — which is
   * the only thing that gets the admin unblocked.
   *
   * But when the consent probe itself failed or has not finished, every scope
   * counts as available. Disabling on UNKNOWN state hides the real problem
   * behind a confidently wrong explanation ("grant consent for X") when the
   * truth is that we could not check. Letting the action through is honest: a
   * genuine refusal now surfaces as a toast.
   */
  const scopesUnknown = scopesLoading || scopeCheckError !== null;
  const hasScope = (needed: string) =>
    scopesUnknown || consentedScopes.some((granted) => scopeMatches(needed, granted));
  const canDeclare = hasScope("Application.ReadWrite.All");
  const canGrantAppRoles = hasScope("AppRoleAssignment.ReadWrite.All");
  const canGrantDelegated = hasScope("DelegatedPermissionGrant.ReadWrite.All");

  const context: ApiPermissionContext | null = target
    ? {
        applicationObjectId: isApplicationTarget ? target.objectId : null,
        appId: target.appId,
        servicePrincipalId,
      }
    : null;

  /** Run a plan, then refresh both this sheet and the list page behind it. */
  const handleConfirm = async (
    operations: ApiPermissionChangeRequest["operations"],
  ): Promise<PermissionOperationResult[]> => {
    if (!context) return [];
    const results = await apply(context, operations);
    const failed = results.filter((r) => r.outcome === "failed");
    const applied = results.filter((r) => r.outcome === "applied");
    if (failed.length > 0) {
      toast.error(failed[0].errorMessage ?? "The change could not be applied.");
    } else if (applied.length > 0) {
      toast.success("Permissions updated.");
    }
    return results;
  };

  const handleCompleted = (results: PermissionOperationResult[]) => {
    setRequest(null);
    if (results.some((r) => r.outcome === "applied")) {
      refetch();
      onChanged?.();
    }
  };

  // ── Change requests ───────────────────────────────────────────────

  /** Declare newly picked permissions on the app registration. */
  const requestAdd = (refs: PermissionRef[]) => {
    setAddOpen(false);
    if (refs.length === 0) return;
    setRequest({
      title: "Add API permissions",
      description: `Declare ${refs.length} permission${refs.length === 1 ? "" : "s"} on ${target?.displayName}.`,
      operations: [{ kind: "update-declaration", add: refs, remove: [] }],
      tiers: refs.map((r) => tierForPermission(r.resourceAppId, { id: r.permissionId, name: r.name }, r.type)),
      confirmLabel: "Add",
      caveat:
        "Declaring a permission does not grant it. It takes effect only once an administrator consents to it, which is a separate step.",
    });
  };

  /** Assign application permissions directly on a service principal. */
  const requestAssign = (refs: PermissionRef[]) => {
    setAddOpen(false);
    if (refs.length === 0) return;
    const hasApplication = refs.some((r) => r.type === "Application");
    const hasDelegated = refs.some((r) => r.type === "Delegated");
    setRequest({
      title: "Grant permissions",
      description: `Grant ${refs.length} permission${refs.length === 1 ? "" : "s"} to ${target?.displayName}.`,
      // A service principal has no declaration to add to, so picking a
      // permission here IS the consent — there is no second step.
      operations: planGrants(refs),
      tiers: refs.map((r) => tierForPermission(r.resourceAppId, { id: r.permissionId, name: r.name }, r.type)),
      confirmLabel: "Grant",
      caveat: [
        hasApplication &&
          "Application permissions take effect immediately and apply with no signed-in user.",
        hasDelegated &&
          "Delegated permissions are consented on behalf of every user in the tenant.",
      ]
        .filter(Boolean)
        .join(" "),
    });
  };

  /** Consent to one already-declared permission. */
  const requestGrant = (row: ManagedApiPermission) => {
    const ref = toPermissionRef(row);
    setRequest({
      title: "Grant admin consent",
      description: `Consent to ${row.name} for the whole tenant.`,
      operations:
        row.type === "Application"
          ? [
              ...(servicePrincipalId
                ? []
                : ([{ kind: "create-service-principal", appId: target!.appId }] as const)),
              { kind: "grant-app-role", permission: ref },
            ]
          : [
              ...(servicePrincipalId
                ? []
                : ([{ kind: "create-service-principal", appId: target!.appId }] as const)),
              {
                kind: "grant-delegated",
                resourceId: row.resourceId!,
                resourceDisplayName: row.resourceDisplayName,
                permissions: [ref],
              },
            ],
      tiers: [row.tier],
      confirmLabel: "Grant consent",
      caveat:
        row.type === "Application"
          ? "This takes effect immediately and applies with no signed-in user."
          : "This consents on behalf of every user in the tenant.",
    });
  };

  /** Withdraw consent for one permission. */
  const requestRevoke = (row: ManagedApiPermission) => {
    const ref = toPermissionRef(row);
    setRequest({
      title: "Revoke admin consent",
      description: `Withdraw consent for ${row.name} on ${row.resourceDisplayName}.`,
      operations:
        row.type === "Application"
          ? [{ kind: "revoke-app-role", permission: ref, assignmentId: row.assignmentId! }]
          : [
              {
                kind: "revoke-delegated",
                resourceId: row.resourceId!,
                resourceDisplayName: row.resourceDisplayName,
                grantId: row.grantId!,
                permissions: [ref],
              },
            ],
      tiers: [row.tier],
      destructive: true,
      confirmLabel: "Revoke consent",
      caveat:
        row.principalConsentCount > 0
          ? `${row.principalConsentCount} user${row.principalConsentCount === 1 ? "" : "s"} consented to this individually. That access is NOT affected and will remain in place.`
          : undefined,
    });
  };

  /** Remove the declaration, leaving any existing grant untouched. */
  const requestRemoveDeclaration = (row: ManagedApiPermission) => {
    setRequest({
      title: "Remove permission",
      description: `Stop declaring ${row.name} on ${target?.displayName}.`,
      operations: [{ kind: "update-declaration", add: [], remove: [toPermissionRef(row)] }],
      tiers: [row.tier],
      destructive: true,
      confirmLabel: "Remove",
      caveat:
        row.status === "granted"
          ? "This permission is currently GRANTED. Removing the declaration does not revoke it — the app keeps the access. Revoke the consent first if that is what you intend."
          : undefined,
    });
  };

  /** Consent to everything that is declared but not yet granted. */
  const requestGrantAll = () => {
    if (!target) return;
    const operations = buildConsentPlan(permissions, {
      appId: target.appId,
      hasServicePrincipal: servicePrincipalId !== null,
    });
    setRequest({
      title: "Grant admin consent for all permissions",
      description: `Consent to every permission ${target.displayName} declares but has not been granted.`,
      operations,
      tiers: pending.map((p) => p.tier),
      confirmLabel: `Grant consent for ${pending.length}`,
      caveat:
        "Application permissions among these apply with no signed-in user; delegated ones consent on behalf of every user in the tenant.",
    });
  };

  return (
    <>
      <Sheet open={target !== null} onOpenChange={onOpenChange}>
        <SheetContent
          side="right"
          className="flex w-full flex-col gap-0 sm:max-w-2xl"
          aria-describedby={undefined}
        >
          <SheetHeader className="space-y-1 border-b">
            <SheetTitle>API permissions</SheetTitle>
            {/* UX rule 1: the client id never stands alone — it sits under the name. */}
            <SheetDescription className="space-y-0.5">
              <span className="block font-medium text-foreground">
                {target?.displayName}
              </span>
              <span className="block font-mono text-xs">{target?.appId}</span>
            </SheetDescription>
          </SheetHeader>

          <div className="flex-1 space-y-4 overflow-y-auto px-4 pt-4 pb-6">
            {/* Toolbar */}
            {!isLoading && !error && (
              <div className="flex flex-wrap items-center gap-2">
                <ActionButton
                  onClick={() => setAddOpen(true)}
                  disabledReason={
                    isApplicationTarget
                      ? canDeclare
                        ? null
                        : "IDemFlow needs Application.ReadWrite.All. Grant admin consent in Settings → Permissions."
                      : // Either scope opens the dialog, because a service
                        // principal can receive both kinds and the picker
                        // offers both. Which one is missing shows at the write,
                        // named by mapConsentError — better than a button that
                        // hides the delegated tab because the application scope
                        // is absent.
                        canGrantAppRoles || canGrantDelegated
                        ? null
                        : "IDemFlow needs AppRoleAssignment.ReadWrite.All (for application permissions) or DelegatedPermissionGrant.ReadWrite.All (for delegated ones). Grant admin consent in Settings → Permissions."
                  }
                >
                  <Plus className="mr-1.5 h-4 w-4" />
                  Add permission
                </ActionButton>

                {isApplicationTarget && pending.length > 0 && (
                  <ActionButton
                    variant="outline"
                    onClick={requestGrantAll}
                    disabledReason={
                      canGrantAppRoles && canGrantDelegated
                        ? null
                        : "IDemFlow needs AppRoleAssignment.ReadWrite.All and DelegatedPermissionGrant.ReadWrite.All. Grant admin consent in Settings → Permissions."
                    }
                  >
                    <KeyRound className="mr-1.5 h-4 w-4" />
                    Grant admin consent for all ({pending.length})
                  </ActionButton>
                )}
              </div>
            )}

            {/* An app registration with no enterprise application cannot hold a
                single grant — worth saying before the admin wonders why
                everything reads "not granted". */}
            {isApplicationTarget && !isLoading && !error && !servicePrincipalId && (
              <Alert>
                <Info className="h-4 w-4" />
                <AlertDescription>
                  This app registration has no enterprise application in this
                  tenant yet, so nothing can be consented to. One is created
                  automatically the first time you grant admin consent.
                </AlertDescription>
              </Alert>
            )}

            {/* Advisory: an app registration is the better place to manage
                permissions, because what is declared there is what the portal
                shows. */}
            {target?.kind === "servicePrincipal" && appRegistrationName && (
              <Alert>
                <Info className="h-4 w-4" />
                <AlertDescription>
                  An app registration named{" "}
                  <span className="font-medium">{appRegistrationName}</span> exists
                  for this service principal. Permissions are usually better
                  managed there — a grant made only here will not appear in the
                  app registration's own permission list.
                </AlertDescription>
              </Alert>
            )}

            {isManagedIdentity && (
              <Alert>
                <Info className="h-4 w-4" />
                <AlertDescription>
                  Managed identities can only hold application permissions. This
                  is the surface the Entra portal does not offer at all.
                </AlertDescription>
              </Alert>
            )}

            {isLoading && (
              <div className="flex items-center gap-2 py-8 text-sm text-muted-foreground">
                <Loader2 className="h-4 w-4 animate-spin" />
                Reading permissions and resolving permission names…
              </div>
            )}

            {error && (
              <Alert variant="destructive">
                <AlertTriangle className="h-4 w-4" />
                <AlertDescription>{error}</AlertDescription>
              </Alert>
            )}

            {!isLoading && !error && permissions.length === 0 && (
              <p className="py-8 text-sm text-muted-foreground">
                No API permissions are declared or granted.
              </p>
            )}

            {!isLoading &&
              !error &&
              groups.map((group) => (
                <div key={group.resource}>
                  <h3 className="mb-1 text-xs font-semibold uppercase text-muted-foreground">
                    {group.resource}
                  </h3>
                  <div>
                    {group.rows.map((row) => (
                      <PermissionRow
                        key={row.key}
                        row={row}
                        isApplicationTarget={isApplicationTarget}
                        canDeclare={canDeclare}
                        canGrant={
                          row.type === "Application" ? canGrantAppRoles : canGrantDelegated
                        }
                        onGrant={() => requestGrant(row)}
                        onRevoke={() => requestRevoke(row)}
                        onRemove={() => requestRemoveDeclaration(row)}
                      />
                    ))}
                  </div>
                </div>
              ))}

            {!isLoading && !error && permissions.length > 0 && (
              <p className="pt-2 text-xs text-muted-foreground">
                <span className="font-medium">Declared is not the same as granted.</span>{" "}
                An app registration declares the permissions it wants; an
                administrator consents to them separately. Removing a declaration
                does not revoke access that was already consented to.
              </p>
            )}
          </div>
        </SheetContent>
      </Sheet>

      {target && (
        <AddApiPermissionDialog
          open={addOpen}
          onOpenChange={setAddOpen}
          applicationPermissionsOnly={isManagedIdentity}
          existing={permissions}
          onAdd={isApplicationTarget ? requestAdd : requestAssign}
        />
      )}

      <ApiPermissionChangeDialog
        request={request}
        onOpenChange={(open) => {
          if (!open) setRequest(null);
        }}
        onConfirm={handleConfirm}
        onCompleted={handleCompleted}
        isApplying={isApplying}
        progressIndex={progressIndex}
      />
    </>
  );
}

/**
 * A button that explains why it is disabled.
 *
 * Browsers do not dispatch hover events to disabled elements, so the trigger is
 * a wrapping span — the same technique DomainDriftBanner uses.
 */
function ActionButton({
  children,
  onClick,
  disabledReason,
  variant = "default",
}: {
  children: React.ReactNode;
  onClick: () => void;
  disabledReason: string | null;
  variant?: "default" | "outline";
}) {
  const button = (
    <Button size="sm" variant={variant} onClick={onClick} disabled={disabledReason !== null}>
      {children}
    </Button>
  );
  if (!disabledReason) return button;
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span tabIndex={0}>{button}</span>
      </TooltipTrigger>
      <TooltipContent className="max-w-xs">{disabledReason}</TooltipContent>
    </Tooltip>
  );
}

/** One permission row, with the actions that apply to its current status. */
function PermissionRow({
  row,
  isApplicationTarget,
  canDeclare,
  canGrant,
  onGrant,
  onRevoke,
  onRemove,
}: {
  row: ManagedApiPermission;
  isApplicationTarget: boolean;
  canDeclare: boolean;
  canGrant: boolean;
  onGrant: () => void;
  onRevoke: () => void;
  onRemove: () => void;
}) {
  // A delegated permission whose resource has no service principal here cannot
  // be consented to at all; neither can one whose grant object is unknown.
  const canBeGranted = row.status === "configured" && row.resourceId !== null;
  const canBeRevoked =
    row.status !== "configured" &&
    (row.type === "Application" ? Boolean(row.assignmentId) : Boolean(row.grantId));

  return (
    <div className="flex items-start justify-between gap-4 border-b py-2.5 last:border-b-0">
      <div className="min-w-0">
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="font-medium text-sm">{row.name}</span>
          {/* Only application permissions are tiered (ADR 0009); a delegated row shows no badge. */}
          {row.type === "Application" && <TierBadge tier={row.tier} />}
        </div>
        {row.description && (
          <p className="mt-0.5 text-xs text-muted-foreground line-clamp-2">
            {row.description}
          </p>
        )}
        {row.principalConsentCount > 0 && (
          <p className="mt-0.5 text-xs text-amber-700 dark:text-amber-400">
            {row.principalConsentCount === 1
              ? "1 user consented to this individually"
              : `${row.principalConsentCount} users consented to this individually`}{" "}
            — revoking admin consent does not affect them.
          </p>
        )}
      </div>
      <div className="flex shrink-0 items-center gap-1.5">
        <PermissionTypeBadge type={row.type} />
        <StatusBadge row={row} />
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              variant="ghost"
              size="icon"
              className="h-7 w-7"
              aria-label={`Actions for ${row.name}`}
            >
              <MoreHorizontal className="h-4 w-4" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            {canBeGranted && (
              <DropdownMenuItem disabled={!canGrant} onClick={onGrant}>
                <KeyRound className="h-4 w-4" />
                Grant admin consent
              </DropdownMenuItem>
            )}
            {canBeRevoked && (
              <DropdownMenuItem
                disabled={!canGrant}
                onClick={onRevoke}
                className="text-destructive focus:text-destructive"
              >
                <AlertTriangle className="h-4 w-4" />
                Revoke admin consent
              </DropdownMenuItem>
            )}
            {/* Only an app registration has a declaration to remove. */}
            {isApplicationTarget && row.status !== "granted-undeclared" && (
              <DropdownMenuItem
                disabled={!canDeclare}
                onClick={onRemove}
                className="text-destructive focus:text-destructive"
              >
                <AlertTriangle className="h-4 w-4" />
                Remove permission
              </DropdownMenuItem>
            )}
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </div>
  );
}

import { useMemo, useRef } from "react";
import { toast } from "sonner";
import { AlertTriangle, CheckCircle2, Info, Upload, XCircle } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { DriftSeverityBadge } from "@/components/baselines/DriftSeverityBadge";
import { DisabledReason } from "@/components/shared/DisabledReason";
import { useCaGovernance } from "@/hooks/useCaGovernance";
import { useDirectoryObjectNames } from "@/hooks/useDirectoryObjectNames";
import { useIsIdemflowAdmin } from "@/hooks/useIsIdemflowAdmin";
import { useActiveTenantId } from "@/contexts/TenantContext";
import { classifyDrift } from "@/lib/baselines/driftSeverity";
import { resourceKey } from "@/lib/baselines/resourceKey";
import { unavailableText } from "@/lib/baselines/verifyPosture";
import { inventoryExcludedPrincipals } from "@/lib/eam/caBreakGlass";
import { parseCaSnapshotUpload } from "@/lib/eam/caSnapshot";
import { getErrorMessage } from "@/lib/errors";
import type { BaselineVerifyResult } from "@/types/baselines";
import type { CaPolicy } from "@/types/conditionalAccess";

/**
 * The Conditional Access governance surface.
 *
 * Deliberately runs the SAME baseline engine the Drift Overview runs,
 * rather than re-deriving the verdicts from the policy list this page
 * already has. Every other domain page duplicates its judgement (see
 * /tiering/pim, which computes its own banner severity), and
 * the cost of that is two places that can disagree about whether the
 * tenant is compliant. Here the page is the detail view of one engine
 * result: what the admin sees in Configuration Management and what they
 * see here cannot drift apart.
 *
 * Read-only throughout. The checks report; remediation happens in the
 * Entra portal, because a wrong write to a CA policy can lock every
 * admin out of the tenant.
 *
 * While the instance's CA governance store is not read, the configuration
 * controls hold (`hold`): the checkboxes would show "not declared" for
 * accounts the admin never saw, and a click would save a list built on that.
 * They hold for non-admins too (`editHold`): the backend takes the CA desired
 * state from IDemFlow Admins only.
 */

interface CaGovernanceCardProps {
  /** Live policies, already loaded by the page — used for the picker. */
  policies: CaPolicy[];
  /**
   * The engine result, owned by the page so its banner and these cards
   * read the same verify rather than each running their own.
   */
  result: BaselineVerifyResult | null;
  isVerifying: boolean;
}

const STATUS_PRESENTATION = {
  matches: {
    icon: CheckCircle2,
    tone: "text-emerald-600 dark:text-emerald-400",
    label: "Aligned",
  },
  drifts: {
    icon: AlertTriangle,
    tone: "text-amber-600 dark:text-amber-400",
    label: "Findings",
  },
  missing: {
    icon: Info,
    tone: "text-muted-foreground",
    label: "Not configured",
  },
  error: {
    icon: XCircle,
    tone: "text-red-600 dark:text-red-400",
    label: "Check failed",
  },
  // The tenant's licence rules the check out: nothing to read or fix.
  unavailable: {
    icon: Info,
    tone: "text-muted-foreground",
    label: "Not available",
  },
} as const;

export function CaGovernanceCard({
  policies,
  result,
  isVerifying,
}: CaGovernanceCardProps) {
  const { forTenant, save, isSaving, hold } = useCaGovernance();
  const activeTenantId = useActiveTenantId();
  const config = forTenant(activeTenantId);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const isAdmin = useIsIdemflowAdmin();
  const editHold = hold ?? (isAdmin ? null : "Only IDemFlow Admins can change this.");

  const declared = useMemo(
    () => config.breakGlassUserIds ?? [],
    [config.breakGlassUserIds],
  );

  // Everything any policy excludes today — the picker's source, and the
  // diagnosis: the counts make an accidental one-off exclusion obvious
  // next to an account that is genuinely excluded everywhere.
  const inventory = useMemo(
    () => inventoryExcludedPrincipals(policies),
    [policies],
  );
  const { names } = useDirectoryObjectNames(
    useMemo(() => inventory.map((entry) => entry.id), [inventory]),
  );

  const toggleBreakGlass = async (id: string) => {
    const next = declared.includes(id)
      ? declared.filter((existing) => existing !== id)
      : [...declared, id];
    try {
      await save(activeTenantId, { breakGlassUserIds: next });
    } catch (err) {
      toast.error(getErrorMessage(err));
    }
  };

  const handleSnapshotFile = async (
    event: React.ChangeEvent<HTMLInputElement>,
  ) => {
    const file = event.target.files?.[0];
    // Reset first: without this, picking the same file again fires no
    // change event and the upload silently does nothing.
    event.target.value = "";
    if (!file) return;

    const parsed = parseCaSnapshotUpload(await file.text());
    if (!parsed.ok) {
      toast.error("This file cannot be imported", { description: parsed.error });
      return;
    }
    try {
      await save(activeTenantId, { snapshot: parsed.result.snapshot });
      const stored = parsed.result.snapshot.policies.length;
      const notes = [`${stored} ${stored === 1 ? "policy" : "policies"} stored`];
      if (parsed.result.duplicateCount > 0) {
        notes.push(`${parsed.result.duplicateCount} duplicate${parsed.result.duplicateCount === 1 ? "" : "s"} ignored`);
      }
      if (parsed.result.droppedFields.length > 0) {
        notes.push(
          `${parsed.result.droppedFields.length} field${parsed.result.droppedFields.length === 1 ? "" : "s"} not compared: ${parsed.result.droppedFields.join(", ")}`,
        );
      }
      toast.success("Snapshot approved", { description: notes.join(" · ") });
    } catch (err) {
      toast.error(getErrorMessage(err));
    }
  };

  const clearSnapshot = async () => {
    try {
      await save(activeTenantId, { snapshot: null });
      toast.success("Snapshot removed");
    } catch (err) {
      toast.error(getErrorMessage(err));
    }
  };

  return (
    <div className="space-y-4">
      {/* ── Findings, one block per check ─────────────────────── */}
      {result?.resources.map((resourceResult) => {
        const presentation = STATUS_PRESENTATION[resourceResult.licenseRequired ? "unavailable" : resourceResult.status];
        const Icon = presentation.icon;
        return (
          <Card key={resourceKey(resourceResult.resource)}>
            <CardHeader className="pb-3">
              <div className="flex flex-wrap items-center gap-2">
                <Icon className={`h-4 w-4 shrink-0 ${presentation.tone}`} />
                <CardTitle className="text-sm">
                  {resourceResult.resource.displayName}
                </CardTitle>
                <Badge variant="outline" className="text-[10px]">
                  {presentation.label}
                </Badge>
                {resourceResult.status === "drifts" && (
                  <DriftSeverityBadge
                    {...classifyDrift(
                      resourceResult.resource.resourceType,
                      resourceResult.driftedProperties,
                    )}
                  />
                )}
              </div>
              {resourceResult.errorMessage && (
                <CardDescription className="pt-1">
                  {resourceResult.licenseRequired
                    ? unavailableText(resourceResult.licenseRequired)
                    : resourceResult.errorMessage}
                </CardDescription>
              )}
            </CardHeader>
            {resourceResult.driftedProperties.length > 0 && (
              <CardContent className="pt-0">
                <ul className="space-y-2">
                  {resourceResult.driftedProperties.map((drift, index) => (
                    <li
                      // Index-suffixed: the name is a CA policy display
                      // name, and Entra permits duplicates.
                      key={`${drift.propertyName}::${index}`}
                      className="rounded-md border bg-muted/20 p-2.5 text-xs"
                    >
                      <div className="font-medium">{drift.propertyName}</div>
                      <div className="mt-1 whitespace-pre-line text-muted-foreground">
                        {String(drift.currentValue)}
                      </div>
                    </li>
                  ))}
                </ul>
              </CardContent>
            )}
          </Card>
        );
      })}
      {!result && isVerifying && (
        <Card>
          <CardHeader>
            <CardDescription>Checking Conditional Access…</CardDescription>
          </CardHeader>
        </Card>
      )}

      {/* ── Configuration ─────────────────────────────────────── */}
      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-sm">Break-glass accounts</CardTitle>
          <CardDescription>
            Every policy must exclude these, so somebody can still sign in
            when Conditional Access goes wrong. Exclusion through a group
            counts. The counts below show what each account is excluded
            from today — an account excluded from only some policies is
            usually an admin account, not a break-glass account.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          {hold && <p className="text-xs text-amber-700 dark:text-amber-300">{hold}</p>}
          {!hold && editHold && (
            <p className="text-xs text-muted-foreground">{editHold}</p>
          )}
          {inventory.length === 0 ? (
            <p className="text-xs text-muted-foreground">
              No policy excludes anybody yet.
            </p>
          ) : (
            <ul className="space-y-1.5">
              {inventory.map((entry) => {
                const resolved = names.get(entry.id);
                const total = entry.directCount + entry.groupCount;
                // Exclusion GROUPS are listed for context — the
                // convention excludes break-glass accounts through one —
                // but they are not selectable: what gets declared is the
                // account, and the check resolves each declared id as a
                // user. An unresolved id stays selectable, since "not
                // resolved" is not evidence of being a group.
                const isGroup = resolved ? resolved.kind !== "user" : false;
                return (
                  <li key={entry.id} className="flex items-start gap-2.5">
                    <Checkbox
                      id={`bg-${entry.id}`}
                      checked={declared.includes(entry.id)}
                      disabled={isSaving || isGroup || editHold !== null}
                      onCheckedChange={() => void toggleBreakGlass(entry.id)}
                      className="mt-0.5"
                    />
                    <label
                      htmlFor={`bg-${entry.id}`}
                      className="cursor-pointer text-xs leading-snug"
                    >
                      <span className="font-medium">
                        {resolved?.displayName ?? entry.id}
                      </span>
                      {resolved && (
                        <span className="ml-1.5 text-muted-foreground">
                          ({resolved.kind})
                        </span>
                      )}
                      <span className="mt-0.5 block text-muted-foreground">
                        Excluded from {total} of {policies.length}{" "}
                        {policies.length === 1 ? "policy" : "policies"}
                        {entry.groupCount > 0 &&
                          ` · ${entry.groupCount} via group membership`}
                        {isGroup &&
                          " · a group, not an account — declare its members instead"}
                      </span>
                      {!resolved && (
                        <span className="block font-mono text-[10px] text-muted-foreground">
                          {entry.id}
                        </span>
                      )}
                    </label>
                  </li>
                );
              })}
            </ul>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-sm">Approved policy snapshot</CardTitle>
          <CardDescription>
            Upload your policy export — that becomes the desired state
            IDemFlow compares the tenant against. Accepts a single policy,
            an array, or a raw Graph collection response. Nothing is ever
            written back to the tenant.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          {hold ? (
            <p className="text-xs text-amber-700 dark:text-amber-300">{hold}</p>
          ) : config.snapshot ? (
            <p className="text-xs text-muted-foreground">
              {config.snapshot.policies.length}{" "}
              {config.snapshot.policies.length === 1 ? "policy" : "policies"} approved on{" "}
              {config.snapshot.capturedAt.slice(0, 10)}.
            </p>
          ) : (
            <p className="text-xs text-muted-foreground">
              No snapshot uploaded yet.
            </p>
          )}
          <div className="flex flex-wrap gap-2">
            <input
              ref={fileInputRef}
              type="file"
              accept=".json,application/json"
              className="hidden"
              onChange={(event) => void handleSnapshotFile(event)}
            />
            <DisabledReason reason={editHold}>
              <Button
                variant="outline"
                size="sm"
                disabled={isSaving || editHold !== null}
                onClick={() => fileInputRef.current?.click()}
              >
                <Upload className="mr-1.5 h-4 w-4" />
                {config.snapshot ? "Replace snapshot" : "Upload snapshot"}
              </Button>
            </DisabledReason>
            {config.snapshot && (
              <DisabledReason reason={editHold}>
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={isSaving || editHold !== null}
                  onClick={() => void clearSnapshot()}
                >
                  Remove
                </Button>
              </DisabledReason>
            )}
          </div>
        </CardContent>
      </Card>
    </div>
  );
}

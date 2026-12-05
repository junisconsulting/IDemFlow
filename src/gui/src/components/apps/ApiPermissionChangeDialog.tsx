/**
 * The confirmation gate every API-permission write passes through.
 *
 * One dialog for all of them on purpose: an admin should read the same kind of
 * sentence whether they are declaring a permission, consenting to one, or
 * revoking one — and the operation preview is generated from the plan that will
 * actually run, so it cannot describe something else.
 *
 * Modelled on ApplyBaselineDialog: name the object, state the exact operations,
 * carry a tier band when the change touches privileged permissions, refuse to
 * close mid-flight, and report per-operation outcomes.
 */

import { useEffect, useState } from "react";
import { AlertTriangle, Check, Loader2, X } from "lucide-react";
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
import { describeOperation } from "@/lib/apps/apiPermissions";
import { TIER_DESCRIPTION, TIER_LABEL, TIER_WARNING } from "@/lib/tiers";
import { highestTier } from "@/lib/tiers";
import type { Tier } from "@/lib/tiers";
import type {
  PermissionOperation,
  PermissionOperationResult,
} from "@/types/apiPermission";

export interface ApiPermissionChangeRequest {
  /** Dialog title, e.g. "Grant admin consent". */
  title: string;
  /** One sentence saying what the admin is about to do. */
  description: string;
  /** The plan, exactly as it will run. */
  operations: PermissionOperation[];
  /** Tiers of the permissions involved — drives the warning band; undefined = the API could not be read. */
  tiers: (Tier | null | undefined)[];
  /** Red confirm button for anything that removes access or declarations. */
  destructive?: boolean;
  /** Extra consequence the admin cannot infer from the operation list. */
  caveat?: string;
  confirmLabel: string;
}

interface ApiPermissionChangeDialogProps {
  /** A non-null request opens the dialog. */
  request: ApiPermissionChangeRequest | null;
  onOpenChange: (open: boolean) => void;
  onConfirm: (operations: PermissionOperation[]) => Promise<PermissionOperationResult[]>;
  /** Called once the admin dismisses a completed run, so the caller can refetch. */
  onCompleted: (results: PermissionOperationResult[]) => void;
  isApplying: boolean;
  progressIndex: number;
}

export function ApiPermissionChangeDialog({
  request,
  onOpenChange,
  onConfirm,
  onCompleted,
  isApplying,
  progressIndex,
}: ApiPermissionChangeDialogProps) {
  const [results, setResults] = useState<PermissionOperationResult[] | null>(null);

  // A fresh request is a fresh run — never show the previous one's outcome.
  useEffect(() => {
    if (request) setResults(null);
  }, [request]);

  if (!request) return null;

  const tier = highestTier(request.tiers.filter((t) => t !== undefined));
  // Unknown is never none: an unknown tier is said, not shown as nothing.
  const tierUnknown = request.tiers.includes(undefined);
  const hasFailure = results?.some((r) => r.outcome === "failed") ?? false;
  const isDone = results !== null;

  const handleConfirm = async () => {
    const outcome = await onConfirm(request.operations);
    setResults(outcome);
  };

  const handleClose = (open: boolean) => {
    // Refuse to close mid-flight: a half-applied plan the admin cannot see is
    // exactly the state this dialog exists to prevent.
    if (isApplying) return;
    if (!open && results) onCompleted(results);
    onOpenChange(open);
  };

  return (
    <Dialog open onOpenChange={handleClose}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{request.title}</DialogTitle>
          <DialogDescription>{request.description}</DialogDescription>
        </DialogHeader>

        <div className="space-y-3">
          {/* Tier band — the thing the Entra portal never tells an admin. */}
          {(tier === "t0" || tier === "t1") && !isDone && (
            <div className={`rounded-md border px-3 py-2 text-sm ${TIER_WARNING[tier]}`}>
              <div className="flex items-start gap-2">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                <div>
                  <p className="font-medium">{TIER_LABEL[tier]}</p>
                  <p className="text-xs">{TIER_DESCRIPTION[tier]}</p>
                </div>
              </div>
            </div>
          )}
          {tier !== "t0" && tier !== "t1" && tierUnknown && !isDone && (
            <div className="rounded-md border px-3 py-2 text-sm text-muted-foreground">
              <p className="font-medium">Tier unknown</p>
              <p className="text-xs">
                The permission's API could not be read, so IDemFlow cannot tell whether it is
                privileged.
              </p>
            </div>
          )}

          {!isDone && (
            <div>
              <p className="mb-1.5 text-xs font-semibold uppercase text-muted-foreground">
                What will happen
              </p>
              <ol className="space-y-1">
                {request.operations.map((operation, index) => (
                  <li
                    key={index}
                    className={`flex items-start gap-2 rounded px-2 py-1 text-sm ${
                      isApplying && progressIndex === index ? "bg-muted" : ""
                    }`}
                  >
                    {isApplying && progressIndex === index ? (
                      <Loader2 className="mt-0.5 h-3.5 w-3.5 shrink-0 animate-spin" />
                    ) : (
                      <span className="mt-0.5 w-3.5 shrink-0 text-center text-xs text-muted-foreground">
                        {index + 1}
                      </span>
                    )}
                    <span>{describeOperation(operation)}</span>
                  </li>
                ))}
              </ol>
            </div>
          )}

          {request.caveat && !isDone && (
            <p className="rounded-md border bg-muted/50 px-3 py-2 text-xs text-muted-foreground">
              {request.caveat}
            </p>
          )}

          {/* Per-operation outcome: a partly-applied plan is reported as such. */}
          {isDone && (
            <ol className="space-y-1">
              {results.map((result, index) => (
                <li key={index} className="flex items-start gap-2 text-sm">
                  {result.outcome === "applied" && (
                    <Check className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-600" />
                  )}
                  {result.outcome === "failed" && (
                    <X className="mt-0.5 h-3.5 w-3.5 shrink-0 text-destructive" />
                  )}
                  {result.outcome === "skipped" && (
                    <Badge variant="outline" className="mt-0.5 h-4 shrink-0 px-1 text-[10px]">
                      skipped
                    </Badge>
                  )}
                  <span>
                    {describeOperation(result.operation)}
                    {result.skipReason && (
                      <span className="block text-xs text-muted-foreground">
                        {result.skipReason}
                      </span>
                    )}
                    {result.errorMessage && (
                      <span className="block text-xs text-destructive">
                        {result.errorMessage}
                      </span>
                    )}
                  </span>
                </li>
              ))}
              {results.length < request.operations.length && (
                <li className="pl-6 text-xs text-muted-foreground">
                  The remaining {request.operations.length - results.length} step
                  {request.operations.length - results.length === 1 ? "" : "s"} did not run,
                  because the step above them failed.
                </li>
              )}
            </ol>
          )}
        </div>

        <DialogFooter>
          {isDone ? (
            <Button onClick={() => handleClose(false)}>
              {hasFailure ? "Close" : "Done"}
            </Button>
          ) : (
            <>
              <Button variant="outline" onClick={() => handleClose(false)} disabled={isApplying}>
                Cancel
              </Button>
              <Button
                variant={request.destructive ? "destructive" : "default"}
                onClick={handleConfirm}
                disabled={isApplying || request.operations.length === 0}
              >
                {isApplying && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                {isApplying ? "Applying…" : request.confirmLabel}
              </Button>
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/**
 * Confirmation for deleting a single group.
 *
 * Carries the same blast-radius aids the bulk dialog has, because deleting one
 * T0 group by accident is no less damaging than deleting five: the tier is
 * shown prominently (UX rule 4) and privileged groups get an explicit warning.
 * The recycle-bin sentence is shared with the bulk dialog via
 * GROUP_DELETE_CONSEQUENCE so the two cannot drift apart.
 */

import { AlertTriangle } from "lucide-react";

import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { TIER_BADGE, TIER_LABEL_SHORT } from "@/lib/tiers";
import type { EnrichedGroup } from "@/hooks/useGroups";

/** Shared with the bulk-delete dialog — one wording, one place. */
export const GROUP_DELETE_CONSEQUENCE =
  "Deleted groups are recoverable for 30 days, after which every membership and role assignment they carried is lost.";

interface DeleteGroupDialogProps {
  /** Null closes the dialog — same convention as GroupLifecycleActionDialog */
  group: EnrichedGroup | null;
  onOpenChange: (open: boolean) => void;
  onConfirm: () => void;
}

export function DeleteGroupDialog({
  group,
  onOpenChange,
  onConfirm,
}: DeleteGroupDialogProps) {
  if (!group) return null;

  const tier = group.parsed.tier;
  const isPrivileged = tier === "t0" || tier === "t1";

  const handleConfirm = () => {
    onConfirm();
    onOpenChange(false);
  };

  return (
    <Dialog open onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Delete group?</DialogTitle>
          <DialogDescription>
            This deletes the group via Microsoft Graph. {GROUP_DELETE_CONSEQUENCE}
          </DialogDescription>
        </DialogHeader>

        {/* Identity card — a long convention name has no natural break points,
            so it wraps with break-all instead of overflowing the dialog. */}
        <div className="rounded-md border bg-muted/40 px-3 py-2 text-sm">
          <div className="flex items-center gap-2">
            <p className="font-mono text-sm break-all">{group.displayName}</p>
            {tier && (
              <Badge className={`${TIER_BADGE[tier]} shrink-0 text-xs`}>
                {TIER_LABEL_SHORT[tier]}
              </Badge>
            )}
          </div>
          {typeof group.memberCount === "number" && (
            <p className="mt-1 text-xs text-muted-foreground">
              {group.memberCount} member{group.memberCount === 1 ? "" : "s"} will
              lose the access this group grants.
            </p>
          )}
        </div>

        {isPrivileged && (
          <div className="flex gap-2 rounded-md border border-amber-200 bg-amber-50 p-3 text-sm text-amber-800 dark:border-amber-800 dark:bg-amber-900/20 dark:text-amber-300">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
            <span>
              This is a privileged ({TIER_LABEL_SHORT[tier]}) group. Deleting it
              can break control- or management-plane access. Review carefully.
            </span>
          </div>
        )}

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button variant="destructive" onClick={handleConfirm}>
            Delete
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

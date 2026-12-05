import { useState } from "react";
import { toast } from "sonner";
import { AssignPopover, type AssignedEntry } from "@/components/shared/AssignPopover";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import type { OwnerCandidate } from "@/hooks/useOwnerSearch";
import { useUserReferenceActions } from "@/hooks/useUserReferenceActions";
import type { ManagerInfo } from "@/types/adminAccountUser";
import type { SponsorInfo } from "@/types/cloudUser";

/** Props shared by both modes */
interface ReferencePopoverBase {
  /** Id of the user whose manager/sponsor is being edited */
  targetUserId: string;
  /** Display name of that user — shown in the popover header */
  targetUserName: string;
  /** Text shown when no user is assigned (e.g. "--", "No Sponsor") */
  emptyLabel: string;
}

/**
 * Which relationship is managed, with its own entry type: a manager is always
 * a user, a sponsor may be a group without sign-in name or account state.
 * `current`: at most one manager; the sponsors as read (IDemFlow keeps one,
 * Entra allows several). `onChange` gets an update of the assigned list, not a
 * list: two writes in flight at once (remove A, remove B) must not restore
 * each other's removal.
 */
type UserReferencePopoverProps = ReferencePopoverBase &
  (
    | { mode: "manager"; current: ManagerInfo[]; onChange: (update: (prev: ManagerInfo[]) => ManagerInfo[]) => void }
    | { mode: "sponsor"; current: SponsorInfo[]; onChange: (update: (prev: SponsorInfo[]) => SponsorInfo[]) => void }
  );

/**
 * Popover for managing the Manager or Sponsor reference on a cloud user —
 * a thin domain wrapper around the shared AssignPopover shell.
 *
 * Single-reference semantics: picking a candidate replaces the existing
 * value. For sponsors that can mean several — Entra allows more than one —
 * so every sponsor is listed, and replacing more than one asks first in a
 * dialog naming each sponsor it removes. useUserReferenceActions then refuses
 * to remove any sponsor that was not in that list.
 */
export function UserReferencePopover({
  mode,
  targetUserId,
  targetUserName,
  current,
  emptyLabel,
  onChange,
}: UserReferencePopoverProps) {
  const { setManager, removeManager, setSponsor, removeSponsor } =
    useUserReferenceActions();

  const label = mode === "manager" ? "Manager" : "Sponsor";
  const labelLower = label.toLowerCase();

  // A pending multi-sponsor replacement. `removes` is frozen when the dialog
  // opens, so the dialog names exactly what the write is allowed to remove.
  // Kept after close, so the dialog does not blank out while it fades.
  const [replacing, setReplacing] = useState<{
    candidate: OwnerCandidate;
    removes: SponsorInfo[];
  } | null>(null);
  const [replaceOpen, setReplaceOpen] = useState(false);
  const [isReplacing, setIsReplacing] = useState(false);

  /** Assign a new manager or sponsor, then hand the new value up to the parent.
   *  `shown` is the list the admin saw — the only sponsors a replace may remove. */
  const assign = async (candidate: OwnerCandidate, shown: SponsorInfo[]) => {
    try {
      if (mode === "manager") {
        await setManager(targetUserId, candidate.id);
      } else {
        await setSponsor(targetUserId, candidate.id, shown.map((c) => c.id));
      }
      // Search filters on accountEnabled eq true, so the new value is enabled.
      onChange(() => [
        {
          id: candidate.id,
          displayName: candidate.displayName,
          userPrincipalName: candidate.userPrincipalName,
          accountEnabled: true,
        },
      ]);
      toast.success(
        `Set ${candidate.displayName} as ${labelLower} of ${targetUserName}`
      );
      return true;
    } catch (err) {
      toast.error(
        err instanceof Error ? err.message : `Failed to assign ${labelLower}.`
      );
      return false;
    }
  };

  /** Popover pick: replacing several sponsors removes each of them, so that
   *  goes through the confirmation dialog first. */
  const handleAdd = async (candidate: OwnerCandidate) => {
    if (mode === "sponsor" && current.length > 1) {
      setReplacing({ candidate, removes: current });
      setReplaceOpen(true);
      return false;
    }
    return assign(candidate, current);
  };

  /** Dialog confirm: run the replacement against the frozen list */
  const confirmReplace = async () => {
    if (!replacing) return;
    setIsReplacing(true);
    try {
      await assign(replacing.candidate, replacing.removes);
    } finally {
      setIsReplacing(false);
      setReplaceOpen(false);
    }
  };

  /** Remove one manager or sponsor reference */
  const handleRemove = async (entry: AssignedEntry) => {
    try {
      if (mode === "manager") {
        await removeManager(targetUserId);
      } else {
        await removeSponsor(targetUserId, entry.id);
      }
      // Generic, so the one update fits both modes' entry types.
      const without = <T extends SponsorInfo>(prev: T[]) => prev.filter((c) => c.id !== entry.id);
      onChange(without);
      toast.success(
        `Removed ${entry.displayName} as ${labelLower} of ${targetUserName}`
      );
      return true;
    } catch (err) {
      toast.error(
        err instanceof Error ? err.message : `Failed to remove ${labelLower}.`
      );
      return false;
    }
  };

  const [first] = current;
  return (
    <>
    <AssignPopover
      headerLabel={label}
      targetName={targetUserName}
      triggerAriaLabel={`Manage ${labelLower} of ${targetUserName}`}
      trigger={
        first ? (
          <div>
            <span className="text-sm">{first.displayName}</span>
            {current.length > 1 && (
              <span className="text-sm text-muted-foreground"> +{current.length - 1}</span>
            )}
            <span className="block text-xs text-muted-foreground">
              {first.userPrincipalName}
            </span>
          </div>
        ) : (
          <span className="text-xs text-muted-foreground">{emptyLabel}</span>
        )
      }
      // Group sponsors carry no UPN
      assigned={current.map((c) => ({ ...c, userPrincipalName: c.userPrincipalName ?? "" }))}
      emptyAssignedText={`No ${labelLower} assigned.`}
      addLabel={first ? `Change ${labelLower}` : `Assign ${labelLower}`}
      noMatchesText="All matches are already assigned."
      excludeIds={[targetUserId]}
      onAdd={handleAdd}
      onRemove={handleRemove}
    />
    <Dialog
      open={replaceOpen}
      onOpenChange={(open) => {
        if (!open && !isReplacing) setReplaceOpen(false);
      }}
    >
      {/* stopPropagation: the dialog renders inside a table row */}
      <DialogContent className="max-w-md" onClick={(e) => e.stopPropagation()}>
        <DialogHeader>
          <DialogTitle>Replace {replacing?.removes.length} sponsors?</DialogTitle>
          <DialogDescription>
            IDemFlow keeps one sponsor per guest. Setting{" "}
            <strong>{replacing?.candidate.displayName}</strong> as sponsor of{" "}
            <strong>{targetUserName}</strong> removes:
          </DialogDescription>
        </DialogHeader>
        <ul className="max-h-60 space-y-1 overflow-y-auto text-sm">
          {replacing?.removes.map((s) => (
            <li key={s.id}>
              <span className="font-medium">{s.displayName}</span>
              {s.userPrincipalName && (
                <span className="block text-xs text-muted-foreground">{s.userPrincipalName}</span>
              )}
            </li>
          ))}
        </ul>
        <DialogFooter>
          <Button variant="outline" onClick={() => setReplaceOpen(false)} disabled={isReplacing}>
            Cancel
          </Button>
          <Button variant="destructive" onClick={confirmReplace} disabled={isReplacing}>
            {isReplacing ? "Replacing…" : "Replace"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
    </>
  );
}

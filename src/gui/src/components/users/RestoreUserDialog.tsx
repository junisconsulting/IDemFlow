import { Undo2 } from "lucide-react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { formatDate } from "@/lib/dateUtils";
import type { CloudUser } from "@/types/cloudUser";

interface RestoreUserDialogProps {
  user: CloudUser;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onConfirm: () => void;
}

/**
 * Confirmation dialog shown before restoring a soft-deleted user from
 * the directory recycle bin. Restore is non-destructive (it just brings
 * the account back), but it can have visible side effects — group
 * memberships, license assignments, and role assignments come back too,
 * which is rarely what an admin wants if the deletion was an offboarding
 * step. Always show the deletion timestamp so admins can confirm they
 * are restoring the right snapshot.
 */
export function RestoreUserDialog({
  user,
  open,
  onOpenChange,
  onConfirm,
}: RestoreUserDialogProps) {
  const handleConfirm = () => {
    onConfirm();
    onOpenChange(false);
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Restore Account</DialogTitle>
          <DialogDescription>
            Reinstate this soft-deleted account from the directory recycle bin.
          </DialogDescription>
        </DialogHeader>

        {/* Account identity card — separated from the description so the long
            UPN of an external/B2B guest (which has no natural break points
            and includes a 32-char hex prefix) wraps with break-all instead
            of overflowing the dialog edge. */}
        <div className="rounded-md border bg-muted/40 px-3 py-2 text-sm">
          <p className="font-semibold">{user.displayName}</p>
          <p className="font-mono text-xs text-muted-foreground break-all">
            {user.userPrincipalName}
          </p>
          {user.deletedDateTime && (
            <p className="mt-1 text-xs text-muted-foreground">
              Deleted on{" "}
              <span className="font-mono">
                {formatDate(user.deletedDateTime)}
              </span>
            </p>
          )}
        </div>

        <div className="space-y-3 text-sm text-muted-foreground">
          <p>
            The account will be reinstated with its original UPN, group
            memberships, license assignments, and role assignments. If any of
            those have been re-purposed in the meantime (e.g. a new account
            now owns the same UPN), the restore will fail with a Microsoft
            Graph error.
          </p>
          <p className="text-xs">
            Soft-deleted accounts are recoverable for 30 days. After that
            window the restore endpoint returns 404 and the only option is
            to recreate the account from scratch.
          </p>
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button onClick={handleConfirm}>
            <Undo2 className="mr-2 h-4 w-4" />
            Restore
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

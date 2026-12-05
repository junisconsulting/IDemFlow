import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import type { CloudUser } from "@/types/cloudUser";

interface DeleteUserDialogProps {
  user: CloudUser;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onConfirm: () => void;
}

/** Confirmation dialog shown before permanently deleting a user account */
export function DeleteUserDialog({
  user,
  open,
  onOpenChange,
  onConfirm,
}: DeleteUserDialogProps) {
  const handleConfirm = () => {
    onConfirm();
    onOpenChange(false);
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Delete Account</DialogTitle>
          <DialogDescription>
            Are you sure you want to delete this account?
          </DialogDescription>
        </DialogHeader>

        {/* Account identity card — separated from the description so a long
            B2B guest UPN (no natural break points + 32-char hex prefix)
            wraps with break-all instead of overflowing the dialog edge. */}
        <div className="rounded-md border bg-muted/40 px-3 py-2 text-sm">
          <p className="font-semibold">{user.displayName}</p>
          <p className="font-mono text-xs text-muted-foreground break-all">
            {user.userPrincipalName}
          </p>
        </div>

        <p className="text-sm text-muted-foreground">
          This action moves the account to the Deleted Users container. It
          can be restored within 30 days, after which it is permanently
          removed.
        </p>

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

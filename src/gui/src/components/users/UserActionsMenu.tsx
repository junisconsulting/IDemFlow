import { useState } from "react";
import {
  ExternalLink,
  MoreHorizontal,
  UserX,
  UserCheck,
  Trash2,
  Mail,
  MailWarning,
  Undo2,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { DeleteUserDialog } from "@/components/users/DeleteUserDialog";
import { RestoreUserDialog } from "@/components/users/RestoreUserDialog";
import { getEntraUserUrl } from "@/lib/urls";
import { getAccountCategory } from "@/types/cloudUser";
import type { CloudUser } from "@/types/cloudUser";
import { useAdminAccountSuffixes } from "@/hooks/useNamingConvention";

interface UserActionsMenuProps {
  user: CloudUser;
  onDisable: (userId: string) => Promise<void>;
  onEnable: (userId: string) => Promise<void>;
  onDelete: (userId: string) => Promise<void>;
  onResendInvitation: (email: string) => Promise<void>;
  /**
   * Restore a soft-deleted user from the recycle bin. Optional so
   * existing call sites that never surface deleted users (e.g. the
   * admin-account picker) don't have to wire a no-op handler.
   */
  onRestore?: (userId: string) => Promise<void>;
  /**
   * Open the disable+notification dialog. Optional so call sites that do
   * not support notifications (e.g. the admin-account picker) can omit it
   * — the menu item is then hidden.
   */
  onDisableAndNotify?: (user: CloudUser) => void;
  /** Open the delete+notification dialog. Optional — see onDisableAndNotify. */
  onDeleteAndNotify?: (user: CloudUser) => void;
}

/** Per-row dropdown menu with contextual actions based on user type and status */
export function UserActionsMenu({
  user,
  onDisable,
  onEnable,
  onDelete,
  onResendInvitation,
  onRestore,
  onDisableAndNotify,
  onDeleteAndNotify,
}: UserActionsMenuProps) {
  const adminAccountSuffixes = useAdminAccountSuffixes();
  const [deleteDialogOpen, setDeleteDialogOpen] = useState(false);
  const [disableDialogOpen, setDisableDialogOpen] = useState(false);
  const [restoreDialogOpen, setRestoreDialogOpen] = useState(false);
  const category = getAccountCategory(user, adminAccountSuffixes);
  const isPendingGuest = user.externalUserState === "PendingAcceptance";
  // Soft-deleted users live in the directory recycle bin — disable / enable
  // / delete / resend-invitation calls all 404 against the standard
  // /users/{id} endpoint, so we hide the destructive actions and offer a
  // Restore option instead. The "Open in Entra" link still works because
  // Microsoft's portal handles the deleted-users blade.
  const isDeleted = user.userStatus === "deleted";

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button variant="ghost" size="icon" className="h-8 w-8" aria-label={`Actions for ${user.displayName}`}>
            <MoreHorizontal className="h-4 w-4" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          {/* Open in Entra */}
          <DropdownMenuItem asChild>
            <a
              href={getEntraUserUrl(user.id)}
              target="_blank"
              rel="noopener noreferrer"
            >
              <ExternalLink className="mr-2 h-4 w-4" />
              Open in Entra
            </a>
          </DropdownMenuItem>

          {isDeleted && onRestore && (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuItem onClick={() => setRestoreDialogOpen(true)}>
                <Undo2 className="mr-2 h-4 w-4" />
                Restore Account
              </DropdownMenuItem>
            </>
          )}

          {!isDeleted && (
            <>
              <DropdownMenuSeparator />

              {/* Enable / Disable toggle */}
              {user.accountEnabled ? (
                <>
                  <DropdownMenuItem onClick={() => setDisableDialogOpen(true)}>
                    <UserX className="mr-2 h-4 w-4" />
                    Disable Account
                  </DropdownMenuItem>
                  {/* Disable + notify the account's manager / sponsor */}
                  {onDisableAndNotify && (
                    <DropdownMenuItem onClick={() => onDisableAndNotify(user)}>
                      <MailWarning className="mr-2 h-4 w-4" />
                      Disable Account &amp; send notification
                    </DropdownMenuItem>
                  )}
                </>
              ) : (
                <DropdownMenuItem onClick={() => onEnable(user.id)}>
                  <UserCheck className="mr-2 h-4 w-4" />
                  Enable Account
                </DropdownMenuItem>
              )}

              {/* Resend Invitation (only for pending guests) */}
              {category === "Guest" && isPendingGuest && user.mail && (
                <DropdownMenuItem onClick={() => onResendInvitation(user.mail!)}>
                  <Mail className="mr-2 h-4 w-4" />
                  Resend Invitation
                </DropdownMenuItem>
              )}

              <DropdownMenuSeparator />

              {/* Delete (destructive) */}
              <DropdownMenuItem
                className="text-destructive focus:text-destructive"
                onClick={() => setDeleteDialogOpen(true)}
              >
                <Trash2 className="mr-2 h-4 w-4" />
                Delete Account
              </DropdownMenuItem>
              {/* Delete + notify the account's manager / sponsor */}
              {onDeleteAndNotify && (
                <DropdownMenuItem
                  className="text-destructive focus:text-destructive"
                  onClick={() => onDeleteAndNotify(user)}
                >
                  <MailWarning className="mr-2 h-4 w-4" />
                  Delete Account &amp; send notification
                </DropdownMenuItem>
              )}
            </>
          )}
        </DropdownMenuContent>
      </DropdownMenu>

      <AlertDialog open={disableDialogOpen} onOpenChange={setDisableDialogOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Disable "{user.displayName}"?</AlertDialogTitle>
            <AlertDialogDescription>
              The account can no longer sign in until it is enabled again.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction variant="destructive" onClick={() => void onDisable(user.id)}>
              Disable
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      <DeleteUserDialog
        user={user}
        open={deleteDialogOpen}
        onOpenChange={setDeleteDialogOpen}
        onConfirm={() => onDelete(user.id)}
      />
      {onRestore && (
        <RestoreUserDialog
          user={user}
          open={restoreDialogOpen}
          onOpenChange={setRestoreDialogOpen}
          onConfirm={() => onRestore(user.id)}
        />
      )}
    </>
  );
}

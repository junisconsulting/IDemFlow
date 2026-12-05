import { useState } from "react";
import { toast } from "sonner";
import { UserPlus } from "lucide-react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { AdminAccountCreateForm } from "@/components/admin-accounts/AdminAccountCreateForm";
import { useCreateAdminAccountUser } from "@/hooks/useCreateAdminAccountUser";
import { useResendAdminOnboarding } from "@/hooks/useResendAdminOnboarding";
import type {
  CreateAdminAccountPayload,
  ResendOnboardingPayload,
} from "@/types/adminAccountUser";

interface AdminAccountCreateDialogProps {
  /** Called with the created user's object id, for a targeted list refresh */
  onCreated: (userId: string) => void;
}

/** Modal dialog for creating a new admin account */
export function AdminAccountCreateDialog({ onCreated }: AdminAccountCreateDialogProps) {
  const [open, setOpen] = useState(false);
  const { createUser, isCreating, error, progress } = useCreateAdminAccountUser();
  const {
    resend,
    isResending,
    error: resendError,
    progress: resendProgress,
  } = useResendAdminOnboarding();
  // Which action the error block belongs to. Each hook only ever clears its
  // OWN error, and the dialog stays open on failure — so without this, a
  // create that failed earlier keeps its message on screen and hides why the
  // subsequent re-send was refused.
  const [lastAction, setLastAction] = useState<"create" | "resend">("create");

  const handleSubmit = async (payload: CreateAdminAccountPayload) => {
    setLastAction("create");
    const result = await createUser(payload);

    if (result) {
      setOpen(false);
      onCreated(result.user.id);

      // Onboarding is via the Temporary Access Pass (emailed to the owning
      // Office user), so the auto-generated password is intentionally never
      // shown — the operator does not need it.
      toast.success("Admin account created successfully", {
        description: `${result.user.displayName} (${result.user.userPrincipalName})`,
        duration: 30000,
      });

      // Confirm the onboarding mail (with the TAP) reached the Office user.
      if (result.mailSent) {
        toast.success("Onboarding email sent", {
          description: `Temporary Access Pass delivered to ${payload.recipientEmail}.`,
          duration: 15000,
        });
      }

      // Surface any non-fatal step failures (group / TAP / mail) so the
      // operator can follow up — the account itself was created.
      for (const warning of result.warnings) {
        toast.warning("Action needed", {
          description: warning,
          duration: 20000,
        });
      }
    }
  };

  // The account already exists — its owner burned the single-use TAP before
  // finishing setup. Nothing in the directory changes except the pass itself,
  // so the users list needs no refresh.
  const handleResend = async (payload: ResendOnboardingPayload) => {
    setLastAction("resend");
    const result = await resend(payload);

    if (result) {
      setOpen(false);
      toast.success("Onboarding email sent", {
        description: `A new Temporary Access Pass for ${result.adminUpn} was delivered to ${result.recipientEmail}.${
          result.revokedExistingTap
            ? " The previous pass is no longer valid."
            : ""
        }`,
        duration: 30000,
      });
    }
  };

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button>
          <UserPlus className="mr-2 h-4 w-4" />
          Create Admin Account
        </Button>
      </DialogTrigger>
      <DialogContent className="sm:max-w-[500px]">
        <DialogHeader>
          <DialogTitle>Create Admin Account</DialogTitle>
          <DialogDescription>
            Create a new cloud-only admin account. The account will be linked to
            the selected Office user via the Manager attribute. If the account
            already exists, you can re-send its onboarding mail here with a new
            Temporary Access Pass.
          </DialogDescription>
        </DialogHeader>

        {(lastAction === "resend" ? resendError : error) && (
          <div className="rounded-md bg-destructive/10 p-3 text-sm text-destructive">
            {lastAction === "resend" ? resendError : error}
          </div>
        )}

        <AdminAccountCreateForm
          onSubmit={handleSubmit}
          onResend={handleResend}
          onCancel={() => setOpen(false)}
          isSubmitting={isCreating || isResending}
          progress={progress ?? resendProgress}
        />
      </DialogContent>
    </Dialog>
  );
}

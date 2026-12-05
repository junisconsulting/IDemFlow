import { useState } from "react";
import { UserPlus } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useInviteGuest } from "@/hooks/useInviteGuest";
import { toast } from "sonner";

interface InviteGuestDialogProps {
  /** Called with the invited guest's object id (null if Graph didn't return one) */
  onInvited: (invitedUserId: string | null) => void;
}

/** Dialog for inviting an external guest user via Microsoft Graph /invitations */
export function InviteGuestDialog({ onInvited }: InviteGuestDialogProps) {
  const [open, setOpen] = useState(false);
  const [email, setEmail] = useState("");
  const [message, setMessage] = useState("");
  const { inviteGuest, isInviting } = useInviteGuest();

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const result = await inviteGuest({ email, message: message || undefined });
      toast.success(`Invitation sent to ${email}`);
      setEmail("");
      setMessage("");
      setOpen(false);
      onInvited(result.invitedUserId);
    } catch (err) {
      toast.error(
        `Failed to invite guest: ${err instanceof Error ? err.message : "Unknown error"}`
      );
    }
  };

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button variant="outline">
          <UserPlus className="mr-2 h-4 w-4" />
          Invite Guest
        </Button>
      </DialogTrigger>
      <DialogContent>
        <form onSubmit={handleSubmit}>
          <DialogHeader>
            <DialogTitle>Invite Guest User</DialogTitle>
            <DialogDescription>
              Send an invitation to an external user. They will receive an email
              with a link to accept the invitation and access the tenant.
            </DialogDescription>
          </DialogHeader>
          <div className="grid gap-4 py-4">
            <div className="grid gap-2">
              <Label htmlFor="guest-email">Email Address</Label>
              <Input
                id="guest-email"
                type="email"
                placeholder="guest@fabrikam.com"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                required
              />
            </div>
            <div className="grid gap-2">
              <Label htmlFor="guest-message">Personal Message (optional)</Label>
              <Input
                id="guest-message"
                placeholder="Welcome to our tenant..."
                value={message}
                onChange={(e) => setMessage(e.target.value)}
              />
            </div>
          </div>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => setOpen(false)}
            >
              Cancel
            </Button>
            <Button type="submit" disabled={isInviting || !email}>
              {isInviting ? "Sending..." : "Send Invitation"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

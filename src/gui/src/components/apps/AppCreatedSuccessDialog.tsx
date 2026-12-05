import { ExternalLink, Copy, CheckCircle2 } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import type { CreateAppRegistrationResult } from "@/hooks/useCreateAppRegistration";

interface AppCreatedSuccessDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  result: CreateAppRegistrationResult;
}

/**
 * Success dialog shown after an App Registration is created.
 * Displays the app name, Client ID, Object ID, Tenant ID,
 * and a direct link to the Entra Portal. Each value is copyable.
 */
export function AppCreatedSuccessDialog({
  open,
  onOpenChange,
  result,
}: AppCreatedSuccessDialogProps) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <div className="flex items-center gap-2">
            <CheckCircle2 className="h-5 w-5 text-green-600" />
            <DialogTitle>App Registration Created</DialogTitle>
          </div>
          <DialogDescription>
            The application has been registered and the owners have been
            notified by email.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-3">
          <CopyableField label="Display Name" value={result.displayName} />
          <CopyableField
            label="Application (Client) ID"
            value={result.appId}
            mono
          />
          <CopyableField label="Object ID" value={result.objectId} mono />
          <CopyableField label="Tenant ID" value={result.tenantId} mono />
        </div>

        <DialogFooter className="flex-col gap-2 sm:flex-row">
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Close
          </Button>
          <Button asChild>
            <a
              href={result.portalUrl}
              target="_blank"
              rel="noopener noreferrer"
            >
              <ExternalLink className="mr-1.5 h-4 w-4" />
              Open in Entra Portal
            </a>
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** A field with a label, value, and copy-to-clipboard button */
function CopyableField({
  label,
  value,
  mono = false,
}: {
  label: string;
  value: string;
  mono?: boolean;
}) {
  const [copied, setCopied] = useState(false);

  const handleCopy = async () => {
    await navigator.clipboard.writeText(value);
    setCopied(true);
    toast.success(`${label} copied to clipboard`);
    setTimeout(() => setCopied(false), 2000);
  };

  return (
    <div className="space-y-1">
      <Label className="text-xs text-muted-foreground">{label}</Label>
      <div className="flex items-center gap-2 rounded-md border bg-muted/30 px-3 py-2">
        <span
          className={`flex-1 text-sm truncate ${mono ? "font-mono" : ""}`}
        >
          {value}
        </span>
        <button
          onClick={handleCopy}
          className="shrink-0 text-muted-foreground hover:text-foreground"
          aria-label={`Copy ${label}`}
        >
          {copied ? (
            <CheckCircle2 className="h-3.5 w-3.5 text-green-600" />
          ) : (
            <Copy className="h-3.5 w-3.5" />
          )}
        </button>
      </div>
    </div>
  );
}

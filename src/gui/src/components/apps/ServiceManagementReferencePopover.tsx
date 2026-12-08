import { useState } from "react";
import { Loader2, Pencil } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { useGraphFetch } from "@/hooks/useGraphFetch";
import { useSettings } from "@/contexts/SettingsContext";
import { APP_WRITE_SCOPES } from "@/config/authConfig";
import { getErrorMessage } from "@/lib/errors";
import { SERVICE_MANAGEMENT_REFERENCE_MAX_LENGTH } from "@/types/appRegistration";

/**
 * A service management reference as the admin reads it: an https:// address
 * opens the CMDB entry in a new tab, anything else (a CI number) is plain text.
 */
export function ServiceManagementReferenceValue({ value }: { value: string }) {
  if (!/^https:\/\/\S+$/i.test(value)) return <span className="break-all">{value}</span>;
  return (
    <a
      href={value}
      target="_blank"
      rel="noopener noreferrer"
      className="break-all text-primary underline-offset-4 hover:underline"
      onClick={(e) => e.stopPropagation()}
    >
      {value}
    </a>
  );
}

interface ServiceManagementReferencePopoverProps {
  /** Object id of the application */
  appObjectId: string;
  /** Display name, shown in the popover header and the toasts */
  appName: string;
  /** Current value from the list read; null = not set */
  value: string | null;
  /** Called with the written value after Graph accepted it, to patch the cached row */
  onUpdated: (value: string | null) => void;
}

/**
 * The App Registrations cell for `serviceManagementReference`: the value plus
 * a pencil that opens a small editor. Save writes the trimmed text straight to
 * the application (no preview, like the owners popover); Clear writes null.
 * While App Registration Governance requires the reference, it cannot be
 * cleared here — the same rule the creation dialog enforces.
 */
export function ServiceManagementReferencePopover({
  appObjectId,
  appName,
  value,
  onUpdated,
}: ServiceManagementReferencePopoverProps) {
  const graphFetch = useGraphFetch();
  const { settings, configHold } = useSettings();
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState(value ?? "");
  const [saving, setSaving] = useState(false);

  const trimmed = draft.trim();
  // Unread settings could hide the requirement, so clearing holds until they are read.
  const clearBlocked =
    configHold ??
    (settings.appRegRequireServiceManagementReference
      ? "App Registration Governance requires a service management reference, so it cannot be cleared."
      : null);

  /** Open with the current value in the field, so the admin edits what Graph holds. */
  const handleOpenChange = (next: boolean) => {
    if (next) setDraft(value ?? "");
    setOpen(next);
  };

  /** PATCH the application; null clears. Keeps the popover open on failure. */
  const write = async (next: string | null) => {
    setSaving(true);
    try {
      await graphFetch(`/applications/${appObjectId}`, {
        method: "PATCH",
        scopes: APP_WRITE_SCOPES,
        body: JSON.stringify({ serviceManagementReference: next }),
      });
      onUpdated(next);
      toast.success(
        next === null
          ? `Cleared the service management reference of "${appName}"`
          : `Saved the service management reference of "${appName}"`
      );
      setOpen(false);
    } catch (err) {
      toast.error(getErrorMessage(err));
    } finally {
      setSaving(false);
    }
  };

  const saveDisabled = saving || trimmed === (value ?? "") || (trimmed === "" && clearBlocked !== null);

  return (
    <div className="flex items-center gap-1 text-sm">
      {value ? (
        <span className="max-w-[220px] truncate" title={value}>
          <ServiceManagementReferenceValue value={value} />
        </span>
      ) : (
        <span className="text-xs text-muted-foreground">No reference</span>
      )}
      <Popover open={open} onOpenChange={handleOpenChange}>
        <PopoverTrigger asChild>
          <Button
            variant="ghost"
            size="icon"
            className="h-6 w-6 shrink-0 text-muted-foreground"
            aria-label={`Edit the service management reference of ${appName}`}
            onClick={(e) => e.stopPropagation()}
          >
            <Pencil className="h-3.5 w-3.5" />
          </Button>
        </PopoverTrigger>
        <PopoverContent className="w-[360px] p-0" align="start" onClick={(e) => e.stopPropagation()}>
          <div className="border-b px-4 py-3">
            <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
              Service management reference
            </p>
            <p className="truncate text-sm font-medium">{appName}</p>
          </div>
          <form
            className="space-y-2 p-3"
            onSubmit={(e) => {
              e.preventDefault();
              if (!saveDisabled) void write(trimmed === "" ? null : trimmed);
            }}
          >
            <Input
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              maxLength={SERVICE_MANAGEMENT_REFERENCE_MAX_LENGTH}
              placeholder="CMDB ID or https:// link"
              aria-label="Service management reference"
              className="h-8 text-sm"
              autoFocus
            />
            {clearBlocked && <p className="text-xs text-muted-foreground">{clearBlocked}</p>}
            <div className="flex justify-end gap-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={saving || value === null || clearBlocked !== null}
                onClick={() => void write(null)}
              >
                Clear
              </Button>
              <Button type="submit" size="sm" disabled={saveDisabled}>
                {saving && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                Save
              </Button>
            </div>
          </form>
        </PopoverContent>
      </Popover>
    </div>
  );
}

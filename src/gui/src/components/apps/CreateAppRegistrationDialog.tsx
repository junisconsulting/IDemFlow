import { useState, useEffect, useMemo } from "react";
import { Plus, X, Search, Loader2 } from "lucide-react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Badge } from "@/components/ui/badge";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useOwnerSearch } from "@/hooks/useOwnerSearch";
import { useSettings } from "@/contexts/SettingsContext";
import { DisabledReason } from "@/components/shared/DisabledReason";
import type { OwnerCandidate } from "@/hooks/useOwnerSearch";
import type { CreateAppRegistrationInput } from "@/hooks/useCreateAppRegistration";
import { SERVICE_MANAGEMENT_REFERENCE_MAX_LENGTH } from "@/types/appRegistration";

interface CreateAppRegistrationDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onConfirm: (input: CreateAppRegistrationInput) => void;
  isPending?: boolean;
}

/**
 * Dialog for creating a new App Registration.
 * Reads governance settings from SettingsContext to determine which fields
 * are required and which tags must be filled in.
 *
 * Required tags from settings are shown as pre-populated rows that cannot
 * be removed. Additional optional tags can be added by the user.
 */
export function CreateAppRegistrationDialog({
  open,
  onOpenChange,
  onConfirm,
  isPending = false,
}: CreateAppRegistrationDialogProps) {
  // The governance switches and required tags are the shipped defaults until
  // the instance's settings are read, so creating holds until then.
  const { settings, configHold } = useSettings();

  const [purpose, setPurpose] = useState("");
  const [description, setDescription] = useState("");
  const [serviceManagementReference, setServiceManagementReference] = useState("");
  const [selectedOwners, setSelectedOwners] = useState<OwnerCandidate[]>([]);

  // Tags: required tags from settings (pre-populated, not removable) + optional user tags
  const [requiredTagValues, setRequiredTagValues] = useState<
    Record<string, string>
  >({});
  const [optionalTags, setOptionalTags] = useState<
    { key: string; value: string }[]
  >([]);

  const {
    query: ownerQuery,
    setQuery: setOwnerQuery,
    results: ownerResults,
    isSearching,
    clear: clearOwnerSearch,
  } = useOwnerSearch();

  // Initialize required tag values when dialog opens or settings change
  useEffect(() => {
    if (open) {
      const initial: Record<string, string> = {};
      for (const tag of settings.appRegRequiredTags) {
        if (tag.key.trim()) {
          initial[tag.key] = "";
        }
      }
      setRequiredTagValues(initial);
    }
  }, [open, settings.appRegRequiredTags]);

  /** Whether all required tags have been filled in */
  const requiredTagsFilled = useMemo(() => {
    return settings.appRegRequiredTags
      .filter((t) => t.key.trim())
      .every((t) => (requiredTagValues[t.key] ?? "").trim().length > 0);
  }, [settings.appRegRequiredTags, requiredTagValues]);

  /** Determine if submit is allowed based on governance settings */
  const canSubmit = useMemo(() => {
    let valid = true;
    if (settings.appRegRequirePurpose && purpose.trim().length === 0)
      valid = false;
    if (settings.appRegRequireOwner && selectedOwners.length === 0)
      valid = false;
    if (settings.appRegRequireDescription && description.trim().length === 0)
      valid = false;
    if (
      settings.appRegRequireServiceManagementReference &&
      serviceManagementReference.trim().length === 0
    )
      valid = false;
    if (!requiredTagsFilled) valid = false;
    // Even if fields are not required, purpose must have at least some value
    if (purpose.trim().length === 0) valid = false;
    return valid;
  }, [
    purpose,
    description,
    serviceManagementReference,
    selectedOwners,
    requiredTagsFilled,
    settings.appRegRequirePurpose,
    settings.appRegRequireOwner,
    settings.appRegRequireDescription,
    settings.appRegRequireServiceManagementReference,
  ]);

  const handleSelectOwner = (owner: OwnerCandidate) => {
    if (!selectedOwners.some((o) => o.id === owner.id)) {
      setSelectedOwners((prev) => [...prev, owner]);
    }
    clearOwnerSearch();
  };

  const handleRemoveOwner = (ownerId: string) => {
    setSelectedOwners((prev) => prev.filter((o) => o.id !== ownerId));
  };

  const handleAddOptionalTag = () => {
    setOptionalTags((prev) => [...prev, { key: "", value: "" }]);
  };

  const handleUpdateOptionalTag = (
    index: number,
    field: "key" | "value",
    value: string
  ) => {
    setOptionalTags((prev) =>
      prev.map((t, i) => (i === index ? { ...t, [field]: value } : t))
    );
  };

  const handleRemoveOptionalTag = (index: number) => {
    setOptionalTags((prev) => prev.filter((_, i) => i !== index));
  };

  const handleSubmit = () => {
    // Merge required tags + optional tags
    const allTags: { key: string; value: string }[] = [
      ...settings.appRegRequiredTags
        .filter((t) => t.key.trim())
        .map((t) => ({
          key: t.key,
          value: requiredTagValues[t.key] ?? "",
        })),
      ...optionalTags.filter((t) => t.key.trim()),
    ];

    onConfirm({
      purpose: purpose.trim(),
      description: description.trim(),
      owners: selectedOwners,
      tags: allTags,
      serviceManagementReference: serviceManagementReference.trim(),
    });
  };

  const handleOpenChange = (isOpen: boolean) => {
    if (!isOpen) {
      setPurpose("");
      setDescription("");
      setServiceManagementReference("");
      setSelectedOwners([]);
      setOptionalTags([]);
      setRequiredTagValues({});
      clearOwnerSearch();
    }
    onOpenChange(isOpen);
  };

  const hasRequiredTags = settings.appRegRequiredTags.some((t) =>
    t.key.trim()
  );

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent className="max-w-lg max-h-[90vh]">
        <DialogHeader>
          <DialogTitle>Create App Registration</DialogTitle>
          <DialogDescription>
            Register a new application in Entra ID. The owners will receive a
            notification email with the application details and a link to the
            Entra Portal.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          {/* Purpose (displayName) */}
          <div className="space-y-1.5">
            <Label>
              Purpose{" "}
              {settings.appRegRequirePurpose && (
                <span className="text-red-500">*</span>
              )}
            </Label>
            <Input
              value={purpose}
              onChange={(e) => setPurpose(e.target.value)}
              placeholder="e.g., SAP Integration Service, HR Data Sync"
            />
            <p className="text-xs text-muted-foreground">
              A short, descriptive name for the application. This becomes the
              display name in Entra ID.
            </p>
          </div>

          {/* Owner search */}
          <div className="space-y-1.5">
            <Label>
              Owner{" "}
              {settings.appRegRequireOwner && (
                <span className="text-red-500">*</span>
              )}
            </Label>

            {selectedOwners.length > 0 && (
              <div className="flex flex-wrap gap-1.5">
                {selectedOwners.map((owner) => (
                  <Badge
                    key={owner.id}
                    variant="secondary"
                    className="gap-1 pr-1"
                  >
                    {owner.displayName}
                    <button
                      onClick={() => handleRemoveOwner(owner.id)}
                      className="ml-0.5 rounded-sm p-0.5 hover:bg-muted"
                      aria-label={`Remove ${owner.displayName}`}
                    >
                      <X className="h-3 w-3" />
                    </button>
                  </Badge>
                ))}
              </div>
            )}

            <div className="relative">
              <Search className="absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
              <Input
                value={ownerQuery}
                onChange={(e) => setOwnerQuery(e.target.value)}
                placeholder="Search users by name…"
                className="pl-8"
              />
              {isSearching && (
                <Loader2 className="absolute right-2.5 top-2.5 h-4 w-4 animate-spin text-muted-foreground" />
              )}
            </div>

            {ownerResults.length > 0 && (
              <div className="rounded-md border bg-popover shadow-md max-h-40 overflow-y-auto">
                {ownerResults.map((user) => {
                  const alreadySelected = selectedOwners.some(
                    (o) => o.id === user.id
                  );
                  return (
                    <button
                      key={user.id}
                      className="flex w-full items-center gap-2 px-3 py-2 text-left text-sm hover:bg-muted disabled:opacity-50"
                      onClick={() => handleSelectOwner(user)}
                      disabled={alreadySelected}
                    >
                      <div className="min-w-0 flex-1">
                        <p className="font-medium truncate">
                          {user.displayName}
                        </p>
                        <p className="text-xs text-muted-foreground truncate">
                          {user.userPrincipalName}
                        </p>
                      </div>
                      {alreadySelected && (
                        <Badge variant="outline" className="text-xs shrink-0">
                          Added
                        </Badge>
                      )}
                    </button>
                  );
                })}
              </div>
            )}

            <p className="text-xs text-muted-foreground">
              The owner is responsible for managing credentials, permissions,
              and the lifecycle of the application.
            </p>
          </div>

          {/* Description */}
          <div className="space-y-1.5">
            <Label>
              Description{" "}
              {settings.appRegRequireDescription && (
                <span className="text-red-500">*</span>
              )}
            </Label>
            <Textarea
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="What does this application do? Which systems does it integrate with? What data does it access?"
              rows={3}
            />
          </div>

          {/* Service management reference (CMDB) */}
          <div className="space-y-1.5">
            <Label htmlFor="create-app-smr">
              Service Management Reference{" "}
              {settings.appRegRequireServiceManagementReference && (
                <span className="text-red-500">*</span>
              )}
            </Label>
            <Input
              id="create-app-smr"
              value={serviceManagementReference}
              onChange={(e) => setServiceManagementReference(e.target.value)}
              maxLength={SERVICE_MANAGEMENT_REFERENCE_MAX_LENGTH}
              placeholder="CMDB ID or https:// link"
            />
            <p className="text-xs text-muted-foreground">
              The application's entry in your service or asset management
              database, so it keeps a team contact when owners leave.
            </p>
          </div>

          {/* Required tags (from governance settings — not removable) */}
          {hasRequiredTags && (
            <div className="space-y-2">
              <Label>
                Required Tags <span className="text-red-500">*</span>
              </Label>
              {settings.appRegRequiredTags
                .filter((t) => t.key.trim())
                .map((tagDef) => (
                  <div
                    key={tagDef.key}
                    className="flex items-center gap-2 rounded-md border border-amber-200 bg-amber-50/50 p-2 dark:border-amber-800 dark:bg-amber-900/10"
                  >
                    <Label className="w-32 shrink-0 text-xs font-medium">
                      {tagDef.key}
                    </Label>
                    {tagDef.allowedValues.length > 0 ? (
                      <Select
                        value={requiredTagValues[tagDef.key] ?? ""}
                        onValueChange={(v) =>
                          setRequiredTagValues((prev) => ({
                            ...prev,
                            [tagDef.key]: v,
                          }))
                        }
                      >
                        <SelectTrigger className="flex-1">
                          <SelectValue
                            placeholder={`Select ${tagDef.key}…`}
                          />
                        </SelectTrigger>
                        <SelectContent>
                          {tagDef.allowedValues.map((val) => (
                            <SelectItem key={val} value={val}>
                              {val}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    ) : (
                      <Input
                        value={requiredTagValues[tagDef.key] ?? ""}
                        onChange={(e) =>
                          setRequiredTagValues((prev) => ({
                            ...prev,
                            [tagDef.key]: e.target.value,
                          }))
                        }
                        placeholder={`Enter ${tagDef.key}…`}
                        className="flex-1"
                      />
                    )}
                  </div>
                ))}
            </div>
          )}

          {/* Optional tags (user-defined, removable) */}
          <div className="space-y-1.5">
            <div className="flex items-center justify-between">
              <Label>Additional Tags (optional)</Label>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={handleAddOptionalTag}
              >
                <Plus className="mr-1 h-3.5 w-3.5" />
                Add Tag
              </Button>
            </div>

            {optionalTags.length > 0 && (
              <div className="space-y-2">
                {optionalTags.map((tag, i) => (
                  <div key={i} className="flex items-center gap-2">
                    <Input
                      value={tag.key}
                      onChange={(e) =>
                        handleUpdateOptionalTag(i, "key", e.target.value)
                      }
                      placeholder="Key (e.g., team)"
                      className="flex-1"
                    />
                    <Input
                      value={tag.value}
                      onChange={(e) =>
                        handleUpdateOptionalTag(i, "value", e.target.value)
                      }
                      placeholder="Value (e.g., platform-engineering)"
                      className="flex-1"
                    />
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      className="h-8 w-8 shrink-0"
                      onClick={() => handleRemoveOptionalTag(i)}
                      aria-label="Remove tag"
                    >
                      <X className="h-3.5 w-3.5" />
                    </Button>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>

        <DialogFooter>
          <Button
            variant="outline"
            onClick={() => handleOpenChange(false)}
            disabled={isPending}
          >
            Cancel
          </Button>
          <DisabledReason reason={configHold}>
            <Button
              onClick={handleSubmit}
              disabled={!canSubmit || isPending || configHold !== null}
            >
              {isPending ? (
                <>
                  <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />
                  Creating…
                </>
              ) : (
                "Create App Registration"
              )}
            </Button>
          </DisabledReason>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

import { useState } from "react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { TIER_BADGE, TIER_LABEL_SHORT } from "@/lib/tiers";
import { ShieldCheck, AlertTriangle, Pencil } from "lucide-react";
import { GroupWhereUsedPanel } from "@/components/groups/GroupWhereUsedPanel";
import { useGroupActions } from "@/hooks/useGroupActions";
import { getErrorMessage } from "@/lib/errors";
import type { EnrichedGroup } from "@/hooks/useGroups";

interface GroupExpandedDetailProps {
  group: EnrichedGroup;
  /** Cache patch after a successful description save (no table refetch) */
  onDescriptionUpdated: (groupId: string, description: string | null) => void;
}

/** One labeled value in the detail grid */
function DetailField({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <span className="text-xs font-medium text-muted-foreground">{label}</span>
      <div className="text-sm">{children}</div>
    </div>
  );
}

/** Format an ISO timestamp as a local date, or a dash when absent */
function formatDate(value: string | null): string {
  if (!value) return "—";
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? date.toLocaleDateString() : "—";
}

/**
 * Inline editor for the group description — the mandatory-field push:
 * a missing description is a governance signal, so the fix is one click
 * away. Hidden for synced groups (their description is managed on-prem).
 */
function DescriptionEditor({
  group,
  onDescriptionUpdated,
}: GroupExpandedDetailProps) {
  const { updateDescription } = useGroupActions();
  const [isEditing, setIsEditing] = useState(false);
  const [draft, setDraft] = useState(group.description ?? "");
  const [isSaving, setIsSaving] = useState(false);

  const canEdit = !group.onPremisesSyncEnabled;

  const handleSave = async () => {
    setIsSaving(true);
    try {
      await updateDescription(group.id, draft, group.isAssignableToRole);
      onDescriptionUpdated(group.id, draft.trim() || null);
      toast.success("Description updated.");
      setIsEditing(false);
    } catch (err) {
      toast.error(getErrorMessage(err));
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <div>
      <div className="flex items-center gap-2">
        <span className="text-xs font-medium text-muted-foreground">Description</span>
        {canEdit && !isEditing && (
          <Button
            variant="ghost"
            size="sm"
            className="h-6 px-2 text-xs"
            onClick={() => {
              setDraft(group.description ?? "");
              setIsEditing(true);
            }}
          >
            <Pencil className="mr-1 h-3 w-3" />
            {group.description ? "Edit" : "Add description"}
          </Button>
        )}
      </div>
      {isEditing ? (
        <div className="mt-1 space-y-2">
          <Textarea
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            placeholder="e.g. Created: 2026-08-14 | Ticket: CHG-000123 | Owner team: Identity Operations"
            rows={2}
            className="text-sm"
            disabled={isSaving}
          />
          <div className="flex gap-2">
            <Button size="sm" onClick={handleSave} disabled={isSaving}>
              {isSaving ? "Saving…" : "Save"}
            </Button>
            <Button
              variant="outline"
              size="sm"
              onClick={() => setIsEditing(false)}
              disabled={isSaving}
            >
              Cancel
            </Button>
          </div>
        </div>
      ) : group.description ? (
        <p className="text-sm text-muted-foreground">{group.description}</p>
      ) : (
        <p className="text-sm italic text-muted-foreground">
          No description — a mandatory field for every group.
        </p>
      )}
    </div>
  );
}

/**
 * Expanded row content: group overview (mail, visibility, dynamic rule,
 * lifecycle dates, licensing), plus parsed naming details for managed
 * (grp-*) groups.
 */
export function GroupExpandedDetail({
  group,
  onDescriptionUpdated,
}: GroupExpandedDetailProps) {
  const { parsed } = group;

  return (
    <div className="space-y-4 bg-muted/30 px-6 py-4">
      {/* ── Overview ──────────────────────────────────────────────── */}
      <div className="grid grid-cols-2 gap-x-6 gap-y-2 sm:grid-cols-3 lg:grid-cols-4">
        {group.mail && <DetailField label="Mail">{group.mail}</DetailField>}
        <DetailField label="Mail Nickname">
          <span className="font-mono text-xs">{group.mailNickname || "—"}</span>
        </DetailField>
        {group.visibility && (
          <DetailField label="Visibility">{group.visibility}</DetailField>
        )}
        <DetailField label="Created">{formatDate(group.createdDateTime)}</DetailField>
        {group.expirationDateTime && (
          <DetailField label="Expires">{formatDate(group.expirationDateTime)}</DetailField>
        )}
        {group.renewedDateTime && (
          <DetailField label="Last Renewed">{formatDate(group.renewedDateTime)}</DetailField>
        )}
        {group.assignedLicenses.length > 0 && (
          <DetailField label="Assigned Licenses">
            {group.assignedLicenses.length} SKU
            {group.assignedLicenses.length === 1 ? "" : "s"} (group-based licensing)
          </DetailField>
        )}
        {group.onPremisesSyncEnabled && (
          <DetailField label="Source">On-premises AD (read-only in cloud)</DetailField>
        )}
      </div>

      {/* Dynamic membership rule — with a loud hint when processing is paused */}
      {group.membershipRule && (
        <div>
          <span className="text-xs font-medium text-muted-foreground">
            Dynamic Membership Rule
            {group.membershipRuleProcessingState &&
              ` (${group.membershipRuleProcessingState})`}
          </span>
          <p className="break-all font-mono text-xs">{group.membershipRule}</p>
          {group.membershipRuleProcessingState === "Paused" && (
            <p className="mt-1 text-xs text-red-600 dark:text-red-400">
              <AlertTriangle className="mr-1 inline h-3.5 w-3.5" />
              Rule processing is paused — memberships are not being updated.
            </p>
          )}
        </div>
      )}

      {/* ── Naming convention (managed groups only) ───────────────── */}
      {group.isManaged && (
        <div className="space-y-3 border-t pt-3">
          <div className="flex items-center gap-2">
            {parsed.valid ? (
              <>
                <ShieldCheck className="h-4 w-4 text-green-600" />
                <span className="text-sm text-green-700 dark:text-green-400">
                  Naming convention valid
                </span>
              </>
            ) : (
              <>
                <AlertTriangle className="h-4 w-4 text-amber-500" />
                <span className="text-sm text-amber-700 dark:text-amber-400">
                  Naming convention warnings
                </span>
              </>
            )}
          </div>

          <div className="grid grid-cols-2 gap-x-6 gap-y-2 text-sm sm:grid-cols-3">
            <DetailField label="Family">{parsed.family ?? "—"}</DetailField>
            {parsed.tier && (
              <DetailField label="Tier">
                <Badge className={`${TIER_BADGE[parsed.tier]} text-xs`}>
                  {TIER_LABEL_SHORT[parsed.tier]}
                </Badge>
              </DetailField>
            )}
            {parsed.scope && (
              <DetailField label="Scope">
                <span className="font-mono text-xs">{parsed.scope}</span>
              </DetailField>
            )}
            {parsed.roleName && (
              <DetailField label="Role">
                <span className="font-mono text-xs">{parsed.roleName}</span>
              </DetailField>
            )}
            {parsed.suffix && (
              <DetailField label="Suffix">
                <span className="font-mono text-xs">{parsed.suffix}</span>
              </DetailField>
            )}
          </div>

          {parsed.violations.length > 0 && (
            <div className="space-y-1 rounded-md border border-amber-200 bg-amber-50/50 p-2 dark:border-amber-800 dark:bg-amber-900/10">
              <p className="text-xs font-medium text-amber-800 dark:text-amber-300">Validation Notes</p>
              {parsed.violations.map((v, i) => (
                <p
                  key={i}
                  className={
                    v.severity === "error"
                      ? "text-xs text-destructive"
                      : "text-xs text-amber-700 dark:text-amber-400"
                  }
                >
                  • {v.message}
                </p>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Description — editable inline for cloud groups */}
      <DescriptionEditor group={group} onDescriptionUpdated={onDescriptionUpdated} />

      {/* ── Where used — mounts (and therefore fetches) only when the row
             is expanded; results are session-cached per group ─────────── */}
      <div className="border-t pt-3">
        <GroupWhereUsedPanel groupId={group.id} />
      </div>
    </div>
  );
}


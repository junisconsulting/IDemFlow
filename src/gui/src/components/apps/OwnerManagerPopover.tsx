import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { AssignPopover } from "@/components/shared/AssignPopover";
import type { OwnerCandidate } from "@/hooks/useOwnerSearch";
import { useOwnerActions } from "@/hooks/useOwnerActions";
import type { OwnedResourceType } from "@/hooks/useOwnerActions";
import type { AppOwner } from "@/types/appRegistration";

interface OwnerManagerPopoverProps {
  /** "application" (app registrations), "servicePrincipal" (enterprise apps), or "group" */
  resourceType: OwnedResourceType;
  /** The directory object id of the parent resource */
  resourceId: string;
  /** Human-readable name of the parent resource (shown in the popover header) */
  resourceName: string;
  /** Current owners (from the already-loaded resource data) */
  owners: AppOwner[];
  /**
   * Called with the new owner list after a successful add or remove.
   * The parent patches its cached data in place — no full table refetch.
   */
  onOwnersUpdated: (newOwners: AppOwner[]) => void;
  /** Additional Graph scopes for the mutation (e.g. RoleManagement.ReadWrite.Directory
   *  for owner changes on role-assignable groups). */
  extraScopes?: string[];
}

/**
 * Popover for managing owners on an app registration, enterprise
 * application, or group — a thin domain wrapper around the shared
 * AssignPopover shell.
 *
 * The trigger replaces the previous static owners cell — it shows the first
 * owner's name with a "+N" suffix when there are multiple, or a "No Owner"
 * badge when empty.
 */
export function OwnerManagerPopover({
  resourceType,
  resourceId,
  resourceName,
  owners,
  onOwnersUpdated,
  extraScopes,
}: OwnerManagerPopoverProps) {
  const { addOwner, removeOwner } = useOwnerActions();

  /**
   * Add a user as an owner. On success we build the new AppOwner entry from
   * the search candidate (no extra Graph call needed — we already have the
   * id/displayName/UPN) and hand the updated list up to the parent, which
   * patches its cached data in place.
   */
  const handleAdd = async (candidate: OwnerCandidate) => {
    try {
      await addOwner(resourceType, resourceId, candidate.id, extraScopes);
      const newOwner: AppOwner = {
        id: candidate.id,
        displayName: candidate.displayName,
        userPrincipalName: candidate.userPrincipalName,
      };
      onOwnersUpdated([...owners, newOwner]);
      toast.success(`Added ${candidate.displayName} as owner of "${resourceName}"`);
      return true;
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to add owner.");
      return false;
    }
  };

  /**
   * Remove an owner. On success we filter the owner out of the current list
   * and hand the updated list up to the parent for an in-place cache patch.
   */
  const handleRemove = async (owner: { id: string; displayName: string }) => {
    try {
      await removeOwner(resourceType, resourceId, owner.id, extraScopes);
      onOwnersUpdated(owners.filter((o) => o.id !== owner.id));
      toast.success(`Removed ${owner.displayName} from "${resourceName}"`);
      return true;
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to remove owner.");
      return false;
    }
  };

  return (
    <AssignPopover
      headerLabel="Owners"
      targetName={resourceName}
      triggerAriaLabel={`Manage owners of ${resourceName}`}
      trigger={
        owners.length > 0 ? (
          <span className="cursor-pointer text-sm">
            {owners[0].displayName}
            {owners.length > 1 && (
              <span className="text-xs text-muted-foreground">
                {" "}
                +{owners.length - 1}
              </span>
            )}
          </span>
        ) : (
          <Badge
            variant="outline"
            className="cursor-pointer text-xs bg-amber-100 text-amber-700 border-amber-200 hover:bg-amber-200"
          >
            No Owner
          </Badge>
        )
      }
      assigned={owners}
      emptyAssignedText="No owners assigned."
      addLabel="Add owner"
      noMatchesText="All matching users are already owners."
      onAdd={handleAdd}
      onRemove={handleRemove}
    />
  );
}

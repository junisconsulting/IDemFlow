import { Badge } from "@/components/ui/badge";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { tierText } from "@/lib/tiers";
import type { AppPermission } from "@/types/appRegistration";

interface PermissionBadgeProps {
  permission: AppPermission;
}

/**
 * Renders a single permission as a badge, red and marked "!!" for T0, amber
 * and "!" for T1. The tooltip names the tier of an application permission —
 * "Unclassified" and "Unknown" included, so an uncoloured badge never reads
 * as harmless.
 */
export function PermissionBadge({ permission }: PermissionBadgeProps) {
  const { tier } = permission;

  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Badge
          variant="outline"
          className={`text-xs font-mono whitespace-nowrap ${
            tier === "t0"
              ? "bg-red-100 text-red-800 border-red-200 hover:bg-red-200"
              : tier === "t1"
                ? "bg-amber-100 text-amber-800 border-amber-200 hover:bg-amber-200"
                : ""
          }`}
        >
          {tier === "t0" && "!! "}
          {tier === "t1" && "! "}
          {permission.name}
        </Badge>
      </TooltipTrigger>
      <TooltipContent>
        {permission.type === "Application" && (
          <p className="font-semibold">Tier: {tierText(permission.tier)}</p>
        )}
        <p>
          {permission.type} &middot; {permission.resourceDisplayName}
        </p>
      </TooltipContent>
    </Tooltip>
  );
}

import type { ReactElement } from "react";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";

/**
 * Shows why a control is disabled. With a reason, the (already disabled)
 * child is wrapped in a focusable span, because browsers dispatch no hover
 * events to a disabled button; without one the child renders unchanged.
 * Same pattern as the DomainDriftBanner and ApiPermissionsSheet actions.
 */
export function DisabledReason({
  reason,
  children,
}: {
  reason: string | null;
  children: ReactElement;
}) {
  if (!reason) return children;
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span tabIndex={0} className="inline-flex">
          {children}
        </span>
      </TooltipTrigger>
      <TooltipContent className="max-w-xs">{reason}</TooltipContent>
    </Tooltip>
  );
}

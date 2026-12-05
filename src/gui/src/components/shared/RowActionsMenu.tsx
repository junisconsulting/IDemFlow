/**
 * The row-actions ("three dots") menu shared by every domain list page.
 *
 * Before this existed, five pages hand-rolled the same DropdownMenu and had
 * drifted apart on styling, wording, accessibility and ordering. Everything
 * that used to differ per page is decided here instead:
 *
 * - Destructive items use the shadcn `variant="destructive"` prop, which also
 *   recolours the icon. Never a hand-rolled `text-red-600` / `text-destructive`.
 * - The trigger stops row-click propagation, carries an aria-label naming the
 *   row, and swaps to a spinner while that row has an action in flight.
 * - Navigation / utility items (Open in Entra Portal, Copy object ID) come
 *   LAST, so the destructive items are never adjacent to the menu edge the
 *   cursor lands on.
 * - A disabled item must say why. `disabledReason` is the only way to disable
 *   one, because a greyed-out row action with no explanation is the single
 *   most common "why can't I do this?" support question.
 *
 * The menu emits intent only — it never owns a confirmation dialog. Pages keep
 * their dialogs as singletons driven by a `{ target, mode }` state pair, which
 * is what the lifecycle dialogs already do.
 */

import { MoreHorizontal, Loader2 } from "lucide-react";
import type { LucideIcon } from "lucide-react";

import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";

export interface RowAction {
  /** Stable key — also used as the React key */
  id: string;
  /** Verb first, no entity noun ("Delete", not "Delete Group") — the row
   *  already names the entity. */
  label: string;
  icon: LucideIcon;
  /** Action items. Omit for a link item and pass `href` instead. */
  onSelect?: () => void;
  /** Link items render as an <a target="_blank"> (the Users / Apps idiom) */
  href?: string;
  /** Red styling — reserved for actions that destroy or revoke */
  destructive?: boolean;
  /** Why the item is unavailable. Passing this disables the item; there is
   *  deliberately no way to disable one without a reason. */
  disabledReason?: string;
  /** Draws a separator ABOVE this item */
  separatorBefore?: boolean;
}

interface RowActionsMenuProps {
  actions: RowAction[];
  /** The row's display name — used for the trigger's accessible name */
  label: string;
  /** True while this row has an action in flight */
  isPending?: boolean;
}

/** Per-row dropdown menu. See the module comment for the conventions it owns. */
export function RowActionsMenu({
  actions,
  label,
  isPending,
}: RowActionsMenuProps) {
  if (actions.length === 0) return null;

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild disabled={isPending}>
        <Button
          variant="ghost"
          size="icon"
          className="h-8 w-8"
          // The row itself is clickable (expand) — a menu click must not toggle it
          onClick={(e) => e.stopPropagation()}
          disabled={isPending}
          aria-label={
            isPending ? `Action in progress for ${label}` : `Actions for ${label}`
          }
        >
          {isPending ? (
            <Loader2 className="h-4 w-4 animate-spin" />
          ) : (
            <MoreHorizontal className="h-4 w-4" />
          )}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        {/* flatMap, not a wrapper element: Radix drives arrow-key navigation
            and typeahead off the menu's own children, so a <div> around an
            item would take it out of that set. */}
        {actions.flatMap((action) => {
          const Icon = action.icon;
          const variant = action.destructive ? "destructive" : "default";

          const isDisabled = Boolean(action.disabledReason);

          // A disabled link renders as a plain disabled item: an <a> inside
          // asChild keeps its href and stays clickable, so `disabled` alone
          // would not actually stop the navigation.
          const item =
            action.href && !isDisabled ? (
              <DropdownMenuItem key={action.id} variant={variant} asChild>
                <a href={action.href} target="_blank" rel="noopener noreferrer">
                  <Icon className="mr-2 h-4 w-4" />
                  {action.label}
                </a>
              </DropdownMenuItem>
            ) : (
              <DropdownMenuItem
                key={action.id}
                variant={variant}
                disabled={isDisabled}
                onClick={action.onSelect}
              >
                <Icon className="mr-2 h-4 w-4" />
                {action.label}
              </DropdownMenuItem>
            );

          // A disabled DropdownMenuItem swallows pointer events, so the
          // tooltip has to wrap it in a span that still receives them.
          const rendered = action.disabledReason ? (
            <Tooltip key={action.id}>
              <TooltipTrigger asChild>
                <span className="block">{item}</span>
              </TooltipTrigger>
              <TooltipContent side="left">{action.disabledReason}</TooltipContent>
            </Tooltip>
          ) : (
            item
          );

          return action.separatorBefore
            ? [
                <DropdownMenuSeparator key={`${action.id}-separator`} />,
                rendered,
              ]
            : [rendered];
        })}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/**
 * "Application type" selector of the Enterprise Apps page. It decides which
 * service principals are LOADED, not just shown (ADR 0006), which is why it
 * is not a column filter. Unchecking every type means all types.
 */
import { ChevronDown } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { APP_TYPES, appTypeLabel, type AppType } from "@/lib/apps/appType";

interface AppTypeSelectorProps {
  selection: readonly AppType[];
  onChange: (selection: AppType[]) => void;
}

/** Multi-select dropdown over the four app types, each with its explanation. */
export function AppTypeSelector({ selection, onChange }: AppTypeSelectorProps) {
  const summary = selection.length === 0 ? "All types" : selection.map(appTypeLabel).join(", ");

  /** Toggle one type, keeping the selector's display order. */
  function toggle(type: AppType) {
    const next = selection.includes(type) ? selection.filter((t) => t !== type) : [...selection, type];
    onChange(APP_TYPES.map((t) => t.value).filter((t) => next.includes(t)));
  }

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="outline" size="sm" className="h-9 shrink-0">
          Application type: <span className="ml-1 font-semibold">{summary}</span>
          <ChevronDown className="ml-2 h-4 w-4" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-80">
        {APP_TYPES.map((type) => (
          <DropdownMenuCheckboxItem
            key={type.value}
            checked={selection.includes(type.value)}
            // Keep the menu open so several types can be picked in one go.
            onSelect={(e) => e.preventDefault()}
            onCheckedChange={() => toggle(type.value)}
          >
            <div>
              <div>{type.label}</div>
              <div className="text-xs text-muted-foreground">{type.description}</div>
            </div>
          </DropdownMenuCheckboxItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

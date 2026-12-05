import { useMemo, useState } from "react";
import { Search } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { TierBadge } from "@/components/tiering/TierBadge";
import type { Tier } from "@/lib/tiers";

export interface ChecklistItem {
  id: string;
  label: string;
  /** null = no tier to show (unclassified or not tiered at all). */
  tier: Tier | null;
  /** A muted badge after the label, e.g. "Custom" for a custom role. */
  note?: string;
}

interface RightsChecklistProps {
  items: ChecklistItem[];
  selected: ReadonlySet<string>;
  onChange: (next: Set<string>) => void;
  /** One-click selections, e.g. "T0". A preset ADDS its ids to the selection. */
  presets: { label: string; ids: string[] }[];
  filterPlaceholder: string;
  emptyText: string;
  /** Monospace labels — permission names, not role names. */
  mono?: boolean;
}

/**
 * A filterable multi-select of rights (API permissions or directory roles).
 *
 * The lists are long — Microsoft Graph publishes about 940 permission names —
 * so the filter narrows what is shown without touching the selection.
 */
export function RightsChecklist({
  items,
  selected,
  onChange,
  presets,
  filterPlaceholder,
  emptyText,
  mono = false,
}: RightsChecklistProps) {
  const [filter, setFilter] = useState("");
  const visible = useMemo(() => {
    const needle = filter.trim().toLowerCase();
    return needle ? items.filter((i) => i.label.toLowerCase().includes(needle)) : items;
  }, [items, filter]);

  const toggle = (id: string) => {
    const next = new Set(selected);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    onChange(next);
  };

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative w-72">
          <Search className="absolute top-2.5 left-2.5 h-4 w-4 text-muted-foreground" />
          <Input
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            placeholder={filterPlaceholder}
            className="pl-8"
          />
        </div>
        {presets.map((preset) => (
          <Button
            key={preset.label}
            variant="outline"
            size="sm"
            disabled={preset.ids.length === 0}
            title={
              preset.ids.length === 0
                ? `Nothing in this list is classified ${preset.label}`
                : `Select all ${preset.ids.length} entries classified ${preset.label}`
            }
            onClick={() => onChange(new Set([...selected, ...preset.ids]))}
          >
            {preset.label}
          </Button>
        ))}
        <Button variant="ghost" size="sm" disabled={selected.size === 0} onClick={() => onChange(new Set())}>
          Clear
        </Button>
        <span className="text-xs text-muted-foreground">{selected.size} selected</span>
      </div>

      <div className="max-h-72 space-y-0.5 overflow-y-auto rounded-md border p-1">
        {visible.length === 0 && (
          <p className="p-3 text-sm text-muted-foreground">
            {filter ? "Nothing matches that filter." : emptyText}
          </p>
        )}
        {visible.map((item) => (
          <label
            key={item.id}
            className="flex cursor-pointer items-center gap-2 rounded px-2 py-1 hover:bg-muted/50"
          >
            <Checkbox checked={selected.has(item.id)} onCheckedChange={() => toggle(item.id)} />
            <span className={mono ? "font-mono text-sm" : "text-sm"}>{item.label}</span>
            {item.tier !== null && <TierBadge tier={item.tier} />}
            {item.note && (
              <Badge variant="outline" className="text-muted-foreground">
                {item.note}
              </Badge>
            )}
          </label>
        ))}
      </div>
    </div>
  );
}

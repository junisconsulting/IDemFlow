import { useMemo } from "react";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { useActivePostures } from "@/hooks/useActivePostures";
import { usePostureOverrides } from "@/hooks/usePostureOverrides";
import { countOverrideLeaves } from "@/lib/baselines/postureOverrides";
import type { BaselineCategory } from "@/types/baselines";

interface BaselineCategoryListProps {
  categories: ReadonlyArray<BaselineCategory>;
  selectedId: string;
  onSelect: (id: string) => void;
}

const TIER_LABELS: Record<"T0" | "T1" | "T2", string> = {
  T0: "Tier 0 — Control plane",
  T1: "Tier 1 — Management plane",
  T2: "Tier 2 — Workload plane",
};

export function BaselineCategoryList({
  categories,
  selectedId,
  onSelect,
}: BaselineCategoryListProps) {
  const { activePostureIds } = useActivePostures();
  const { getOverridesForPosture } = usePostureOverrides();

  const grouped = useMemo(
    () => ({
      T0: categories.filter((c) => c.tier === "T0"),
      T1: categories.filter((c) => c.tier === "T1"),
      T2: categories.filter((c) => c.tier === "T2"),
    }),
    [categories],
  );

  return (
    <Card className="border border-border overflow-hidden">
      {(["T0", "T1", "T2"] as const).map((tier) => {
        const items = grouped[tier];
        if (items.length === 0) return null;

        return (
          <div key={tier}>
            {/* Tier header */}
            <div className="px-3 py-1.5 text-xs font-semibold border-b bg-muted/50">
              {TIER_LABELS[tier]}
              <span className="ml-2 text-muted-foreground">
                ({items.length})
              </span>
            </div>

            {/* Category rows */}
            {items.map((category) => {
              const activePostureId =
                activePostureIds[category.id] ?? category.defaultPostureId;
              const activePosture =
                category.postures.find((p) => p.id === activePostureId) ??
                category.postures[0];

              const overrideCount = useMemo(
                () =>
                  countOverrideLeaves(
                    getOverridesForPosture(category.id, activePosture.id),
                  ),
                [activePosture.id],
              );

              const isSelected = category.id === selectedId;

              return (
                <button
                  key={category.id}
                  onClick={() => onSelect(category.id)}
                  className={`w-full text-left px-3 py-3 border-b border-border border-l-2 transition-colors flex flex-col gap-1 ${
                    isSelected
                      ? "bg-primary/10 border-l-primary"
                      : "hover:bg-muted/50 border-l-transparent"
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex-1 min-w-0">
                      <div className="text-sm font-medium truncate">
                        {category.displayName}
                      </div>
                      <div className="text-xs text-muted-foreground truncate">
                        {activePosture.displayName}
                      </div>
                    </div>
                    {overrideCount > 0 && (
                      <Badge
                        variant="outline"
                        className="border-amber-300 bg-amber-50 text-[10px] text-amber-800 dark:border-amber-900 dark:bg-amber-950/30 dark:text-amber-300 shrink-0"
                      >
                        {overrideCount}
                      </Badge>
                    )}
                  </div>
                </button>
              );
            })}
          </div>
        );
      })}
    </Card>
  );
}

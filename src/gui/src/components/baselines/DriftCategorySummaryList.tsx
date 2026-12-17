import { useMemo } from "react";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { DriftSeverityBadge } from "@/components/baselines/DriftSeverityBadge";
import { classifyDrift, severityRank } from "@/lib/baselines/driftSeverity";
import { CATEGORY_BY_ID } from "@/lib/baselines/postureCatalog";
import type { UnifiedCategoryDriftEntry } from "@/hooks/useUnifiedDriftStatus";

interface DriftCategorySummaryListProps {
  entries: UnifiedCategoryDriftEntry[];
  selectedId: string | null;
  onSelect: (id: string) => void;
}

export function DriftCategorySummaryList({
  entries,
  selectedId,
  onSelect,
}: DriftCategorySummaryListProps) {
  return (
    <Card className="border border-border overflow-hidden">
      {entries.map((entry) => {
        const category =
          entry.result?.category ?? CATEGORY_BY_ID[entry.categoryId];
        const isSelected = entry.categoryId === selectedId;

        // Bucket resources by status
        const counts = useMemo(() => {
          if (!entry.result) {
            return { drifts: 0, matches: 0, error: 0, missing: 0 };
          }
          const result = { drifts: 0, matches: 0, error: 0, missing: 0 };
          for (const r of entry.result.resources) {
            if (r.status === "drifts") result.drifts++;
            else if (r.status === "matches") result.matches++;
            else if (r.status === "error" && !r.licenseRequired) result.error++;
            else if (r.status === "missing") result.missing++;
          }
          return result;
        }, [entry]);

        // Worst severity across drifted resources
        const worstSeverity = useMemo(() => {
          if (!entry.result || counts.drifts === 0) return null;

          let worst: ReturnType<typeof classifyDrift> | null = null;
          let worstRank = -1;

          for (const resource of entry.result.resources) {
            if (resource.status !== "drifts") continue;
            const cls = classifyDrift(
              resource.resource.resourceType,
              resource.driftedProperties,
            );
            const rank = severityRank(cls.severity);
            if (rank > worstRank) {
              worstRank = rank;
              worst = cls;
            }
          }
          return worst;
        }, [entry, counts]);

        // Border color based on status: green if all match, red/amber/blue by severity if drifts, amber if error
        let borderColor = "border-l-gray-300";
        if (!entry.result) {
          borderColor = "border-l-amber-500"; // Error state
        } else if (counts.drifts === 0 && counts.error === 0) {
          borderColor = "border-l-emerald-500"; // All match
        } else if (counts.drifts > 0 && worstSeverity) {
          // Color by worst severity
          if (
            worstSeverity.severity === "critical" ||
            worstSeverity.severity === "high"
          ) {
            borderColor = "border-l-red-500";
          } else if (worstSeverity.severity === "medium") {
            borderColor = "border-l-amber-500";
          } else {
            borderColor = "border-l-blue-500"; // low
          }
        } else if (counts.error > 0) {
          borderColor = "border-l-amber-500";
        }

        return (
          <button
            key={entry.categoryId}
            onClick={() => onSelect(entry.categoryId)}
            className={`w-full text-left px-3 py-3 border-b border-border border-l-2 transition-colors flex flex-col gap-2 ${
              isSelected
                ? "bg-primary/10 border-l-primary"
                : `hover:bg-muted/50 ${borderColor}`
            }`}
          >
            <div className="text-sm font-medium truncate">
              {category?.displayName ?? entry.categoryId}
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              {/* Error state */}
              {!entry.result && (
                <Badge
                  variant="outline"
                  className="border-amber-300 bg-amber-50 text-[10px] text-amber-800 dark:border-amber-900 dark:bg-amber-950/30 dark:text-amber-300"
                >
                  Error
                </Badge>
              )}

              {/* Drifts */}
              {entry.result && counts.drifts > 0 && worstSeverity && (
                <DriftSeverityBadge
                  severity={worstSeverity.severity}
                  tier={worstSeverity.tier}
                />
              )}

              {/* All match */}
              {entry.result &&
                counts.drifts === 0 &&
                counts.error === 0 && (
                  <span className="text-xs text-emerald-700 dark:text-emerald-400">
                    All match
                  </span>
                )}

              {/* Match count (small) */}
              {entry.result && counts.matches > 0 && (
                <span className="text-xs text-muted-foreground">
                  {counts.matches} match{counts.matches === 1 ? "" : "es"}
                </span>
              )}
            </div>
          </button>
        );
      })}
    </Card>
  );
}

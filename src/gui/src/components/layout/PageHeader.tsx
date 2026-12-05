import { Badge } from "@/components/ui/badge";

interface PageHeaderProps {
  title: string;
  /** Total item count (shown as badge) */
  count?: number;
  /** Filtered item count -- when set and different from count, badge shows "filtered / total" */
  filteredCount?: number;
  /** Action elements rendered on the right side (e.g., "Create Admin Account" button) */
  actions?: React.ReactNode;
}

/** Page header with title, count badge, and optional action buttons */
export function PageHeader({ title, count, filteredCount, actions }: PageHeaderProps) {
  const isFiltered =
    filteredCount !== undefined &&
    count !== undefined &&
    filteredCount !== count;

  return (
    <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
      <div className="flex items-center gap-3">
        <h2 className="text-2xl font-bold tracking-tight">{title}</h2>
        {count !== undefined && (
          <Badge variant="secondary" className="text-sm">
            {isFiltered ? `${filteredCount} / ${count}` : count}
          </Badge>
        )}
      </div>
      {actions && <div className="flex items-center gap-2">{actions}</div>}
    </div>
  );
}

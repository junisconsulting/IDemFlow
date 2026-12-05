/**
 * "Where used" panel inside the expanded group row.
 *
 * Answers "what breaks if this group goes away?" across five sources:
 * app assignments, directory roles, PIM for Groups, Conditional Access
 * references and parent groups. Mounted only when the row is expanded —
 * that mount triggers the (session-cached) fetch. Each section degrades
 * independently on permission gaps.
 */

import { RefreshCw } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { useGroupWhereUsed } from "@/hooks/useGroupWhereUsed";
import type { WhereUsedSection } from "@/types/groupWhereUsed";

interface GroupWhereUsedPanelProps {
  groupId: string;
}

/** One where-used section: heading + count, error, empty, or item rows */
function Section<T>({
  title,
  section,
  isLoading,
  renderItem,
}: {
  title: string;
  section: WhereUsedSection<T> | undefined;
  isLoading: boolean;
  renderItem: (item: T) => React.ReactNode;
}) {
  return (
    <div>
      <p className="text-xs font-medium text-muted-foreground">
        {title}
        {section && !section.error && section.items.length > 0 && (
          <span className="ml-1">({section.items.length})</span>
        )}
      </p>
      {isLoading || !section ? (
        <div className="mt-1 h-4 w-40 animate-pulse rounded bg-muted" />
      ) : section.error ? (
        <p className="mt-0.5 text-xs text-amber-700 dark:text-amber-400">
          {section.error}
        </p>
      ) : section.items.length === 0 ? (
        <p className="mt-0.5 text-xs text-muted-foreground">None found</p>
      ) : (
        <ul className="mt-0.5 space-y-0.5">
          {section.items.map((item, i) => (
            <li key={i} className="text-sm">
              {renderItem(item)}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** Badge styles per CA policy state */
const CA_STATE_BADGE: Record<string, string> = {
  enabled: "bg-emerald-100 text-emerald-800 border-emerald-300 dark:bg-emerald-900/30 dark:text-emerald-300 dark:border-emerald-700",
  disabled: "bg-zinc-100 text-zinc-700 border-zinc-300 dark:bg-zinc-800/60 dark:text-zinc-300 dark:border-zinc-600",
  enabledForReportingButNotEnforced:
    "bg-blue-100 text-blue-800 border-blue-300 dark:bg-blue-900/30 dark:text-blue-300 dark:border-blue-700",
};

/** The five where-used sections for one group */
export function GroupWhereUsedPanel({ groupId }: GroupWhereUsedPanelProps) {
  const { data, isLoading, refetch } = useGroupWhereUsed(groupId);

  const hasError =
    !!data &&
    [
      data.appAssignments,
      data.directoryRoles,
      data.pimEligibility,
      data.caPolicies,
      data.parentGroups,
    ].some((s) => s.error);

  return (
    <div className="space-y-3">
      <div className="flex items-center gap-2">
        <p className="text-sm font-medium">Where used</p>
        {hasError && (
          <Button variant="ghost" size="sm" className="h-6 px-2 text-xs" onClick={refetch}>
            <RefreshCw className="mr-1 h-3 w-3" />
            Retry
          </Button>
        )}
      </div>

      <div className="grid gap-x-8 gap-y-3 sm:grid-cols-2 lg:grid-cols-3">
        <Section
          title="App Assignments"
          section={data?.appAssignments}
          isLoading={isLoading}
          renderItem={(a) => (
            <span>
              {a.resourceDisplayName}
              <span className="ml-1 text-xs text-muted-foreground">(SSO / app access)</span>
            </span>
          )}
        />

        <Section
          title="Directory Roles"
          section={data?.directoryRoles}
          isLoading={isLoading}
          renderItem={(r) => (
            <span>
              {r.roleDisplayName}
              <span className="ml-1 text-xs text-muted-foreground">
                {r.directoryScopeId === "/" ? "· Directory" : r.directoryScopeId ? `· ${r.directoryScopeId}` : ""}
              </span>
            </span>
          )}
        />

        <Section
          title="PIM for Groups"
          section={data?.pimEligibility}
          isLoading={isLoading}
          renderItem={(e) => (
            <span className="flex items-center gap-1.5">
              <Badge variant="outline" className="text-xs">
                {e.accessId === "owner" ? "Owner" : "Member"}
              </Badge>
              {/* Principal name; fall back to the id rather than hiding the row */}
              <span>{e.principalDisplayName ?? e.principalId}</span>
              <span className="text-xs text-muted-foreground">eligible</span>
            </span>
          )}
        />

        <Section
          title="Conditional Access"
          section={data?.caPolicies}
          isLoading={isLoading}
          renderItem={(p) => (
            <span className="flex items-center gap-1.5">
              <span>{p.displayName}</span>
              <Badge className={`${CA_STATE_BADGE[p.state] ?? CA_STATE_BADGE.disabled} text-xs`}>
                {p.state === "enabledForReportingButNotEnforced" ? "report-only" : p.state}
              </Badge>
              <Badge variant="outline" className="text-xs">
                {p.usage}
              </Badge>
            </span>
          )}
        />

        <Section
          title="Member Of"
          section={data?.parentGroups}
          isLoading={isLoading}
          renderItem={(g) => (
            <span className="flex items-center gap-1.5">
              <span className="font-mono text-xs">{g.displayName}</span>
              <Badge variant="outline" className="text-xs">
                {g.category === "m365" ? "M365" : g.category === "security" ? "Security" : "Distribution"}
              </Badge>
            </span>
          )}
        />
      </div>

      <p className="text-xs text-muted-foreground">
        Shown: app assignments, directory roles, PIM for Groups, Conditional
        Access references, and direct parent groups. Other places a group can
        grant access (licensing, Exchange, SharePoint, third-party SaaS) are
        not resolved here — an empty section is not proof the group is unused.
      </p>
    </div>
  );
}

/**
 * Permission Watch (/permission-watch) — the watches of this instance.
 *
 * A watch is a scheduled Permission Check: the backend re-reads who holds
 * the watched API permissions and Entra roles on its schedule and mails the
 * people responsible when a right gets a new holder. Each watch is an
 * automation instance of the "permission-watch" template, so this page is a
 * filtered view of the automations — creating, editing, running and the run
 * history all stay on the automation pages, which already do it.
 */

import { Link, useNavigate } from "react-router-dom";
import { Eye, Loader2, Plus } from "lucide-react";
import { PageHeader } from "@/components/layout/PageHeader";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { AutomationScheduleDisplay } from "@/components/automations/AutomationScheduleDisplay";
import { AutomationStatusBadge } from "@/components/automations/AutomationStatusBadge";
import { useAutomations } from "@/hooks/useAutomations";
import { countWatchedRights, parseWatchSelection } from "@/lib/access/permissionWatch";
import { formatRelativeTime } from "@/lib/dateUtils";

/** The automation template every watch is an instance of. */
export const PERMISSION_WATCH_TEMPLATE_ID = "permission-watch";

/** Where a new watch is set up — Permission Check links here with its selection. */
export const PERMISSION_WATCH_DEPLOY_PATH = `/automations/templates/${PERMISSION_WATCH_TEMPLATE_ID}/deploy`;

/** Recipients are stored one per line. */
function recipientCount(value: unknown): number {
  return String(value ?? "")
    .split(/\r?\n/)
    .filter((line) => line.trim()).length;
}

export function PermissionWatchPage() {
  const navigate = useNavigate();
  const { automations, isLoading, error } = useAutomations();
  const watches = automations.filter((a) => a.templateId === PERMISSION_WATCH_TEMPLATE_ID);

  return (
    <div className="space-y-6">
      <PageHeader
        title="Permission Watch"
        count={isLoading || error ? undefined : watches.length}
        actions={
          <Button onClick={() => navigate(PERMISSION_WATCH_DEPLOY_PATH)}>
            <Plus className="mr-1.5 h-4 w-4" />
            New watch
          </Button>
        }
      />

      <p className="max-w-3xl text-sm text-muted-foreground">
        A watch checks who holds the API permissions and Entra roles it covers, on its schedule, and mails the
        people responsible when a right gets a new holder — naming the holder, the path and, where the audit log
        shows it, who granted it. It only reads and reports; it never removes a right.
      </p>

      {error && (
        <div className="rounded-md border border-red-200 bg-red-50 p-4 text-sm text-red-800 dark:border-red-800 dark:bg-red-900/20 dark:text-red-300">
          {error}
        </div>
      )}

      {isLoading ? (
        <p className="flex items-center gap-2 text-sm text-muted-foreground">
          <Loader2 className="h-4 w-4 animate-spin" />
          Loading watches…
        </p>
      ) : error ? null : watches.length === 0 ? (
        // Only a read that answered may say "no watch yet"; a refused one is stated above.
        <div className="rounded-md border border-dashed p-8 text-center text-sm text-muted-foreground">
          <Eye className="mx-auto mb-2 h-6 w-6" />
          No watch yet. Create one here, or pick rights on{" "}
          <Link to="/permission-check" className="underline underline-offset-2">
            Permission Check
          </Link>{" "}
          and choose “Watch this selection”.
        </div>
      ) : (
        <div className="rounded-md border">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Name</TableHead>
                <TableHead>Watched rights</TableHead>
                <TableHead>Recipients</TableHead>
                <TableHead>Schedule</TableHead>
                <TableHead>Mode</TableHead>
                <TableHead>Last run</TableHead>
                <TableHead>Status</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {watches.map((watch) => (
                <TableRow
                  key={watch.id}
                  className="cursor-pointer"
                  onClick={() => navigate(`/automations/${watch.id}`)}
                >
                  <TableCell className="font-medium">
                    <Link to={`/automations/${watch.id}`} onClick={(e) => e.stopPropagation()}>
                      {watch.name}
                    </Link>
                  </TableCell>
                  <TableCell>{countWatchedRights(parseWatchSelection(watch.parameters.rights))}</TableCell>
                  <TableCell>{recipientCount(watch.parameters.recipients)}</TableCell>
                  <TableCell>
                    <AutomationScheduleDisplay schedule={watch.schedule} />
                  </TableCell>
                  <TableCell>
                    <Badge variant={watch.executionMode === "live" ? "default" : "secondary"}>
                      {watch.executionMode === "live" ? "Live" : "Dry Run"}
                    </Badge>
                  </TableCell>
                  <TableCell className="text-sm text-muted-foreground">
                    {formatRelativeTime(watch.lastRunAt)}
                  </TableCell>
                  <TableCell>
                    <AutomationStatusBadge status={watch.status} />
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}
    </div>
  );
}

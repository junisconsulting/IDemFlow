import { AlertTriangle, AppWindow, Loader2, Users } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { PRECONDITIONS_NOT_READ, type PreconditionFinding, type TakeoverPreconditions } from "@/lib/tiering/takeoverPreconditions";

const KIND = {
  group: { icon: Users, label: "Group" },
  application: { icon: AppWindow, label: "Application" },
} satisfies Record<PreconditionFinding["kind"], { icon: typeof Users; label: string }>;

/**
 * Takeover preconditions (ADR 0012, ADR 0014): where this tenant turns a T1 role into a path
 * to Global Administrator. A section of its own below the T0 objects, because a finding here
 * is no T0 object: it says which gap opens which roles, and what to do. Read-only.
 *
 * `preconditions` is undefined while the first read runs.
 */
export function TakeoverPreconditionsSection({ preconditions }: { preconditions: TakeoverPreconditions | undefined }) {
  const unread = preconditions?.notes.filter((n) => !n.pending) ?? [];
  const reading = preconditions?.notes.filter((n) => n.pending) ?? [];
  const findings = preconditions?.findings ?? [];
  const other = preconditions?.otherGroups;
  const synced = preconditions?.syncedGroups;

  return (
    <section className="space-y-4" aria-labelledby="takeover-preconditions">
      <div className="space-y-1">
        <h2 id="takeover-preconditions" tabIndex={-1} className="text-lg font-semibold">
          Takeover preconditions
        </h2>
        <p className="max-w-3xl text-sm text-muted-foreground">
          Some Entra roles are T1 because their path to Global Administrator needs something in the tenant first. This is
          where your tenant has it: each row is a gap that turns the roles it names into a takeover path.
        </p>
      </div>

      {unread.length > 0 && (
        <div className="flex items-start gap-3 rounded-md border border-amber-300 bg-amber-50 p-4 text-sm text-amber-900 dark:border-amber-700 dark:bg-amber-900/20 dark:text-amber-300">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          <div>
            <p className="font-medium">Not everything could be read. What is missing is unknown, never "no gap":</p>
            <ul className="mt-1 list-disc space-y-0.5 pl-5">
              {unread.map((n) => (
                <li key={n.label}>
                  <span className="font-medium">{n.label}:</span> {n.reason}
                </li>
              ))}
            </ul>
          </div>
        </div>
      )}

      {reading.map((n) => (
        <p key={n.label} className="flex items-center gap-2 text-sm text-muted-foreground">
          <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
          {n.label}: {n.reason}
        </p>
      ))}

      {!preconditions ? (
        <div className="h-12 animate-pulse rounded-md border bg-muted" aria-label="Loading" />
      ) : findings.length === 0 ? (
        <p className="rounded-md border p-4 text-sm text-muted-foreground">
          {preconditions.notes.length === 0
            ? "No gap found among what IDemFlow reads."
            : "Nothing to list yet. What the notes above name is unknown, not free of gaps."}
        </p>
      ) : (
        <div className="rounded-md border">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Finding</TableHead>
                <TableHead>Gap</TableHead>
                <TableHead>Opens these T1 roles and permissions</TableHead>
                <TableHead>What to do</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {findings.map((f) => {
                const { icon: Icon, label } = KIND[f.kind];
                return (
                  <TableRow key={`${f.kind}:${f.id}`} className="align-top">
                    <TableCell>
                      <div className="flex items-start gap-2">
                        <Icon className="mt-0.5 h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-label={label} />
                        <div className="min-w-0">
                          <p className="text-sm font-medium">{f.displayName}</p>
                          <p className="truncate text-xs text-muted-foreground">{label}</p>
                          {f.state === "unknown" && (
                            <Badge variant="outline" className="mt-1">
                              Unknown
                            </Badge>
                          )}
                        </div>
                      </div>
                    </TableCell>
                    <TableCell className="max-w-md whitespace-normal">
                      <ul className="space-y-1 text-sm">
                        {f.gap.map((line) => (
                          <li key={line}>{line}</li>
                        ))}
                      </ul>
                    </TableCell>
                    <TableCell className="max-w-xs whitespace-normal text-sm text-muted-foreground">
                      {f.roles.join(", ")}
                      {f.permissions.length > 0 && (
                        <p className="mt-1">Application permissions: {f.permissions.join(", ")}</p>
                      )}
                    </TableCell>
                    <TableCell className="max-w-sm whitespace-normal text-sm">
                      {f.advice.length > 0 ? f.advice.join(" ") : <span className="text-muted-foreground">Read it again once the cause is fixed.</span>}
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </div>
      )}

      {other !== undefined && other > 0 && (
        <p className="text-sm text-muted-foreground">
          {other} further {other === 1 ? "group holds" : "groups hold"} an Azure right that controls access or takes over an identity on a single subscription or
          below. A Groups Administrator can take over such workloads; that matches the T1 rating.
        </p>
      )}
      {synced !== undefined && synced > 0 && (
        <p className="text-sm text-muted-foreground">
          {synced} {synced === 1 ? "group" : "groups"} synced from on-premises {synced === 1 ? "holds" : "hold"} an Azure right that
          controls access or takes over an identity and {synced === 1 ? "is" : "are"} left out: their members are managed in Active Directory, where these Entra
          roles change nothing.
        </p>
      )}

      <div className="text-sm text-muted-foreground">
        <p>IDemFlow does not read:</p>
        <ul className="mt-1 list-disc space-y-0.5 pl-5">
          {PRECONDITIONS_NOT_READ.map((item) => (
            <li key={item}>{item}</li>
          ))}
        </ul>
      </div>
    </section>
  );
}

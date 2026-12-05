import { useRef, useState } from "react";
import { toast } from "sonner";
import {
  Upload,
  Download,
  Loader2,
  CheckCircle2,
  XCircle,
  AlertTriangle,
  Users,
} from "lucide-react";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from "@/components/ui/sheet";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Checkbox } from "@/components/ui/checkbox";
import { Progress } from "@/components/ui/progress";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { AsyncSearchCombobox } from "@/components/shared/AsyncSearchCombobox";
import { DisabledReason } from "@/components/shared/DisabledReason";
import {
  useBulkCreateAdminAccounts,
  BULK_CREATE_CONCURRENCY,
  type AccountKind,
} from "@/hooks/useBulkCreateAdminAccounts";
import { toCsvString, downloadCsv, buildCsvFilename } from "@/lib/csv-export";
import { useSettings } from "@/contexts/SettingsContext";
import { useGroupSearch } from "@/hooks/useGroupSearch";
import { ADMIN_ACCOUNT_UPN_SUFFIX_DEFAULT } from "@/lib/upn";
import { getErrorMessage } from "@/lib/errors";
import type { AdminAccountGroup } from "@/types/adminAccountUser";
import type { ValidatedBulkRow } from "@/types/bulkAdminAccount";

interface BulkAdminAccountDialogProps {
  /** Called with the object ids of the created accounts, for a targeted list refresh */
  onCreated: (createdIds: string[]) => void;
}

/** Coloured pill for a row's validation state (preview phase). */
function StateBadge({ row }: { row: ValidatedBulkRow }) {
  if (row.state === "error") {
    return (
      <Badge className="border-red-200 bg-red-100 text-red-700 hover:bg-red-100 dark:border-red-800 dark:bg-red-900/30 dark:text-red-300">
        <XCircle className="mr-1 h-3 w-3" />
        Error
      </Badge>
    );
  }
  if (row.state === "skip-exists") {
    return (
      <Badge className="border-amber-200 bg-amber-100 text-amber-700 hover:bg-amber-100 dark:border-amber-800 dark:bg-amber-900/30 dark:text-amber-300">
        <AlertTriangle className="mr-1 h-3 w-3" />
        Skip (exists)
      </Badge>
    );
  }
  return (
    <Badge className="border-emerald-200 bg-emerald-100 text-emerald-700 hover:bg-emerald-100 dark:border-emerald-800 dark:bg-emerald-900/30 dark:text-emerald-300">
      <CheckCircle2 className="mr-1 h-3 w-3" />
      Ready
    </Badge>
  );
}

/** State cell during/after the create run — shows live apply status for the
 *  ready rows, otherwise the validation state. */
function RunStateCell({ row }: { row: ValidatedBulkRow }) {
  if (row.state !== "ready") return <StateBadge row={row} />;
  switch (row.applyStatus) {
    case "creating":
      return (
        <span className="flex items-center gap-2 text-sm text-muted-foreground">
          <Loader2 className="h-3.5 w-3.5 animate-spin" /> Creating…
        </span>
      );
    case "created":
      return (
        <Badge className="border-emerald-200 bg-emerald-100 text-emerald-700 hover:bg-emerald-100 dark:border-emerald-800 dark:bg-emerald-900/30 dark:text-emerald-300">
          <CheckCircle2 className="mr-1 h-3 w-3" />
          Created
        </Badge>
      );
    case "failed":
      return (
        <Badge className="border-red-200 bg-red-100 text-red-700 hover:bg-red-100 dark:border-red-800 dark:bg-red-900/30 dark:text-red-300">
          <XCircle className="mr-1 h-3 w-3" />
          Failed
        </Badge>
      );
    default:
      return <span className="text-sm text-muted-foreground">Pending</span>;
  }
}

/**
 * Bulk admin-account import: upload a CSV (firstName, lastName, manager),
 * review the validated preview (green ready / amber skip / red error), then
 * create the ready rows in batches with live per-row status. The optional
 * group applies to the whole batch.
 */
export function BulkAdminAccountDialog({
  onCreated,
}: BulkAdminAccountDialogProps) {
  const [open, setOpen] = useState(false);
  const [group, setGroup] = useState<AdminAccountGroup | null>(null);
  const [confirmed, setConfirmed] = useState(false);
  const [showErrorsOnly, setShowErrorsOnly] = useState(false);
  const [kind, setKind] = useState<AccountKind>("admin");
  const fileInputRef = useRef<HTMLInputElement>(null);
  const noun = kind === "admin" ? "admin account" : "user";
  // The suffix actually appended to admin UPNs — same source as the create
  // flow (useBulkCreateAdminAccounts) so the hint can't claim a suffix the
  // run won't use. Falls back to the generic default only on an empty list.
  // Validation builds UPNs from the suffix and the run sends with the TAP
  // lifetime and send path, so both steps hold until the settings are read.
  const { settings, configHold } = useSettings();
  const adminSuffix =
    settings.namingConventions.adminAccount.suffixes[0] ??
    ADMIN_ACCOUNT_UPN_SUFFIX_DEFAULT;

  const {
    phase,
    rows,
    progress,
    summary,
    importAndValidate,
    runCreate,
    reset,
    domains,
  } = useBulkCreateAdminAccounts();
  // The configured domain of the selected tab — the one the run will use.
  const accountDomain = domains[kind];
  const domainLabel = accountDomain.domain ?? "…";

  const readyCount = rows.filter((r) => r.state === "ready").length;
  const skipCount = rows.filter((r) => r.state === "skip-exists").length;
  const errorCount = rows.filter((r) => r.state === "error").length;
  const busy = phase === "validating" || phase === "creating";

  const visibleRows = showErrorsOnly
    ? rows.filter((r) => r.state === "error")
    : rows;

  const resetAll = () => {
    reset();
    setGroup(null);
    setConfirmed(false);
    setShowErrorsOnly(false);
    setKind("admin");
  };

  const handleOpenChange = (next: boolean) => {
    if (busy) return; // block closing mid-run
    setOpen(next);
    if (!next) resetAll();
  };

  const handleFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = ""; // allow re-selecting the same file
    if (!file) return;
    setConfirmed(false);
    setShowErrorsOnly(false);
    try {
      await importAndValidate(file, group, kind);
    } catch (err) {
      toast.error("Could not read the CSV", {
        description: getErrorMessage(err),
      });
    }
  };

  const handleCreate = async () => {
    const s = await runCreate();
    if (s.created > 0 && s.failed === 0) {
      toast.success(`Created ${s.created} ${noun}(s)`, {
        description: `${s.mailSent} onboarding mail(s) sent · ${s.skipped} skipped (already existed).`,
        duration: 20000,
      });
    } else if (s.created > 0) {
      toast.warning(`Created ${s.created}, ${s.failed} failed`, {
        description: `${s.mailSent} mail(s) sent · ${s.skipped} skipped. See the table for the failures.`,
        duration: 20000,
      });
    } else if (s.failed > 0) {
      toast.error(`All ${s.failed} creations failed — see the table.`, {
        duration: 20000,
      });
    } else {
      toast.info(`Nothing to create — ${s.skipped} already existed.`);
    }
    // Per-row failures (name + reason) are shown in the table's Detail column,
    // so we don't also spam a toast per failure.
    if (s.created > 0) onCreated(s.createdIds);
  };

  const downloadTemplate = () => {
    const columns = [
      { header: "firstName", accessor: (r: Record<string, string>) => r.firstName },
      { header: "lastName", accessor: (r: Record<string, string>) => r.lastName },
      { header: "manager", accessor: (r: Record<string, string>) => r.manager },
    ];
    const sample = [
      { firstName: "Daniel", lastName: "Test", manager: "daniel.test@contoso.com" },
    ];
    downloadCsv(
      toCsvString(columns, sample),
      buildCsvFilename(
        kind === "admin" ? "admin-accounts-template" : "users-template",
      ),
    );
  };

  const exportResults = () => {
    const columns = [
      { header: "firstName", accessor: (r: ValidatedBulkRow) => r.source.firstName },
      { header: "lastName", accessor: (r: ValidatedBulkRow) => r.source.lastName },
      { header: "manager", accessor: (r: ValidatedBulkRow) => r.source.manager },
      { header: "signInName", accessor: (r: ValidatedBulkRow) => r.upn },
      {
        header: "result",
        accessor: (r: ValidatedBulkRow) =>
          r.state === "ready" ? r.applyStatus : r.state,
      },
      {
        header: "detail",
        accessor: (r: ValidatedBulkRow) =>
          r.applyError ?? r.reason ?? (r.warnings ?? []).join(" | "),
      },
    ];
    downloadCsv(
      toCsvString(columns, rows),
      buildCsvFilename(
        kind === "admin"
          ? "admin-accounts-import-results"
          : "users-import-results",
      ),
    );
  };

  const showTable =
    phase === "preview" || phase === "creating" || phase === "done";
  const etaMinutes = Math.max(
    1,
    Math.ceil(((readyCount / BULK_CREATE_CONCURRENCY) * 30) / 60),
  );

  return (
    <Sheet open={open} onOpenChange={handleOpenChange}>
      <SheetTrigger asChild>
        <Button variant="outline">
          <Users className="mr-2 h-4 w-4" />
          Bulk Create
        </Button>
      </SheetTrigger>
      <SheetContent
        side="right"
        showCloseButton={!busy}
        className="flex w-full flex-col gap-0 sm:max-w-3xl"
      >
        <SheetHeader>
          <SheetTitle>Bulk Create Accounts</SheetTitle>
          <SheetDescription>
            Import a CSV (firstName, lastName, manager) to create cloud-only
            accounts — dedicated admin accounts or normal users. Each one gets a
            Temporary Access Pass emailed to the manager from the CSV for
            self-service onboarding.
          </SheetDescription>
        </SheetHeader>

        <div className="flex flex-1 flex-col gap-4 overflow-y-auto p-4">
          {/* ── Upload step ───────────────────────────────────────────── */}
          {phase === "idle" && (
            <div className="space-y-4">
              <Tabs
                value={kind}
                onValueChange={(v) => setKind(v as AccountKind)}
              >
                <TabsList className="grid w-full grid-cols-2">
                  <TabsTrigger value="admin">Admin accounts</TabsTrigger>
                  <TabsTrigger value="user">Cloud-only users</TabsTrigger>
                </TabsList>
              </Tabs>
              <p className="text-xs text-muted-foreground">
                {kind === "admin"
                  ? `Dedicated admin accounts, created as firstname.lastname${adminSuffix}@${domainLabel}.`
                  : `Plain cloud-only user accounts (no suffix), created as firstname.lastname@${domainLabel}.`}
              </p>
              {/* No usable domain: say why; the upload stays disabled below. */}
              {accountDomain.error && (
                <p className="text-xs text-destructive">{accountDomain.error}</p>
              )}

              <Button variant="outline" size="sm" onClick={downloadTemplate}>
                <Download className="mr-2 h-4 w-4" />
                Download CSV template
              </Button>

              <div className="space-y-2">
                <p className="text-sm font-medium">
                  Group (optional — applied to all accounts)
                </p>
                <AsyncSearchCombobox
                  value={group}
                  onChange={setGroup}
                  useSearch={useGroupSearch}
                  placeholder="Search for a security group..."
                  inputPlaceholder="Type a group name to search..."
                  emptyText="No security groups found. Type at least 3 characters to search."
                />
                {!group && kind === "admin" && (
                  <Alert>
                    <AlertTriangle className="h-4 w-4" />
                    <AlertDescription>
                      No group selected. Accounts will be created without being
                      scoped into the admin Conditional Access policies that the
                      group targets.
                    </AlertDescription>
                  </Alert>
                )}
              </div>

              <input
                ref={fileInputRef}
                type="file"
                accept=".csv,text/csv"
                className="hidden"
                onChange={handleFile}
              />
              <DisabledReason reason={configHold ?? accountDomain.error}>
                <Button
                  onClick={() => fileInputRef.current?.click()}
                  disabled={configHold !== null || !accountDomain.domain}
                >
                  <Upload className="mr-2 h-4 w-4" />
                  Choose CSV file
                </Button>
              </DisabledReason>
            </div>
          )}

          {/* ── Validating ────────────────────────────────────────────── */}
          {phase === "validating" && (
            <div className="space-y-3 py-8 text-center">
              <Loader2 className="mx-auto h-6 w-6 animate-spin text-muted-foreground" />
              <p className="text-sm text-muted-foreground">
                Validating rows{progress ? ` ${progress.done} / ${progress.total}` : ""}…
              </p>
              {progress && progress.total > 0 && (
                <Progress
                  value={(progress.done / progress.total) * 100}
                  className="mx-auto max-w-md"
                />
              )}
            </div>
          )}

          {/* ── Preview / Creating / Done ─────────────────────────────── */}
          {showTable && (
            <div className="space-y-3">
              {/* Summary strip */}
              <div className="flex flex-wrap items-center gap-2 text-sm">
                <Badge className="border-emerald-200 bg-emerald-100 text-emerald-700 dark:border-emerald-800 dark:bg-emerald-900/30 dark:text-emerald-300">
                  {readyCount} ready
                </Badge>
                <Badge className="border-amber-200 bg-amber-100 text-amber-700 dark:border-amber-800 dark:bg-amber-900/30 dark:text-amber-300">
                  {skipCount} skip
                </Badge>
                <Badge className="border-red-200 bg-red-100 text-red-700 dark:border-red-800 dark:bg-red-900/30 dark:text-red-300">
                  {errorCount} error
                </Badge>
                {summary && (
                  <span className="text-muted-foreground">
                    · created {summary.created}, failed {summary.failed}
                  </span>
                )}
                {errorCount > 0 && phase === "preview" && (
                  <label className="ml-auto flex items-center gap-2 text-muted-foreground">
                    <Checkbox
                      checked={showErrorsOnly}
                      onCheckedChange={(c) => setShowErrorsOnly(c === true)}
                    />
                    Show errors only
                  </label>
                )}
              </div>

              {phase === "creating" && progress && (
                <Progress
                  value={
                    progress.total > 0
                      ? (progress.done / progress.total) * 100
                      : 0
                  }
                />
              )}

              <div className="max-h-[55vh] overflow-auto rounded-md border">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead className="w-[130px]">Status</TableHead>
                      <TableHead>Name / sign-in</TableHead>
                      <TableHead>Manager</TableHead>
                      <TableHead>Detail</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {visibleRows.map((row) => (
                      <TableRow key={row.source.rowNumber}>
                        <TableCell>
                          {phase === "preview" ? (
                            <StateBadge row={row} />
                          ) : (
                            <RunStateCell row={row} />
                          )}
                        </TableCell>
                        <TableCell>
                          <div className="font-medium">
                            {row.source.firstName} {row.source.lastName}
                          </div>
                          <div className="font-mono text-xs text-muted-foreground">
                            {row.upn || "—"}
                          </div>
                        </TableCell>
                        <TableCell>
                          {row.managerDisplayName ? (
                            <>
                              <div>{row.managerDisplayName}</div>
                              <div className="text-xs text-muted-foreground">
                                {row.source.manager}
                              </div>
                            </>
                          ) : (
                            <span className="text-muted-foreground">
                              {row.source.manager || "—"}
                            </span>
                          )}
                        </TableCell>
                        <TableCell className="text-sm">
                          {row.applyError ? (
                            <span className="text-red-600 dark:text-red-400">
                              {row.applyError}
                            </span>
                          ) : row.state === "error" ? (
                            <span className="text-red-600 dark:text-red-400">
                              {row.reason}
                            </span>
                          ) : row.warnings && row.warnings.length > 0 ? (
                            <span className="text-amber-600 dark:text-amber-400">
                              {row.warnings.join(" · ")}
                            </span>
                          ) : (
                            <span className="text-muted-foreground">
                              {row.reason ?? ""}
                            </span>
                          )}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            </div>
          )}
        </div>

        {/* ── Footer ──────────────────────────────────────────────────── */}
        {phase === "preview" && (
          <div className="space-y-3 border-t p-4">
            {readyCount > 0 && (
              <>
                <label className="flex items-start gap-2 text-sm">
                  <Checkbox
                    checked={confirmed}
                    onCheckedChange={(c) => setConfirmed(c === true)}
                    className="mt-0.5"
                  />
                  <span>
                    I reviewed the {readyCount} account(s) to be created.
                    {" "}
                    <span className="text-muted-foreground">
                      Keep this tab open (~{etaMinutes} min); the run is
                      resumable — re-importing skips already-created accounts.
                    </span>
                  </span>
                </label>
                <DisabledReason reason={configHold}>
                  <Button
                    className="w-full"
                    disabled={!confirmed || readyCount === 0 || configHold !== null}
                    onClick={handleCreate}
                  >
                    Create {readyCount} {noun}(s)
                  </Button>
                </DisabledReason>
              </>
            )}
            {readyCount === 0 && (
              <p className="text-sm text-muted-foreground">
                No rows are ready to create. Fix the CSV and re-import.
              </p>
            )}
            <Button variant="ghost" className="w-full" onClick={resetAll}>
              Import a different file
            </Button>
          </div>
        )}

        {phase === "done" && (
          <div className="flex gap-2 border-t p-4">
            <Button variant="outline" className="flex-1" onClick={exportResults}>
              <Download className="mr-2 h-4 w-4" />
              Export results
            </Button>
            <Button className="flex-1" onClick={() => handleOpenChange(false)}>
              Close
            </Button>
          </div>
        )}
      </SheetContent>
    </Sheet>
  );
}

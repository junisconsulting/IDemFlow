import { useState, useCallback, useRef } from "react";
import { useGraphFetch } from "@/hooks/useGraphFetch";
import { useAccountDomain } from "@/hooks/useTenantDomain";
import { useDelegatedToken } from "@/hooks/useDelegatedToken";
import { useSettings } from "@/contexts/SettingsContext";
import { MAIL_SEND_SCOPES } from "@/config/authConfig";
import {
  createAdminAccount,
  type CreateAdminAccountDeps,
} from "@/lib/adminAccounts/createAdminAccount";
import { runPool } from "@/lib/concurrency/runPool";
import { parseCsv, toBulkCsvRows } from "@/lib/csv-import";
import { useBulkValidateRows } from "@/hooks/useBulkValidateRows";
import { getErrorMessage } from "@/lib/errors";
import type { AdminAccountGroup } from "@/types/adminAccountUser";
import type {
  ValidatedBulkRow,
  BulkCreateSummary,
} from "@/types/bulkAdminAccount";

// Bounded concurrency for the create phase. Conservative for the delegated
// token model and the sensitive /users + auth-method writes; the per-row TAP
// step can wait out replication lag (~26s), and 5 in flight overlap those
// waits. Lower this if Graph starts returning 429s.
// shortcut: no 429 retry wrapper — createAdminAccount is multi-step and not
// idempotent (a blanket retry would re-trip its existence guard), so the lever
// is concurrency, not retries. (executeGraphFetch retries throttled READS
// only; a write fails on its first 429. The TAP step alone has its own retry
// loop — see onboarding.ts.)
export const BULK_CREATE_CONCURRENCY = 5;

export type BulkPhase = "idle" | "validating" | "preview" | "creating" | "done";

/** What kind of account the batch creates. The ONLY difference is the UPN
 *  suffix: "admin" appends the configured admin suffix, "user" appends
 *  nothing (a plain cloud-only user). Everything else — manager link, optional
 *  group, TAP, onboarding mail — is identical. */
export type AccountKind = "admin" | "user";

/**
 * Orchestrates the bulk admin-account import: parse → validate → preview →
 * (operator confirms) → create READY rows in bounded-concurrency batches,
 * reusing the exact single-account `createAdminAccount` core per row. The run
 * is entirely client-side (delegated-token audit model); skip-existing makes a
 * re-run of the same file safely resumable.
 */
export function useBulkCreateAdminAccounts() {
  const graphFetch = useGraphFetch();
  // One configured domain per kind: admin accounts and cloud-only users.
  const domains: Record<AccountKind, ReturnType<typeof useAccountDomain>> = {
    admin: useAccountDomain("adminAccount"),
    user: useAccountDomain("cloudUser"),
  };
  const acquireDelegatedToken = useDelegatedToken();
  const { settings, configHold } = useSettings();
  const { validate, progress: validateProgress } = useBulkValidateRows();

  const [phase, setPhase] = useState<BulkPhase>("idle");
  const [rows, setRows] = useState<ValidatedBulkRow[]>([]);
  const [createProgress, setCreateProgress] = useState<{
    done: number;
    total: number;
  } | null>(null);
  const [summary, setSummary] = useState<BulkCreateSummary | null>(null);

  // Mirror of `rows` so the long concurrent create loop never reads stale
  // state.
  const rowsRef = useRef<ValidatedBulkRow[]>([]);
  const groupRef = useRef<AdminAccountGroup | null>(null);
  const kindRef = useRef<AccountKind>("admin");
  // The domain read at the start of the run; validation and creation both use
  // it, so a Settings change meanwhile applies to the next run, not this one.
  const domainRef = useRef("");

  // suffix for the chosen kind: configured admin suffix for admins, none for users.
  const suffixFor = (kind: AccountKind) =>
    kind === "admin"
      ? settings.namingConventions.adminAccount.suffixes[0] ?? ""
      : "";

  const commit = useCallback((next: ValidatedBulkRow[]) => {
    rowsRef.current = next;
    setRows(next);
  }, []);

  const patchRow = useCallback(
    (index: number, partial: Partial<ValidatedBulkRow>) => {
      const next = rowsRef.current.map((r, i) =>
        i === index ? { ...r, ...partial } : r,
      );
      commit(next);
    },
    [commit],
  );

  const reset = useCallback(() => {
    setPhase("idle");
    commit([]);
    setCreateProgress(null);
    setSummary(null);
    groupRef.current = null;
    kindRef.current = "admin";
  }, [commit]);

  /** Parse + validate a CSV file. Throws on a structurally invalid CSV (the
   *  caller surfaces it as a toast and stays on the upload step). */
  const importAndValidate = useCallback(
    async (
      file: File,
      batchGroup: AdminAccountGroup | null,
      kind: AccountKind,
    ) => {
      // Fail closed, naming why: no account is built on a guessed domain.
      const { domain, error } = domains[kind];
      if (!domain) {
        throw new Error(error ?? "The account domain is still being read — try again in a moment.");
      }
      const text = await file.text();
      const csvRows = toBulkCsvRows(parseCsv(text)); // may throw → phase stays as-is
      groupRef.current = batchGroup;
      kindRef.current = kind;
      domainRef.current = domain;
      setSummary(null);
      if (csvRows.length === 0) {
        commit([]);
        setPhase("preview");
        return;
      }
      setPhase("validating");
      const validated = await validate(csvRows, suffixFor(kind), domain);
      commit(validated);
      setPhase("preview");
    },
    // suffixFor closes over settings; re-create when the suffix changes.
    [commit, validate, settings.namingConventions.adminAccount.suffixes, domains.admin, domains.user],
  );

  /** Create every READY row. Skip/error rows are left untouched. Returns the
   *  final tally so the caller can toast it without a stale-state read. */
  const runCreate = useCallback(async (): Promise<BulkCreateSummary> => {
    // The suffix, TAP lifetime and send path are the shipped defaults until
    // the instance's settings are read.
    if (configHold) throw new Error(configHold);
    const suffix = suffixFor(kindRef.current);
    const deps: CreateAdminAccountDeps = {
      graphFetch,
      suffix,
      // Bulk import has no per-row external flag — every row is created as
      // internal (isExternal: false below), so the prefix is never applied.
      externalPrefix: "",
      accountDomain: domainRef.current,
      tapLifetimeMinutes: settings.tapLifetimeMinutes,
      backendAuthMode: settings.backendAuthMode,
      getMailToken: () => acquireDelegatedToken(MAIL_SEND_SCOPES),
    };
    const group = groupRef.current;

    const readyIndices = rowsRef.current
      .map((r, i) => ({ r, i }))
      .filter((x) => x.r.state === "ready")
      .map((x) => x.i);

    setPhase("creating");
    let done = 0;
    let created = 0;
    let failed = 0;
    let mailSent = 0;
    const createdIds: string[] = [];
    setCreateProgress({ done: 0, total: readyIndices.length });

    await runPool(readyIndices, BULK_CREATE_CONCURRENCY, async (index) => {
      patchRow(index, { applyStatus: "creating" });
      const row = rowsRef.current[index];
      try {
        const res = await createAdminAccount(deps, {
          givenName: row.source.firstName,
          surname: row.source.lastName,
          managerId: row.managerId ?? "",
          managerDisplayName: row.managerDisplayName ?? "",
          groups: group ? [group] : [],
          recipientEmail: row.recipientEmail ?? "",
          isExternal: false,
        });
        created += 1;
        createdIds.push(res.user.id);
        if (res.mailSent) mailSent += 1;
        patchRow(index, { applyStatus: "created", warnings: res.warnings });
      } catch (err) {
        failed += 1;
        patchRow(index, {
          applyStatus: "failed",
          applyError: getErrorMessage(err),
        });
      } finally {
        done += 1;
        setCreateProgress({ done, total: readyIndices.length });
      }
    });

    const finalSummary: BulkCreateSummary = {
      total: rowsRef.current.length,
      created,
      failed,
      skipped: rowsRef.current.filter((r) => r.state === "skip-exists").length,
      mailSent,
      createdIds,
    };
    setSummary(finalSummary);
    setPhase("done");
    return finalSummary;
  }, [
    configHold,
    graphFetch,
    acquireDelegatedToken,
    patchRow,
    settings.backendAuthMode,
    settings.tapLifetimeMinutes,
    settings.namingConventions.adminAccount.suffixes,
  ]);

  return {
    phase,
    rows,
    progress: phase === "creating" ? createProgress : validateProgress,
    summary,
    importAndValidate,
    runCreate,
    reset,
    domains,
  };
}

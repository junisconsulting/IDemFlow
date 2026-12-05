import { useState, useCallback } from "react";
import { useGraphFetch } from "@/hooks/useGraphFetch";
import { buildUpnLocal, validateUpnLocal } from "@/lib/upn";
import { GraphApiError, getErrorMessage } from "@/lib/errors";
import { findAccountsByLocalPart, listUpns } from "@/lib/adminAccounts/existingAccounts";
import { ADMIN_ACCOUNT_READ_SCOPES } from "@/config/authConfig";
import { runPool } from "@/lib/concurrency/runPool";
import type { GraphFetch } from "@/lib/graph/executeGraphFetch";
import type { ManagerInfo } from "@/types/adminAccountUser";
import type { BulkCsvRow, ValidatedBulkRow } from "@/types/bulkAdminAccount";

// Read-only lookups during validation are cheap and non-mutating, so we run
// them at a higher concurrency than the create phase.
const BULK_LOOKUP_CONCURRENCY = 8;

const MANAGER_SELECT =
  "id,displayName,userPrincipalName,accountEnabled,mail";

interface GraphUserLite {
  id: string;
  displayName: string;
  userPrincipalName: string;
  accountEnabled: boolean;
  mail?: string | null;
}

function toManagerInfo(u: GraphUserLite): ManagerInfo {
  return {
    id: u.id,
    displayName: u.displayName,
    userPrincipalName: u.userPrincipalName,
    accountEnabled: u.accountEnabled,
    mail: u.mail ?? null,
  };
}

/**
 * Resolve a manager by exact UPN or email. Returns null when not found;
 * rethrows other errors (permission/transient) and throws on an ambiguous
 * email match so the operator can disambiguate.
 *
 * `GET /users/{key}` only resolves a UPN or object id — NOT an arbitrary mail
 * address — so we fall back to a `$filter` on `mail` for emails that differ
 * from the UPN.
 */
async function resolveManager(
  graphFetch: GraphFetch,
  value: string,
): Promise<ManagerInfo | null> {
  // 1) Exact key lookup (UPN or object id) — the fast path.
  try {
    const res = await graphFetch(
      `/users/${encodeURIComponent(value)}?$select=${MANAGER_SELECT}`,
      { scopes: ADMIN_ACCOUNT_READ_SCOPES },
    );
    return toManagerInfo(await res.json());
  } catch (err) {
    if (!(err instanceof GraphApiError && err.status === 404)) throw err;
  }

  // 2) Fall back to a mail lookup (covers an email that isn't the UPN).
  const filter = `mail eq '${value.replace(/'/g, "''")}'`;
  const res = await graphFetch(
    `/users?$filter=${encodeURIComponent(filter)}&$select=${MANAGER_SELECT}&$count=true`,
    {
      scopes: ADMIN_ACCOUNT_READ_SCOPES,
      headers: { ConsistencyLevel: "eventual" },
    },
  );
  const matches: GraphUserLite[] = (await res.json()).value ?? [];
  if (matches.length === 0) return null;
  if (matches.length > 1) {
    throw new Error(
      `Multiple users share the email ${value}; specify the manager by UPN instead.`,
    );
  }
  return toManagerInfo(matches[0]);
}

/**
 * Validate parsed CSV rows for the bulk import: derive + validate the UPN,
 * flag intra-file duplicates, resolve each manager by exact UPN/email, and
 * detect already-existing accounts on any verified domain (→ skip). All
 * read-only — nothing in the directory is changed by validation. `domain` is
 * the account domain the caller resolved once at the start of the run.
 */
export function useBulkValidateRows() {
  const graphFetch = useGraphFetch();
  const [isValidating, setIsValidating] = useState(false);
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(
    null,
  );

  const validate = useCallback(
    async (
      rows: BulkCsvRow[],
      suffix: string,
      domain: string,
    ): Promise<ValidatedBulkRow[]> => {
      setIsValidating(true);

      // Phase 1 — synchronous field + UPN validation (no network).
      const validated: ValidatedBulkRow[] = rows.map((row) => {
        const base: ValidatedBulkRow = {
          source: row,
          state: "ready",
          upn: "",
          displayName: "",
          managerId: null,
          managerDisplayName: null,
          recipientEmail: null,
          applyStatus: "pending",
        };
        if (!row.firstName || !row.lastName) {
          return { ...base, state: "error", reason: "Missing first name or last name." };
        }
        if (!row.manager) {
          return { ...base, state: "error", reason: "Missing manager (UPN or email)." };
        }
        const upnLocal = buildUpnLocal(row.firstName, row.lastName, suffix);
        if (!upnLocal) {
          return {
            ...base,
            state: "error",
            reason: "First/last name has no valid characters for a sign-in name.",
          };
        }
        const upnError = validateUpnLocal(upnLocal, suffix);
        if (upnError) {
          return { ...base, state: "error", reason: upnError };
        }
        return {
          ...base,
          upn: `${upnLocal}@${domain}`,
          displayName: `${row.firstName} ${row.lastName}${suffix}`,
        };
      });

      // Phase 2 — intra-file duplicate UPNs (keep the first, flag the rest).
      const firstSeen = new Map<string, number>();
      for (const v of validated) {
        if (v.state === "error" || !v.upn) continue;
        const key = v.upn.toLowerCase();
        const first = firstSeen.get(key);
        if (first !== undefined) {
          v.state = "error";
          v.reason = `Duplicate of row ${first} in this file.`;
        } else {
          firstSeen.set(key, v.source.rowNumber);
        }
      }

      // Phase 3 — manager resolution (cached/deduped) + existence check,
      // bounded concurrency, only for rows still candidate.
      const candidates = validated.filter((v) => v.state === "ready");
      const managerCache = new Map<string, ManagerInfo | null>();
      let done = 0;
      setProgress({ done: 0, total: candidates.length });
      try {
        await runPool(candidates, BULK_LOOKUP_CONCURRENCY, async (v) => {
          try {
            // Existence takes precedence: an already-created account is skipped
            // regardless of its CSV manager — nothing to create, nothing to fix
            // (and no point resolving the manager for it). Checked on every
            // verified domain, so a moved account is skipped too; a failed
            // read errors the row (catch below) rather than passing as free.
            const existing = await findAccountsByLocalPart(graphFetch, v.upn.split("@")[0]);
            if (existing.length > 0) {
              v.state = "skip-exists";
              v.reason = `An account for this name already exists as ${listUpns(existing)}.`;
              return;
            }
            const mgrKey = v.source.manager.toLowerCase();
            let mgr = managerCache.get(mgrKey);
            if (mgr === undefined) {
              mgr = await resolveManager(graphFetch, v.source.manager);
              managerCache.set(mgrKey, mgr);
            }
            if (!mgr) {
              v.state = "error";
              v.reason = `Manager not found: ${v.source.manager}. Use the manager's UPN or email, not their display name.`;
              return;
            }
            if (mgr.accountEnabled === false) {
              v.state = "error";
              v.reason = `Manager account is disabled: ${v.source.manager}.`;
              return;
            }
            v.managerId = mgr.id;
            v.managerDisplayName = mgr.displayName;
            v.recipientEmail = mgr.mail ?? mgr.userPrincipalName;
          } catch (err) {
            v.state = "error";
            v.reason = getErrorMessage(err);
          } finally {
            done += 1;
            setProgress({ done, total: candidates.length });
          }
        });
      } finally {
        setIsValidating(false);
        setProgress(null);
      }

      return validated;
    },
    [graphFetch],
  );

  return { validate, isValidating, progress };
}

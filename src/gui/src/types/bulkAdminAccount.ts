// Types for the bulk admin-account CSV import flow (see BulkAdminAccountDialog
// + useBulkValidateRows + useBulkCreateAdminAccounts).

/** A raw CSV row after header canonicalization, before validation. */
export interface BulkCsvRow {
  /** 1-based index among data rows — used in "Duplicate of row N" messages. */
  rowNumber: number;
  firstName: string;
  lastName: string;
  /** UPN or email of the owning Office user (manager). */
  manager: string;
}

/**
 * Validation outcome for a row:
 * - "ready"       → will be created (green)
 * - "skip-exists" → an admin with this UPN already exists; skipped (amber)
 * - "error"       → invalid; not created (red), see `reason`
 */
export type BulkRowState = "ready" | "skip-exists" | "error";

/** Live status while the create phase runs. */
export type BulkApplyStatus = "pending" | "creating" | "created" | "failed";

/** A CSV row after validation + manager/existence resolution. */
export interface ValidatedBulkRow {
  source: BulkCsvRow;
  state: BulkRowState;
  /** Populated for "error" (why it's invalid) and "skip-exists". */
  reason?: string;
  // Derived identity
  upn: string; // "" when the name has no valid sign-in characters
  displayName: string;
  // Resolved references (null until/unless resolved)
  managerId: string | null;
  managerDisplayName: string | null;
  recipientEmail: string | null;
  // Live apply status during the create phase
  applyStatus: BulkApplyStatus;
  applyError?: string;
  /** Non-fatal per-account warnings (group / TAP / mail) from the create result. */
  warnings?: string[];
}

/** Final tally shown after a bulk run. */
export interface BulkCreateSummary {
  total: number;
  created: number;
  failed: number;
  skipped: number;
  mailSent: number;
  /** Object ids of the accounts actually created — used for a targeted list refresh */
  createdIds: string[];
}

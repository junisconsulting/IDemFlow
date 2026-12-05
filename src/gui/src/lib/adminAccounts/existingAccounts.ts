// Finds existing accounts by the local part of their sign-in name, on every
// verified domain of the tenant. An account moved to another domain (for
// example with Switch-AdminAccountDomain.ps1) keeps its local part, so a
// lookup of the full UPN on the configured domain would call the name free and
// create a second account for the same owner. Shared by the
// create core, the create form's live check, the bulk validation and the
// onboarding re-send, so the four can never disagree about what exists.

import type { GraphFetch } from "@/lib/graph/executeGraphFetch";
import { fetchAllPages } from "@/lib/graphHelpers";
import { ADMIN_ACCOUNT_READ_SCOPES } from "@/config/authConfig";

/** An account whose sign-in name carries the looked-up local part. */
export interface ExistingAccount {
  id: string;
  userPrincipalName: string;
  accountEnabled: boolean;
}

/**
 * Every account named `<upnLocal>@<any domain>`. The `@` inside the
 * `startsWith` pins the whole local part, so `max.mustermann` never matches
 * `max.mustermann2` (verified live 2026-11-02). No quote escaping: the local
 * part comes from `buildUpnLocal`, which keeps only a-z 0-9 . - _ ~, and the
 * backend holds the configured suffix and prefix to the same characters.
 * Throws on a failed read — callers decide whether that blocks.
 */
export function findAccountsByLocalPart(
  graphFetch: GraphFetch,
  upnLocal: string,
): Promise<ExistingAccount[]> {
  const filter = `startsWith(userPrincipalName,'${upnLocal}@')`;
  return fetchAllPages<ExistingAccount>(
    graphFetch,
    `/users?$filter=${encodeURIComponent(filter)}&$select=id,userPrincipalName,accountEnabled`,
    ADMIN_ACCOUNT_READ_SCOPES,
  );
}

/** Every found sign-in name, comma-separated — the messages name all of them. */
export function listUpns(accounts: ExistingAccount[]): string {
  return accounts.map((a) => a.userPrincipalName).join(", ");
}

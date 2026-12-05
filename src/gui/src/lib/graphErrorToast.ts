/**
 * Toast notifications for Graph calls the tenant REFUSED.
 *
 * The problem this solves: an admin without the required directory role or
 * consent clicks something and nothing visibly happens. The failure is real,
 * but it lands in a hook's `error` slot that a page may render subtly, far
 * from where the admin was looking — or, on a background refetch, nowhere at
 * all.
 *
 * WHY ONLY 401/403, and why only at the query boundary:
 *
 * This module is deliberately NOT wired into `executeGraphFetch`. Dozens of
 * reads across the app catch their own failures on purpose and degrade — the
 * Access Analyzer keeps a SharePoint row when the site read answers
 * `accessDenied`, Exchange application RBAC treats a 400 as "no Exchange
 * service principal", a multi-tenant app's application object legitimately
 * 404s, and a resource API that cannot be read falls back to raw GUIDs. Those
 * are documented, expected outcomes. Toasting from the transport layer would
 * fire on every one of them and bury the failures that matter in noise.
 *
 * An error that reaches the QUERY boundary is one nobody chose to handle.
 * That is the signal worth showing, and it is why the existing best-effort
 * catches are what make a global handler safe rather than noisy.
 *
 * Other statuses are left alone: a 404 or a 500 is a broken thing, usually
 * already rendered as an error state by the page. 401 and 403 are different —
 * they are about the ADMIN, they are actionable (activate a PIM role, grant
 * consent), and they are the ones that otherwise look like "nothing happened".
 */

import { toast } from "sonner";
import { GraphApiError, getErrorMessage, isPremiumLicenseError, isRoleRestrictionError } from "@/lib/errors";

/** Statuses meaning "you were refused", as opposed to "something broke". */
const REFUSAL_STATUSES = new Set([401, 403]);

/** Headline for a refusal, naming the fix rather than the symptom. */
function refusalTitle(error: GraphApiError): string {
  if (error.status === 401) return "Session expired";
  // Must be checked before the generic 403: the two look identical from the
  // outside but need opposite fixes — a role activation vs an admin consent.
  if (isRoleRestrictionError(error)) return "Directory role required";
  // Neither consent nor a role fixes this one: the tenant lacks the license.
  if (isPremiumLicenseError(error)) return "License required";
  return "Permission denied";
}

/**
 * Stable id so simultaneous identical refusals collapse into one toast.
 *
 * Opening a page fires several queries at once; without this, one missing
 * consent produces a stack of identical popups. Sonner replaces a toast that
 * reuses an id, so the admin sees exactly one per distinct problem.
 */
function dedupeKey(error: GraphApiError): string {
  return `graph-refusal:${error.status}:${error.body?.error?.code ?? "unknown"}`;
}

/**
 * Show a refusal to the admin, or do nothing if this error is not one.
 *
 * Safe to call with any thrown value.
 */
export function notifyGraphRefusal(error: unknown): void {
  if (!(error instanceof GraphApiError)) return;
  if (!REFUSAL_STATUSES.has(error.status)) return;

  toast.error(refusalTitle(error), {
    id: dedupeKey(error),
    description: getErrorMessage(error),
    // Longer than a normal toast: these carry an instruction to act on, and
    // the admin may have been looking at another part of the screen.
    duration: 10_000,
  });
}

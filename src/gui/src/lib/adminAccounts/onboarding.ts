// The two onboarding steps that are identical for a freshly created admin
// account and for a re-send: issue a single-use Temporary Access Pass, then
// mail it to the owning Office user. Factored out of createAdminAccount so the
// create path and the re-send path can never drift apart — the TAP retry
// budget and the mail payload are tuned behaviour, not boilerplate.
//
// The re-send exists because the TAP is single-use by design: an owner who
// does not complete the passkey setup on the first try has burned it, and
// multi-use TAPs are deliberately not an option for privileged accounts.

import type { GraphFetch } from "@/lib/graph/executeGraphFetch";
import type { BackendAuthMode } from "@/contexts/SettingsContext";
import { getErrorMessage, GraphApiError } from "@/lib/errors";
import { adminFetch } from "@/lib/adminApi";
import { findAccountsByLocalPart, listUpns } from "@/lib/adminAccounts/existingAccounts";
import {
  ADMIN_ACCOUNT_READ_SCOPES,
  TAP_WRITE_SCOPES,
} from "@/config/authConfig";
import type {
  ResendOnboardingPayload,
  ResendOnboardingResult,
} from "@/types/adminAccountUser";

// Backoff schedule (ms) for issuing the TAP. A just-created user is often not
// yet replicated to the directory replica that serves the authentication-
// methods endpoint, so the first POST(s) can fail transiently — 404/400, but
// also 403 accessDenied "Request Authorization failed" when the TAP method
// policy is scoped to a group and a just-added membership hasn't propagated to
// the policy evaluation yet. These delays give propagation ~86s to catch up
// before giving up and warning the operator.
//
// The re-send path reuses the same budget: the account is long replicated
// there, but the TAP deleted moments earlier is itself only eventually
// consistent, so the same retries cover it.
// shortcut: ~90s ceiling covers observed policy-scope propagation; rare
// multi-minute lag still falls through to "issue the TAP manually".
// A 429 lands here like any other failure — executeGraphFetch never repeats
// a write — and gets the same fixed backoff, without reading Retry-After.
// This loop is the one place the browser app re-sends a write: after ANY
// thrown error, which includes a 5xx or network error that may already have
// created the pass. A second create while a pass exists is documented to
// fail (not verified here), so such a run ends in "issue the TAP manually"
// rather than in two passes.
const TAP_RETRY_DELAYS_MS = [2000, 3000, 5000, 8000, 8000, 15000, 15000, 15000, 15000];

/**
 * Issue a single-use Temporary Access Pass for one account, retrying through
 * the backoff schedule above.
 *
 * SINGLE-USE by design: the passkeys-only onboarding flow needs the TAP
 * exactly once (the initial Authenticator sign-in on the phone); the second
 * passkey is registered on the PC by authenticating with the phone passkey via
 * QR code, never with the TAP. Single-use is also accepted regardless of the
 * tenant TAP policy's one-time setting.
 *
 * Never throws — the caller decides whether a failure is fatal (re-send) or
 * only a warning (create, where the account already exists).
 */
export async function issueTemporaryAccessPass(
  graphFetch: GraphFetch,
  userKey: string,
  lifetimeMinutes: number,
): Promise<{ tapValue: string | null; error: unknown }> {
  let lastError: unknown = null;
  for (let attempt = 0; attempt <= TAP_RETRY_DELAYS_MS.length; attempt++) {
    try {
      const response = await graphFetch(
        `/users/${userKey}/authentication/temporaryAccessPassMethods`,
        {
          method: "POST",
          scopes: TAP_WRITE_SCOPES,
          body: JSON.stringify({
            lifetimeInMinutes: lifetimeMinutes,
            isUsableOnce: true,
          }),
        },
      );
      const tap = await response.json();
      return { tapValue: tap.temporaryAccessPass ?? null, error: null };
    } catch (err) {
      lastError = err;
      // Treat every failure as potentially transient (propagation lag) and
      // back off until the retry budget is exhausted. A genuine permission
      // error therefore only surfaces after ~90s — acceptable, because the
      // message below still carries the real Graph status + code.
      const delayMs = TAP_RETRY_DELAYS_MS[attempt];
      if (delayMs === undefined) break;
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
  }
  return { tapValue: null, error: lastError };
}

/**
 * Render a TAP failure with the real Graph status + code + message. The
 * generic mapping alone hides the cause, and both callers must word it the
 * same way so a support ticket reads identically either way.
 */
export function formatTapFailure(err: unknown): string {
  if (!(err instanceof GraphApiError)) return getErrorMessage(err);
  const code = err.body?.error?.code ? `, ${err.body.error.code}` : "";
  const message = err.body?.error?.message ?? getErrorMessage(err);
  return `${message} (HTTP ${err.status}${code})`;
}

/** What the mail forward needs from its caller's React context. */
export interface OnboardingMailDeps {
  backendAuthMode: BackendAuthMode;
  /** Acquire a fresh Mail.Send bearer for the backend mail forward. Called
   *  lazily and only in delegated mode; a getter (not a token) lets a long
   *  bulk run re-acquire per row instead of reusing a stale token. */
  getMailToken: () => Promise<string>;
}

/**
 * Mail the TAP to the owning Office user — the admin account itself has no
 * mailbox. Goes through the backend so the notification template, branding and
 * sender mailbox are the same as for every other IDemFlow mail. Throws on
 * failure; the caller decides how loud that is.
 */
export async function sendOnboardingMail(
  deps: OnboardingMailDeps,
  args: {
    to: string;
    recipientName: string;
    adminUpn: string;
    tapValue: string;
    tapLifetimeMinutes: number;
  },
): Promise<void> {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
  };
  // Delegated mode: the backend has no credentials of its own — it needs the
  // signed-in admin's Mail.Send token forwarded.
  if (deps.backendAuthMode === "delegated") {
    const token = await deps.getMailToken();
    headers.Authorization = `Bearer ${token}`;
  }
  const response = await adminFetch("/api/admin-accounts/send-onboarding", {
    method: "POST",
    headers,
    body: JSON.stringify({
      to: args.to,
      recipientName: args.recipientName,
      adminUpn: args.adminUpn,
      tapValue: args.tapValue,
      // One decimal, not a whole-number round: the Settings UI only allows
      // whole hours ("8"), but an API-set 90 min must render "1.5 hours" in
      // the mail rather than a lying "2".
      tapValidHours: Math.round((args.tapLifetimeMinutes / 60) * 10) / 10,
    }),
  });
  if (!response.ok) {
    const body = await response.json().catch(() => ({}));
    throw new Error(body.error || `Mail endpoint returned ${response.status}`);
  }
}

/** Dependencies the re-send core needs from its caller's React context. */
export interface ResendOnboardingDeps extends OnboardingMailDeps {
  graphFetch: GraphFetch;
  /** Lifetime (minutes) of the single-use onboarding TAP, configured in
   *  Settings → Governance → Admin Onboarding. */
  tapLifetimeMinutes: number;
  /** Optional per-step progress label (drives the dialog spinner). */
  onProgress?: (label: string) => void;
}

/**
 * Issue a FRESH Temporary Access Pass for an existing admin account and mail
 * it to the owning Office user again.
 *
 * Every step is fatal: unlike the create flow there is no freshly created
 * account worth preserving, and a half-finished re-send (old TAP revoked, no
 * new one delivered) must be reported as a failure, never as a warning next to
 * a success toast.
 */
export async function resendAdminOnboarding(
  deps: ResendOnboardingDeps,
  payload: ResendOnboardingPayload,
): Promise<ResendOnboardingResult> {
  const { graphFetch } = deps;

  deps.onProgress?.("Checking the existing admin account…");

  // Step 1: Find the account by the local part of the sign-in name, on every
  // verified domain — an account moved to another domain keeps its local part,
  // and the re-send acts on the account found, whatever its domain.
  // None means the caller reached this path on a stale availability check —
  // the create flow is the right one.
  const { upnLocal } = payload;
  const matches = await findAccountsByLocalPart(graphFetch, upnLocal);
  if (matches.length === 0) {
    throw new Error(
      `No account named ${upnLocal} exists on any domain of this tenant — create it instead of re-sending its onboarding mail.`,
    );
  }
  // Two accounts share the local part (e.g. one moved, one created on the new
  // domain). Picking one could mail a working pass for the wrong account.
  if (matches.length > 1) {
    throw new Error(
      `More than one account matches this name: ${listUpns(matches)}. No Temporary Access Pass was issued — IDemFlow does not pick one; issue the pass in Entra for the right account.`,
    );
  }
  const account = matches[0];

  // Step 1b: Ownership gate. A matching UPN does not prove the account belongs
  // to the selected Office user — two people can share a name. Without this
  // check a re-send would issue a Temporary Access Pass for somebody else's
  // privileged account and mail it to the wrong mailbox, which is not a
  // mistake that can be taken back. Fail closed, including when no manager is
  // set at all: the owner is what the mail is addressed to.
  let owner: { id: string; displayName: string } | null = null;
  try {
    const response = await graphFetch(
      `/users/${account.id}/manager?$select=id,displayName`,
      { scopes: ADMIN_ACCOUNT_READ_SCOPES },
    );
    owner = await response.json();
  } catch (err) {
    if (!(err instanceof GraphApiError && err.status === 404)) throw err;
  }
  if (!owner) {
    throw new Error(
      `${account.userPrincipalName} has no Office user set as its manager, so IDemFlow cannot confirm who it belongs to. Set the manager in Entra first, then re-send.`,
    );
  }
  if (owner.id !== payload.managerId) {
    throw new Error(
      `${account.userPrincipalName} belongs to ${owner.displayName}, not to ${payload.managerDisplayName}. No Temporary Access Pass was issued — pick the Office user this admin account actually belongs to.`,
    );
  }
  if (!account.accountEnabled) {
    throw new Error(
      `${account.userPrincipalName} is disabled. Enable the account in Entra before onboarding its owner.`,
    );
  }

  deps.onProgress?.("Replacing the Temporary Access Pass…");

  // Step 2+3: Entra allows exactly ONE Temporary Access Pass per user, so an
  // existing one (usable or already burned) has to go before a new one can be
  // issued — a plain POST would answer 400. Deleting first is also the point
  // of the feature: whatever the owner still has in their mailbox stops
  // working the moment this succeeds.
  const listResponse = await graphFetch(
    `/users/${account.id}/authentication/temporaryAccessPassMethods`,
    { scopes: TAP_WRITE_SCOPES },
  );
  const existing: { value?: Array<{ id: string }> } = await listResponse.json();
  const existingMethods = existing.value ?? [];
  for (const method of existingMethods) {
    await graphFetch(
      `/users/${account.id}/authentication/temporaryAccessPassMethods/${method.id}`,
      { method: "DELETE", scopes: TAP_WRITE_SCOPES },
    );
  }

  // Step 4: Issue the replacement.
  const { tapValue, error } = await issueTemporaryAccessPass(
    graphFetch,
    account.id,
    deps.tapLifetimeMinutes,
  );
  if (error || !tapValue) {
    throw new Error(
      `Could not issue a new Temporary Access Pass: ${
        error ? formatTapFailure(error) : "Microsoft Graph returned no pass value"
      }. The previous pass, if there was one, has already been revoked — issue a new one in Entra.`,
    );
  }

  // Step 5: Mail it. A failure here leaves a valid, undelivered TAP behind,
  // so the message has to say so — the operator's next move is Entra, not a
  // second click on this button.
  deps.onProgress?.("Sending the onboarding email…");
  try {
    await sendOnboardingMail(deps, {
      to: payload.recipientEmail,
      recipientName: payload.managerDisplayName,
      adminUpn: account.userPrincipalName,
      tapValue,
      tapLifetimeMinutes: deps.tapLifetimeMinutes,
    });
  } catch (err) {
    throw new Error(
      `A new Temporary Access Pass was issued for ${account.userPrincipalName}, but the onboarding email could not be sent: ${getErrorMessage(err)}. The previous pass is no longer valid — read the new one in Entra or try again.`,
    );
  }

  return {
    adminUpn: account.userPrincipalName,
    recipientEmail: payload.recipientEmail,
    revokedExistingTap: existingMethods.length > 0,
  };
}

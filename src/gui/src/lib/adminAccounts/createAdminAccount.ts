// Single-account creation core, factored out of useCreateAdminAccountUser so
// the single-create hook AND the bulk-import orchestrator run the exact same
// flow (existence guard → owner's usage location → POST /users → manager →
// optional groups → single-use TAP with replication-retry → onboarding mail).
// Keeping one implementation means the carefully-tuned TAP/replication
// behavior can never drift between the two callers.

import type { GraphFetch } from "@/lib/graph/executeGraphFetch";
import { GraphApiError, getErrorMessage } from "@/lib/errors";
import { buildUpnLocal } from "@/lib/upn";
import { findAccountsByLocalPart, listUpns } from "@/lib/adminAccounts/existingAccounts";
import {
  formatTapFailure,
  issueTemporaryAccessPass,
  sendOnboardingMail,
  type OnboardingMailDeps,
} from "@/lib/adminAccounts/onboarding";
import {
  ADMIN_ACCOUNT_READ_SCOPES,
  ADMIN_ACCOUNT_WRITE_SCOPES,
  GROUP_WRITE_SCOPES,
} from "@/config/authConfig";
import type {
  CreateAdminAccountPayload,
  CreateAdminAccountResult,
} from "@/types/adminAccountUser";

/**
 * Dependencies the create core needs from its caller. The single hook and the
 * bulk orchestrator each supply these from their own React context.
 */
export interface CreateAdminAccountDeps extends OnboardingMailDeps {
  graphFetch: GraphFetch;
  /** Primary admin-account UPN suffix, e.g. "_admin". */
  suffix: string;
  /** Configured external-employee UPN prefix, e.g. "external". Applied only
   *  when the payload flags the account as external; empty = feature off. */
  externalPrefix: string;
  /** Verified domain the UPN is built on: the one configured for this kind
   *  of account in Settings → Governance → Admin Onboarding, resolved and
   *  checked for eligibility by useAccountDomain. Empty = not resolved. */
  accountDomain: string;
  /** Lifetime (minutes) of the single-use onboarding TAP, configured in
   *  Settings → Governance → Admin Onboarding. The tenant's TAP policy is
   *  the hard cap — Entra rejects values above it with a 400, surfaced
   *  as a warning ("issue the TAP manually"). */
  tapLifetimeMinutes: number;
  /** Optional per-step progress label (drives the single-form spinner; the
   *  bulk run omits it and shows a per-row status instead). */
  onProgress?: (label: string) => void;
}

/**
 * What the admin reads when Graph refuses POST /users. The generic mapping
 * points at admin consent, but User.ReadWrite.All is consented here: the usual
 * cause is the admin's own directory right. Named as the right, not a role,
 * because a custom role can carry it too.
 */
export const USER_CREATE_DENIED =
  "Creating users needs the directory permission microsoft.directory/users/create, for example through the User Administrator role. If it is eligible for you in PIM, activate it first. No account was created.";

/**
 * Generates a cryptographically strong temporary password.
 * Meets Entra ID complexity requirements: uppercase, lowercase, digit, symbol.
 */
function generateTemporaryPassword(): string {
  const uppercase = "ABCDEFGHJKLMNPQRSTUVWXYZ";
  const lowercase = "abcdefghjkmnpqrstuvwxyz";
  const digits = "23456789";
  const symbols = "!@#$%&*_+-=";
  const allChars = uppercase + lowercase + digits + symbols;

  const array = new Uint8Array(32);
  crypto.getRandomValues(array);

  // Ensure at least one character from each required category
  const password: string[] = [
    uppercase[array[0] % uppercase.length],
    lowercase[array[1] % lowercase.length],
    digits[array[2] % digits.length],
    symbols[array[3] % symbols.length],
  ];

  // Fill remaining positions with random characters
  for (let i = 4; i < 32; i++) {
    password.push(allChars[array[i] % allChars.length]);
  }

  // Shuffle using Fisher-Yates to avoid predictable category positions
  const shuffleArray = new Uint8Array(password.length);
  crypto.getRandomValues(shuffleArray);
  for (let i = password.length - 1; i > 0; i--) {
    const j = shuffleArray[i] % (i + 1);
    [password[i], password[j]] = [password[j], password[i]];
  }

  return password.join("");
}

/**
 * Create one admin account end-to-end. Throws on a fatal failure (bad config,
 * existence conflict, or the core POST /users / manager link). Non-fatal steps
 * (group / TAP / mail) are collected into `warnings` and never abort the
 * account. Callers own error handling.
 */
export async function createAdminAccount(
  deps: CreateAdminAccountDeps,
  payload: CreateAdminAccountPayload,
): Promise<CreateAdminAccountResult> {
  const { graphFetch, suffix, externalPrefix, accountDomain } = deps;

  // shortcut: no empty-suffix guard. Admin mode always carries the configured
  // suffix (the Settings card prevents clearing it); bulk "user" mode passes
  // "" on purpose so an empty suffix yields a plain cloud-only user.
  // Fail closed: without a resolved domain we must not build a UPN against a
  // guessed (possibly federated) domain. The hooks throw useAccountDomain's
  // own reason before they get here; this covers a domain still being read.
  if (!accountDomain) {
    throw new Error(
      "The domain for new accounts has not been resolved yet — no account was created. Try again in a moment.",
    );
  }

  // Derive UPN and display name from first/last name
  // Uses shared sanitization: spaces -> hyphens, invalid chars stripped.
  // Only the UPN (and the mailNickname derived from it) carries the external
  // marker — displayName/surname stay clean by design.
  const upnLocal = buildUpnLocal(
    payload.givenName,
    payload.surname,
    suffix,
    payload.isExternal ? externalPrefix : "",
  );
  const upn = `${upnLocal}@${accountDomain}`;
  const displayName = `${payload.givenName} ${payload.surname}${suffix}`;
  const temporaryPassword = generateTemporaryPassword();

  deps.onProgress?.("Checking the sign-in name…");
  // Step 0: Authoritative existence guard, on EVERY verified domain: an
  // account moved to another domain keeps its local part, so it is the same
  // owner's account. A failed read throws — never create on an unknown.
  const existing = await findAccountsByLocalPart(graphFetch, upnLocal);
  if (existing.length > 0) {
    throw new Error(
      `An account for this name already exists as ${listUpns(existing)}. Choose a different first/last name combination.`,
    );
  }

  // Step 0b: Read the owning Office user's usage location so the admin
  // account inherits the country its owner is in, instead of a hardcoded one
  // (Entra needs it before a license can be assigned directly; group-based
  // licensing falls back to the directory's country). Best effort: an owner
  // without one, or a failed read, leaves the property unset — it must never
  // block the account itself, which is how creation behaved before.
  let usageLocation: string | null | undefined;
  try {
    const ownerResponse = await graphFetch(
      `/users/${payload.managerId}?$select=usageLocation`,
      { scopes: ADMIN_ACCOUNT_READ_SCOPES },
    );
    ({ usageLocation } = (await ownerResponse.json()) as {
      usageLocation?: string | null;
    });
  } catch {
    usageLocation = undefined;
  }

  // Step 1: Create the admin account user
  deps.onProgress?.("Creating the admin account…");
  const createResponse = await graphFetch("/users", {
    method: "POST",
    scopes: ADMIN_ACCOUNT_WRITE_SCOPES,
    body: JSON.stringify({
      accountEnabled: true,
      displayName,
      givenName: payload.givenName,
      surname: `${payload.surname}${suffix}`,
      userPrincipalName: upn,
      mailNickname: upnLocal,
      ...(usageLocation ? { usageLocation } : {}),
      // Tag admin accounts with employeeType "admin" for reporting. It has no
      // membership effect: dynamic rules cannot use employeeType (see
      // groups.md §10.1); the UPN suffix is the anchor.
      // Only admin accounts carry a suffix — a plain bulk-imported user
      // (empty suffix, kind "user") stays untagged.
      ...(suffix ? { employeeType: "admin" } : {}),
      passwordProfile: {
        forceChangePasswordNextSignIn: true,
        password: temporaryPassword,
      },
    }),
  }).catch((err: unknown) => {
    if (
      err instanceof GraphApiError &&
      err.status === 403 &&
      err.body?.error?.code === "Authorization_RequestDenied"
    ) {
      throw new Error(USER_CREATE_DENIED);
    }
    throw err;
  });

  const createdUser = await createResponse.json();

  // Step 2: Set the Manager attribute to link to the corresponding Office user
  await graphFetch(`/users/${createdUser.id}/manager/$ref`, {
    method: "PUT",
    scopes: ADMIN_ACCOUNT_WRITE_SCOPES,
    body: JSON.stringify({
      "@odata.id": `https://graph.microsoft.com/v1.0/users/${payload.managerId}`,
    }),
  });

  // Steps 3–5 are non-fatal: the account already exists, so a failure
  // here is surfaced as a warning rather than aborting (deleting a
  // freshly created admin is riskier than leaving it for follow-up).
  const warnings: string[] = [];

  // Step 2b: Store the notification address as the account's alternate
  // email (otherMails). The admin account has no mailbox, and Microsoft
  // resolves admin communications (billing, service, security digests)
  // via primary/alternate email — without this, those mails silently
  // never arrive. Unlike `mail`, otherMails is not mirrored into
  // proxyAddresses, so pointing it at the manager's real mailbox (or a
  // shared IAM inbox) cannot conflict with existing addresses.
  //
  // `mail` is deliberately left EMPTY. Routing notifications through a plus
  // address on the owner's mailbox was tried and rejected: it only survives
  // where Exchange Online is the first inbound hop, because a gateway in
  // front of EXO validates recipients against the directory, where a plus
  // address does not exist. otherMails alone works better, and `mail` cannot
  // be set back to null once written — so not writing it is the only way to
  // keep that option open.
  //
  // Note that otherMails doubles as the alternate-email gate of self-service
  // password reset — a recovery path for a privileged account anchored in the
  // Office mailbox. Disable SSPR for admins tenant-wide
  // (authorizationPolicy.allowedToUseSSPR) rather than leaving the account
  // without a working notification address.
  if (payload.recipientEmail) {
    try {
      await graphFetch(`/users/${createdUser.id}`, {
        method: "PATCH",
        scopes: ADMIN_ACCOUNT_WRITE_SCOPES,
        body: JSON.stringify({ otherMails: [payload.recipientEmail] }),
      });
    } catch (err) {
      warnings.push(
        `Account created, but the alternate email for Microsoft admin notifications could not be set: ${getErrorMessage(err)}`,
      );
    }
  }

  // Step 3: Add the new admin to each selected group — typically the
  // targeting handle that scopes the account into the admin Conditional
  // Access policies (phishing-resistant sign-in etc.). No group is allowed:
  // a tenant may scope those policies to a dynamic group on the admin UPN
  // suffix instead. Dynamic membership is processed asynchronously, though —
  // if the TAP policy is scoped to such a group, the retry budget below may
  // run out first and the operator gets the "issue the TAP manually" warning.
  // Sequential and awaited on purpose: the TAP below must only be issued once
  // every membership exists, or a group-scoped TAP policy refuses it. One
  // failing group is a warning and does not stop the others.
  for (const group of payload.groups) {
    deps.onProgress?.(`Adding the account to "${group.displayName}"…`);
    try {
      await graphFetch(`/groups/${group.id}/members/$ref`, {
        method: "POST",
        scopes: GROUP_WRITE_SCOPES,
        body: JSON.stringify({
          "@odata.id": `https://graph.microsoft.com/v1.0/directoryObjects/${createdUser.id}`,
        }),
      });
    } catch (err) {
      warnings.push(
        `Account created, but it could not be added to "${group.displayName}": ${getErrorMessage(err)}`,
      );
    }
  }

  // Step 4: Issue a Temporary Access Pass for self-service onboarding. The
  // single-use rationale and the replication-retry budget live in
  // `issueTemporaryAccessPass`, shared with the onboarding re-send.
  deps.onProgress?.(
    "Issuing the Temporary Access Pass… this can take up to two minutes while the new account finishes provisioning.",
  );
  const { tapValue, error: tapError } = await issueTemporaryAccessPass(
    graphFetch,
    createdUser.id,
    deps.tapLifetimeMinutes,
  );
  if (tapError) {
    warnings.push(
      `Could not issue a Temporary Access Pass: ${formatTapFailure(tapError)}. The account was created — you can issue a TAP manually in Entra and onboard from there.`,
    );
  }

  // Step 5: Email the TAP to the owning Office user (the admin account
  // itself has no mailbox). Skipped if no TAP was issued.
  let mailSent = false;
  if (tapValue) {
    deps.onProgress?.("Sending the onboarding email…");
    try {
      await sendOnboardingMail(deps, {
        to: payload.recipientEmail,
        recipientName: payload.managerDisplayName,
        adminUpn: upn,
        tapValue,
        tapLifetimeMinutes: deps.tapLifetimeMinutes,
      });
      mailSent = true;
    } catch (err) {
      warnings.push(
        `Account created, but the onboarding email could not be sent: ${getErrorMessage(err)}`,
      );
    }
  }

  return {
    user: {
      id: createdUser.id,
      displayName: createdUser.displayName,
      userPrincipalName: createdUser.userPrincipalName,
      givenName: createdUser.givenName,
      surname: createdUser.surname,
      accountEnabled: createdUser.accountEnabled,
      manager: {
        id: payload.managerId,
        displayName: payload.managerDisplayName,
        userPrincipalName: "",
        accountEnabled: true,
        mail: payload.recipientEmail,
      },
    },
    temporaryPassword,
    tapValue,
    tapLifetimeMinutes: deps.tapLifetimeMinutes,
    tapIssued: tapValue !== null,
    mailSent,
    warnings,
  };
}

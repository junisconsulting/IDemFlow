/**
 * Rules for the mail recipients an automation is configured with. Pure.
 */

/** The fields of a directory user the address choice reads. */
export interface RecipientCandidate {
  mail?: string | null;
  otherMails?: readonly string[] | null;
}

/**
 * The address a directory pick is stored as, or null when the user has none.
 *
 * `mail` first — the user's mailbox. Then the first `otherMails` entry: a
 * dedicated admin account has no mailbox, and IDemFlow routes its
 * notifications to the owning office user through that attribute. Never the
 * UPN: it is a sign-in name, and on a mailbox-less account (or wherever the
 * UPN differs from the mail address) a mail to it bounces at send time.
 */
export function recipientAddress(user: RecipientCandidate): string | null {
  const mail = user.mail?.trim();
  if (mail) return mail;
  const alternate = user.otherMails?.map((m) => m.trim()).find(Boolean);
  return alternate ?? null;
}

/**
 * Whether an address lies outside the tenant's verified domains — a mail
 * to it leaves the organisation. Unknown domains (still loading, or not
 * readable) are never reported as outside: no warning beats a wrong one.
 */
export function isOutsideDomains(address: string, verifiedDomains: readonly string[] | null): boolean {
  if (!verifiedDomains || verifiedDomains.length === 0) return false;
  const domain = address.split("@")[1]?.trim().toLowerCase();
  if (!domain) return false;
  return !verifiedDomains.some((d) => d.toLowerCase() === domain);
}

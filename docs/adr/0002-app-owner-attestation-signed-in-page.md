# App owners answer the attestation on a signed-in IDemFlow page

2026-10-16 · Accepted

Amended by [ADR 0004](0004-admins-and-self-service-users-sign-in-separately.md): owners sign in
through IDemFlow Self-Service; *Assignment required* = No now applies to that registration only.

The App Owner Attestation job mails every owner of app registrations one digest per campaign and
asks, per app, whether it is still needed. The owner answers on an IDemFlow page they sign in to
with their own Entra account; the buttons in the mail are deep links to that page (built from the
`idemflowUrl` setting). This makes app owners the first non-admin audience of IDemFlow: they can
already sign in (the app registration keeps "Assignment required" set to No), but the backend
needs an endpoint that accepts a signed-in non-admin and limits them to the apps they own.

## Considered options

- **Signed one-click links in the mail, no sign-in.** Rejected: the link is the credential, so
  anyone the mail is forwarded to can decide for the owner, and link scanners such as Safe Links
  open every link before the recipient does, so a GET could never carry the decision.
- **Outlook Actionable Messages.** Rejected: every self-hosted instance would need its own app
  registration, an Organization-scope registration in the Actionable Email Developer Dashboard
  approved by the customer's Exchange or Global Administrator, and an HTTPS endpoint reachable
  from the internet. Support in the new Outlook for Windows is undocumented.
- **No response channel** (the mail only reminds, owners act in the Entra portal). Rejected: a
  campaign that cannot tell "still needed" from "nobody looked" can neither stop its reminders nor
  justify deactivating an app nobody answered for.

## Consequences

- The backend gains its first endpoint for signed-in users without `IDemFlow.Admin`. It must
  prove ownership of each app it is asked about; the admin gate (`auth-gate.cjs`) stays as it is.
- That endpoint only records answers and never writes to the directory. "Not needed" deactivates
  the app in the browser with the owner's own delegated token (an owner may set `isDisabled` on
  their app), so the audit log names the owner and a non-admin request can never trigger a write
  with the instance's credentials. The backend deactivates with its app-only identity only when
  nobody answered by the deadline.
- Owners can reactivate an app they own. Microsoft recommends removing all owners where that must
  not happen; here it is wanted, as the way back from a false positive (an absent single owner).
- Owners who never used IDemFlow land in an admin tool. The page has to make sense on its own,
  reached from the mail.

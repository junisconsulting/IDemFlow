# Admin accounts' passkeys are read per account, not from the registration report

2026-12-06 · Accepted

The start page's passkey check read Microsoft's authentication-method registration report
(`/reports/authenticationMethods/userRegistrationDetails`), which needs Entra ID P1 or P2: in a
tenant without it the check could not run at all, although passkeys themselves need no licence.
IDemFlow now reads each admin account's methods directly
(`/users/{id}/authentication/methods`, delegated `UserAuthenticationMethod.Read.All`), which
Microsoft documents without a licence requirement, in every tenant (it answered in a tenant
without P1/P2, seen live 2026-12-06). Any passkey counts, synced
ones included, because tenants allow those on purpose; the Admin accounts tab shows whether it is
device-bound or synced by its `passkeyType`, and Windows Hello for Business counts as a
device-bound one.

Considered options:

- **The report, with the per-account read as a fallback when the licence is missing**: two read
  paths with two lists of reader roles to keep and test, for no gain the single path lacks.
- **The report alone**: no check without P1/P2, data up to 36 hours old, and its passkey values
  (`passKeyDeviceBound`, `passKeyDeviceBoundAuthenticator`, …) are not documented per method.
- **`fido2Methods` with the narrower `UserAuthMethod-Passkey.Read.All`**: misses Windows Hello
  for Business, and IDemFlow wants to show the other sign-in methods as well.
- **Counting only attested passkeys**: a passkey on Windows cannot be attested, so the second
  passkey of IDemFlow's own admin onboarding would never count.
- **Counting only device-bound passkeys as a finding**: many tenants allow synced passkeys on
  purpose, and those are phishing-resistant too; IDemFlow shows the difference instead.
- **Naming keys from the FIDO Metadata Service**: its terms limit the data to enabling
  authentication and forbid displaying and distributing it; Graph's own `model` names the key.

Consequences: the check needs Global Reader, Privileged Authentication Administrator or Global
Administrator; Reports Reader and Security Reader no longer suffice, and Microsoft documents
that an Authentication Administrator cannot read protected admin accounts. Operators grant one
new delegated permission. Microsoft advises against these APIs for the whole user population,
so they are read for admin accounts only. Without attestation, `passkeyType` is what the
authenticator says about itself.

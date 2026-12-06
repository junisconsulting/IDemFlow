---
paths:
  - "src/gui/src/lib/users/signInMethods.ts"
  - "src/gui/src/hooks/useAdminSignInMethods.ts"
  - "src/gui/src/lib/dashboard/tiles.ts"
---

- Admin accounts' passkeys come from `GET /users/{id}/authentication/methods` per account (ADR 0028), never from
  `/reports/authenticationMethods/userRegistrationDetails`: the report needs Entra ID P1/P2, the per-account read
  documents no licence and answered in a tenant without P1/P2 (seen live 2026-12-06). Delegated `UserAuthenticationMethod.Read.All` plus Global Reader, Privileged Authentication
  Administrator or Global Administrator; an Authentication Administrator cannot read an admin's methods (documented;
  only Global Administrator verified live).
- Its FIDO2 entries carry the same fields as `/fido2Methods` (`passkeyType`, `model`, `aaGuid`, `attestationLevel`,
  `displayName` …), so no second read; `$batch` answers 200 per sub-request (DEV 2026-12-06, pinned in
  `admin-sign-in-methods.int.test.ts`). Seen live: a YubiKey `deviceBound`, attested, `model` "YubiKey 5 Series with
  NFC"; a synced passkey `notAttested` with `model` null.
- A `windowsHelloForBusinessAuthenticationMethod` entry names its device in `displayName`, but not always: of one
  account's two registrations one carried the device name and one `null` (seen live 2026-12-06), so the tooltip says
  "not reported" rather than relying on it.

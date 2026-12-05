---
paths:
  - "src/gui/auth-gate.cjs"
  - "src/gui/server.cjs"
  - "src/gui/src/main.tsx"
  - "src/gui/src/config/authConfig.ts"
  - "src/gui/src/config/runtimeConfig.ts"
  - "src/gui/src/lib/adminApi.ts"
  - "src/gui/src/components/auth/**"
  - "src/gui/src/pages/AppAttestationPage.tsx"
  - "src/gui/src/config/tieringConfig.ts"
  - "scripts/Initialize-IdemFlowApp.ps1"
  - "docs/setup/**"
  - "docs/eam/**"
---

# Entra sign-in and app-role facts

Verified live in the DEV tenant on 2026-10-19/20 (Entra ID P2 trial, B43 P0).

- A group-assigned app role arrives in the ID token's `roles` for members and B2B guests. A guest's ID token carries the resource tenant's `tid` and v2 `iss`; `idp` names the guest's home tenant.
- With `groupMembershipClaims: DirectoryRole`, `wids` is in the **ID token**: Global Administrator appears when assigned directly, through a role-assignable group, and right after a PIM or PIM-for-Groups activation (no wait). Members also carry `b79fbf4d-…` (not a role), guests `13bd1c72-…` (Guest User).
- `groupMembershipClaims: "DirectoryRole, ApplicationGroup"` is accepted: `groups` then lists the app-assigned groups the user is a direct member of, and `wids` stays.
- No ID token (21 read, both clients) carried `scp`, `azp`, `azpacr`, `appid`, `appidacr` or `idtyp`.
- **User Administrator, Directory Writers and Identity Governance Administrator can assign any enterprise app's app role** — to themselves, to a plain group and to a role-assignable group — besides Application, Cloud Application and Hybrid Identity Administrator. An AU-scoped User Administrator cannot (403). Role-assignable groups protect membership, not app-role assignments: an app role that controls T0 rights is a T1→T0 path unless the app also checks the group.
- *Assignment required* = Yes: an unassigned member or guest gets AADSTS50105 on Entra's own page (never returned to the SPA). A session from before the switch keeps rendering from cache; its next silent renewal fails with `invalid_grant` AADSTS50105, which MSAL raises as `InteractionRequiredAuthError` — no loop. An active GA without assignment is admitted; a PIM-eligible GA only after activation.
- Two MSAL clients on one origin with distinct redirect URIs work side by side; switching between them is silent SSO, and signing out of one ends the Entra session of both. They share one `msal.interaction.status` entry per tab: after a sign-in that ended on Entra's error page, the other client in the same tab answers `interaction_in_progress`.
- A Conditional Access policy that targets one app blocks interactive sign-in to that app only (AADSTS53003; page "You don't have access to this", the code behind "More details"), but **not** the silent renewals of an existing session — those are token requests for Microsoft Graph. Cutting sessions needs user-targeted policies on All resources.
- `identitySecurityDefaultsEnforcementPolicy` read back its old value right after a PATCH that had landed: poll the read-back (up to a minute) before judging a toggle. Switched off, it kept acting on sign-ins for about half an hour although it already read `isEnabled: false`: some sign-ins of new users still got the MFA registration ("Install Microsoft Authenticator", no skip; sign-in log error 50072, `requirementProvider` `mfaRegistrationRequiredBySecurityDefaults`; 2026-10-22).
- A token lifetime policy on the application object shortens the ID token. Entra dates `iat` and `nbf` 300 s back and sets `exp` to issue time + lifetime, so `exp − iat` is lifetime + 300 s (policy 900 s → 1200 s; default 3600 s → 3900 s); the token lives the lifetime from issuance (2026-10-22: an app-only token read `iat` = `nbf` = now − 300 s, `exp` = now + 3600 s; P0's ID tokens: `iat` 300 s before their sign-in log entry).
- Delegated creates through Microsoft Graph Command Line Tools — application, service principal, role-assignable group — do not add the caller as owner.
- Permission Watch's engine resolves an app's own app roles as watched rights and reports a new group member as a new holder; owners of the app registration or its service principal are **not** shown as a path (group owners are).

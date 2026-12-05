# Admins and self-service users sign in through separate app registrations

2026-10-20 · Accepted

[ADR 0002](0002-app-owner-attestation-signed-in-page.md) made app owners IDemFlow's first non-admin
audience and kept *Assignment required* = No on the one IDemFlow app registration so that they
could sign in. With that, every member and every B2B guest of the home tenant could sign in, got
tokens carrying every Graph scope consented for the admins, and could read the instance stores
through the backend: the break-glass accounts and approved Conditional Access snapshots of every
connected tenant, the job history, the PIM activation history. IDemFlow now signs in through two
app registrations in the home tenant, one per audience:

- **IDemFlow**, for admins: *Assignment required* = Yes, so Entra issues no token to anyone who is
  not assigned, and the app roles `IDemFlow.Admin` and `IDemFlow.Operator` (Admin includes
  Operator).
- **IDemFlow Self-Service**, for every user and guest of the home tenant: *Assignment required* =
  No, no app roles, and only the delegated scopes the self-service features need. It serves the
  owner page.

Connected tenants keep one IDemFlow registration each.

## Considered options

- **One registration, gated by a backend role only.** Keep *Assignment required* = No and check an
  IDemFlow role in the backend. Rejected: the boundary would rest on backend code alone, and every
  member would keep tokens with all of IDemFlow's admin scopes.
- **A separate admin API, called with access tokens** instead of the ID token. Deferred: it splits
  the token headers and breaks every instance and script on migration. It is in the backlog.
- **A backend Graph lookup of the caller's directory roles.** Rejected: it needs a backend identity
  that many instances do not have, it puts app-only Graph reads that any signed-in user can trigger
  on the shared throttling budget, and its coverage of roles held through groups and PIM depends
  on beta or undocumented APIs.
- **A claims-only gate on `wids` and `acct`.** Rejected: `wids` lists only active roles, so
  PIM-eligible admins would be refused until they activate, and telling guests from members would
  rest on unverified claim behaviour.

## Consequences

- Two admin consents, one per registration.
- Two Conditional Access targets. A policy on IDemFlow can be strict without locking out app
  owners; a policy that must also hold for app owners names both apps.
- Two Graph throttling budgets. The budget is per app and tenant, so self-service users do not
  draw from the admins' budget.
- *Assignment required* = Yes on IDemFlow. An unassigned user gets AADSTS50105 on Entra's own page
  and never reaches IDemFlow. Active Global Administrators bypass the requirement and remain the
  lockout escape. Every admin who uses IDemFlow needs one of the two roles, given through its
  group. ADR 0002 is amended: *Assignment required* = No applies to IDemFlow Self-Service only.
- The IDemFlow roles count only together with their group. User Administrator, Directory Writers
  and Identity Governance Administrator can assign any enterprise app's app role, to themselves or
  to any group (verified live 2026-10-19), and a role-assignable group protects its membership,
  not app-role assignments. So IDemFlow accepts `IDemFlow.Admin` or `IDemFlow.Operator` only when
  the ID token's `groups` claim also carries the matching pinned role-assignable group, and
  `groupMembershipClaims` is `"DirectoryRole, ApplicationGroup"`. A role assigned directly to a
  user, or to any other group, does not count.
- What a self-service route may do is settled in [ADR 0005](0005-self-service-acts-as-the-user.md).

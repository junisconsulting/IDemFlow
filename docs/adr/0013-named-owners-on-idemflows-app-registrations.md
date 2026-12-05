# Named owners on IDemFlow's own app registrations

2026-11-23 · Accepted

Until now the setup script told operators to remove every owner of the IDemFlow app registration
and its enterprise application, warned about each one on every run, and refused an *IDemFlow
Self-Service* registration that had any owner. That keeps the two registrations free of standing
paths, but it leaves them without anyone accountable: in most organizations the owner of an app
registration is the system owner who runs the workload, and handing IDemFlow over to the team that
operates it means making them its owners. IDemFlow's own App Owner Attestation rests on the same
idea, so exempting IDemFlow itself is hard to explain.

`Initialize-IdemFlowApp.ps1` therefore takes `-Owner <UPN[]>`: the users named there become owners
of both registrations, the script resolves them before its first write, adds missing ones and never
removes any. Owners named there pass the per-run warning and the Self-Service check; any other owner
is still reported, and still refused on *IDemFlow Self-Service*, whose public name a stranger could
register before the first run. The user who runs the script does not become an owner.

Owners are treated as T0, and the docs say to name dedicated admin accounts only:

- An owner can add a redirect URI or a secret and, with a crafted sign-in link, receive the token
  of whoever signs in, with the delegated permissions consented to the app: an admin's on IDemFlow
  (`RoleManagement.ReadWrite.Directory` among them), any user's `Application.ReadWrite.All` on
  IDemFlow Self-Service, a Global Administrator's included.
- Ownership is standing. It does not expire with a PIM activation.
- Assigning an app role to themselves grants an owner nothing in the backend, because a role counts
  only with its role-assignable group ([ADR 0004](0004-admins-and-self-service-users-sign-in-separately.md)).

## Considered options

- **No owners, accountability in the internal notes only.** Rejected: it records a name but does
  not hand the app over; the system owner cannot manage it, and the notes go stale.
- **Custom security attributes** (for example a `SystemOwner` attribute on the enterprise app).
  Not chosen: a clean, queryable assignment without any path, but again no handover. Remains an
  option for tenants that want accountability without owners.
- **The signing-in user as owner by default.** Rejected: the script needs a Global Administrator,
  often PIM-eligible, and ownership would give that account a standing T0 path that bypasses its
  activation.
- **Remove owners not named in `-Owner`.** Rejected: the script removes nothing, because removing
  an owner it matched wrongly would cut someone's working access.

## Consequences

- `-Owner` must be passed with the same list on every run, as `-SelfServiceDisplayName` must.
  Without it, a run refuses *IDemFlow Self-Service* over the owners an earlier run added and
  stops there, so its `[warn]` about owners of the IDemFlow registration never shows.
- `-Owner` adds `Directory.Read.All` to the script's sign-in scopes: Microsoft documents it,
  together with `Application.ReadWrite.All`, as the least-privileged pair for adding an owner.
- Permission Watch does not show owners (verified live), so the script's warning stays the only
  check for an owner who was not named.

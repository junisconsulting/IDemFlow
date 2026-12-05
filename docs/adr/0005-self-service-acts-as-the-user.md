# Self-service acts as the user

2026-10-20 · Accepted

[ADR 0004](0004-admins-and-self-service-users-sign-in-separately.md) gives every user and guest of
the home tenant their own app registration, *IDemFlow Self-Service*. Today it serves one feature,
the App Owner Attestation owner page; more may follow. The backend can hold an app-only identity
with tenant-wide write permissions for the scheduled jobs. A self-service request must not be a way
to use it.

- **A self-service feature works with the user's own delegated token in the browser.** Entra
  decides what the user may read and change, and the audit log names the user.
- **The backend never acts on directory objects for a self-service user with its own identity.**
  Its self-service routes, under `/api/me`, record and return data of the caller only.
- **Reviewed exceptions are reads, scoped to the caller,** made with the backend identity where the
  user lacks the read rights or where the backend cannot trust the browser's report. Each one is
  listed by name in the route tripwire. Today there is one: the answer route reads the app's live
  owners and `isDisabled` with the backend identity, because an answer counts only from a current
  owner and the browser's word for that cannot be trusted, although the owner can read the app
  with their own token.
- **Minimal scopes per feature.** IDemFlow Self-Service holds only the delegated scopes its
  features need, today `User.Read` (sign-in) and `Application.ReadWrite.All` (the owner page reads
  the owner's apps and sets `isDisabled`). Every user's token carries them, so a scope is added
  only with a feature that needs it.

The route tripwire, `src/gui/tests/api-route-gate.test.ts`, is the enforcement. It pins the gate of
every `/api` route and is extended so that each self-service route's handler must act on the
signed-in caller, must not write to Graph or send mail, and may acquire a backend token only if
it is listed as a reviewed exception.

## Considered options

- **The backend acts for the user with its own identity**, after its own ownership check. Rejected:
  the boundary would rest on IDemFlow's checks instead of Entra's, every self-service route would
  be a path to the backend identity's permissions, and the audit log would name IDemFlow instead of
  the user.
- **Exceptions only where the user lacks read rights.** Widened: the answer route reads owners with
  the backend identity although the owner can read them, because the backend cannot trust the
  browser's report. Under the narrow wording the existing route would break the rule.

## Consequences

- A self-service feature reaches only as far as the user's own rights. A write the user cannot
  make in Entra is not a self-service feature; there is no exception for writes.
- Every scope added to IDemFlow Self-Service lands in every user's token, under the Conditional
  Access policies that name that app.
- The scheduled job's own actions, such as deactivating an app nobody answered for after the
  deadline, are not self-service requests. They run with the backend identity
  ([ADR 0002](0002-app-owner-attestation-signed-in-page.md)).

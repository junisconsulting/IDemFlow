# Permission Watch detects grants by snapshot diff, the audit log only enriches

2026-09-30 · Accepted

Permission Watch tells the people responsible when a watched API permission or Entra role gains a
new holder. Each run re-reads the current holders with the Permission Check resolver and compares
the rows with the snapshot stored by the previous run. Only new rows raise an alert. The Entra audit
log (`/auditLogs/directoryAudits`, `AuditLog.Read.All`) is read afterwards, best effort, to add who
granted the right and when. It never raises an alert of its own.

## Considered options

- **Audit log as the detector.** It gives the actor and the time, and it sees a grant that is revoked
  before the next run. Rejected for three reasons:
  - A grant through a role-assignable group or an owner path shows up only as a generic
    "Add member to group" or "Add owner to …" event, which has to be correlated back to the right
    it carries.
  - Activity names are display strings without a stability contract.
  - The PIM activity names cannot be proven on the maintainers' test tenant, which had no P2 at
    the time.
- **Audit log and snapshot as two detectors.** This also catches a right that is granted, used and
  revoked between two runs. Rejected: it needs deduplication between the detectors and a second event
  mapping for revocations. The goal is governance visibility, not attacker detection. Grant, use and
  revoke is an attacker pattern that belongs in SIEM detection, and EAM §12.2 already ships the
  Sentinel rules for it.

## Consequences

- A grant that is revoked between two runs is never reported.
- Sometimes no matching audit entry exists: Microsoft documents no latency figure, or
  `AuditLog.Read.All` is not granted. The mail then says the actor was not found and where the
  audit log is. It is never held back.

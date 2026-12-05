# Cleanup jobs delete only what they disabled themselves, tracked in their own store

2026-11-28 · Accepted

Inactive Guest Cleanup, Inactive App Lifecycle Notifications and Orphaned App Cleanup disable an
object and mail a deletion date, but no job ever deleted anything. The jobs now
carry out that deletion. Microsoft Graph cannot say when an account or app registration was
disabled, so IDemFlow records it itself: every disable a job makes in Live is written to a store
in `DATA_DIR`, per job, with the object and the time. A later run of the same job deletes an
object (soft delete, restorable for 30 days) only when its record is older than the job's grace
period, the object is still disabled, and it has not signed in since the record. An object
disabled by anyone else is never deleted, a re-enabled object loses its record, and an unreadable
store deletes nothing.

Considered options:

- **Promise nothing** (change the mails and parameters to "delete it yourself"): honest and
  cheap, but leaves the cleanup the product promises to the admin.
- **A marker on the directory object** (extension attribute or open extension written with the
  disable): survives a lost `DATA_DIR` and is visible to other instances, but costs a second
  write per object and can be changed by anyone who may write users or applications.
- **Deleting by inactivity alone** (disabled and inactive for threshold + grace): needs no
  record, but deletes an object long before the date its mail named when the job first runs on
  an old backlog, and also deletes objects someone else disabled.
- **The audit log** (`AccountEnabled` true → false with the job's identity as initiator): needs
  no store, but Entra keeps it 30 days on P1/P2, so it covers only a grace of 30 days or less and
  only if no run is missed.

Consequences: a lost or reset `DATA_DIR` means nothing is deleted (fail-safe); objects disabled
before a job wrote records are never deleted by it; each IDemFlow instance has its own records.

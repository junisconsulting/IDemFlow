# Auto-Protect sets Hard Deletion Protection only, never protection by role assignment

2026-12-19 · Accepted

A scheduled job protects T0 and T1 objects so that a small team does not have to work through
T0 Protection's list by hand. It sets Hard Deletion Protection (`isHardDeleteProtectionEnabled`)
and nothing else. Hard Deletion Protection covers all four object types the job offers (users,
groups, app registrations, service principals). Its application permission
`HardDeletionSetting.ReadWrite.Enable` can only switch the protection on, so it gives the backend
identity no takeover path. Hard Deletion Protection needs no licence of its own. It does not
stop a soft delete; it blocks the permanent deletion for the first seven days after one, which
also bounds the cost of protecting an object by mistake (Microsoft Learn, read 2026-12-19).

Considered options:

- **Also add unprotected admin accounts to the role-assignable protection group**: changing the
  members of a role-assignable group app-only needs `RoleManagement.ReadWrite.Directory` plus
  Privileged Role Administrator, which gives the backend identity Global Administrator's reach
  just so that a job can maintain group members. The protection group stays a manual step that
  T0 Protection points to.
- **Make T0 groups role-assignable**: impossible in place, because `isAssignableToRole` is set at
  creation only. Recreating a group and moving its members, assignments and policy references
  is no job for a scheduler.

Consequences: the job writes something that cannot be undone, so it protects only objects its
own run has read as unprotected. An object that comes only from a source the run could not read
is skipped and named in the run, never protected just in case.

Amended 2026-12-19 after the live test in DEV: app-only, the permission alone protects users,
cloud groups, app registrations and service principals, with no directory role. A role-assignable
group answered 403 also with Entra Backup Administrator and went through only with Privileged Role
Administrator. The job therefore leaves role-assignable groups out and says so in the UI, for the
reason it never adds accounts to the protection group: Privileged Role Administrator would give the
backend identity Global Administrator's reach for a handful of groups an admin protects once by
hand.

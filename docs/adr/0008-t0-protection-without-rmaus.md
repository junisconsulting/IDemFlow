# T0 objects are protected by role-assignable groups and Hard Deletion Protection, not by RMAUs

2026-11-17 · Accepted

IDemFlow built its protection model on three fixed Restricted Management Administrative Units
(`rmau-tier0`, `rmau-ca-groups`, `rmau-privileged-groups`). A two-column tier model depended on
them: eight roles counted as T1 only once all three RMAUs existed, and as T0 before. Most
tenants run no RMAUs and protect their T0 objects in other ways, so the model was too static
for them. IDemFlow now drops RMAUs completely: the RMAU Protection page, the RMAU checks on the
Compliance page, the baseline category `rmau` and the conditional tier are removed. RMAUs that
already exist in a tenant are left alone; IDemFlow no longer reads them.

In their place a read-only view, T0 Protection, lists T0-relevant objects with two protection
columns:

- **Protected by role assignment.** A group is protected when it is role-assignable: only
  Privileged Role Administrators and Global Administrators can change its membership. The
  credentials of its members **and owners** can be reset only by Privileged Authentication
  Administrators and Global Administrators, even when the group holds no role.
- **Hard Deletion Protection** (preview, beta `isHardDeleteProtectionEnabled` on users,
  groups, applications and service principals). It only keeps a soft-deleted object
  restorable for 7 days. It does not stop changes or soft deletion, and once set it cannot be
  removed.

Objects listed:

- groups referenced by Conditional Access policies;
- groups holding an AzTier Azure Tier 0 role at a management group, the tenant root included,
  read through Azure Resource Graph;
- T0 groups by the naming convention;
- admin accounts: every user with an eligible or active T0 or T1 directory role, whatever the
  account is called, rated at the highest tier among their roles;
- applications and service principals holding T0 permissions, in the Hard Deletion
  Protection column only.

The Azure rule stops at management groups because AzTier's Azure tiers are relative to the
scope and a tenant holds at most 500 role-assignable groups. Contributor is Azure Tier 0, so a
rule covering every scope would mark nearly every team group.

**An admin account counts as protected** only when it is a member or owner of a role-assignable
group, or holds a permanently active role, such as a break-glass account. Eligible roles and
time-bound activations never count: an admin who happens to be activated would otherwise look
protected. The best practice is one role-assignable group without a role, holding every T0 and
T1 admin account. IDemFlow's onboarding does not add accounts to it, because that needs
`RoleManagement.ReadWrite.Directory`, a T0 scope.

**Every T0 object in the list needs Hard Deletion Protection**: T0 admin accounts including
break-glass accounts, the groups and the T0 applications and service principals. For T1 admin
accounts the view shows it as a hint, not a finding.

The view writes nothing. `isAssignableToRole` is immutable, so fixing a group means creating
it again and moving its members and assignments. That is a planned migration, not a button.
Setting Hard Deletion Protection would need the new scope `HardDeletionSetting.ReadWrite.Enable`,
the Entra Backup Administrator role and an irreversible call to a preview API. The view links
to the portal page instead, which protects up to 20 objects per operation. A read that fails
shows the object's state as unknown, never as unprotected.

Considered options:

- Keeping RMAUs as an optional hardening. Rejected: it keeps the static three-RMAU model and
  the conditional tier alive for the minority that uses them.
- Counting eligible role holders as protected. Microsoft's PIM guidance implies they are not,
  and the account rule above makes the question moot.
- A fixed list of Azure roles (Owner, User Access Administrator, Role Based Access Control
  Administrator) at any scope. Rejected: it is a hand-kept list beside AzTier, and at
  resource-group scope it runs into the 500-group limit.
- Writing Hard Deletion Protection from IDemFlow. Rejected for now: preview API, irreversible,
  T0-level scope. Revisit when the property is GA (backlog I9).
- A wizard that recreates a group as role-assignable. Rejected: moving assignments and PIM
  eligibility is a migration with a rollback plan, not a page action.

Consequences:

- Role-assignable groups do not stop Global Administrators or Privileged Role Administrators.
  RMAUs did, but those roles are T0 anyway.
- Removing a baseline category and pages makes this a MAJOR release.

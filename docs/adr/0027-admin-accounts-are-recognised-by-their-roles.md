# Admin accounts are recognised by their roles, not only by their name

2026-12-06 · Accepted

IDemFlow counted an account as an admin account only when its sign-in name carried an admin
suffix (`_admin@`). Many tenants give their admins no dedicated account and protect the office
account with PIM, Conditional Access and authentication contexts instead; there the Users list
and the start page reported no admin accounts, while T0 Protection listed the same people as T0
accounts. An account is now an admin account when T0 Protection lists it, that is when it holds
a T0 or T1 Entra role, active or eligible, directly, through a role-assignable group or through
PIM for Groups, or when its name carries an admin suffix. The suffix still names new admin
accounts and covers one that holds no role yet. Every list and start-page row that speaks of
admin accounts uses this one rule.

Considered options:

- **A rule the admin configures** (suffix, roles, groups, combined): the admin would first have
  to model what an admin account is, which the product promises to spare them.
- **The suffix alone, as before**: blind in every tenant that runs admins on office accounts.
- **Roles alone**: a freshly created admin account holds no role yet and would drop out of the
  list and the passkey check during its onboarding.
- **Every Entra role, T2 included**: reader roles would flood the list; one definition with
  T0 Protection keeps the two pages from disagreeing.
- **A "dedicated account" column or a finding for privileged office accounts**: rejected as no
  value for the admin; many tenants run this way on purpose. IDemFlow's tiering guidance still
  recommends dedicated accounts.

Consequences: Azure roles make no admin account (backlog I45). The job *Revoke Inactive Admin
Account Sessions* still finds accounts by the suffix (backlog I46), so the start page can show
inactive admin accounts whose sessions the job does not revoke. The owner search of Create
Admin Account still leaves out suffix accounts only, so the office account of a Global
Administrator can own a new admin account.

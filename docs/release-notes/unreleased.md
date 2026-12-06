# Unreleased

## Changed

- **Role Assignments says how a role is held, not only by whom.** The Method column became
  two: *Assigned to* (User, Group, Service principal) and *Assignment* (Permanent, Active
  until a date, Activated via PIM, Eligible), each badge with a tooltip that explains it.
  Eligible assignments are listed now. The warning counts only T0/T1 roles users hold
  permanently: a PIM activation and a declared break-glass account no longer raise it, and
  without Entra ID P2 it says that PIM needs it. The Global Admins count includes eligible
  assignments.
- **The tier data knows two new Azure built-in roles.** Foundry Local Contributor shows as
  Azure Level 1 (it writes Foundry Local resources) and Foundry Local Reader as Level 2,
  where both read as Unclassified before. No existing entry changed its tier.

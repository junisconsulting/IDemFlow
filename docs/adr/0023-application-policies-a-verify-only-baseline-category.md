# The application policies baseline category verifies only

2026-12-01 · Accepted

The tenant default app management policy (`/policies/defaultAppManagementPolicy`: no client
secrets, short credential lifetimes, no multitenant or consumer apps, safe identifier URIs)
becomes a baseline category: credential hygiene of apps is core, the policy is free on every
Entra ID plan, and as a category it gets the drift report's mail on a switched-off restriction
without a new mechanism, since the report already holds `Policy.Read.All`. The category only
verifies and links to the admin center; it never writes. It also checks user consent: the
`ManagePermissionGrantsForSelf.*` entries of
`authorizationPolicy.defaultUserRolePermissions.permissionGrantPoliciesAssigned`. That
property belongs to the Tenant Authorization category, but apply there PATCHes
`defaultUserRolePermissions` whole and would delete the tenant's
`ManagePermissionGrantsForOwnedResource.*` entries, which share the array.

Considered options:

- **A read-only panel in App Registrations instead**: new code of its own and no alert when a
  restriction is turned off.
- **Verify and apply, like the first three categories**: apply PATCHes replace the whole
  restriction array, so every restriction outside the posture would be deleted unless the
  frozen apply engine learned to merge by `restrictionType`. Apply would also have to choose
  `restrictForAppsCreatedAfterDateTime`, which limits a restriction to apps created after it: a
  date before the oldest app blocks the next secret rotation of every existing line-of-business
  app, today's date leaves them unprotected. That choice is an operational decision, not a
  one-click fix, and it needs `Policy.ReadWrite.ApplicationConfiguration`. Three of the six
  categories are already verify-only, so the UI knows the case.

Consequences: the category compares restrictions by `restrictionType` and user consent as a set
of allowed policies, with rules of its own (a stricter value is compliant; `audit`, a disabled
policy and an enforcement date that exempts existing apps are drift). The audience restrictions
exist on beta only, so the category reads beta. A posture that blocks secrets also blocks the
client secret of IDemFlow's own backend identity (backlog I11).

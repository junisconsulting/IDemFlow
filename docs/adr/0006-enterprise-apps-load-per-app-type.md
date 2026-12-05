# Enterprise Apps load by app type, third-party apps through their own fast read

2026-11-09 · Accepted

The Enterprise Apps page used to load every service principal of type `Application` and
`ManagedIdentity` before showing anything. In large tenants that is dozens of sequential pages
(`/servicePrincipals` caps a page at 100), although the admin usually wants only the apps that
came in from other tenants. The page now distinguishes four app types, classified by
`appOwnerOrganizationId` as Microsoft documents it: **Third-party** (any other tenant, or null),
**My org apps** (the active tenant), **Microsoft managed** (Microsoft's services tenant `f8cdef31-…`
and its corporate tenant `72f988bf-…`) and **Managed identity** (`servicePrincipalType`). A selector
in the table toolbar picks the types, Third-party by default and an empty selection meaning all four.

Any filter on `appOwnerOrganizationId`, `eq` included, is an advanced query, and advanced queries
reject `$expand`. That decides the reads:

- **Third-party alone gets its own fast read**: an advanced query
  (`not(appOwnerOrganizationId eq …)`) that lists only those service principals, with owners and
  `appRoleAssignments` read per app through `graphBatch`. It runs while the selection holds only
  Third-party and Managed identity.
- **My org apps and Microsoft managed have no read of their own.** Selecting either, or all types,
  runs the full `servicePrincipalType eq 'Application'` read with `$expand` as before, and the
  browser assigns each row its type; Third-party rows then come from that read too. Per-app reads
  for Microsoft managed, usually thousands of apps, would be slower than the full read.
- **Managed identity** stays the basic read it was.
- **The sign-in activity report is not narrowed.** `/beta/reports/servicePrincipalSignInActivities`
  cannot be filtered to a set of appIds (`in` fails, `or` chains fail from about 15 values), and a
  per-app `appId eq` read is slower than the sweep for more than a few dozen apps under the
  endpoint's throttling. The sweep stays tenant-wide and fills the selected rows as it goes.
- **The Recommendations page loads all types**, through the full read, at today's cost.

Rejected: loading everything and filtering in the browser (no gain at load time, which was the
point); one advanced read per type with per-app relationship reads (Microsoft managed and the
Recommendations page would get slower than before); the portal's own "Enterprise Applications"
definition, all non-Microsoft apps (the active tenant's apps are already on the App Registrations
page, so the default would list them twice).

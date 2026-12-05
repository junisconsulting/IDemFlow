# Custom roles that can consent to T0 Graph application permissions are T0, judged in the tenant

2026-12-02 · Accepted · Amends ADR 0017

A custom role carrying `microsoft.directory/servicePrincipals/managePermissionGrantsForAll.{policyId}`
lets its holders grant tenant-wide consent under that app consent policy. When the policy admits
a Microsoft Graph application permission the tier data rates T0, a holder can grant it to an app
they control and take over the tenant: a takeover path of its own (ADR 0012). Customers use such
roles, and IDemFlow rated every custom role Unclassified, so T0 Protection, the start page and
the T0 Rights Watch never counted their holders.

IDemFlow now judges this one case in the tenant: it reads the custom roles and the consent
policies they name, and a custom role is T0 when one of its policies admits such a permission.
Every other custom role stays Unclassified. The rule is reviewed code; only its input comes
from the tenant. A policy admits a permission when one of its includes has `permissionType`
`application`, `resourceApplication` `any` or Microsoft Graph, and `permissions` `all` or a T0
Graph application permission of the tier data, and no exclude removes it. Conditions on the
client app are ignored, and the verdict holds whatever scope the role is assigned at: both
err towards T0, since an app registered in the tenant meets "verified or registered in this
organization", and Microsoft documents no effect of these actions below directory scope.

Considered options:

- **The full tier rules on custom roles at runtime** (the option ADR 0017 deferred): it needs
  Microsoft's action catalog at runtime and lets any rule's verdict reach a tenant unreviewed;
  a wrong T1 or T2 would read as an all-clear.
- **A finding without a tier**: a list of such roles in T0 Protection. The places that count T0
  holders would still not see them.
- **Delegated permissions or `managePermissionGrantsForSelf`**: no reviewed rule takes them to a
  takeover path, so they stay Unclassified rather than get a guessed tier.

Consequences: reading app consent policies needs `Policy.Read.PermissionGrant`, which
`Policy.Read.All` does not cover, in the browser and on the backend identity of the T0 Rights
Watch. A custom role whose policy cannot be read is Unknown, never Unclassified or T0. Unlike
a tier-data update (ADR 0022), a custom role that turns T0 is a change in the tenant, whether
its consent policy or its actions changed or it was just created: the T0 Rights Watch reports
its existing holders. A role the watch held as T0 stays watched while its policy cannot be read.

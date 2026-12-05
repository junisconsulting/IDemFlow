# Permission Check

A permission or role → every holder → the path that gives it to them

Permission Check answers the Access Analyzer's question backwards: not "what can this
identity do?", but "who can do this?". Pick an API permission such as Microsoft Graph
`Sites.ReadWrite.All`, or an Entra role such as Global Administrator, and see every user,
group, application and managed identity that holds it, with the path spelled out. It
reads and never writes, in the tenant you are working in. Find it in the sidebar under
**More tools → Permission Check**.

<p align="center">
  <img src="../images/permission-paths.svg" alt="Every path Permission Check lists to a right. For an Entra role: Direct, Direct PIM eligible, Member of group X, Eligible member of group X, and Owner of group X, which is a control path because an owner can add members. For an API permission: an app or managed identity holding it directly, a client app acting for users through admin or user consent, and the owner of the application, which is a control path because an owner can sign in as the app. Owners do not hold the right, but they can take it, so they are listed too." width="100%">
</p>

## Run a check

1. **Pick what to check.** *API permissions*: one API per run, with quick buttons for
   Microsoft Graph and WindowsDefenderATP or a search over every service principal. Or
   *Entra roles*, built-in and custom.
2. **Tick the rights.** The presets **T0** and **T0+T1** add every right the tier data puts in
   those tiers. For an API that means its Microsoft Graph application permissions only:
   rights of other APIs (WindowsDefenderATP, SharePoint, Exchange) are Unclassified, so
   the presets add nothing there.
3. **Run check.** Each row shows the holder, the right, its type, the path, on whose
   behalf it acts, the scope of a role, the tier, and whether the holder is a Microsoft
   app or a disabled one (it keeps its rights). Hover a path to read how it reaches the
   right. The result exports to CSV.

Holders link to the [Access Analyzer](access-analyzer.md) for everything else they hold.

## Rules worth knowing

- **A group that holds a role** passes it to its user *and* service principal members.
  A group that holds an app role passes it to users only: Microsoft never gives a
  service principal the app roles of its groups.
- **A delegated grant is held by the client app**, acting for every user (admin consent)
  or for one user (user consent), never beyond that user's own rights. Admin consent is
  not expanded into a list of users.
- **Owners are listed one level deep**: the owners of the group, service principal or
  application that holds the right, not their owners in turn. Managed identities have no
  owners.
- **Group members and owners are read from Graph beta**, because v1.0 leaves out service
  principals, and a service principal in a role-assignable group holds its role.
- **Every delegated grant of the API is read**, because Graph cannot filter grants by
  permission. On a large tenant that takes a while; the progress line counts them.
- **SharePoint permissions exist twice**, on Microsoft Graph and on Office 365 SharePoint
  Online. Check both, or holders on the other one are missing; the page reminds you.

## Notes under the result

- **PIM:** without Entra ID P2 or Entra ID Governance, a muted note says there is no
  eligibility to miss. When PIM could not be read, an amber note says eligible
  assignments may be missing; a role such as Global Reader can read it.
- **Unreadable objects** are named in an amber note: rows that run through them may be
  missing. Unknown is never shown as "none".
- **For API permissions**, two reminders: Application Administrator, Cloud Application
  Administrator and Privileged Role Administrator can take over any app, and with it these
  permissions; and Microsoft's own apps can reach an API through preauthorization, which
  leaves no grant to read.

## Watch it

**Watch this selection** turns the current selection into a
[Permission Watch](permission-watch.md), which mails the people responsible whenever a
right gets a new holder. Watches run in the home tenant. From a watch, **Show holders**
opens this page with all of its rights.

## Permissions

Delegated, so you see what your own Entra roles let you read, and nothing the other pages
do not already ask for: `Application.Read.All`, `Directory.Read.All` and
`RoleManagement.Read.Directory`, plus `RoleEligibilitySchedule.Read.Directory`,
`RoleAssignmentSchedule.Read.Directory` and
`PrivilegedEligibilitySchedule.Read.AzureADGroup` for PIM.

## Limits

- **API permissions and Entra roles only.** Azure RBAC, Exchange application RBAC,
  Defender, Fabric, billing and role *actions* are not covered.
- **PIM for Groups is read only for groups that hold a role**, not for groups that hold
  an app role.
- **PIM eligibility is read from schedules**, so an eligibility that has not started yet
  can show. The PIM paths have not been tested against a P2 tenant.
- **Graph beta is not supported by Microsoft in production**, and the page sizes of two
  reads are undocumented; both are watched by tests against a live tenant.

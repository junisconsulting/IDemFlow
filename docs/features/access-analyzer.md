# Access Analyzer

One identity → every service → everything it can reach

The Access Analyzer shows, for one user, application or managed identity, what it can
reach across Microsoft Entra, Azure, Exchange Online, SharePoint, Fabric, Defender and
Azure billing, on one page and in one run. It reads and never writes. Find it in the
sidebar under **More tools → Access Analyzer**; for the reverse question, "who holds this right?",
use [Permission Check](permission-check.md).

<p align="center">
  <img src="../images/access-analyzer.svg" alt="What the Access Analyzer shows for one user, application or managed identity: Entra roles active and PIM-eligible, Azure RBAC and Key Vault access policies, Exchange management roles and app RBAC, SharePoint admin roles and group sites, Fabric workspaces, capacities and models, Defender XDR and Azure billing roles, app permissions, credentials and sign-ins, ownership and direct group memberships. It is read-only. What it does not show: mailbox delegation, direct SharePoint site rights and sharing links, the Azure data plane, Fabric item rights, what a group grants, Intune RBAC held through a group, and Exchange application access policies. An empty section is not proof of no access." width="100%">
</p>

## Run an analysis

1. **Pick a principal.** The search (three characters or more) finds users, admin
   accounts included, applications and managed identities.
2. **Analyze.** When one service cannot be read, its section shows an amber note and
   the others still appear; only a failed Entra read stops the analysis.
3. **Filter** by service, and the Entra table by state (permanent, PIM active, PIM
   eligible), source (direct, via group) and tier.

`/access?principal=<object id>` opens an analysis directly.

## What each kind shows

| Section | User | Application | Managed identity |
| --- | :-: | :-: | :-: |
| Entra roles, Azure RBAC, billing, ownership, group memberships | ✓ | ✓ | ✓ |
| Exchange (management roles for users, application RBAC for apps) | ✓ | ✓ | ✓ |
| SharePoint, Fabric, Defender | ✓ | — | — |
| Application permissions, credentials, sign-in activity, SharePoint reach | — | ✓ | ✓ |
| Delegated permissions | — | ✓ | — |

A section is left out only where it cannot apply to that kind, never because it is
likely to be empty.

Sign-in activity shows Microsoft's *App-only auth* value as *Delegated*, with a note,
for an application registered in your tenant that holds no credential: such an app
cannot sign in as itself, and Microsoft's report also books user sign-ins as app-only.
The rule and its limits are the same as for Last Usage in the app lists
([directory hygiene](directory-hygiene.md)).

## What each section needs from you

Everything is read as you, so each service also checks your own rights:

| Section | Read through | You also need |
| --- | --- | --- |
| Entra roles | Microsoft Graph | for PIM detail: Entra ID P2 or Governance, and a role that may read PIM |
| Azure RBAC, Key Vault | Azure Resource Manager | Reader on the scopes; management-group read for assignments there |
| Exchange, users | Exchange Online admin API, `Exchange.Manage` | Exchange Administrator, Global Administrator or View-Only Organization Management, and IDemFlow Operator (the backend relays the call) |
| Exchange, applications | Microsoft Graph, `RoleManagement.Read.Exchange` | the same Exchange roles |
| SharePoint | Microsoft Graph, `Sites.Read.All` | site names show only for groups you are a member of |
| Fabric | Power BI, `Tenant.Read.All` | Fabric Administrator and a Power BI licence on your account |
| Defender | Microsoft Graph, `RoleManagement.Read.Defender` | most likely a security role (not verified) |
| Billing | Azure Resource Manager | a billing reader role |
| Sign-in activity | Microsoft Graph, `Reports.Read.All` | Reports Reader, Security Reader or Global Reader |

## Compare two identities

A second picker, **Compare with**, puts two identities of the same kind side by side.
*Differences only* is on by default; rows held only by one side, or held differently
(say, permanent against PIM-eligible), are coloured. The same role held directly and
through a group counts as two different rows. Ownership is not compared.

## Export

**Export** writes the complete analysis, ignoring the filters on screen, as an Excel
workbook (role assignments, API permissions, credentials, group memberships, owned
objects) or a PDF report with clickable links. Comparisons are not exported.

## Limits

- **The user Exchange section uses an undocumented Exchange endpoint**, the one
  Exchange Online PowerShell uses; Microsoft offers no supported way to read Exchange
  RBAC.
- **Configured, not effective, access** for managed identities and Exchange applications:
  Azure caches managed-identity tokens for up to a day, and Exchange applies changes
  within two hours.
- **Azure rows read *Active*, never *Permanent*:** a role activated or assigned for a
  limited time through PIM looks the same as a standing one, and PIM-eligible Azure roles
  are not shown.
- **Not covered:** Power Platform beyond Fabric, Entitlement Management assignments of
  service principals, and Azure role assignments whose principal was deleted.
- **Tiers** come from IDemFlow's tier data ([Tiering](tiering.md)). Entra roles,
  application permissions and owned apps carry T0–T2; an application permission has a
  tier only on Microsoft Graph, so delegated permissions and other APIs read
  *Unclassified*, and an owned app none of whose permissions and roles has a tier reads
  *No tiered permissions*. Azure rows carry their Azure level, *Azure Level 0 · controls
  access*, *Azure Level 1 · operates the workload* or *Azure Level 2 · reads metadata*,
  relative to the row's scope, and so do the Excel and PDF exports; a custom Azure role
  reads *Unclassified*, and Key Vault access policies are not roles and carry none.
  *Highest tier* stays on the T0–T2 scale and ignores Azure levels. Exchange, SharePoint,
  Fabric, Defender and billing rows read *Unclassified*. An application permission whose
  API could not be read reads *Unknown*, and so does an owned app whose verdict depends
  on one.

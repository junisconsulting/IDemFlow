# Entra ID Security Group – Naming Convention

> **Version:** 2.0 (IDemFlow default schema)
> **Date:** September 2026
> **Supersedes:** v1.3 (March 2026)
> **Scope:** Microsoft Entra ID security groups for Azure RBAC, Microsoft Fabric, SharePoint Online and Intune workload scoping, plus policy-target groups for Conditional Access, licensing, SCIM and Fabric tenant settings
> **Sister document:** [Conditional Access – Naming Convention](conditional-access.md). That document owns CA *policy* names; this one owns the *group* names those policies target.
> **Status in IDemFlow:** shipped as `DEFAULT_GROUP_NAMING_CONVENTION` in `src/gui/src/lib/naming.ts` and enforced at group creation. Families, role table and suffixes are overridable instance-wide under Settings → Governance → Naming Conventions; the `grp-` prefix and the tier values are not (Section 2 and Section 5 say why).

---

## What changed in 2.0, and why it matters

Version 2.0 is not an extension of v1.3 — it replaces the schema.

| | v1.3 | v2.0 |
|---|---|---|
| Schema | `grp-{paradigm}-{tier}-{platform}-{scope}-{role}[-{suffix}]` | `grp-{family}-{scope…}[-{role}][-{suffix}]` |
| Paradigm `func` / `rbac` | mandatory segment | removed |
| Tier in the name | mandatory segment | **anti-pattern** — the tier lives in the `description` |
| Directory-role groups | one per role | **none** — Area A is groupless |
| Platform identifiers | 9 | 4, plus 7 purpose families |
| Nesting | `grp-func-*` into `grp-rbac-*` | **prohibited** |

The two changes that drive everything else:

**The tier left the name** because it is a classification that changes. Re-tiering a role after new attack-path evidence would force a rename of every affected group, and a rename breaks every automation, filter and report that referenced it. The tier is now derived from the role name and recorded in the `description`.

**Directory roles no longer get groups.** Where a directory role is held by a handful of people, a group indirection buys little and costs role-assignable quota, PIM-for-Groups complexity and an extra object. Directory roles are assigned per user, PIM-eligible, directly. (Organisations with many holders per role may prefer role-assignable groups; IDemFlow does not model that variant.)

> **Migration:** there is no automatic rename path. A v1.3 name does not parse under v2.0 and will be reported as a naming violation. Renaming a group breaks references in automation, filters and reports, so it is a deliberate act — not a follow-on automation. Plan it per group.

---

## 1. Core principles

- All group names are **lowercase**
- Segments are separated by **hyphens** (`-`). No spaces, no underscores, no special characters
- Maximum length 256 characters (Entra ID limit); target **80 or fewer**
- Every name is **unique** and **self-describing**. No redundancy (not `grp-group-…`)
- Where a name carries a role, the **role name is always the last segment**, written as one contiguous word (Section 7.3)
- The **`description`** is a **mandatory field** at creation and carries the tier (Section 3)

---

## 2. Automation compatibility

The prefix-first schema is a functional requirement, not a readability preference.

Microsoft Graph supports only `startsWith()` reliably and performantly on `displayName`. `contains()` and wildcards are not dependable on group objects. That single constraint dictates the segment order: constant `grp-` → family → scope → role.

```
# All managed groups
GET /groups?$filter=startsWith(displayName,'grp-')&$count=true
Header: ConsistencyLevel: eventual

# All Azure assignment groups
GET /groups?$filter=startsWith(displayName,'grp-az-')

# All persona (policy-target) groups
GET /groups?$filter=startsWith(displayName,'grp-persona-')
```

Two consequences worth stating plainly:

> **There is no tier filter any more.** `startsWith(displayName,'grp-rbac-t0-')` does not exist in this convention. Tier reporting derives the tier from the role name (Section 9) or reads it from the `description`. IDemFlow's T0 Protection loads `grp-` and classifies client-side — correct, but it transfers more data than a server-side prefix filter did.

> **`grp-fabric-` is not selective.** It matches workspace assignment groups *and* tenant-setting targets (Section 10.1). Graph cannot express "startsWith A and not startsWith B" performantly, so callers that mean only workspace groups must exclude the `ts` hits client-side. This affects orphan detection and tier reporting.

**Rule:** changes to segment order or family tokens require an impact analysis against existing automation, Graph queries, Azure Policy and access reviews.

---

## 3. The description is a mandatory field

The `description` carries every piece of metadata that is deliberately *not* encoded in the name.

| Required content | Example |
|---|---|
| **Tier classification** | `Tier: T1` |
| Creation date | `Created: 2026-06-15` |
| Originating ticket or process | `Ticket: CHG-000123` |
| Membership type | `Membership: assigned` / `Membership: dynamic, rule: …` |
| **Nesting status** (Section 8) | `Nesting: disabled` — on role-assignable groups: `Nesting: detective only (role-assignable)` |
| PIM status | `PIM: eligible membership, 8h max activation` |
| Mitigation, where applicable | `Mitigation: members T0/T1 admin accounts only` |
| **Protection mechanism** (Section 6) | `Protection: role-assignable, owner-delegated` / `Protection: role-assignable, no owners` / `Protection: none` |
| **Member type** (Fabric tenant-setting targets only) | `Members: human workforce identities only` |
| Next access review | `Next review: 2026-Q3` |
| Responsible team | `Owner team: Identity Operations` |

Creating a group manually without a description is a governance violation.

> **Why `Nesting:` is recorded redundantly:** `disableNesting` is not reliably readable through the Graph SDK (Section 8.2), so the description is the only place the intended state is visible to humans and to simple reports. The Graph property remains the technical truth — a divergence between the two is a drift finding.
>
> **Two spellings are valid.** A check that only accepts `Nesting: disabled` reports every role-assignable group as a violation, because those groups cannot carry the property at all.

---

## 4. The two-area model

| Area | What | Groups? | Family tokens | Lifecycle carrier |
|---|---|---|---|---|
| **A — Directory / tenant admins** | Entra, Exchange, SharePoint, Intune and Fabric **tenant-admin roles** | **No, by design** | – | PIM for Roles, per user |
| **B — Workload access** | Concrete permissions on Azure, Fabric, SharePoint and Intune resources | Yes | `az`, `fabric`, `spo`, `int` | Assignment group, **direct** user membership |

One group represents exactly **one** combination of scope and role, and contains **only users**. Which population receives which permission is not a directory object relationship — it is versioned desired state in IDemFlow:

```
IDemFlow desired state (versioned, reviewable in a pull request)
  salesanalytics → [ az/lz-payments-prod/lzengineer
                     az/lz-payments-prod/rg-data/contributor
                     fabric/salesreporting/contributor
                     spo/saleshub/member ]
        │  materialised as direct user memberships
        ▼
grp-az-lz-payments-prod-lzengineer          ← users only   [Area B]
grp-az-lz-payments-prod-rg-data-contributor ← users only   [Area B]
grp-fabric-salesreporting-contributor       ← users only   [Area B]
grp-spo-saleshub-member                     ← users only   [Area B]
```

> **Why this beats directory nesting:** nesting does not disappear, it moves out of Entra and into IDemFlow, where the mapping is versioned, diffable, reviewable and testable — none of which it was as a directory object relationship. Effective membership in the tenant becomes flat and readable in one hop (`memberOf` == `transitiveMemberOf`).

> ⚠️ **Automation coverage is a precondition, not an accompanying measure.** Without it, every joiner/mover/leaver touches *n* groups instead of one. Where a permission class is not yet automated, the nesting prohibition is not operable there. Order: automate first, then prohibit.

**Area A in detail.** Each directory role is assigned per user as a **PIM-eligible assignment**. No role-assignable group, no PIM for Groups. For CA targeting and for scoping the Authentication Methods Policy, a single **persona group** is used (`grp-persona-admin`, Section 10.1) — and that group never receives a role assignment.

> **Resolve roles by template ID, never by display name.** Microsoft renames directory roles without changing the underlying `roleTemplateId` (Power BI Administrator → Fabric Administrator, June 2023; template ID `a9ea8996-122f-4c74-9520-8edcd192826c` unchanged). Automation must resolve roles by template ID.

> **Tenant admin ≠ workload role.** "Fabric Administrator" and "SharePoint Administrator" are directory roles (Area A, groupless). "Fabric Workspace Contributor" and "SharePoint Site Member" are data-plane assignments (Area B, with groups). Never conflate them.

---

## 5. Tiering model as a classification

| Tier | Meaning |
|---|---|
| **T0** | Full control over identities or tenant. Direct or demonstrated indirect escalation path to Global Administrator |
| **T1** | Operational management of resources and workloads. No known escalation path to T0 |
| **T2** | Standard access, read-only or narrowly scoped |

> **Classification basis:** a group's tier is this convention's own, derived from the pair of family and role (Section 9). The tiers of Entra roles, Microsoft Graph application permissions and Azure roles come from IDemFlow's tier data, derived by IDemFlow's own rules from Microsoft's role and permission definitions ([tiering best practices](../eam/README.md)). The `az` table's tiers in Section 9 are this convention's own, not those Azure levels.

---

## 6. Protecting groups from tenant-wide admins

The naming schema governs what groups are *called*, not who may *change* them. For sensitive groups the default is not enough: a tenant-wide **Groups Administrator** or **User Administrator** can change the membership of any ordinary security group. Ownership does not prevent this — directory roles outrank ownership.

The native mechanism is the **role-assignable group** (`isAssignableToRole = true`), whether or not the group holds a role:

| Criterion | Role-assignable group |
|---|---|
| Groups Admin / User Admin | locked out |
| **Group owner** | **may manage membership** (delegation model) |
| Global Admin / Privileged Role Admin | may |
| Settable after creation | no — immutable, creation only |
| Membership | assigned only — a dynamic group cannot be role-assignable, and no group can be a member |
| Limit | **500 per tenant** |
| Applies to | security + M365 groups |
| PIM / Entitlement Mgmt / Lifecycle Workflows / Access Reviews | usable |
| Side effect | members **and** owners become protected users (no helpdesk password reset) |

### 6.1 Binding assignment

| Group type | Protection | Rationale |
|---|---|---|
| `grp-ca-exclude-breakglass` | **role-assignable** | Break-glass must stay manageable without PIM or governance features |
| `grp-protect-adminaccounts` | **role-assignable**, **no owners**, holds **no role** | Every T0 and T1 admin account is a member, so each is a protected user: only Privileged Authentication Administrators and Global Administrators reset its credentials, whatever roles it is eligible for |
| Every other assigned group a Conditional Access policy includes or excludes (`grp-ca-exclude-*` among them) | **role-assignable**, **no owners** | Whoever changes its membership decides who a policy applies to |
| T0 assignment groups (`…-mg-tenantroot-owner`, `…-useraccessadmin`) | **role-assignable** + owner delegation | Small population, delegation wanted, PIM for Groups must stay usable |
| `grp-app-idemflow-admin`, `grp-app-idemflow-operator` | **role-assignable**, **no owners** | They carry IDemFlow's `IDemFlow.Admin` / `IDemFlow.Operator` app roles, and IDemFlow honours each role only together with its group. Their members must be protected users (only Privileged Authentication Administrator or Global Administrator resets their credentials). No owners, because an owner may manage membership: changes need Privileged Role Administrator or Global Administrator |
| Privileged assignment groups without a delegation need (Azure rights that control access or take over an identity at a management group, the tenant root included; see [tiering best practices](../eam/README.md)) | **role-assignable**, **no owners** | Locks out Groups and User Administrators; changes need Privileged Role Administrator or Global Administrator |
| `grp-persona-*` (dynamic) referenced by Conditional Access | **none possible** | A dynamic group cannot be role-assignable, and its rule reads attributes User Administrators can change. Replace it with an assigned, role-assignable group, or accept the risk deliberately and record it (`Protection: none, risk accepted`) |
| `grp-fabric-ts-*` for a setting with an independent risk profile (Section 10.1) | **role-assignable**, **no owners** | Membership unlocks tenant-wide Fabric functions with no visible role assignment. Owner delegation is expressly unwanted |
| All other Area B groups and tenant-setting targets | none | Effort and quota not justified |

> **Quota discipline (500):** role-assignable is granted **only** to the groups above. Record the choice in the `description` (`Protection: …`).

> **PIM for Groups is decoupled from role-assignable.** Since January 2023 PIM for Groups works on **any** security or M365 group regardless of `isAssignableToRole`, and does **not** consume the 500 quota. Do not grant role-assignable in order to get PIM.

### 6.2 Owner assignment is a T0 control point

Whoever may set the **owner** of a role-assignable group controls its membership, and therefore everything hanging off it. Consequently: owner assignment is T0 regardless of the group's own tier; owners are granted **PIM-eligible**, not permanently; an alert on `Add owner to group` is mandatory; and the number of active owners is part of the quarterly review.

### 6.3 What does not work

| Apparent solution | Why not |
|---|---|
| Self-service group settings ("owners can manage membership requests") | Affects end-user self-service only — no effect on directory roles |
| Custom role scoped to a single group | Entra custom roles are assignable on groups only with **AU scope**, not object-scoped |
| PIM for Groups as a technical lock | PIM governs *activation*, not authority: admins and owners can set members through the ordinary groups UI, bypassing PIM. Process and audit control, not enforcement |
| "Lock out GA/PRA" | Structurally impossible. Both roles can change every group, role-assignable ones included; they are T0 anyway |

---

## 7. Area B: assignment groups

### 7.1 Schemas

```
Azure RBAC – subscription:       grp-az-<subscription>-<role>
Azure RBAC – resource group:     grp-az-<subscription>-<rg>-<role>
Azure RBAC – management group:   grp-az-mg-<mgName>-<role>
Azure RBAC – tenant root:        grp-az-mg-tenantroot-<role>
Azure RBAC – set of subscriptions: grp-az-<prefix>-all-<role>
Fabric workspace:                grp-fabric-<workspace>-<role>
SharePoint site:                 grp-spo-<site>-<role>
Intune scope tag:                grp-int-st-<scopeTag>-<role>
```

Assignment groups contain **only individual users**. Membership is materialised by IDemFlow from the desired state and is not maintained by hand.

> **Membership type:** `assigned` is the norm and is **mandatory** for JIT-capable (PIM for Groups) and role-assignable groups. A **dynamic** rule is permissible only for purely static, attribute-describable access (licensing, app roles, read-only data plane). Dynamic groups are **not** role-assignable and are **not supported by PIM for Groups** — setting a dynamic rule silently forfeits PIM.

> ⚠️ **Workload identities are not members here.** App registrations, service principals and managed identities are never added to `grp-az-*`, `grp-fabric-<workspace>-*`, `grp-spo-*` or `grp-int-*`. They belong to `grp-app-*` / `grp-scim-*` or to SP governance. This rule is scoped to Area B — the purpose families in Section 10 have their own member-type rules.

### 7.2 Platform identifiers and reserved tokens

| Platform | Token | Used for | Area |
|---|---|---|---|
| Azure RBAC | `az` | Management group, subscription, resource group | B |
| Fabric workspace | `fabric` | Workspace roles (data plane) | B |
| SharePoint site | `spo` | Site permissions (data plane) | B |
| Intune scope | `int` | Scope-tag-based device management | B |

Directory and tenant-admin roles have **no platform token and no group** — they are Area A.

> **How IDemFlow models Intune.** The platform token is `int` and `st` is a level token, but the two never appear apart: the schema is always `grp-int-st-…`. The validator therefore treats `int-st` as a single family token, which is what makes a plain `grp-int-…` the error it should be rather than a group scoped to something called `st`.

**Reserved scope tokens.** These carry a fixed structural meaning in the scope segment and must **not** be used as the name of a subscription, management group, resource group, Fabric workspace, SharePoint site or Intune scope tag. A collision breaks the parsing rule (7.3) and the level rule (7.4).

| Token | Meaning | Section |
|---|---|---|
| `mg` | The next segment is a management group | 7.4 |
| `st` | The next segment is an Intune scope tag | 7.1 |
| `ts` | The next segment is a Fabric tenant setting | 10.1 |
| `all` | A set of equivalent targets, materialised as *n* individual assignments | 7.4, 10.1 |
| `tenantroot` | The Azure root (tenant root management group) | 7.1 |

> `st` is reserved because `grp-int-st-…` uses it as a level token; an Intune scope tag named `st` would otherwise break the level rule.

Enforcement: check against this list during subscription vending and at every management-group creation.

> ⚠️ **"Platform" ≠ "platform-wide".** In Azure landing-zone vocabulary, *Platform* is a specific management group (Connectivity / Identity / Management). An assignment there affects only the platform subscriptions, **not** the whole tenant. For "across all subscriptions" name the real high management group — never `platform` as a synonym for "everything".

### 7.3 Scope identifiers taken from the target system

Subscriptions follow their own naming convention and are already conformant. Fabric workspaces, SharePoint sites and Intune scope tags are named by the business, in free spelling with spaces and capitals. Without a rule, IDemFlow cannot generate the group name and every creator decides differently.

> **Binding rule: transformation-free adoption.** The identifier is taken from the target system and only formally normalised — never shortened, contracted or abbreviated.

| Step | Example |
|---|---|
| Source name in the target system | `Sales Reporting PRD` |
| 1. lowercase | `sales reporting prd` |
| 2. spaces and `_` → `-` | `sales-reporting-prd` |
| 3. resolve umlauts / ß (`ae oe ue ss`) | – |
| 4. strip remaining illegal characters | – |
| 5. collapse repeated hyphens, trim leading/trailing | – |
| Result | `grp-fabric-sales-reporting-prd-contributor` |

**Why transformation-free:** every content-level shortening (`salesreporting`, `salesrep`) is a manual decision. It cannot be reproduced from the target object, so automation can neither generate the name nor check an existing one against the target — which is exactly where drift starts.

> ⚠️ **The reverse direction is still not unique.** `sales-reporting-prd` cannot be mapped back to the original display name (space and hyphen collapse). The desired state therefore stores the **object ID** (workspace GUID, site ID, scope-tag ID) as the link, not the name. The name is the human-readable rendering; the ID is the truth — the same split as `roleTemplateId` versus `displayName`.

**Renaming the target object does not rename the group.** A rename breaks every reference in automation, filters and reports. Drift is reported through the object ID; renaming the group is a deliberate decision, not a follow-on automation.

**Checks before creation:** the normalised identifier must not be a reserved token, must not collide with an existing group name, and — if the result exceeds the 80-character target — may use a short code, but only with a maintained mapping table. That is the single exception to transformation-freedom.

### 7.4 Parsing rule: the role name is the last segment

> **The role name is always the last segment and one contiguous word without hyphens.**

- `grp-az-lz-payments-prod-lzengineer` → scope `lz-payments-prod`, role `lzengineer`
- `grp-az-lz-payments-prod-rg-data-contributor` → scope `lz-payments-prod-rg-data`, role `contributor`

**Suffix exception.** With an optional suffix, role + suffix are the last two segments. Allowlist: `readonly`, `external`. A trailing segment that is neither a known role nor an allowlisted suffix is a **violation** — it is not silently absorbed as the role name.

**Policy-target exception.** The purpose families (Section 10) carry **no role segment**. This rule does not apply to them; they are recognised by their family token.

### 7.5 Scope level and the set token `all`

Two groups can carry the same members and the same role and still have completely different blast radius. The difference must be readable from the name alone.

| Group | Assignments | Where | One activation affects |
|---|---|---|---|
| `grp-az-mg-landingzones-lzengineer` | **1** | Management group `landingzones` | **all** LZ subscriptions at once |
| `grp-az-lz-all-lzengineer` | ***n*** | one per LZ subscription | **exactly one** subscription |

**Mechanical reading rule:**

1. Token **`mg`** after `az` → management-group level → **one** assignment, inherited downwards.
2. Otherwise → subscription level.
3. Token **`all`** in place of a subscription name → a **set** of subscriptions → ***n* individual** assignments.
4. Token **`ts`** after `fabric` → a tenant-setting target (Section 10.1), not a resource assignment.

**Binding rules for `all`:**

- It means "an **enumerated** set", never "everything that exists". The set is listed explicitly in the desired state; a new subscription joins only through a deliberate change
- An assignment at **management-group level is not permitted** with this token — it would remove the scope-specific activation reservation that is the construction's only purpose
- The preceding segment bounds the set: `lz-all` = the landing-zone subscriptions

> **Why this only works with PIM for Azure Resources:** in PIM for Groups the unit of activation is *group membership* — you are a member or you are not. A group actively entitled on *n* subscriptions grants access to all *n* on a single activation. PIM for Azure Resources decouples the two: one group as principal, *n* eligibilities per scope, activation and approval policy per scope.

---

## 8. The nesting prohibition

> **Binding rule:** security groups in the `grp-` namespace contain **only users**. Groups as members are prohibited without exception.

### 8.1 Why

| Criterion | With nesting | Without |
|---|---|---|
| Determine a user's effective access | resolve `transitiveMemberOf` over *n* hops | `memberOf` == `transitiveMemberOf`, one hop |
| Detect an orphaned group | `memberCount > 0` proves nothing — it may contain an empty group | `memberCount == 0` is unambiguous |
| Access review | the reviewer sees a group, not people | the reviewer sees the actual people |
| PIM for Groups | reported unreliable in practice for Azure RBAC through nested groups (activation succeeds, target access still `401`) — not reproduced by IDemFlow | works |

> **Honest cost:** group count scales with scope × role, and every joiner/mover/leaver touches several groups instead of one. This is only sustainable with full automation coverage.

### 8.2 Preventive enforcement: `disableNesting`

Entra ID offers `disableNesting` on security groups. Default `false`. Set to `true`, Entra blocks nesting **bidirectionally** — the group can neither take in other groups nor become a member of one. The error occurs as soon as **either** group is protected.

> 🔴 **Not combinable with `isAssignableToRole`.** Graph rejects the two properties together. Role-assignable groups are therefore exempt from preventive enforcement.
>
> That is a **gap**, not a duplication: role-assignable groups do not prohibit nesting, they restrict it to the role-assignable **class**. Precisely for the tenant's most privileged groups, the prohibition cannot be enforced preventively. The detective control (8.3) is therefore not a fallback for that class but the **only** enforcement, and its alert is Sev-1.

```powershell
# Create a security group with nesting disabled
$body = @{
    displayName     = 'grp-az-lz-payments-prod-lzengineer'
    mailNickname    = 'grp-az-lz-payments-prod-lzengineer'
    mailEnabled     = $false
    securityEnabled = $true
    disableNesting  = $true   # omit for role-assignable groups - the API rejects the combination
}
Invoke-MgGraphRequest -Method POST -Uri 'https://graph.microsoft.com/v1.0/groups' -Body $body

# Read back - $select is mandatory, the property is omitted otherwise
Invoke-MgGraphRequest -Method GET `
    -Uri 'https://graph.microsoft.com/v1.0/groups?$select=id,displayName,disableNesting,isAssignableToRole'
```

| Property | Behaviour | Consequence |
|---|---|---|
| Default | `false` | Must be set actively — existing groups are not covered automatically |
| With `isAssignableToRole` | rejected by the API | Role-assignable groups stay without preventive control |
| Settable afterwards | yes, via `PATCH` | Existing estate is migratable |
| Least-privileged write scope | `Group-NestingSupport.ReadWrite.All` | Grant deliberately, do not reuse `Group.ReadWrite.All` |
| Portal | not supported | Set and read through Graph only |
| Read via SDK | `Get-MgGroup` does not return it reliably, not even with `-Property` | Drift checks must use `Invoke-MgGraphRequest` with explicit `$select` |

> 🔴 **Unverified:** whether `disableNesting` is writable with **app-only** permissions. Microsoft's documentation notes "app-only scenarios aren't supported" in the same paragraph as another property, and it is not clear which one it governs. If app-only writes fail, automated preventive enforcement needs a delegated path.

### 8.3 Detective control (mandatory, independent of 8.2)

| Check | Frequency | Finding | Severity |
|---|---|---|---|
| No `grp-*` group has a member of type `#microsoft.graph.group` | daily | nesting violation | Sev-2 |
| The same on a **role-assignable** group | daily | violation, **not preventable** (8.2) | **Sev-1** |
| `disableNesting != true` **and** `isAssignableToRole != true` | daily | remediation candidate | Info |
| `description` without a `Nesting:` field | weekly | governance violation | Info |
| Member type deviates from the desired state (human vs. SP) | daily | violation | Sev-2 |

> ⚠️ **The `isAssignableToRole != true` condition is mandatory** in the remediation check. Without it the check produces permanent noise and `PATCH` attempts that fail systematically.

> **Rollout order:** detective control first — it works immediately across the whole estate and does not depend on open API questions. Add `disableNesting` as preventive hardening where the group class permits it.

---

## 9. Role name reference table

Binding. New role names require approval before first use.

**The tier depends on the family, not on the role name alone.** `owner` is T0 in Azure RBAC and T1 on a SharePoint site. Any tier derivation must key on the pair (family, role).

### `az` — Azure RBAC

| Azure role | Role name | Tier |
|---|---|---|
| Owner | `owner` | **T0** |
| User Access Administrator | `useraccessadmin` | **T0** |
| Contributor | `contributor` | T1 |
| Network Contributor | `netcontributor` | T1 |
| Virtual Machine Contributor | `vmcontributor` | T1 |
| Landing Zone Engineer (example custom role) | `lzengineer` | T1 |
| Management Group Contributor | `mgcontributor` | T1 |
| Reader | `reader` | T2 |
| Monitoring Reader | `monreader` | T2 |

### `fabric` — Fabric workspace (data plane)

| Workspace role | Role name | Tier |
|---|---|---|
| Admin | `admin` | T1 |
| Member | `member` | T1 |
| Contributor | `contributor` | T1 |
| Viewer | `viewer` | T2 |

### `spo` — SharePoint site (data plane)

| Site permission | Role name | Tier |
|---|---|---|
| Owner / Full Control | `owner` | **T1** |
| Member / Edit | `member` | T1 |
| Visitor / Read | `visitor` | T2 |

### `int` — Intune scope tag

| Role | Role name | Tier |
|---|---|---|
| Device Manager (example custom role) | `devicemanager` | T1 |
| Device Reader (example custom role) | `devicereader` | T2 |

> **Directory-admin roles do not appear here** — they are granted grouplessly (Area A). Their tier classification is in Section 5.

> **Custom Azure roles** follow the same pattern (contiguous word, lowercase). Maximum 100 custom roles per tenant.

---

## 10. Purpose families

These carry **no role segment** (except `scim`) and are recognised by their family token rather than by their last segment.

| Purpose | Schema | Carries role? |
|---|---|---|
| Policy population (CA / Auth Methods) | `grp-persona-<population>` | no |
| Conditional Access exclusion | `grp-ca-exclude-<purpose>` | no |
| Credential protection (role-assignable, holds no role) | `grp-protect-<population>`, e.g. `grp-protect-adminaccounts` | no |
| Fabric tenant-setting target | `grp-fabric-ts-<settingName>[-except]`, `grp-fabric-ts-all` | no |
| Application assignment | `grp-app-<appName>` | no — see below |
| SCIM provisioning | `grp-scim-<targetApp>-<role>` | yes |
| License assignment | `grp-lic-<licenseName>` | no |
| Lifecycle Workflows | `grp-lcw-<trigger\|target>-<purpose>` | no |

> **`grp-app-*` is role-less until its own specification exists.** An optional trailing role segment is not parseable: in `grp-app-salesforce`, `salesforce` could be either. IDemFlow reads the whole remainder as the application name.

> **SCIM constraints:** name changes are frequently **not** propagated to the target system. AWS IAM Identity Center caps names at 128 characters and permits only `-`, `_`, `.`, `@`, `+`, `=` beyond alphanumerics.

**Deliberately removed from this convention:**

- **`grp-ca-include-*`** — CA policies target the persona or assignment group directly. A dedicated include group is a justified exception (rollout rings), not the norm.
- **`grp-dyn-*`** — dynamic versus static is a membership *method*, not a purpose. It belongs in the `description`. A dynamically populated group is, depending on content, a persona group, a license group or a read-only assignment group — never a JIT-capable or role-assignable one.
- **`grp-b2b-*`** — guests are a persona → `grp-persona-guest`. B2B specifics (`#EXT#` UPN) are metadata, not a naming axis.
- **`grp-workload-*`** — existed solely to be nested. The nesting prohibition makes it pointless.
- **`grp-em-*`** — Entitlement Management is deferred. Access packages can reference the existing assignment groups as resources without any naming change. ⚠️ Access packages are not RMAU-compatible.

> **Protection mechanism is not a naming axis.** A role-assignable group keeps its regular name; the protection goes in the `description`. `isAssignableToRole` is immutable, but RMAU membership is not — and a protection model recorded half in the name is worse than none.

### 10.1 Detail: persona and tenant-setting targets

**Persona groups** are named attribute-agnostically (`grp-persona-<population>`) but classified through the most stable signal available per persona.

| Persona | Group | Classified by |
|---|---|---|
| Admin (privileged) | `grp-persona-admin` | `userPrincipalName -match "(?i).*<admin-suffix>@.*"` |
| Guest | `grp-persona-guest` | `userType -eq "Guest"` |
| Service account | `grp-persona-serviceaccount` | `userPrincipalName -match "(?i)^<service-prefix>[.-]"` |
| External (non-guest) | `grp-persona-external` | `userPrincipalName -startsWith "<external-prefix>."` |
| Internal (workforce) | `grp-persona-internal` | full exclusion of all the above |
| Break-glass | `grp-ca-exclude-breakglass` | static, role-assignable, **never** dynamic |

The admin UPN suffix and the external-account prefix are configurable in IDemFlow under Settings → Governance → Naming Conventions (the external prefix is empty by default); the membership rules must match whatever is configured there. The service-account prefix is your own convention, e.g. `svc`; IDemFlow has no setting for it.

> 🔴 **`user.employeeType` does not work in dynamic membership rules.** The rule expression cannot be saved (`Unsupported property`). The UPN is the anchor. `employeeType` may still be set at account creation for reporting, but it has no membership effect.

> 🔴 **Break-glass UPNs must never contain the admin suffix** — otherwise they fall into `grp-persona-admin` and under every admin CA policy, including authentication-strength policies that could lock them out. Monitored as a Sev-1 drift finding.

> **`internal` is a remainder, not a positive signal.** There is no "else" across groups: the rule must exclude every other pattern explicitly and **grows with every new persona**. Adding a persona without extending it produces double membership.

> ⚠️ **The classifier hangs on editable fields.** The UPN is more stable than the display name but not immutable, and the `membershipRule` itself can be changed by a Groups Administrator. The real attack surface is the rule, not the member entry: quietly narrowing it removes accounts from CA coverage with no visible change in sign-in behaviour. A periodic report must reconcile persona membership against the provisioning ground truth.

**Fabric tenant-setting targets** (`grp-fabric-ts-*`) are the target of a switch in the Fabric admin portal — not a permission on a resource. `<settingName>` is the **`settingName` from the tenant-settings API**, lowercase, not the portal label: Microsoft renames UI labels without changing the technical identifier.

Key rules: one group per setting is the standard; `grp-fabric-ts-all` is the subordinate collective variant and requires both an enumerated setting list in the `description` and a documented exit criterion; settings with an independent risk profile (publish-to-web, admin APIs, external data sharing, guest access) always get their own group; `-except` is never combined with `all`; a group holds either humans or service principals, never both; and SP groups recertify through SP governance, not through the user-centric access review.

| Property | Behaviour |
|---|---|
| Permitted group type | **security groups only**, mail-enabled included. M365 / unified groups are rejected |
| Dynamic membership | ⚠️ Microsoft documents it as unsupported for Power BI — **open point**, see below |
| Activation granularity | none. A setting only knows "group entered / not entered" — one PIM activation opens every setting the group covers |

> 🔴 **Open: dynamic groups with Fabric.** Microsoft's tenant-level security planning states "groups that use dynamic membership aren't supported for Power BI". This may be a Power BI legacy statement that Fabric has outgrown, or it may still hold. It is not decidable from the documentation. Until it is verified empirically, create no **new** dynamic groups for Fabric consumers — neither workspace roles nor tenant settings.

> **Not yet specified: Fabric Domains.** Domain admins and domain contributors are a permission level between tenant and workspace that the Section 7.1 schema cannot express. No domain groups are created under an ad-hoc pattern until a scheme exists.

---

## 11. Break-glass governance

Microsoft requires at least **two cloud-only emergency access accounts** (`*.onmicrosoft.com`) with a **permanent active Global Administrator assignment** (not PIM-eligible). Since the October 2024 mandatory-MFA enforcement they must use **FIDO2 passkeys or certificate-based authentication** — passwords alone no longer suffice.

| Aspect | Rule |
|---|---|
| Assignment | Global Admin **permanently and directly** on the break-glass accounts |
| CA exclusion | excluded from **every** CA policy, through the dedicated **role-assignable** `grp-ca-exclude-breakglass` |
| Validation | every **90 days** |
| Monitoring | every sign-in raises a **Sev-0 alert** |
| After use | post-mortem review with documentation |
| Maximum | **3–5 Global Administrators** in total, including the break-glass accounts |

> ⚠️ **Do not put break-glass in an RMAU.** That would remove owner management and leave the group changeable only by GA/PRA — in an emergency, precisely the roles whose failure the break-glass concept exists to address.

---

## 12. Governance

- **Lifecycle:** Area B groups are created and destroyed with their resource. **Orphan detection:** `memberCount == 0` across more than one review cycle marks a deletion candidate — a signal that only becomes reliable because of the nesting prohibition.
- **PIM:** Area A → native PIM for Roles. Area B → PIM for Groups on the assignment group. Fabric and SharePoint data-plane roles support PIM for Groups only partially — verify per feature.
- **Nesting:** daily detective check (Section 8.3). `disableNesting = true` is the target state of every newly created group **except** role-assignable ones.
- **Access reviews:** T0 and T1 quarterly, T2 semi-annually. The tier is read from the `description`.
- **Tier reporting:** since the tier is no longer in the name, reporting derives it from the (family, role) pair or parses the `description`.
- **Naming enforcement:** the native Entra naming policy applies only to M365 groups, **not** to security groups. Enforcement runs through automation. Restrict or disable self-service creation of security groups.
- **Membership discipline:** memberships are set **only** through the desired state. Manual addition through the portal is a governance violation and is reported as drift — particularly because PIM does not prevent membership changes made through the groups UI.
- **Role-assignable quota:** reviewed quarterly against the 500 limit; alert at 400.

---

## 13. Platform limits

| Limit | Value | Relevance |
|---|---|---|
| Role-assignable groups per tenant | **500** | Section 6 quota discipline |
| `isAssignableToRole` | **immutable** | Creation only |
| Group `displayName` maximum | **256 characters** | Target 80 or fewer |
| Restricted Management AUs per tenant | **100** | Immutable flag at creation |
| AUs per object | **30** | Max AU membership per user/group/device |
| Conditional Access policies per tenant | **195** | |
| Groups in a JWT token | **200** | Overage claim beyond this |
| Groups in a SAML token | **150** | Overage claim beyond this |
| Groups evaluated by Conditional Access | **4,096** | Direct + indirect |
| Dynamic groups + dynamic AUs combined | **15,000** | |
| Custom roles per tenant | **100** | |
| Max owners per group | **100** | |
| Graph: groups per page | **999** | Paginate via `@odata.nextLink` |
| Graph: batch requests | **20 per batch** | ~4 MB limit |
| PIM: minimum activation duration | **5 minutes** | Cannot deactivate sooner |
| `memberOf` operator for dynamic groups | max **50** source groups | **Retired after 3 November 2026** |

---

## 14. Anti-patterns

| ❌ Wrong | ✅ Right | Problem |
|---|---|---|
| Tier in the group name (`grp-rbac-t1-…`) | Tier in the `description` | Couples the name to a classification that changes |
| Paradigm in the name (`grp-func-`, `grp-rbac-`) | Family token (`grp-az-`, `grp-persona-`) | The scope already implies the character of the group |
| A group as a member of a `grp-*` group | Users directly; bundle in the desired state | Breaks orphan detection, access review and PIM for Groups |
| Modelling a tenant-admin role as a group | Area A is groupless | No indirection for a handful of people |
| Assigning a role to `grp-persona-admin` | CA/Auth scoping only | Breaks least privilege — every admin account gets the role |
| Membership method in the name (`grp-dyn-…`) | Method in the `description` | Dynamic vs. static is not a purpose |
| Creating a group without `disableNesting = true` | Send it on `POST` | Default is `false` |
| Sending `disableNesting` **and** `isAssignableToRole` together | Omit `disableNesting` on role-assignable groups | The API rejects the combination — the `POST` fails |
| Granting `isAssignableToRole` to prevent nesting | Grant by protection need | It restricts nesting to the role-assignable class and burns quota |
| Reading `disableNesting` via `Get-MgGroup` | `Invoke-MgGraphRequest` with explicit `$select` | The SDK does not return it — the drift check runs silently empty |
| A dynamic rule on a JIT-capable group | `assigned` + automation | PIM for Groups does not support dynamic groups |
| Contracting or abbreviating a workspace name | Normalise transformation-free | A manual shortening is not reproducible from the target object |
| Renaming the group when the target object is renamed | Keep the name; report drift by object ID | A rename breaks references in automation, filters and reports |
| Storing the workspace *name* in the desired state | Store the object ID; the name is display only | Name → target object is not a unique mapping |
| Naming a subscription or MG `mg`, `st`, `ts`, `all` or `tenantroot` | Choose another name | Reserved tokens — a collision breaks the parsing and level rules |
| `grp-az-lz-all-<role>` assigned on a management group | *n* individual assignments per subscription | Removes the scope-specific activation reservation |
| `grp-az-mg-platform-owner` for "all subscriptions" | Name the real high MG | The Platform MG is Connectivity/Identity/Management only |
| Service principals in `grp-az-…` or `grp-fabric-<workspace>-…` | `grp-app-*` / `grp-scim-*` | Area B assignment groups are for human identities |
| A separate namespace for SP allowlists | `grp-fabric-ts-<settingName>`, member type in the `description` | Member type is an orthogonal classification, like tier and protection |
| Mixing humans and service principals in one tenant-setting group | One group per member type | Two lifecycles and two recertification paths on one object |
| `grp-fabric-ts-all` without a documented exit criterion | One group per setting; `all` only time-boxed | A collective group without an exit is deferred work, not simplification |
| An `-except` group formed with the `all` token | Always setting-specific | Obscures which setting is restricted |
| Taking setting names from the portal UI | Use `settingName` from the tenant-settings API | Microsoft renames UI labels |
| A separate Fabric capacity group | Use the Azure assignment group | A capacity is an Azure resource (`Microsoft.Fabric/capacities`) |
| Assuming Azure Contributor covers workspace roles | Assign the workspace separately | Workspace membership is Fabric data plane, not Azure RBAC |
| Resolving a role by `displayName` in automation | Resolve by `roleTemplateId` | Microsoft renames roles; the template ID is stable |
| Creating a group without a `description` or without `Tier:` | Fill the description | Governance violation — the tier is no longer in the name |
| Treating PIM for Groups as a technical lock | PIM = activation and audit; protection per Section 6 | Admins and owners can write past PIM through the groups UI |

---

## 15. Decision tree

```
New permission / group needed?
│
├─► Directory or tenant-admin role (Entra / Exchange / SharePoint / Intune / Fabric Admin)?
│     └─► AREA A: NO group.
│         Direct PIM-eligible user assignment on the role.
│         CA/Auth scoping through grp-persona-admin.
│         (Break-glass: permanent + CA exclude group, Section 11)
│
├─► Target of a Fabric tenant setting?
│     └─► SECTION 10.1: no role segment, policy target
│           │  Protection: role-assignable, no owners, where the setting's risk calls for it (Section 6.1)
│           │  Members: humans OR service principals, never mixed
│           │
│           ├─► One setting?   → grp-fabric-ts-<settingName>[-except]   ◄ standard
│           └─► Several, same population?
│                 └─► grp-fabric-ts-all
│                     ⚠️ only with an enumerated set AND an exit criterion
│                     ⚠️ mind the exclusion list (publish-to-web, admin APIs, external sharing)
│
├─► Policy target, license, SCIM or lifecycle group?
│     └─► SECTION 10: grp-persona-* / grp-ca-exclude-* / grp-lic-* /
│                     grp-scim-* / grp-lcw-* / grp-app-*
│
└─► Concrete workload permission (Azure / Fabric / SharePoint / Intune)?
      └─► AREA B: grp-<az|fabric|spo|int>-<scope>-<role>
            │  Members are users only (Section 8)
            │  disableNesting = true - except on role-assignable groups
            │
            ├─► JIT required (PIM for Groups) OR role-assignable needed?
            │     └─► Membership: assigned, maintained by automation   ◄ standard
            │           └─► Protection need? → Section 6
            │
            └─► Purely static, attribute-describable access
                (license / app role / read-only data plane)?
                  └─► dynamic rule permitted
                      ⚠️ then NO PIM for Groups and NO role-assignable
                      ⚠️ suspended for Fabric until the open point is resolved
```

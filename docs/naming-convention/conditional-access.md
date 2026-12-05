# Conditional Access Policy – Naming Convention

> **Version:** 1.0 (IDemFlow default schema)
> **Date:** September 2026
> **Scope:** Naming convention for Conditional Access policies in Microsoft Entra ID
> **Status in IDemFlow:** shipped as `DEFAULT_CA_NAMING_SCHEMA` in `src/gui/src/lib/eam/caNaming.ts`, overridable instance-wide under Settings → Governance → Naming Conventions
> **Sister document:** [Security Group Naming Convention](groups.md) owns the names of the groups these policies target (`grp-persona-*`, `grp-ca-exclude-*`). See the [index](README.md) for which document answers which question.

---

## Scope and Boundaries

Unlike the security group convention, this schema is **not a product standard**. CA policy structure is a free design decision: the same protection can be expressed as one policy or ten, and both are correct. IDemFlow therefore ships this schema as its default *recommendation* and lets each tenant override it — see "Configuration" below.

What IDemFlow enforces is not the schema itself but **consistency with it**, plus one structural rule that holds regardless of which schema a tenant picks (the control cross-check, Section 4).

---

## 1. Schema

```
CA<###>-<Audience>-<Resource>-<Platform>-<Client>-<Location>-<Control>
```

Example: `CA101-ADM-AllApps-AnyOS-AnyCli-AnyLoc-ReqPhishResistantMFA`

- All 7 segments are mandatory, in fixed order. "Not restricted" is written explicitly as `Any*`.
- PascalCase per segment, separated by `-`. No spaces, no underscores.
- Exactly **one** control per policy. Grant and session controls never share a policy — use a policy pair instead.
- Numbers are assigned sequentially within their audience range. Deleted numbers are never reused.

---

## 2. Number ranges and audience

| Range | Audience | Include target | Status |
|---|---|---|---|
| `CA000` | – | Exclude reference `grp-ca-exclude-breakglass` | active |
| `CA001–099` | `GLB` | All users | active |
| `CA100–199` | `ADM` | `grp-persona-admin` or directory roles | active |
| `CA200–299` | `USR` | `grp-persona-internal` | active |
| `CA300–399` | `SVC` | `grp-persona-serviceaccount` | later |
| `CA400–499` | `GST` | `grp-persona-guest` | active |
| `CA500–599` | `IDP` | cross-persona | later |
| `CA700–799` | `WLI` | Workload identity policies | later |

> **Not verified by IDemFlow.** Tying a number range to an audience is a rule *between two segments*, which the schema shape deliberately cannot express — modelling it generically would mean building a small rule language for one rule. See `docs/engineering-backlog.md`.

---

## 3. Axis values

| Axis | Permitted values |
|---|---|
| Resource | `AllApps`, `O365`, `AdminPortals`, `SecurityInfoReg`, `AuthCtx<Purpose>` (e.g. `AuthCtxPIM`), `<AppName>` in PascalCase |
| Platform | `AnyOS`, `Win`, `macOS`, `iOS`, `Android`, `Linux` |
| Client | `AnyCli`, `ModernClient`, `Browser`, `Legacy` |
| Location | `AnyLoc`, `TrustedLocation`, `UntrustedLocation` |
| Control – Grant | `ReqMFA`, `ReqPhishResistantMFA`, `ReqBootstrapStrength`, `ReqPasswordlessMFA`, `ReqCompliant`, `ReqHybridJoined`, `ReqCompliantOrHybrid`, `Block` |
| Control – Session | `SignInFreq`, `SignInFreqEveryTime`, `PersistBrowserNever`, `CAE`, `AppEnforcedRestrictions` |

**The Resource axis is checked as a shape, not as an allowlist.** It permits any PascalCase application name (e.g. `SalesPortal`, `HrApp`), so an allowlist would reject valid names. IDemFlow validates it with the regex `[A-Z][A-Za-z0-9]*` and nothing more — this axis carries less checking power than the others by design.

---

## 4. The control cross-check

The most valuable check in this convention is not about the name in isolation. `Req*` and `Block` imply a **grant** control; every other value implies a **session** control. IDemFlow verifies that the policy body actually delivers what its name promises:

- a name promising a grant control on a policy with no `grantControls` → finding
- a name promising a session control on a policy with no `sessionControls` → finding
- either name on a policy carrying **both** blocks → finding ("split into a policy pair")

This is what makes the naming check a security control rather than a cosmetic one: a policy called `…-ReqPhishResistantMFA` that enforces nothing misleads every admin who reads the policy list, and no amount of reading names would reveal it.

A tenant that deliberately combines grant and session controls in one policy opts out by removing `role: "control"` from its schema.

---

## 5. Exclusions

- `grp-ca-exclude-breakglass` in **every** policy — as a group, not as `excludeUsers`.
- Further exclusions only through central `grp-ca-exclude-<purpose>` groups. No per-policy exclusion group.

IDemFlow's break-glass check accepts **both** forms as valid: an account named directly in `excludeUsers` is excluded just as effectively as one reached through an excluded group. Checking only `excludeUsers` would report a critical violation on every policy of a tenant that follows the recommendation above.

`excludeRoles` is **not** evaluated — resolving "is this account in a directory role" needs role-assignment and PIM state, and a break-glass account excluded only by virtue of holding a role is a fragile arrangement. Findings say so explicitly.

---

## 6. No description field

The Microsoft Graph [`conditionalAccessPolicy` resource](https://learn.microsoft.com/en-us/graph/api/resources/conditionalaccesspolicy) has no `description` property and the Entra portal offers no field for one, so a description rule cannot be implemented and is not checked. Record intent, ticket and prerequisites in your ticket system or repository, or fold them into the display name.

---

## 7. Configuration in IDemFlow

The schema is data, not code. The shipped default (this document) applies until an admin overrides it under **Settings → Governance → Naming Conventions**.

The override is stored **instance-wide** in the server config, not per tenant: several tenants of one organisation share a convention, and a per-tenant copy would let them drift apart without anyone noticing. Changing it needs IDemFlow Admin, like every other instance setting.

Not-customised is stored as `null` rather than a copy of the default, so improvements to the shipped recommendation still reach an instance that never edited it. A stored value that fails the shape check degrades back to `null` on read — an unparseable schema would otherwise report every policy in the tenant as a violation.

Schema shape (`src/gui/src/types/caGovernance.ts`):

```jsonc
{
  "separator": "-",
  "segments": [
    { "name": "Number", "kind": "regex", "pattern": "CA\\d{3}" },
    { "name": "Audience", "kind": "enum", "values": ["GLB", "ADM", "GST"] },
    {
      "name": "Control",
      "kind": "enum",
      "role": "control",
      "values": [
        { "value": "ReqMFA", "implies": "grant" },
        { "value": "PersistBrowserNever", "implies": "session" }
      ]
    }
  ]
}
```

- `kind: "enum"` pins a segment to an allowlist — that is where the checking power is. The editor renders the control segment as two chip lists, grant and session, and recombines them into `implies` on save.
- `kind: "regex"` is for genuinely open axes. Patterns are anchored automatically; do not include `^` or `$`.
- `role: "control"` marks the segment that drives the cross-check in Section 4. At most one segment may carry it, and its values must use the object form with `implies`.

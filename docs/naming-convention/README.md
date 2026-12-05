# Naming Conventions

Two documents. Neither duplicates the other, and this page exists so a reader never has to guess which one to open.

| Document | Owns | Status in IDemFlow |
|---|---|---|
| [groups.md](groups.md) | Security group names: families, scopes, role names, suffixes, reserved tokens, protection mechanisms | IDemFlow default schema, configurable under Settings → Governance → Naming Conventions |
| [conditional-access.md](conditional-access.md) | Conditional Access **policy** names: segments, `CA###` number ranges, axis values, the control cross-check | IDemFlow default schema (`DEFAULT_CA_NAMING_SCHEMA`), configurable in the same place |

## Who answers what

| Question | Document |
|---|---|
| What is the group that a CA policy targets called? | groups.md |
| What is the CA policy itself called? | conditional-access.md |
| Which exclusion groups exist, and why? | groups.md |
| Which policies is break-glass excluded from? | conditional-access.md (answer: every one) |
| Tier classification of a group or account | groups.md — in the `description`, not the name |
| Intent classification of a policy | conditional-access.md — outside the policy object, not in the name (Section 6) |

Both follow the same underlying principle: **a classification that can change does not belong in the display name.** The tier of a group and the intent of a policy are both recorded outside the name, because re-classifying either would otherwise force a rename — and a rename breaks every automation, filter and report that referenced it.

## Where tiers come from

The tiers of Entra roles, Microsoft Graph application permissions and Azure roles come from IDemFlow's tier data, derived by IDemFlow's own rules from Microsoft's role and permission definitions; Azure roles have three levels of their own ([tiering best practices](../eam/README.md)). A group's tier is the group naming convention's own: groups.md derives it from the family and role and records it in the `description`. Where the two naming conventions overlap, group naming wins over CA policy naming.

## What IDemFlow does with these

It verifies, it does not rename. Both conventions are read-only checks:

- **Groups** are validated at creation (the create dialog refuses a non-conformant name) and parsed everywhere a group is displayed, which is where the tier badge and the delete-confirmation warning level come from.
- **CA policies** are never written by IDemFlow at all. The admin imports their policies, and IDemFlow reports drift — including naming violations and the control cross-check. There is deliberately no apply path for Conditional Access.

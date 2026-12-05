# Tiers come from AzTier alone

2026-11-17 · Accepted · Entra role tiers amended by ADR 0012 · Tier source replaced by ADR 0017 · Azure scale replaced by ADR 0018

IDemFlow kept two hand-written tier tables: 39 Entra roles in `config/tieringConfig.ts`, and
about 22 Microsoft Graph application permissions plus T2 name prefixes in
`lib/access/appPrivilege.ts`. On 2026-11-17, 14 of the 39 roles disagreed with AzTier, one row
carried a wrong role template id, and the table needed a "conditional" category that AzTier
does not have.

AzTier (Emilien Socchi, `emiliensocchi/azure-tiering`) is now the only source of tiers for
Entra built-in roles, Microsoft Graph application permissions and Azure built-in roles,
everywhere in the product. That covers the EAM pages, the PIM compliance checks and the PIM
baseline, the drift report, the Access Analyzer, App Registrations, Enterprise Apps and
Permission Check. There are no local overrides. Entries AzTier has not tiered yet, custom
roles, delegated permissions and permissions of APIs other than Microsoft Graph stay
unclassified. Graph permissions are matched on the Microsoft Graph resource only, never by
name across APIs.

- **Entra roles and Graph permissions:** AzTier's tiers `0`, `1` and `2` map onto T0, T1 and
  T2.
- **Azure roles keep AzTier's own four-tier scale**: 0 privilege ascenders, 1 lateral
  navigators, 2 data explorers, 3 unprivileged. That scale is relative to the scope of an
  assignment. Mapping it onto T0–T2 would label every resource-group Contributor
  "path to Global Admin". Azure tiers appear on the Role Classification page and on the
  Access Analyzer's Azure rows. They do not count toward its "Highest tier", which stays on the
  Entra and Graph scale.

Considered options:

- Keeping house decisions as overrides on top of AzTier: Global Reader as T2,
  `Application.ReadUpdate.All` as T0 (decided 2026-10-21), `Application.ReadWrite.OwnedBy` as
  T1, Exchange Administrator as "always T1". Rejected: two sources that disagree inside one
  product are worse than one source an admin can check. Nobody kept the overrides current
  either.
- TrustedSec's tier model as a second column. Rejected for the same reason.

Consequences:

- Tiers move. On 2026-11-17, for example, Exchange, SharePoint and Teams Administrator moved to
  T0, Helpdesk and Password Administrator to T1, and Security Reader and License
  Administrator to T1. The PIM targets of moved roles change with them. PIM Overview, the PIM
  baseline and the drift report then report deviations without anything changing in the
  tenant.
- AzTier calls itself a research project. Since v5.0.0 its tiering is AI-assisted with human
  review, and v5.0.0 lowered some tiers on the assumption that Microsoft enforces MFA on every
  account. IDemFlow takes those tiers as they are and names the AzTier version it shows.
- The German EAM concept paper (`docs/eam/entra-enterprise-access-model.md`, v2.9) and its
  two-column model are retired. The best practices that replace it are written in English in
  `docs/eam/README.md` alongside this change. The PIM and Conditional Access targets per tier
  carry over unchanged.
- The naming convention loses its "mandatory mitigations" section (`groups.md` §5.1), which
  ran conditional tiers for Exchange, Groups and Intune Administrator. Its `az` tier table
  stays for now, because a group's tier depends on its scope (backlog I8).
- How the data reaches IDemFlow: ADR 0010. IDemFlow keeps its own data, seeded once from AzTier v5.1.0's facts; from then on junis maintains it, and a role or permission Microsoft adds stays Unclassified until junis classifies it.

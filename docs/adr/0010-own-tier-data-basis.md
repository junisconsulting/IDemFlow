# IDemFlow keeps its own tier data, seeded once from AzTier's facts

2026-11-17 · Accepted · Seed replaced by rules, ADR 0017

AzTier, the source of the tiers (ADR 0009), is GPL-3.0, and junis also licenses IDemFlow
commercially, so AzTier's files cannot simply be copied into this repository. A first design
had each instance download them from a separate GPL repository, check their hashes and retry
while they were missing. That machinery would exist only because of the licence, and junis
expects to maintain the classification itself sooner or later anyway.

IDemFlow now carries its own tier data in this repository, as static JSON imported at build
time:

- **Seeded once from AzTier v5.1.0, facts only.** For each Entra role, Microsoft Graph
  application permission and Azure role: its id, its name, its tier, and where AzTier gives
  them, the path type (Direct/Indirect) and whether it reaches sensitive data. Facts are not
  protected by copyright. AzTier's own texts are GPL and are not copied: the attack paths,
  the examples, "provides full access to", the worst cases and its tier definitions. The
  pages link to aztier.com for the attack path.
- **Microsoft's descriptions and documentation links are kept,** with Microsoft's licence
  notices: CC BY 4.0 for the Entra, Graph and Azure documentation (the entra-docs LICENSE
  file carries MIT text, and its README grants the documentation under CC BY 4.0). The
  notice ships in the container image too.
- **From now on junis maintains the data.** A role or permission Microsoft adds is
  Unclassified until junis classifies it. A daily automation that finds new and removed
  entries and proposes a tier is a backlog item.

Considered options:

- Downloading AzTier's files at runtime from a separate GPL repository, pinned by tag and
  SHA-256. Built, then rejected: code and an operational dependency (outbound access, hand
  placement on offline instances) that would be removed once junis maintains the data.
- Copying AzTier's files with their texts under a GPL notice. Rejected: GPL content in a
  repository junis also licenses commercially.
- Asking AzTier's author for a permissive licence first. Not pursued: junis maintains the
  data itself either way.

Consequences:

- The tier data is always present: a tier is never unknown because data is missing. It is
  unknown only where an input could not be read, such as the API of a permission.
- Role Classification explains a tier with IDemFlow's own tier definitions, the path type,
  the sensitive-data flag and Microsoft's description, and links AzTier for the attack path.
- Extracting the whole data set may touch the database maker's right (§87b UrhG). That
  question goes to legal review before the first public release. The
  facts-only scope keeps the copyright question out.

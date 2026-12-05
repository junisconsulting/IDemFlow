# Tiers are derived by rules from Microsoft's own facts

2026-11-26 · Accepted · Amends ADR 0009 and 0010

The tier data was seeded from AzTier v5.1.0 (ADR 0010). On 2026-11-24, 1,052 of its 1,082
entries still carried AzTier's tier unchanged: all 782 Microsoft Graph application permissions,
all 159 Azure roles and 111 of the 141 Entra roles. Taking a whole data set over may touch the
database maker's right (§87b UrhG), and agreeing with a tier afterwards does not change where it
came from. A role or permission Microsoft adds also stays Unclassified until someone tiers it by
hand.

IDemFlow now derives every tier with rules from Microsoft's own facts:

- **The rules are the source.** A script in the repository reads Microsoft's definitions and
  writes the tier data from the rules plus a list of exceptions, each with its reason. junis
  reviews every change as a diff before it is committed. The tier data stays static JSON read
  at build time; nothing classifies at runtime.
- **AzTier plays no part.** The rules follow IDemFlow's own tier definitions (ADR 0012 for Entra
  roles) and are tested against junis's own pinned decisions, never against AzTier's tiers, not
  even as a one-off comparison: rules tuned until they match a data set reproduce it.
- **Scope:** Entra built-in roles, Azure built-in roles, Microsoft Graph application permissions,
  and the application permissions of other first-party APIs that are still needed where Graph
  lacks a feature (Exchange Online, SharePoint Online, Defender and others). Delegated
  permissions and custom roles stay Unclassified.
- **New entries:** a scheduled GitHub Action runs the script and opens a pull request when
  Microsoft adds or removes a role or permission.
- **Facts:** read live from the DEV tenant (Entra role definitions, the app roles of Microsoft
  Graph and the other first-party APIs, Azure role definitions through ARM), with a federated
  credential and no secret; plus the paths and methods per Graph permission from
  `permissions/new/permissions.json` in `microsoftgraph/microsoft-graph-devx-content` (MIT).
  Should ARM not answer for built-in roles without a subscription, the role JSON on the Azure
  built-in roles pages of `MicrosoftDocs/azure-docs` takes its place.
- **Fields:** AzTier's `pathType` is dropped. `sensitiveDataAccess` is computed by a rule of its
  own, on ADR 0012's definition of sensitive data.
- **Explanation:** each entry carries the rule that matched and the actions it matched on, or the
  exception's reason, and Role Classification shows it. The per-entry link to AzTier goes; the
  docs may still name AzTier as further reading.
- **Azure roles:** three levels of IDemFlow's own definition (ADR 0018).
- **Graph and other application permissions** follow ADR 0012's definition too: a path that needs
  a tenant precondition makes a permission T1 and carries `takeoverPreconditions`, as on Entra
  roles (`Group.ReadWrite.All`, `GroupMember.ReadWrite.All`).
- **Takeover preconditions:** the rules set `azureGroup` where a role or permission can change the
  members of groups that are not role-assignable, and `ownedApp` where it can change passwords or
  sign-in methods of users without an admin role. Those two show in an action or a path.
  `devOpsPipeline`, `accessPackage` and `recentRevocation` show in none and stay exceptions with
  a reason. T0 Protection's precondition findings then name the T1 permissions a precondition
  opens next to the roles, from the same data and without a new read.
- **Tests:** the Entra rules are pinned only on the decisions ADR 0012 names with a reason (the
  30 moved roles and those kept at T0 on purpose). Every other entry has no expected value: its
  result is reviewed once as a diff, and where the rule differs from today's tier, the rule wins
  unless an exception with a reason says otherwise.
- **No rule matches** (a Graph permission with neither Application nor delegated paths, a new
  entry no rule covers): the entry is Unclassified, never T2, written to the data with its reason
  and listed in the pull request right after the tier changes. An exception with a reason
  classifies it.
- **A failed read** (sign-in refused, a source changed its format, ARM not answering) fails the
  whole run: no pull request and no partial file, since half a data set would show entries as
  removed.
- **Microsoft's `isPrivileged` flag** (beta, preview) is no input to the rules: Microsoft's label
  is not a tiering by attack path (ADR 0012). The pull request lists roles with a privileged
  action that the rules rate T2, as a warning.
- **Other first-party APIs:** a fixed list of resource appIds in the script; adding an API is one
  line. Their app roles have only a description, so each is classified by hand as an exception
  with its reason, never guessed from its name. IDemFlow matches them by resource appId and app
  role id.
- **The scheduled run** lives in the public repository, weekly (the Graph permissions file
  syncs weekly), signs in to the DEV tenant through GitHub OIDC with a federated credential bound
  to `main`, keeps the tenant and client id in repository variables, and holds read permissions
  only (`Application.Read.All`, `RoleManagement.Read.Directory`, no ARM role assignment). No
  change, no pull request.
- **A tier that changes** because Microsoft changed an existing role or permission is listed
  first in the pull request, apart from new entries: it moves PIM targets, so PIM Overview and
  the drift report show deviations without a change in the tenant. Merged, it needs a release
  note.
- **Form:** the rules are TypeScript under `src/gui/`, tested with Vitest and run by a Node
  script. Exceptions are one JSON file per kind; each entry has its key, a reason, and the fields
  it overrides (tier, takeover preconditions, sensitive data, identity takeover), and adds
  preconditions rather than removing them. "Sensitive data" (Graph paths: mail, files, chats,
  logs, BitLocker, LAPS) and "runs code" (Azure actions) are curated lists with a reason per
  entry. Whether a Graph permission writes counts every path it grants; the curated lists match a
  path only for the permissions Microsoft marks least privileged on it, or name a permission
  directly, so a broad permission that also grants a privileged path is not rated by it.

Considered options:

- Rules that only propose, with junis editing the JSON by hand. Rejected: a tier could then no
  longer be traced to a rule or a written reason, which is what shows the data as junis's own.
- Comparing the rules' result with AzTier once, to look again where they differ. Rejected for the
  reason above; loading the whole data set for it may itself count as an extraction.
- Classifying custom roles live in the tenant with the same rules. Deferred: a wrong tier would
  reach a tenant without a review. One case is taken up in ADR 0025: a custom role that can
  consent to a T0 Graph application permission is T0.
- Keeping the seeded tiers and resting on the argument that self-made ratings are no protected
  investment (CJEU, C-203/02). Not chosen: it leaves the question open, and new entries still
  need a classifier.

Consequences:

- The first public release waits for the rules covering Entra roles, Azure roles and Graph
  permissions; the other first-party APIs may follow in a later release. The public history
  starts with one commit, so it never holds the seeded data.
- The pending review of Graph permissions against ADR 0012's definition is absorbed into this work.

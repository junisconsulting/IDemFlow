# Backend identity for scheduled jobs

Every scheduled job runs as the backend identity, and it sends their mail. On App Service,
Functions or Container Apps, make it a managed identity: Azure issues its token, and no
secret is stored anywhere. Elsewhere it is an app registration with a client secret.
Without a backend identity, jobs run only on *Run Now*, as you, and the two reports, the
T0 Rights Watch, Tenant Documentation and Hard Deletion Protection for T0/T1 Objects not
at all.

The script below grants the permissions of the two reports, the T0 Rights Watch and Tenant
Documentation, and of App Owner Attestation and Hard Deletion Protection for T0/T1 Objects
when you name them. The other jobs need the
application permissions listed under
[Scheduled jobs](../features/scheduled-jobs.md#which-identity-runs-a-job), granted by hand.

## Set it up with the script

```powershell
# On Azure, with the host's managed identity switched on (Identity -> System assigned -> On):
pwsh -File scripts/Initialize-IdemFlowBackendIdentity.ps1 `
     -TenantId <tenant id> -IdentityId <its object id> -SenderMailbox idemflow@contoso.com

# Anywhere else, a new app registration (add -WhatIf first to see every write):
pwsh -File scripts/Initialize-IdemFlowBackendIdentity.ps1 `
     -TenantId <tenant id> -CreateNew -SenderMailbox idemflow@contoso.com
```

**Who:** Global Administrator — or Privileged Role Administrator (admin consent) together
with Application Administrator or Cloud Application Administrator (the app registration
and its secret) — plus Exchange Administrator for the mailbox part. The run signs in to
Exchange before its first write, so an account without Exchange Administrator passes
`-SkipExchange`.

**Done when** it prints the values IDemFlow's Settings take, under *Next steps in
IDemFlow*. **Re-run it after every IDemFlow update:** it adds only what the update needs.

<details>
<summary>What the script does, and its options</summary>

`scripts/Initialize-IdemFlowBackendIdentity.ps1` grants the application permissions of the
reports you pick (with admin consent) and declares them on an app registration, adds a
client secret to an app registration, and scopes Exchange Online's `Application Mail.Send`
to your one sender mailbox. It is idempotent. Exchange gets one management scope per
sender mailbox, which the script never changes: a scope that already holds the mailbox's
filter is used whatever its name, such as one left by an earlier, deleted identity,
because Exchange refuses a second one, and a new sender mailbox moves the role assignment
to its own scope. Where an app management policy forbids client secrets, a `-CreateNew`
run says so and sets up everything else, while a `-NewSecret` run fails; after an
exemption for the app, a re-run with `-NewSecret` adds the secret. It never removes a
permission; one it does not need is reported, and a Graph `Mail.Send` loudly.

Run it with neither `-IdentityId` nor `-CreateNew` and it explains how to get a managed
identity, then asks for the identity's ID (or `new`); a missing `-SenderMailbox` is asked
for too, and Enter cancels with nothing changed. Unattended runs pass every parameter:
under `pwsh -NonInteractive` a missing one stops the run instead of waiting for an answer.

By default it grants the permissions of **every** read-only job (the two reports, the T0
Rights Watch and Tenant Documentation), so a re-run after an update also covers a job the update added; an
instance that uses only some passes `-Automations` (e.g. `-Automations PermissionWatch`)
and keeps the other jobs' permissions off the identity; each permission's tier is in
IDemFlow's tier data, on **Tiering → Role Classification**.
[App Owner Attestation](../features/scheduled-jobs.md#app-owner-attestation) is never in a
default run, because its `Application.ReadWrite.All` can add a password to every app
registration and sign in as it, and delete any, which makes the backend identity a T0
workload identity (the app cleanup jobs need the same permission, granted by hand):
name it with `-Automations AppOwnerAttestation`, on every re-run too; a re-run
without it leaves its permissions alone and lists them as not needed by that run.
[Hard Deletion Protection](#hard-deletion-protection) is never in a default run either,
because it writes to the tenant: name it with `-Automations HardDeletionProtection`, on
every re-run too. Several
automations are a list, which only a call inside PowerShell passes (`pwsh -File` hands
`A,B` over as one word):
`./scripts/Initialize-IdemFlowBackendIdentity.ps1 … -Automations PermissionWatch, DriftReport, TenantDocumentation, AppOwnerAttestation, HardDeletionProtection`.
`-SkipExchange` leaves Exchange alone.

Exchange Online's `Test-ServicePrincipalAuthorization` shows the mailbox scope at once (it
bypasses Exchange's cache); sending itself works once that cache refreshes, within 30
minutes to 2 hours. New permissions are in an app registration's next token (IDemFlow
fetches one per run); a managed identity's token is cached by Azure for up to 24 hours, so
its new permissions can take that long to show.

A new tenant's Exchange organization may stop the script twice:
[Troubleshooting](troubleshooting.md) has both fixes. The manual equivalent is described
per report below.

</details>

## Baseline drift report

The **Baseline Drift Report** automation checks the home tenant against its desired
state on a schedule — the same check as **More tools → Drift Overview** — and mails
fixed recipients **only when the result changes**: new or resolved drift, a check that
failed or recovered, a switched posture — and once more when the recipient list (or, in
Dry Run, the preview list) changes, so a new recipient gets the current picture. It
never writes to the tenant: its Graph binding refuses everything but reads. It needs:

1. **Backend auth mode `managed-identity` or `app-registration`.** It runs with the
   backend's own identity, which is also the identity that sends the mail. It refuses
   delegated mode.
2. **Five application permissions on that identity** — Microsoft Graph, admin consent:

   | Permission | Read for |
   | --- | --- |
   | `Policy.Read.All` | authorization policy, Conditional Access policies, cross-tenant defaults, default app management policy, admin consent workflow |
   | `Policy.Read.AuthenticationMethod` | authentication methods, *Report suspicious activity* and authentication strengths (`Policy.Read.All` does **not** cover these) |
   | `User.Read.All` | the declared break-glass accounts and their group memberships |
   | `RoleManagementPolicy.Read.Directory` | PIM role policies |
   | `GroupSettings.Read.All` | smart lockout (*Password protection*) and whether guests can own Microsoft 365 groups |

   `Directory.Read.All` is **not** needed. Without `GroupSettings.Read.All` (or a broader
   permission Microsoft accepts for it, such as `Directory.Read.All`) those two checks show as
   *Check failed* and name the permission. Grant them to the backend identity, **never to
   the IDemFlow app** (the Client ID under Settings → Connection). For an app
   registration: Entra admin center → API permissions →
   add as *Application* permissions → grant admin consent. A managed identity has no
   permissions blade in the portal; assign the app roles from IDemFlow's own API
   permissions sheet (Enterprise Apps → the managed identity → API permissions) or with
   `New-MgServicePrincipalAppRoleAssignment`. Settings → Connection → *Application API
   Permissions* then shows whether the token carries all five. They also read the
   tenant's name the mail shows (`/organization`), although Microsoft names
   `Organization.Read.All` for that read.
3. **Never add the Graph `Mail.Send` application permission.** Sending is authorized by
   Exchange Online RBAC, scoped to the notification mailbox. Entra-consented permissions
   and Exchange application RBAC **add up**, so a tenant-wide `Mail.Send` would silently
   void that scope.
4. **Keep the credential out of the config file.** With `app-registration`, prefer the
   `BACKEND_CLIENT_SECRET` environment variable (with Docker Compose: in the
   [`.env`](docker.md#2-write-the-env-file); on App Service: the deploy script's
   `-BackendClientSecret`)
   over the Settings field (which lands in `notification-config.json` in plaintext)
   and give the secret a short lifetime. Read permissions on policies are not
   harmless: a leaked secret maps the tenant's Conditional Access and PIM
   configuration and sends mail from a trusted sender.
   **No secret at all: `managed-identity`.** Azure issues the token, IDemFlow stores
   nothing, and sending works the same way (Exchange RBAC `Application Mail.Send` on the
   managed identity's service principal, scoped to the mailbox). It needs a host where
   Azure injects `IDENTITY_ENDPOINT` / `IDENTITY_HEADER` — App Service, Functions,
   Container Apps. A VM (IMDS endpoint) is not supported by the code, and a
   self-hosted Docker host has no managed identity. What shifts: anyone who can run
   code on that Azure resource can use the identity.
5. **Recipients with a mailbox.** A team mailbox or the admins' office addresses —
   dedicated admin accounts have no mailbox.
6. **The mail's button.** Save the address IDemFlow is reached at under **Settings →
   Notifications → Content → IDemFlow URL**; the button opens the Drift Overview there. Left
   empty, the button is dropped. The template's document link is not used by this mail.
7. **Scheduler master switch on** (Settings → Connection), **automation in Live mode.** Dry Run mails only the
   Dry-Run preview recipients.

The mail is a summary on purpose: categories, check names, severities and counts, never
a setting value or a policy name. The first run always sends an initial report. A check
that fails keeps its previous findings, so a throttled or refused read never reads as
"everything resolved".

## Permission Watch

A **Permission Watch** checks, on its schedule, who holds the API permissions and Entra
roles it covers — the same reads as **Permission Check** — and mails fixed recipients
when a right gets a **new holder**: the holder, the right, the path and, where the audit
log shows it, who granted it. Its first run mails only the holder count, never the list —
and so does a run after its rights or recipients changed, when it finds no new grant.
Changing a watch never resets it: grants made since its previous run are still reported. It mails once when it starts failing
and once when it works again, and never writes to the tenant. Create one from the
sidebar (**More tools → Permission Watch → New watch**) or from Permission Check (**Watch this
selection**); every watch is an automation with its own rights, recipients and interval.

It needs the same setup as the drift report above — points 1, 3, 4, 5 and 7 apply
unchanged — plus these **application permissions on the backend identity**:

| Permission | Read for |
| --- | --- |
| `Directory.Read.All` | resolving holders by id (`POST /directoryObjects/getByIds` has no less-privileged permission), group members and owners, service principal and application owners, delegated grants |
| `RoleManagement.Read.Directory` | role assignments, PIM eligibility and PIM activations (so an activation is not mistaken for a new grant) |
| `PrivilegedEligibilitySchedule.Read.AzureADGroup` | PIM for Groups eligibility of role-holding groups |
| `PrivilegedAssignmentSchedule.Read.AzureADGroup` | PIM for Groups activations of those groups (an activation makes the user a real member for its duration, and is not a new grant) |
| `AuditLog.Read.All` | who granted a new right — best effort; without it the mail says the actor could not be looked up |
| `Policy.Read.PermissionGrant` | **T0 Rights Watch only:** the app consent policies that custom roles name, to judge which custom roles are T0 ([ADR 0025](../adr/0025-custom-roles-that-consent-to-t0-graph-permissions-are-t0.md)); without it those roles read Unknown, and the run names the gap and ends as *partial* instead of failing |

Settings → Connection → *Application API Permissions* shows whether the token carries
them. Two limits worth knowing:

- **Home tenant, global cloud only.** A watch reads the tenant the backend identity
  belongs to, and refuses a national cloud rather than reading the wrong endpoints.
- **A failing identity cannot report itself.** The failure mail is sent with the same
  identity; when it cannot get a token at all (an expired secret, say), the failure shows
  only in the automation's run history and status.

Save the address IDemFlow is reached at under **Settings → Notifications → Content →
IDemFlow URL**: the mail's buttons and links back into IDemFlow (the watch page, the
holders of a watch, its execution history) come from it, and while it is empty the mails
carry none. The *Permission Watch* template's document link is not used by this mail.

## Hard Deletion Protection

The **Hard Deletion Protection for T0/T1 Objects** job reads the objects T0 Protection
lists and, in Live, sets Hard Deletion Protection on those of the checked tiers and object
types that do not have it yet ([what it does](../features/scheduled-jobs.md#hard-deletion-protection-for-t0t1-objects)).
It mails its recipients only when a Live run protected an object or failed.

It needs the same setup as the drift report above — points 1, 3, 4, 5 and 7 apply
unchanged; the mail's button opens the job's run history at the IDemFlow URL (Settings →
Notifications → Content), and while that is empty the button is dropped — plus:

1. **Six application permissions on the backend identity.** The script grants them when
   `-Automations` names `HardDeletionProtection`:

   | Permission | Read for |
   | --- | --- |
   | `Directory.Read.All` | users, groups, applications and service principals, group members and owners, and their Hard Deletion Protection |
   | `Policy.Read.All` | the groups Conditional Access policies include or exclude |
   | `RoleManagement.Read.Directory` | directory role assignments, PIM eligibility and custom roles |
   | `PrivilegedEligibilitySchedule.Read.AzureADGroup` | PIM for Groups eligibility of role-holding groups |
   | `Policy.Read.PermissionGrant` | the app consent policies custom roles name, to judge which custom roles are T0 |
   | `HardDeletionSetting.ReadWrite.Enable` | **the write:** it sets Hard Deletion Protection, and can only switch it on |

   With these alone the backend identity protected users, cloud-only groups, app
   registrations and service principals, with no directory role (verified live
   2026-12-19); the script assigns none. A **role-assignable group** answered 403 also
   with the Microsoft Entra Backup Administrator role and was protected only with
   Privileged Role Administrator, so the job leaves those groups out: protect them in the
   admin center. Before its first write the job checks that its token holds
   `HardDeletionSetting.ReadWrite.Enable`; without it the run stops before writing
   anything and names the missing permission.
2. **Optional: Reader on the tenant root management group**, assigned by hand (Azure
   portal → Management groups → Tenant Root Group → Access control (IAM)). The job reads
   the groups holding Azure rights through Azure Resource Graph with it; without it every
   run names that gap and protects no group that only Azure would list.

## Tenant documentation

The **Tenant Documentation** job renders the home tenant's baselines as wiki pages and
commits them into an Azure DevOps or GitHub repository when they changed
([what it writes](../features/tenant-documentation.md)). It never writes to the tenant.
It mails its recipients only when a run fails and when it works again. Points 2 to 4
below are for Azure DevOps; GitHub needs a GitHub App instead
([GitHub](../features/tenant-documentation.md#github)).

It needs the same setup as the drift report above — points 1, 3, 4, 5 and 7 apply
unchanged — plus:

1. **Five application permissions on the backend identity** — the drift report's, with
   `Directory.Read.All` in place of `GroupSettings.Read.All`. The script's default run
   grants them:

   | Permission | Read for |
   | --- | --- |
   | `Policy.Read.All` | authorization policy, Conditional Access policies, cross-tenant defaults, default app management policy, admin consent workflow |
   | `Policy.Read.AuthenticationMethod` | authentication methods, *Report suspicious activity* and authentication strengths |
   | `User.Read.All` | the declared break-glass accounts and their group memberships |
   | `RoleManagementPolicy.Read.Directory` | PIM role policies |
   | `Directory.Read.All` | the names of the users and groups Conditional Access policies include or exclude, and of the break-glass accounts (`POST /directoryObjects/getByIds` has no less-privileged permission); also smart lockout and whether guests can own Microsoft 365 groups |

   Azure DevOps and Foundry need no API permission in Entra: each authorizes the
   identity by its own membership or role, below.
2. **The identity as a member of your Azure DevOps organization.** Organization settings
   → Users → *Add users*: the identity's name (for an app registration, the object ID of
   its *enterprise application*, not of the app registration), access level **Basic**
   (Stakeholder has no access to repositories; Basic is billed per organization, beyond
   the five free users), and the project of the repository. Azure DevOps sends an
   application identity no invitation.
3. **Contribute on the target repository**, and nothing more: Project settings →
   Repositories → the repository → Security → the identity → *Contribute: Allow*. A
   project wiki's repository (`<project>.wiki`) takes it from the wiki's own *Wiki
   security*. The branch must exist (a project wiki's `wikiMain` exists once the wiki
   does), and a branch policy that requires pull requests rejects the job's push.
4. **The organization connected to IDemFlow's home tenant** (Organization settings →
   Microsoft Entra). An identity can only be added to an organization connected to its
   own tenant; an organization in another tenant is not supported, and its 401 from
   Azure DevOps fails the run with that hint.
5. **Protect the repository like a T0 resource.** It holds your tenant's Conditional
   Access policies, exclusions and break-glass accounts by name: only admins read it, and
   only the backend identity or the GitHub App writes it. IDemFlow cannot check this.
6. **For pictures on Foundry, a Claude deployment there and one of two ways to sign in**,
   chosen per job under *Foundry authentication*:
   - *Backend identity* (the default): the role **Cognitive Services User** on the Foundry
     resource (Access control (IAM) on the resource, not the subscription). Nothing is
     stored in IDemFlow. Microsoft documents that role for Entra-authenticated inference,
     and that Owner and Contributor do not grant it; with it, the backend identity's
     app-only token drew a picture (verified live 2026-12-11). Without it Foundry
     answers 401 `PermissionDenied`, which the run history names. Microsoft gives role
     assignments five minutes to apply, but once the identity has been refused, the
     refusal outlasted the new assignment by more than eight minutes (seen live): assign
     the role before the first run.
   - *API key*: the resource's key from the Foundry portal (*Keys and Endpoint*), stored under Settings →
     Connection → Claude for illustrations or set as `BACKEND_FOUNDRY_API_KEY`. It needs
     nothing from the backend identity, and does not work where key access is turned off
     on the resource or for a Claude Mythos deployment, which Microsoft documents for
     Entra ID only. A key drew a picture too (verified live 2026-12-11).

   The job's Foundry endpoint is `https://<resource>.services.ai.azure.com`; IDemFlow
   sends neither token nor key to any other host. The deployment name is the one you
   chose in Foundry. Deploy the model *Claude by Anthropic* uses by default,
   `claude-opus-5-5`: pictures are drawn rarely, so the strongest model costs little.
   Do not cut the deployment's capacity (tokens per minute) to the minimum: at
   capacity 1 every picture was refused with 429, at 50 they were drawn (seen live).
   Without Foundry, *Claude by Anthropic* draws the pictures with an
   API key from Settings instead ([Pictures](../features/tenant-documentation.md#pictures)).
7. **Choose where the model runs.** Pick a deployment *Hosted on Azure*. A Global
   Standard deployment may process requests in any region worldwide, and Foundry offers
   Claude no EU data zone (the only data zone is the US). IDemFlow cannot see which
   deployment type you chose. The model receives design settings only, never a name or
   an ID ([Pictures](../features/tenant-documentation.md#pictures)).

**Git.** The container image brings Git; on the Node.js path the backend needs **Git
2.32 or later** on the PATH. The token reaches Git through the environment only, never
on the command line. The Azure DevOps token goes to Azure DevOps hosts only, the GitHub
installation token to `github.com` only.

**Changing the repository, branch or folder later** leaves the old folder untouched:
delete it, and on Azure DevOps the home page beside it (`<folder>.md`), by hand.

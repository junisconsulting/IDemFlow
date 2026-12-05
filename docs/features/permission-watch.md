# Permission Watch

A permission or role → every holder → a mail when a new one appears

A Permission Watch tells the people responsible when a right that matters gets a new
holder: someone is made Global Administrator, an app receives
`Application.ReadWrite.All`, a user becomes owner of an app that holds it. It runs
[Permission Check](permission-check.md) on a schedule
in the backend, compares each run with the one before, and mails only when something
happened. It reads and reports; it never removes a right. For the T0 rights there is a
ready-made job, the *T0 Rights Watch* under Scheduled Jobs, whose rights come from IDemFlow's
tier data plus the custom roles it judges T0 in your tenant
([Scheduled jobs](scheduled-jobs.md#t0-rights-watch-and-custom-roles)); it is not listed on
this page.

<p align="center">
  <img src="../images/permission-watch.svg" alt="How a Permission Watch works: you pick the rights, the recipients and an interval. Each run re-reads every holder and its path, compares with the previous run and looks up who granted a new right. The first run mails a holder count, a new holder triggers a red alert, no change sends nothing, a failing read mails once, and the first run that works again reports the grants it missed. A right granted and removed again between two runs is not reported." width="100%">
</p>

## What the mail tells you

- **An alert has one card per new holder:** the right, the path (direct, group member,
  PIM-eligible, PIM for Groups, owner, or delegated grant), who granted it where the
  audit log shows it, and a link to the holder in Microsoft Entra. The mail names the
  tenant and the earlier check it compared with.
- **The first run sends a holder count, never the list**, with a link to see the holders
  in Permission Check. So does a run after you changed the watch's rights or recipients
  and no new grant turned up. Changing a watch never resets it: grants made since its
  previous run are still reported.
- **A failing watch mails once.** The first run that works again reports every grant
  made in the meantime.
- **The tier on a card comes from IDemFlow's tier data**, looked up at run time: a right
  the data does not list reads *Unclassified*.
- **PIM activations are not grants.** Activating an eligible role, or an eligible PIM
  for Groups membership, does not raise an alert. The eligibility itself does.
- **A path that could not be read last time** is marked on the card: the grant may be
  older than the previous run.
- **An alert that reached nobody is sent again** on the next run, because the watch
  only moves its snapshot on once a recipient got the mail.

> [!IMPORTANT]
> An alert lists who holds the rights you watch. For T0 rights, that is a list of who
> can take over the tenant. Send it to a mailbox only the people responsible can read.
> The watch's run history names each new grant and its holder too, and every IDemFlow
> Operator can read it ([setup](../setup/access.md#what-the-backend-answers-and-to-whom)).

## Set it up

**1. Give the backend an identity.** A watch runs with the backend's own app-only
identity: a managed identity on Azure App Service, Functions or Container Apps, else an
app registration with a client secret. The setup script creates or updates it, grants
the permissions below and scopes sending to one mailbox:

```powershell
pwsh -File scripts/Initialize-IdemFlowBackendIdentity.ps1 `
     -TenantId <tenant id> -CreateNew -SenderMailbox idemflow@contoso.com -Automations PermissionWatch
```

It needs these application permissions, all read-only. What each is read for is in
[docs/setup/backend-identity.md](../setup/backend-identity.md#permission-watch):

- `Directory.Read.All`
- `RoleManagement.Read.Directory`
- `PrivilegedEligibilitySchedule.Read.AzureADGroup`
- `PrivilegedAssignmentSchedule.Read.AzureADGroup`
- `AuditLog.Read.All` (optional: without it, the mail says who granted a right could
  not be looked up)

**2. Tell IDemFlow where it lives.** Settings → Notifications → Content → **IDemFlow
URL**. The mail's buttons and links back into IDemFlow are built from it; while it is
empty, the mail carries none.

**3. Create the watch.** Sidebar → **More tools → Permission Watch → New watch**, or select rights in
Permission Check and click **Watch this selection**. Give it a name, the rights, the
recipients (a team mailbox or office addresses; dedicated admin accounts have no
mailbox) and an interval. Every 4 hours is preselected; every 1 or 12 hours, daily,
weekly and monthly are the other choices.

**4. Switch it on.** Turn on the scheduler master switch (Settings → Notifications &
Communication → Dry Run) and set the watch to **Live**. In Dry Run the mail goes only to
the Dry-Run preview recipients from Settings; the reads are the same in both modes.

The watch's page shows which check it compares against, and **Show holders** opens
Permission Check with all of its rights, read live with your own account. The holder
snapshot the watch compares with stays in the backend and never reaches the browser.
Each watch is an automation, so its run history lists every new grant, every gap it
could not read, and every mail it sent; IDemFlow Operators and Admins can read it.

## Limits

- **A right granted and removed again between two runs is not reported.** Detection
  compares snapshots; the audit log only adds who granted a right
  ([ADR 0001](../adr/0001-permission-watch-detection.md)). Grant, use and revoke is an
  attacker pattern and belongs in your SIEM, as a rule on the Entra audit log. A shorter
  interval narrows the window.
- **Home tenant, global Microsoft cloud only.** A watch reads the tenant its backend
  identity belongs to and refuses a national cloud rather than read the wrong endpoints.
- **Who granted a right is a best guess.** Microsoft offers no stable link from an
  assignment to its audit event, so IDemFlow matches events by holder, path and right. An
  event that names the holder but neither the path nor the right does not count, so a new
  user's addition to a dynamic group is not named as the granter, unless that group is the
  path itself. When nothing matches,
  the card says so and points to the audit log; the alert is never held back.
- **A broken identity cannot report itself.** When the backend gets no token at all, an
  expired secret say, the failure shows only in the watch's run history and status.
- **Renaming a custom role alerts on all of its holders**, because a check row names the
  role by its display name.
- **The PIM activation filter has not been tested against a P2 tenant.** It follows
  Microsoft's documentation. If activations show up as new grants, please open an issue.

# Scheduled jobs

Template → dry run → action and mail

Scheduled jobs take the recurring chores off an identity admin's desk: guests who never
came back, invitations nobody accepted, app secrets and certificates about to expire, apps
nobody uses, admin sessions nobody ends, T0 and T1 objects nobody protected against
permanent deletion. Each job runs on a schedule in IDemFlow's backend, starts in Dry
Run, and changes your tenant only after you switch it to Live. Find them in the sidebar
under **Scheduled Jobs**.

<p align="center">
  <img src="../images/scheduled-jobs.svg" alt="From template to Live, with Inactive Guest Cleanup as the example: you set the job up from a template, and it starts in Dry Run. A Dry Run reads the tenant for real, lists what it would disable and mails a preview to your reviewers. Only after you switch it to Live does it disable the matching guests, mail their sponsor or a fallback, and log every row. Scheduled runs are off until you switch them on." width="100%">
</p>

## The twelve templates

Every template that is not set up yet shows as a row with a **Set Up** button. Unless
the table says otherwise, a new job runs daily at 03:00 UTC.

| Template | Finds | In Live it … | Mails |
| --- | --- | --- | --- |
| **Inactive Guest Cleanup** (T2) | enabled guests with no sign-in for 90 days, counted from the later of the last sign-in and the last change of the invitation state (the acceptance), because Microsoft records a sign-in up to a day late; a guest with neither counts from the day of invitation | disables the account, and deletes it once the date its mail named has passed ([see below](#deleting-what-a-job-disabled)) | the guest's first sponsor, else your fallback recipients; the mail names the deletion date (90 days' grace) |
| **Pending Guest Cleanup** (T2) | guests who have not accepted their invitation after 28 days, counted from the last change of the invitation state (a re-sent invitation does not restart the count, seen live) | deletes the account | the first sponsor, else your fallback recipients |
| **App Credential Expiry Notifications** (T1) | client secrets and certificates of enabled app registrations that reached a reminder day (30, 14, 7 and 1 day before they expire) or expired since the previous run ([see below](#app-credential-expiry-notifications)) | nothing: read-only | one mail per app, to all its owners who can be reached by mail together; apps without one go to all your fallback recipients together |
| **Inactive App Lifecycle Notifications** (T1) | app registrations with an owner, older than 90 days, with no sign-in for 90 days, including apps that never signed in | disables the app, and deletes it once the date its mail named has passed | each enabled owner with a mail address, else your fallback recipients; with neither, the app stays enabled; the mail names the deletion date (90 days' grace) |
| **Orphaned App Cleanup** (T1) | app registrations without any owner (a service principal owner counts as one), older than 30 days, last used more than 180 days ago, optionally created before a date, minus an exclusion list | disables the app, and deletes it once the date its mail named has passed | your fallback recipients (a Live job cannot be saved without one); the mail names the deletion date (90 days' grace) |
| **App Owner Attestation** (T1) | every app registration and its owners, minus an exclusion list and apps younger than 30 days; a new campaign every 6 months | asks the owners whether each app is still needed; an owner who answers *Not needed* deactivates the app with their own account, and the day after the deadline the job deactivates the apps nobody answered for (never deletes them) ([see below](#app-owner-attestation)) | each owner who can be reached by mail: one mail with all their apps, reminders and a last call for those not answered, and a mail when the job deactivated one; your identity team: the apps nobody can be asked about, and a report after the deadline |
| **Revoke Inactive Admin Account Sessions** (T0) | enabled admin accounts (by the UPN suffix under Settings → Governance → Naming Conventions) with no sign-in for 14 days | revokes their sign-in sessions | nobody |
| **Hard Deletion Protection for T0/T1 Objects** (T0) | the T0 and T1 objects T0 Protection lists, of the tiers and object types you check, that have no Hard Deletion Protection yet ([see below](#hard-deletion-protection-for-t0t1-objects)) | sets Hard Deletion Protection on each of them; it cannot be undone | your recipients, only when a Live run protected an object or failed; counts per object type, no names |
| **Baseline Drift Report** (T0) | drift of your home tenant against its desired state | nothing: read-only | your recipients, only when the result changes ([Baselines](baselines.md#the-baseline-drift-report)) |
| **T0 Rights Watch** (T0) | new holders of every T0 Entra role and T0 Microsoft Graph application permission in IDemFlow's tier data, and of every custom role judged T0 in your tenant ([see below](#t0-rights-watch-and-custom-roles)), by every path except delegated grants; every 15 minutes by default | nothing: read-only | your recipients, only when something happened; the start page lists the last 7 days ([Dashboard](dashboard.md#new-t0-holders)) |
| **Permission Watch** (T0) | new holders of the rights you watch; every 4 hours by default | nothing: read-only | your recipients, only when something happened ([Permission Watch](permission-watch.md)) |
| **Tenant Documentation** (T0) | your home tenant's configuration per baseline area: desired, live, deviations | nothing in the tenant; commits the pages to your Azure DevOps or GitHub repository when they changed ([Tenant documentation](tenant-documentation.md)) | your recipients, only when a run fails and when it works again |

All numbers are the defaults; each is a parameter on the job's setup page. A minimum app
age that is not a whole number of at least 1 fails the run before it changes anything. Excluded apps
in Orphaned App Cleanup show up in the run history as *Protected*. Inactive App Lifecycle
Notifications and Orphaned App Cleanup never disable IDemFlow's own app registrations —
the sign-in app, the backend identity's app registration and IDemFlow's registration in
each connected tenant — whatever the exclusion list says; they show up as *Protected* too.
Both read an app's last sign-in from Microsoft's service principal sign-in report of your
tenant. A multi-tenant app may be in use in other tenants, which that report does not see,
and deactivating it stops it everywhere, so both jobs skip multi-tenant apps they would
otherwise disable and say so in the run history. Neither job touches an app that is
already disabled (the run counts them in one row), or one whose owners it could not read
(the run names it), and an app without any owner is Orphaned App Cleanup's alone. An owner
is told only when the account is enabled and has a mail address, as in App Credential
Expiry Notifications; a disabled owner or one with only a sign-in name counts as an owner
nobody can tell. A mail to a fallback recipient greets nobody by name and says that the app
or guest has nobody else to tell; a subject, greeting, title or summary you edited in its
template stays yours.

## Deleting what a job disabled

Inactive Guest Cleanup, Inactive App Lifecycle Notifications and Orphaned App Cleanup
delete only what they disabled themselves (ADR 0020). Microsoft Entra does not say when an
account or app was disabled, so each Live disable is recorded in `cleanup-records.json`
in the backend's data folder, with the deletion date the mail names. Each run first
deletes what is due, then disables.

- **An object is deleted on the first run on or after its date**, and only when it is
  still disabled, (guests) has not signed in since it was disabled, and (apps) is not on
  the exclusion list. For a guest only a successful sign-in counts, so failed attempts
  against the disabled account do not keep it. A disabled app cannot get tokens, so the
  sign-in report does not hold back its deletion. Orphaned App Cleanup reads the app's
  owners again first: an app that has an owner now is not deleted and its record is
  dropped. The job takes an object's state from its own read of the guests or apps,
  and reads it on its own only when it is not there. It goes to the Microsoft Entra recycle bin and can be restored for 30
  days. Nobody is mailed about the deletion: the disable mail says no further notice
  follows.
- **The record keeps the date its mail named**, so changing the grace period applies to
  new disables only. **A grace period of 0 turns deletion off**, for objects already
  recorded too, and the mail then names no date.
- **An object re-enabled, deleted by someone else, signed in since, now excluded or
  (Orphaned App Cleanup) owned now** is not deleted, and its record is dropped. A delete
  that fails, or an object or owners that cannot be read, keeps the record; the run names the error and the next run tries again.
- **Nothing else is deleted:** not what an admin or another job disabled, nor what a job
  disabled before it kept records. When the record cannot be written, the object stays
  disabled, the mail names no date, and the run says *will not be deleted
  automatically*. Deleting a job drops its records; a running job cannot be deleted
  until its run has finished.
- **A Dry Run lists what it would delete** and writes nothing, neither to the tenant nor
  to the records.
- **An unreadable records file stops the job's runs**, disables and deletions alike,
  until you restore the file from a backup or remove it; removed, nothing disabled so
  far is deleted. The Settings export leaves the file out; copy it when you move an
  instance ([docs/setup/reference.md](../setup/reference.md#backup-and-moving-an-instance)).

## Dry Run and Live

The graphic above is the whole cycle; the settings behind it:

- **Preview recipients:** Settings → Notifications & Communication → Dry Run. Preview
  mails are marked *DRY RUN PREVIEW* and never reach the real recipients. When none went
  out, the run history says why: the job's *Send dry-run preview emails* box is off, or
  no preview recipients are set.
- **The master switch for scheduled runs:** Settings → Connection (*Scheduled Automation
  Runs*). While it is off, the job list and every job's page say so. **Run Now** on a job
  works without it.
- **For the two read-only reports and App Credential Expiry Notifications**, Live only
  means the real recipients get the mail.
  **Tenant Documentation** reads the tenant in both modes; Live also pushes its commit,
  calls the model for pictures and builds the PDF.

## Which identity runs a job

Settings → Notifications & Communication → Sending → **Authentication Mode** decides
who a job acts as and who sends its mail:

| Mode | Scheduled runs | Run Now | Mail is sent from |
| --- | --- | --- | --- |
| **Managed Identity** (Azure App Service, Functions, Container Apps) | yes | yes | the sender mailbox |
| **App Registration** (any other host; needs a client secret) | yes | yes | the sender mailbox |
| **Delegated (signed-in admin)** | skipped | yes, as you, except the two reports, the T0 Rights Watch, Tenant Documentation and Hard Deletion Protection for T0/T1 Objects; App Owner Attestation and App Credential Expiry Notifications in Dry Run only | your own mailbox |
| **Disabled** | no | no | — |

With a managed identity or an app registration, the job uses that identity's
**application permissions**, not yours. Settings → Connection → *Application API
Permissions (backend identity)* compares what the identity holds with what your jobs
need, and flags grants none of them uses. Setting up the identity, and why it must never
hold Microsoft Graph `Mail.Send`: [docs/setup/backend-identity.md](../setup/backend-identity.md).

| Template | Application permissions |
| --- | --- |
| Inactive Guest Cleanup | `User.ReadWrite.All`, `AuditLog.Read.All` |
| Pending Guest Cleanup | `User.ReadWrite.All`, `Directory.Read.All` |
| App Credential Expiry Notifications | `Directory.Read.All` (read only) |
| Inactive App Lifecycle Notifications, Orphaned App Cleanup | `Application.ReadWrite.All`, `AuditLog.Read.All`, `Directory.Read.All` |
| App Owner Attestation | `Application.ReadWrite.All`, `Directory.Read.All` (the write deactivates the apps nobody answered for); the [setup script](../setup/backend-identity.md#set-it-up-with-the-script) grants them when `-Automations` names `AppOwnerAttestation`, next to the reports you use |
| Revoke Inactive Admin Account Sessions | `User.ReadWrite.All`, `AuditLog.Read.All` |
| Hard Deletion Protection for T0/T1 Objects | `Directory.Read.All`, `Policy.Read.All`, `RoleManagement.Read.Directory`, `PrivilegedEligibilitySchedule.Read.AzureADGroup`, `Policy.Read.PermissionGrant` (the reads of T0 Protection) and `HardDeletionSetting.ReadWrite.Enable` (the write, which can only switch the protection on); optionally Reader on the tenant root management group; the [setup script](../setup/backend-identity.md#hard-deletion-protection) grants the six when `-Automations` names `HardDeletionProtection` |
| Baseline Drift Report, Permission Watch, T0 Rights Watch | read permissions only, five for the [Drift Report](../setup/backend-identity.md#baseline-drift-report), five for [Permission Watch](permission-watch.md#set-it-up), and six for the T0 Rights Watch: Permission Watch's five plus `Policy.Read.PermissionGrant` ([setup](../setup/backend-identity.md#permission-watch)) |
| Tenant Documentation | read permissions only: the Drift Report's, with `Directory.Read.All` in place of `GroupSettings.Read.All`; writing to the repository needs Azure DevOps membership or a GitHub App, not a Graph permission ([setup](../setup/backend-identity.md#tenant-documentation)) |

The three app jobs that deactivate apps need `Application.ReadWrite.All`: the two cleanup
jobs delete the apps they disabled, and deleting an app registration app-only needs it (`Application.ReadWrite.OwnedBy` reaches only the apps the
identity owns). App Owner Attestation would do with `Application.ReadUpdate.All`, but
declares the same permission, so the backend identity holds one of the two. Both are T0:
an app holding only `Application.ReadUpdate.All` added a password to another app and signed
in as it (verified live 2026-11-27), and `Application.ReadWrite.All` can also create and
delete app registrations, so treat the backend identity as a T0 workload identity while it
holds it.

## Schedules and run history

- **Schedules** are in UTC: every 1, 4 or 12 hours (on the hour, counted from midnight
  UTC), daily, weekly or monthly at a full hour, or *Manual only*. The Baseline Drift
  Report, Permission Watch and the T0 Rights Watch can also run every 15 minutes (:00, :15, :30, :45 UTC); due
  jobs run one after another, so a long job ahead delays them. A monthly job set to
  a day the month does not have runs on its last day.
- **Run history:** the job's *Execution History* tab lists each run (scheduled or
  manual, its status and how many objects it processed) and, per object, what it did
  or would have done, with the error where one failed. A job keeps its newest 200 runs.
- **A running job** shows *Running since <date and time> (<minutes>)* in the list's *Last
  Run* column and at the top of its page. Tenant Documentation adds its current step
  (*Reading the tenant*, *Cloning the repository*, *Drawing illustration 3 of 7:
  Conditional Access*, *Drawing diagrams*, *Writing pages*, *Building the PDF*, *Pushing
  the commit*). When nothing changes for 10 minutes, a yellow hint says since when:
  scheduled jobs due meanwhile wait until the run ends, and restarting IDemFlow ends it.
  The list and the job's page re-read the jobs every 5 seconds while one runs, otherwise
  every minute. **Run Now** says *Run started*; when the run ends while the page is open,
  a second message names its outcome with a link to the history.
- **A run a restart cut off** gets a failed row in the history, *Interrupted by an
  IDemFlow restart during <step>, started <time>*, and *Last Run* shows the restart.
- **While IDemFlow runs more than once on its data directory** (for a moment during an
  update, or on a plan scaled out to several instances) it pauses: no job starts, *Run Now*
  is refused with a sentence that says why, and a banner on every page says since when. A
  job that fell due meanwhile runs once afterwards; a run already going finishes.

## T0 Rights Watch and custom roles

Custom roles are not in the tier data. On every run the T0 Rights Watch reads the custom
roles of your tenant and the app consent policies they name, and watches as a T0 right
each custom role that can grant tenant-wide consent to a T0 Microsoft Graph application
permission ([Tiering](tiering.md#custom-roles)). The policies need the application
permission `Policy.Read.PermissionGrant`. Without it the run still reads everything else:
the roles that name a policy read Unknown, and the run history lists each of them as a gap
(*Could not read: the consent policy of the custom role …*).

- **A custom role that turns T0 reports its holders.** When a role the previous check did
  not hold as T0 is T0 now, because its consent policy or its actions changed or it was
  just created, every holder it has is reported as new. Holders of a right a tier-data
  update adds are not reported, as before.
- **The mail says why.** A new holder of a custom role gets a line *Why T0:* on its card:
  "Custom role, T0 since this check." for a role that was not T0 at the previous check,
  "Custom role, T0 at the last check." for one watched on while it cannot be judged (next
  point), else "Custom role.", followed by the verdict's reason, which names the consent
  policy and the permissions, or by what could not be read.
- **A role held as T0 stays watched while it cannot be judged.** When its consent policy,
  or the list of custom roles, cannot be read, the role keeps its last verdict, its
  holders are still read, and the run names the gap. Otherwise it would come back later as
  newly watched, and the grants made meanwhile would never be reported.
- **The first run after an update that brings this takes stock.** It records the T0
  custom roles and reports none of their holders as new; with any T0 custom role in the
  tenant its watched rights changed, so it mails the holder count, as after any change of
  the watched rights.
- **Renaming a T0 custom role reports all of its holders as new**, because the watch
  names a role by its display name, as Permission Watch does (backlog I43).

## Hard Deletion Protection for T0/T1 Objects

T0 Protection lists every T0 object without Hard Deletion Protection, and the admin center
protects at most 20 objects per operation. This job does that work on every run, so a new
T0 or T1 object does not stay unprotected until somebody works through the list again.
It sets Hard Deletion Protection (`isHardDeleteProtectionEnabled`) and nothing else: it
never adds accounts to the protection group and never makes a group role-assignable
([ADR 0031](../adr/0031-auto-protect-sets-hard-deletion-protection-only.md)).

- **It protects the objects T0 Protection lists**, with no definition of its own
  ([Tiering](tiering.md#t0-protection)). **T0** is every T0 row. **T1** is the admin
  accounts with a T1 directory role and no T0 role, and the service principals holding a
  T1 Microsoft Graph application permission or a T1 directory role and no T0 right, with
  their app registrations in your tenant. Roles and permissions name no T1 groups, so
  with only T1 checked the *Groups* box is disabled and says why.
- **Tiers and object types are checkboxes**, all on by default: T0, T1, users, groups,
  app registrations and service principals. A job with no tier checked cannot be saved.
- **Skipped, and named in the run history:** users and groups synced from on-premises
  (Hard Deletion Protection covers cloud-only users and groups), service principals of
  Microsoft's own apps, role-assignable groups, and objects the run could not read in
  full: a user whose sync state, or a group whose own read, failed, and a service
  principal whose Microsoft ownership could not be read. A skipped object makes
  the run neither partial nor failed.
- **Role-assignable groups are left out.** Setting the protection on one needs
  Privileged Role Administrator, which would give the backend identity Global
  Administrator's reach for a few groups. Protect them in the Microsoft Entra admin
  center; the setup page says so under the *Groups* box, and T0 Protection keeps counting
  them.
- **It protects only what its own run read as unprotected.** When a source T0 Protection
  reads could not be read, such as Azure or a role read, the run names it in one row; the
  objects only that source would have listed are not protected. Objects that already have
  the protection are counted in one row per run, not listed.
- **Dry Run lists each object** as *[DRY RUN] Would set Hard Deletion Protection* and
  writes nothing. **Live** sets the protection on one object after another (*Set Hard
  Deletion Protection*). Before the first write it checks that its token holds
  `HardDeletionSetting.ReadWrite.Enable`; without it the run fails before writing
  anything and names the missing permission. A write that fails for one object, a 403
  included, is named, and the run goes on with the rest. A read that fails before any
  write fails the run: *Run failed before any write: the objects could not be read*. The
  job keeps no records: every run reads the tenant again.
- **The protection cannot be undone.** It does not stop a soft delete; it blocks the
  permanent deletion for the first seven days after one. That also bounds the cost of a
  mistake, which is why the job has no exclusion list.
- **The mail goes to your recipients**, not to object owners, only when a Live run
  protected at least one object, or failed in full or for some objects. It carries counts per object type; the names
  are in the run history only. Dry Run mails the preview recipients, as every job does.
- **It runs as the backend identity only**, never in the Delegated mode, *Run Now*
  included. Without Entra ID P2 eligible roles cannot be read: the admin accounts come
  from active assignments only, and the run says so. Without Reader on the tenant root
  management group the groups holding Azure rights are not read, and every run names that
  gap.

T0 Protection's fix *T0 objects without Hard Deletion Protection* links to the job, and
once the job is set up, it shows when the job last ran.

## App Credential Expiry Notifications

The job never remembers which credential it mailed. Each run checks a window of time
instead: from its previous run in the same mode up to now. A credential is mailed when
one of its reminder days, or its expiry, falls into that window, so each owner hears about
it once per reminder day and once when it has expired.

- **The first run looks back 24 hours**, and no run looks back more than 31 days: a job
  you switch on again after a long pause does not mail everything that expired meanwhile.
  Credentials that expired before the window are never reported, and a reminder day
  before the window is not made up. So when you set the job up, what already expired or
  is already within a reminder day shows only in the App Registrations list (Credentials
  filter: Expired, Expiring): handle those once by hand.
- **Dry Run and Live keep separate windows.** Each Dry Run with previews uses up the Dry
  Run window, so a second Dry Run right after finds nothing; it never uses up Live's.
- **A run that reached nobody keeps its window**: when every mail failed, or the only
  credentials due belong to apps without a reachable owner and you set no fallback
  recipients, the next run checks the same window again.
- **A reminder day counts only if the credential existed then:** a secret created with
  10 days left gets the 7- and 1-day reminders, not the 30- and 14-day ones.
- **Replaced credentials are still mailed.** The job cannot tell a credential you already
  replaced from one still in use; the mail says to ignore those.
- **IDemFlow's own app registrations are included.** Once the client secret of the
  backend identity itself has expired, the job can no longer sign in, so only the
  reminders before it arrive.
- **One mail per app, to all its owners together.** The owners see each other in "To",
  the subject names the app, and the mail asks them to agree by Reply all who replaces
  the credential, so nobody renews it twice and nobody assumes another one does. An owner
  of three due apps gets three mails. Owners who could not be mailed (a disabled
  account, a service principal, no address) are named below the table.
- Owners are found as for [App Owner Attestation](#app-owner-attestation): an enabled user
  with a mailbox, else the first alternate email (`otherMails`), which reaches admin
  accounts without a mailbox. An address shared by two owner accounts stands once.
- **Apps without a reachable owner** go to all fallback recipients together, in one mail
  that lists those apps with their owners.
- **A Dry Run with previews** sends one sample per mail, preferably an app with several
  owners, plus the fallback mail; the run history lists the other apps with the owners
  each mail would go to.

## App Owner Attestation

Every app registration has owners, but nobody asks them whether the app is still
needed. This job does: every 6 months it starts a campaign, each owner gets one mail
listing all the app registrations they own, and answers per app on a page of IDemFlow
whether it is still needed. An app nobody answers for is deactivated the day after the
deadline, never deleted ([Deadline and deactivation](#deadline-and-deactivation)).

- **A campaign covers every app registration in the home tenant**, except those on the
  job's exclusion list (one appId per line, the format of Orphaned App Cleanup; any
  other line fails the run), apps younger than 30 days, apps already deactivated and
  agent identity blueprints. IDemFlow's own app registrations — the sign-in app, *IDemFlow
  Self-Service*, the backend identity's app registration and IDemFlow's registration in
  each connected tenant — are always left out, whatever the exclusion list says. Apps
  created during a campaign join the next one; an unanswered app someone deactivates
  during the campaign leaves it, so no mail invites its owner to switch it back on. Multi-tenant apps are in, and marked, because
  deactivating one affects every tenant that uses it.
- **An owner is asked when they are an enabled user with an address:** the mailbox
  address, else the first alternate email address, never the sign-in name. Service
  principals, disabled users, users without an address and users whose account status
  could not be read are owners nobody can mail. An app with no owner who can be asked
  goes on a list to the job's **Identity team** recipients and is never deactivated
  automatically. With such apps and no identity-team recipient, the run records a
  failure instead of staying silent.
- **Each owner mail lists the owner's apps** by name, with the appId, a link to the app
  in Microsoft Entra, the multi-tenant note where it applies and the answer-by date, and
  its **Review my apps** button opens the [owner page](#the-owner-page). The
  identity-team list adds each app's owners and why none of them can be asked, and its
  button opens the job's Campaign tab.
- **A campaign keeps the dates it started with.** The deadline counts calendar days
  (UTC) from the start, 30 by default; the next campaign starts 6 months after the start
  (on a day the month lacks, its last day). A changed interval, deadline or list of
  reminder days applies from the next campaign. The interval must be a whole number of
  months from 1 to 24, the deadline a whole number of days that ends at least two days
  before the next campaign; anything else fails the run and sends nothing.
- **Each mail is sent once.** It is recorded per app as soon as Microsoft Graph accepts
  it, so a second run on the same day sends nothing twice. A mail that failed is retried
  on the next run, to whoever owns the app by then; an app that has lost every owner who
  could be asked goes to the identity team, and one deleted in the meantime leaves the
  campaign. While nothing is due, a Live run reads nothing from the tenant and says when
  the next campaign starts.
- **An app you add to the exclusion list during a campaign leaves it** on the next run,
  shown as *Protected* in the run history.
- **A Live run refuses to start** in the Delegated authentication mode, where the
  scheduler skips every job and a campaign could never move on, and while Settings →
  Notifications & Communication → Content → **IDemFlow URL** is empty, because the mails
  would carry no button, and while `ENTRA_TENANT_ID`, `ENTRA_CLIENT_ID` and
  `ENTRA_SELF_SERVICE_CLIENT_ID` are not all set on the backend, or the last two hold the
  same id, because owners could not sign in to the owner page. It sends nothing then.
  A Dry Run works in Delegated mode too and only notes a missing URL.
- **A Dry Run plans the campaign start and stores nothing.** Its run history lists each
  owner with the number of apps they would get, and each app nobody can be asked about.
  The preview recipients get one sample owner mail and the identity-team list; no owner
  gets anything.
- **The Campaign tab** on the job's page shows the running campaign: its start, the
  answer-by date, the deactivation date (*not automatic* when **Deactivate when nobody
  answers** is off, *paused* while no scheduled Live run would deactivate: the job is
  switched off, set to *Manual only* or to Dry Run, scheduled runs are off in Settings,
  or the backend has no identity of its own; a Live **Run Now** after the deadline
  still deactivates with the backend's own identity) and the next campaign; counters
  for the apps, those still waiting for an answer, those answered, those the job
  deactivated because nobody answered, those without an owner who can be asked and the
  owners still to be mailed; and every app with its owners, its status (*Pending*, *Still needed*, *Deactivated by owner*,
  *Deactivated by the campaign* or *No reachable owner*) and who answered when. The status
  shows the answer, not the app's state in Microsoft Entra: an app an owner reactivates
  there stays *Deactivated by owner* or *Deactivated by the campaign* until somebody answers
  *Still needed*. Only IDemFlow administrators can open the tab.
- **The campaign lives in `app-attestations.json`** in the backend's data folder, never
  on the application object, together with the owners' answers, and holds no mail
  addresses. The Settings export leaves it out; copy the file when you move an instance
  ([docs/setup/reference.md](../setup/reference.md#backup-and-moving-an-instance)).

### The owner page

The **Review my apps** button in every owner mail opens `/me/apps` under your IDemFlow
URL: a page of its own, without IDemFlow's sidebar or tenant switcher. Owners sign in
there through *IDemFlow Self-Service*, the app owners' app registration, not through
IDemFlow ([setup](../setup/reference.md#what-it-creates)).

- **Any user of your home tenant can open it**, members and guests, with their normal
  account: *IDemFlow Self-Service* leaves *Assignment required?* at No, and the page
  needs no IDemFlow role and no assignment to IDemFlow. It lists only the apps of a
  running campaign that the signed-in user owns, as the job last read the owners: a new
  owner sees the app from the job's next mail on. IDemFlow's own app registrations are
  never listed, not even in a campaign that started before one of them counted as
  IDemFlow's. Someone with nothing to answer sees *No open attestation*.
- **Per campaign** it shows the answer-by date and, when **Deactivate when nobody
  answers** is on, the day apps nobody confirmed are deactivated; while no scheduled
  Live run would deactivate (see the Campaign tab) it says that no app is deactivated
  automatically for now instead, and answers still count. **Per
  app** it shows the name, linked to the app in Microsoft Entra, the appId, the multi-tenant note, the
  status and the last answer: what, who and when.
- **Still needed** records the answer. One answer is enough, from any owner of the app,
  and the last answer wins: an answered app gets no further mail, to any of its owners.
- **Not needed** first asks for confirmation, naming the app, warning that deactivating
  a multi-tenant app affects every tenant, and saying that any owner can reactivate it in
  Microsoft Entra. It then deactivates the app at once, with the owner's own account, so
  the Microsoft Entra audit log names the owner, and records the answer. Nothing is
  deleted. On an app that is already deactivated — by the job after the deadline, for
  example — the dialog says so instead; the app stays deactivated and the answer is
  recorded. The dialog checks the app's real state in Entra when it opens, because an
  owner may have reactivated the app there since.
- **Still needed on a deactivated app reactivates it** first, again with the owner's
  account, then records the new answer. The page checks the app's real state in Entra
  for this, not the last answer it shows, because another owner may have answered since.
- **IDemFlow checks every answer before it records it:** the app must be in the job's
  running campaign, the user must own it now (read live with the backend's identity),
  and the app's state must match the answer — *Not needed* is recorded only once the app
  is deactivated, *Still needed* only while it is active. The backend never changes the
  app itself. Right after a change Entra may still report the old state for several
  seconds, so the page keeps trying to record the answer for about 20 seconds before it
  gives up. When the deactivation or reactivation worked but the answer could not be recorded,
  the page says so; clicking the same button again records it. Once the campaign's
  interval is over, its apps leave the page and take no more answers.
- **The page needs the backend's own identity** (Managed Identity or App Registration,
  which a Live campaign needs anyway) and `ENTRA_TENANT_ID`, `ENTRA_CLIENT_ID` and
  `ENTRA_SELF_SERVICE_CLIENT_ID` set on the backend
  ([setup](../setup/reference.md#environment-variables)). Without them, owners see an error and
  cannot answer. The owner's own change uses the delegated `Application.ReadWrite.All` of
  *IDemFlow Self-Service*, which a Global Administrator consents to once
  ([setup](../setup/reference.md#admin-consent)).

### Reminders

- **Owners who have not answered are reminded** on the job's **Reminder days**, 7 and
  14 days after the campaign start by default. Each owner who can be reached gets one
  reminder listing their apps nobody has answered for yet. The owners of every app
  still unanswered are read again first, so an owner added during the campaign is
  reminded too — also on an app the identity team was told nobody could be asked about.
- **After a pause only the latest reminder that is due goes out**, never the missed ones
  in a row. No reminder goes out on or after the deadline day.
- **On a reminder day the reminder replaces the retry** of a campaign mail that failed,
  and an owner who got any mail about an app is not sent the campaign mail for it later.
  Each reminder is recorded per app like the campaign mail, so a second run on the same
  day sends nothing twice.
- **Reminder days** takes whole numbers separated by commas, each at least 1;
  duplicates are ignored and an empty field sends no reminders. Anything else fails the
  run and sends nothing. A day on or after the response deadline stops a new campaign
  from starting; a running campaign keeps the days it started with.

### Deadline and deactivation

- **On the deadline day** (day 30 by default) each owner who can be reached gets a last
  call: one mail listing their apps nobody has answered for yet. Their owners are read
  again first, as on a reminder day. The mail names the day those apps are deactivated
  or, when **Deactivate when nobody answers** is off, says they go to the identity team.
  From the deadline day on, this mail replaces reminders and retries of the campaign
  mail; one that failed is retried on the next run.
- **After a pause the last call is never skipped:** it goes out on the first run after
  the deadline, and the deactivation follows a day later at the earliest. The missed
  reminders are not sent.
- **From the day after the deadline** the job deactivates an app nobody has answered for,
  with the backend's own identity, only when all four hold:
  1. **Deactivate when nobody answers** is on;
  2. an owner who can be reached received a mail about the app in this campaign;
  3. its last call went out, every one of them on an earlier day (UTC), so every
     owner who got one had at least a day left to answer it;
  4. the job has not deactivated the app before in this campaign.

  Deactivating stops new sign-ins to the app; tokens issued before keep working until
  they expire, and nothing is deleted. An app nobody could be asked about is never
  deactivated automatically. An app an owner reactivates in Microsoft Entra stays
  active until the next campaign asks again. A deactivation that failed shows as a
  failed row in the run history and is tried again on the next run. When an owner
  answers *Still needed* in the very moment the job deactivates the app, the job switches
  it back on at once. A Dry Run never deactivates anything.
- **The switch counts as it is today, and only if it was on when the campaign started.**
  Switching **Deactivate when nobody answers** off stops deactivation at once, also in a
  running campaign, and from the next run on the mails, the Campaign tab and the owner
  page no longer show a deactivation date; switching it on applies from the next
  campaign.
- **Each owner who can be reached gets one *Deactivated* mail** listing their apps the
  run deactivated: nobody confirmed them by the deadline, nothing was deleted, new
  sign-ins fail while tokens issued before keep working until they expire, and the way
  back — *Still needed* on the [owner page](#the-owner-page), which reactivates the app,
  or reactivating it in Microsoft Entra.
- **The identity team gets one report per campaign** on the first run from the day after
  the deadline — after a pause, not before the day after the last call — after that
  run's deactivations, also when deactivation is off: how many
  apps are still needed, were deactivated by their owner, were deactivated because nobody
  answered and are still open, with the deactivated and the still-open apps listed with
  their owners. An app still open was not deactivated because nobody could be asked about
  it or deactivation is off. The report's button opens the Campaign tab. Without an
  identity-team recipient the run records a failure instead of staying silent.
- **Owners can still answer after the deadline**, until the campaign's interval ends. An
  app the job deactivated shows as *Deactivated by the campaign* on the Campaign tab and the
  owner page, and the last answer wins: *Still needed* reactivates it.

## Guest access reviews

Scheduled Jobs → **Entra Governance** → *Guest Access* sets up a native Microsoft Entra
access review, which then runs in Microsoft's service, not in IDemFlow. It covers the
guests of every Microsoft 365 group, with each group's owners as reviewers. By default
it runs quarterly for 14 days, and a guest nobody confirms loses access. It needs Entra
ID P2 or Entra ID Governance.

## Who may change jobs

IDemFlow Operators read the jobs and their history; creating, changing, deleting and
running one needs IDemFlow Admin, which includes Operator
([setup](../setup/access.md#what-the-backend-answers-and-to-whom)). Each role counts only
through the group IDemFlow pins for it, and an active Global Administrator assignment
counts as Admin; the backend enforces both. Mail texts are edited under
Settings → Notifications & Communication → Content → *Email Templates*, with a preview
and a test send.

## Limits

- **No template removes an expired credential.** Pending Guest Cleanup deletes only
  invitations never accepted, also when Inactive Guest Cleanup disabled them before.
- **Only the first sponsor** of a guest is mailed.
- **App Credential Expiry Notifications reads app registrations only:** credentials on
  enterprise apps (service principals), such as SAML signing certificates, are not
  checked.
- **The run history does not record who started a manual run, or in which mode it ran.**
- **A running job cannot be stopped from IDemFlow**, and no time limit ends it; the
  history shows its rows only once it has ended. Only Tenant Documentation reports
  steps.
- **Backend jobs run in the global Microsoft cloud only.**

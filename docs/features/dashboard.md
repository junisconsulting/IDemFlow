# Dashboard

What needs attention → in three levels → one click to the list

The start page is a to-do list. **Needs attention** sorts every finding into Critical,
High and Clean up, one row per kind of finding, with a button that opens the list
behind it. Below it, one notice names every check that could not run completely; five
status tiles show each area at a glance; **Automate** says which of the nine recommended jobs
already run and which one to set up next. Every user who reaches the app sees the page.
Find it at the top of the sidebar, as **Dashboard**.

## Needs attention

| Level | Means | Colour |
| --- | --- | --- |
| **Critical** | a takeover path exists now | red |
| **High** | a protection is weakened, or something is about to fail | amber |
| **Clean up** | more attack surface than needed, nothing acute | neutral |

Each level carries its label and an icon, never colour alone. Each kind of finding is a
card tinted in its level's colour, laid out in up to three columns: the count, the label
with its threshold, up to three names (the worst first), a button and an info icon whose
one sentence says why the finding matters and what the button opens. The page
writes nothing: every button opens a list.

| Level | Row | Button opens | Tile |
| --- | --- | --- | --- |
| Critical | T0 accounts without protection: T0 admin accounts whose *Protected by role assignment* reads no (not in a role-assignable group and no permanently active role) | **Protect** → T0 Protection | Tier 0 |
| Critical | App registrations with T0 application permissions and no owner | **Assign owner** → App Registrations, `owners=none`, `tier=t0` | Tier 0 |
| Critical | Third-party enterprise apps with T0 application permissions and no owner | **Assign owner** → Enterprise Apps, `owners=none`, `tier=t0` | Tier 0 |
| High | App registrations with an expired credential, the most recently expired first | **Renew** → App Registrations, `credentials=expired` | Expiring |
| High | App registrations whose soonest credential expires within 7 days | **Renew** → App Registrations, `credentials=expiring:7` | Expiring |
| High | Switched-on jobs whose last run failed, of every template, the jobs outside the Automate card's nine included | **View run** → Scheduled Jobs | none |
| High | Configuration drift: the checks of the home tenant that drift in the last scheduled Baseline Drift Report, severity first, with "since" and "checked" | **Review** → Drift Overview | none |
| High | New T0 holders: holders of a T0 right the T0 Rights Watch found in the last 7 days, newest first, as "<holder> · <right> · <path>" | **Review** → T0 Protection | Tier 0 |
| High | Enabled admin accounts without a passkey: their sign-in methods, read per account, hold no FIDO2 passkey and no Windows Hello for Business. A synced passkey counts; the row says a device-bound one is safer | **Set up passkey** → Users, Admin accounts tab, `passkey=none` | Admin accounts |
| High | Inactive admin accounts: enabled, the later of interactive and non-interactive sign-in more than N days back; never signed in does not count. The job *Revoke Inactive Admin Account Sessions* revokes the sessions of accounts with the admin suffix only | **Review** → Users, `type=admin`, `signin=inactive:N`, `status=enabled` | Admin accounts |
| High | Inactive apps with T0 application permissions | **Review** → App Registrations, `usage=inactive:N`, `tier=t0` | Unused |
| High | Apps with T0 application permissions whose soonest credential expires in 8 to N days | **Renew** → App Registrations, `credentials=expiring:N`, `tier=t0` | Expiring |
| Clean up | Inactive apps: app registrations, disabled ones included, with no sign-in for more than N days, or none ever and created more than N days ago | **Review** → App Registrations, `usage=inactive:N` | Unused |
| Clean up | Accounts that never signed in: every user, guests and disabled accounts included, created more than 30 days ago | **Review** → Users, `signin=never` | Unused |
| Clean up | Inactive guests: enabled guests whose later sign-in, or for a guest who never signed in whose creation date, lies more than N days back. The job counts from the later of the last sign-in and the last change of the invitation state, which this row leaves out: a guest whose invitation state changed within the last N days (typically one who accepted about a day ago, before Microsoft has recorded the sign-in) can still be counted here, while the job does not touch it | **Review** → Users, Guests tab, `signin=idle:N`, `status=enabled` | Unused |
| Clean up | Pending guests: invitation not accepted, created more than N days ago | **Review** → Users, `type=guestPending` | Unused |
| Clean up | App registrations without owners, the highest tier first | **Assign owner** → App Registrations, `owners=none` | Without an owner |
| Clean up | Third-party enterprise apps without owners, the highest tier first | **Assign owner** → Enterprise Apps, `owners=none` | Without an owner |
| Clean up | Groups without owners, role-assignable ones first, then the oldest | **Assign owner** → Groups, `owners=none` | Without an owner |
| Clean up | Guests without a sponsor, the oldest first | **Assign sponsor** → Users, Guests tab, `sponsor=none` | Without an owner |
| Clean up | Managed groups breaking the naming convention | **Rename** → Groups, `lens=managed`, `signal=naming` | Without an owner |
| Clean up | App registrations whose soonest credential expires in 8 to N days | **Renew** → App Registrations, `credentials=expiring:N` | Expiring |

**One rule raises a finding by tier:** an inactive app, or an app whose credential
expires in 8 to N days, moves from Clean up to High when its tier is T0 (the Tier
column of the app lists). An app whose tier is Unknown is not raised; it counts in Clean
up and as not judged in the High row, because it could be T0. **Each object appears
once per kind of finding**, at its highest level: a T0 app without an owner is Critical
and leaves the Clean up owner rows.

When N is 7 days or less, the two "8 to N days" rows are left out. An app with an
expired credential and one expiring soon is in both rows; within "7 days" and "8 to N
days", its soonest credential decides. Deleted objects count nowhere. An object whose
name could not be read shows as "Account that could not be read" (or app, group), never
by its id. An account without a creation date counts as neither never signed in,
inactive guest nor pending guest, as the Users list's date filter and Inactive Guest
Cleanup leave it out.

**Credentials count on app registrations only**, not those added to a service principal,
which Enterprise Apps' Credentials column shows as well. **Enterprise apps count only when they
are third-party**, the list's default view: an app of your own counts through its app
registration, Microsoft's apps belong to Microsoft, and a managed identity cannot hold
owners. An app owned only by a service principal counts as owned. **A group owned only by
a service principal counts as without an owner**: the Groups list reads owners on Graph
v1.0, which leaves service principals out.

## When a level is empty

- **A green line** ("Nothing critical", "Nothing high", "Nothing to clean up") only when
  every row of the level was read completely and found nothing.
- **"Loading…"** while a row of the level is still being read for the first time; rows
  already found stay above it.
- **"Not fully checked yet"** in grey when a read failed or was refused, or a row holds
  objects that could not be judged. Never the green line then.

A count with objects that could not be judged, or with a part of its data missing, is a
lower bound and shows as "3+"; its tooltip says how many could not be judged. A status
tile's number gets the "+" too. A refresh that failed keeps the data read before, so it
does not take away a green line; the notice names it.

Every app row waits for the apps' granted permissions (their tier), so no count jumps
when T0 apps move to their own rows. A refresh is not loading: the rows read before stay
until the new data arrives.

## The notice

Below **Needs attention**, one notice lists every cause that kept a check from running
completely, one line per cause however many rows it hits, for example:

- a read that failed, with **Try again**;
- a missing licence or role, such as "Needs Reports Reader, Security Reader, Security
  Administrator or Global Reader.", without a retry: **Refresh** reloads it once the
  role is there;
- objects that could not be judged: an app whose last use is unknown because a source of
  the sign-in sweep failed, a guest whose sponsors or a group whose owners could not be
  read, an enabled admin account whose sign-in methods could not be read, a T0
  account whose protection is unknown, an app whose granted permissions could not be read;
- a part T0 Protection could not read, and **Sign in on T0 Protection** when its Azure
  part needs a sign-in the start page does not ask for;
- a refresh that failed while the older data stays shown.

## Status tiles

Five tiles, one per area: **Tier 0**, **Unused**, **Without an owner**, **Expiring**,
**Admin accounts**. A tile shows a dot in the colour of the highest level among its rows
and one number with that level ("1 critical", "21 clean up"). The number counts
distinct objects, not rows: a guest in three Unused rows counts once. When a level above
that number is not fully checked, the tile says so beside it. Otherwise it reads **All
good** (green) or **Not fully checked** (grey). Tier 0 adds the number of T0 accounts,
Admin accounts the number of enabled admin accounts. An admin account is one with a T0 or
T1 Entra role, as T0 Protection lists it, synced accounts included, or one whose sign-in
name carries the admin suffix ([Admin accounts](admin-accounts.md#which-accounts-count)). A stripe on top carries the same colour.
A click opens the tile's list. When the number spans several rows, for example app
registrations and groups without owners, the tile lists those rows with their counts
instead, each opening its own list; their counts can add up to more than the tile's
number, because the tile counts each object once.

## Configuration drift

The drift row comes from the last result of the switched-on Baseline Drift Report jobs
(the newest when there are several), not from a read of its own, and only while the home
tenant is active: the report checks no other tenant. It counts drifted checks, names up to
three, says since when the oldest drifts and when the check ran. There is no row while no
job is set up, every job is switched off, none has run yet or nothing drifts. When the
last run failed, the row keeps the last successful result and the failed run is a row of
its own. A check the report could not read makes the count "N+" and adds "Drift check:
<area> could not be read." to the notice; a result older than twice the job's interval
adds "Drift check has not run since …". Neither line offers *Try again*: the page cannot
re-run a scheduled check. A check that needs a licence the tenant lacks (PIM without Entra
ID P2) is left out.

## New T0 holders

The row comes from the last result of the switched-on T0 Rights Watch jobs (joined, without
duplicates, when there are several), only while the home tenant is active. It lists every new
holder of a T0 Entra role or T0 Microsoft Graph application permission found in the last 7 days,
once per right, holder and path with its newest time, and who granted it where the audit log
says so. Its first run takes stock and lists nobody. The other states follow the drift row: no
row without a switched-on job that has run, the last good result after a failed run, "N+" and a
notice line for a path the watch could not read, a notice line when the result is older than
twice the job's interval.

## Automate

The card counts how many of the nine recommended jobs run live, with a progress bar, and lists
them in the order of the levels they cover: App Credential Expiry Notifications, Revoke
Inactive Admin Account Sessions, Baseline Drift Report, T0 Rights Watch, App Owner Attestation, Inactive Guest Cleanup, Pending
Guest Cleanup, Inactive App Lifecycle Notifications, Orphaned App Cleanup.

A job reads **Live** when one of its switched-on jobs runs live, even when its last run
failed (that run is a High row); else **Dry Run** when one is switched on; else
**Switched off** when it is set up; else **Not set up**. Every job has its own button:
**Set up** opens its setup page, **Open** the job that runs live, else the one in Dry Run,
else the switched-off one. The first job that is not live is marked **Next**, and its
button is the prominent one. With all nine live, the card shrinks to one line. Without the IDemFlow
Operator role it says only that the jobs are visible to IDemFlow Operators.

## Thresholds

A row that needs a threshold shows it beside its label, "(> 90 days)". It comes from
the job that covers the area:

| Row | Job and parameter (default) |
| --- | --- |
| Inactive apps (both rows) | Inactive App Lifecycle Notifications, `inactivityThresholdDays` (90) |
| Inactive guests | Inactive Guest Cleanup, `inactivityThresholdDays` (90) |
| Pending guests | Pending Guest Cleanup, `pendingThresholdDays` (28) |
| Inactive admin accounts | Revoke Inactive Admin Account Sessions, `inactiveDaysThreshold` (14) |
| Credentials 8 to N days (both rows) | App Credential Expiry Notifications, the largest of `reminderDays` (30) |
| Accounts that never signed in | fixed 30 days |

1. the enabled jobs of that template; with several, the smallest value;
2. with none enabled, the jobs set up but switched off;
3. with none set up, the template's default from the catalog;
4. when the backend refuses the jobs (you are no IDemFlow Operator), the defaults above.

A job value below 1 day counts as unset. While the jobs load, these rows wait. "More
than N days" means the date lies at least N+1 calendar days back, in the browser's time zone, exactly as
the lists' date filters build it, so a row and the list it opens agree.

## Reads and Refresh

Every row is read live in the browser, as you, and nothing waits for another read. The
page uses the list pages' own reads and shares them through the cache, so a list opened
from a row shows the same data without reading it again, and the app sign-in sweep of
App Registrations runs once per session. The page reads nothing it does not show: no
managers, sponsors for guests only, owners of groups without their member counts, no
sign-in activity of enterprise apps. Permission Watch findings do not appear,
except a failed run of its job.

The passkey read starts once the users list and the role holders have classified the
admin accounts: one request per enabled admin account, 20 to a batch. It never asks you
to sign in or consent: without the permission the row names it, and without a role that
may read admin accounts' methods it names the three roles. When the users
cannot be read, the passkey row shows the users' reason instead. When the role read
lists no account, the admin-account rows show T0 Protection's reason; when it may miss
some holders, their numbers are a lower bound.

**Refresh** and **Try again** reload every source that is not still loading; a read
that is still running is left to finish, never restarted. The header shows *as of* the
time of the oldest source read so far, on a 24-hour clock in your local time. Nothing
polls.

## Permissions

| Source | Rows | Delegated permission | Also needs |
| --- | --- | --- | --- |
| Users | users, guests, admin accounts | `User.Read.All` | — |
| Role holders (T0 Protection's directory read, no Azure) | admin accounts by role | as on [T0 Protection](tiering.md#t0-protection) | as there |
| Users' sign-in activity | never signed in, inactive guests, inactive admin accounts | `AuditLog.Read.All` | Entra ID P1/P2 and Reports Reader, Security Reader or Global Reader |
| App registrations, enterprise apps and their granted permissions | every app row | `Application.Read.All`, `Directory.Read.All` | — |
| Apps' last use | inactive apps | `Reports.Read.All`, `AuditLog.Read.All` | Reports Reader, Security Reader or Global Reader |
| Groups and their owners | groups | `Group.Read.All` | — |
| Admin accounts' sign-in methods | admin accounts without a passkey | `UserAuthenticationMethod.Read.All` | Global Reader, Privileged Authentication Administrator or Global Administrator; no licence |
| T0 Protection | T0 accounts without protection | as on [T0 Protection](tiering.md#t0-protection) | as there; Reader on the tenant root management group for the Azure rows |
| Scheduled jobs | failed jobs, every threshold, Automate | — | IDemFlow Operator |

## Limits

- **Sized for a few hundred to a few thousand users.** In a tenant with 50,000 users the
  user read takes about ten minutes, and the rows that need it load until then. There
  is no snapshot on the server.
- **Only enabled admin accounts are asked for passkeys**: a disabled one cannot sign
  in, and each account read is a request.
- **Some buttons open a wider list than the row counts.** *Accounts that never signed
  in* opens every account that never signed in, whatever its age; *Inactive apps* also the
  never-used apps registered within N days; *Pending guests* every pending guest; the
  "8 to N days" rows every app expiring within N days; the Clean up owner rows include T0
  apps; **Protect** opens T0 Protection unfiltered; **View run**
  the jobs page.
- **The rows count differently from their jobs in places.** Inactive guests leave out the
  last change of the invitation state, inactive apps the job's minimum app age, and
  pending guests count from creation instead of the last change of the invitation state.
- **T0 Protection's Azure part is read only with a sign-in you already have**: the start
  page never asks you to sign in. Without one, the notice links to T0 Protection, which
  asks you to sign in to Azure Service Management.
- **A refused list read** shows in the notice and also as the app's refusal message.
- **The admin-account rows need the instance's settings** for the admin-account naming,
  which only an IDemFlow Operator may read; without them the notice names the backend's
  sentence. They also need T0 Protection's role read; without it they show its reason.

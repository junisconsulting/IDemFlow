# Who may use IDemFlow

Two role-assignable groups decide who may use IDemFlow; the setup script creates them
empty. This page explains what each role gets, why a role counts only with its group, and
how to close the remaining ways in.

## The short version

- **Admins** go into `grp-app-idemflow-admin`, **Operators** into
  `grp-app-idemflow-operator`. Only a Privileged Role Administrator or Global
  Administrator can change who is in them. Members go into the groups directly: app roles
  do not flow through nested groups.
- **Operators are T0 and T1 admins** who use the domain pages ([below](#who-should-be-an-operator)).
- **Owners are T0:** only dedicated admin accounts, named with the setup script's
  `-Owner` ([below](#owners-are-t0)). Remove every other owner of the two app
  registrations and their enterprise applications, and every role assignment outside
  the two groups ([close the other ways in](#close-the-other-ways-in)).
- **Removing someone takes up to an hour** unless you revoke their sessions too
  ([below](#removing-someone-takes-up-to-an-hour)).

## The three audiences

IDemFlow has three audiences, and each signs in through its own app registration:

| Who | Signs in through | Gets | Is |
| --- | --- | --- | --- |
| **IDemFlow Admin** | *IDemFlow* | everything an Operator gets, plus every change to the instance: settings, mail templates, jobs, the desired state, connected tenants; running a job; every mail send | a direct member of `grp-app-idemflow-admin`, or an active Global Administrator |
| **IDemFlow Operator** | *IDemFlow* | the domain pages, and IDemFlow's own data: the scheduled jobs and their run history, the desired state, the Conditional Access governance, the PIM activation history, the connected tenants and the tenant switcher; the Groups page's data-scope toggles | a direct member of `grp-app-idemflow-operator` |
| **App owner** | *IDemFlow Self-Service* | the owner page, `/me/apps`: only their own apps, while an [App Owner Attestation](../features/scheduled-jobs.md#the-owner-page) campaign runs | any user or guest of the home tenant; no role |

The domain pages are authorized by **Entra roles and Graph**: an Operator who is a
Groups Administrator sees what a Groups Administrator may see, and nothing IDemFlow
does can widen that. IDemFlow's **own data** is different. Entra does not protect it;
the backend hands it out. So the backend checks the role on every request, and the
menu only follows.

Changing the instance is restricted further, to Admins. Settings hold the backend auth
mode (including a stored client secret), the scheduler master switch, the notification
mailbox, the mail templates and the connected-tenant registry. Creating, editing or
running a job and sending a mail act with the *instance's* credentials rather than the
signed-in admin's: in `app-registration` or `managed-identity` mode they write to the
directory with more than the caller's own Entra roles allow. The **desired state** — a
baseline's active posture and overrides, the approved Conditional Access snapshot and
the declared break-glass accounts — decides what every admin applies and what the
drift report checks.

## Who should be an Operator

T0 and T1 admins who use the domain pages, not helpdesk-tier admins. Operators read what
an attacker plans with, for every connected tenant: which accounts are your break-glass
accounts, the Conditional Access policies you approved, the PIM activation history, and
the run history of every job, with recipient addresses and the guests, apps, owners and
permission holders it touched. Add guests only on purpose.

An admin in neither group cannot sign in to IDemFlow once *Assignment required?* is Yes
([below](#assignment-required)), and keeps using the Entra admin center.

## A role counts only with its group

The backend accepts `IDemFlow.Admin` only when the same ID token's `groups` claim
carries the admin group's object id (`ENTRA_ADMIN_GROUP_ID`), and `IDemFlow.Operator`
only with the operator group's (`ENTRA_OPERATOR_GROUP_ID`). The membership of the two
role-assignable groups is protected; an app-role assignment is not. User
Administrator, Directory Writers and Identity Governance Administrator, none of them
T0, assigned `IDemFlow.Admin` to themselves, to a plain group and to a role-assignable
group (verified live 2026-10-19), and so did Application Administrator, Cloud
Application Administrator and Hybrid Identity Administrator; Microsoft documents the
same for owners of the enterprise application. A User Administrator scoped to an
administrative unit could not. A
role assigned to a user directly, or to any other group, therefore gets that account
past *Assignment required?* to the domain pages, but grants nothing in the backend.

An **active Global Administrator** holds both roles without either group: the bootstrap
path and the lockout escape. A PIM-eligible Global Administrator activates first.

Set both ids ([environment variables](reference.md#environment-variables)); the setup
script prints them. While one is missing or not a GUID, its app role admits no one, and
the boot log names the missing variable: without `ENTRA_ADMIN_GROUP_ID` only active
Global Administrators are Admins, without `ENTRA_OPERATOR_GROUP_ID` only Admins are
Operators.

The `groups` claim lists only the groups assigned to IDemFlow that the user is a direct
member of (`ApplicationGroup`, [portal step 2](reference.md#roles-and-groups-in-the-portal)).
Microsoft documents that group filtering works only for users in 1,000 groups or fewer
and sends an overage claim beyond that; whether this also holds for `ApplicationGroup` is
not documented and not verified here. A token without a `groups` claim gets neither role
from the backend unless the account is an active Global Administrator.

Group-based role assignment needs Entra ID P1 or higher (P2 covers it).

**Claims only change with a new token.** After adding someone to a group, they have to
sign out and back in — IDemFlow caches tokens in `sessionStorage`, so closing the tab
is enough.

## Assignment required

**"Assignment required?" is Yes on IDemFlow and No on IDemFlow Self-Service.** With
Yes, Entra issues an IDemFlow token only to assigned users and active Global
Administrators; everyone else gets AADSTS50105 on Entra's own page and never reaches
IDemFlow. The script creates the enterprise application with Yes. One created earlier
stays at No, with a warning on every run, until you run the script with
`-RequireAssignment`, which it refuses while the admin group has no user in it: fill
the groups first. *IDemFlow Self-Service* stays at No, so that every app owner,
guests included, can answer [App Owner Attestation](../features/scheduled-jobs.md#the-owner-page);
the script sets it back to No if someone switched it on.

## Close the other ways in

The groups protect their membership. Three paths around them are left for you; the
script reports the first two as `[warn]` on every run and removes nothing:

1. **Remove every owner you did not name with `-Owner`**, on the IDemFlow app
   registration and on its enterprise application ([owners are T0](#owners-are-t0)).
   Permission Watch does not show owners (verified live), so the script's warning is
   the only check.
2. **Remove every assignment of either role to anyone but its group:** *Enterprise
   applications → IDemFlow → Users and groups*.
3. **Watch IDemFlow's roles.** Required wherever a backend identity exists: a
   [Permission Watch](backend-identity.md#permission-watch) on both app roles of the
   IDemFlow app registration, `IDemFlow.Admin` and `IDemFlow.Operator`. It mails when
   either role gets a new holder: a member added to a group, or a direct assignment by
   one of the roles named above. Without a backend identity, rely on the script's
   warnings and review *Enterprise applications → IDemFlow → Users and groups* and the
   members of both groups on a fixed schedule.

## Owners are T0

The system owner IDemFlow is handed over to can be an owner of both app registrations:
pass them to the setup script as `-Owner`. Their accounts then hold a T0 path, so name
dedicated admin accounts only, never an everyday account
([ADR 0013](../adr/0013-named-owners-on-idemflows-app-registrations.md)):

- **A redirect URI or a secret collects tokens.** An owner can add either one and, with
  a crafted sign-in link, receive the token of whoever signs in, with the delegated
  permissions consented to the app: on *IDemFlow* those of an admin
  (`RoleManagement.ReadWrite.Directory` among them), on *IDemFlow Self-Service*
  `Application.ReadWrite.All` of any user, a Global Administrator included.
- **Ownership is standing.** It does not expire with a PIM activation, so a
  PIM-eligible Global Administrator made owner keeps a path without activating. That is
  why the script never makes the user who runs it an owner.
- **An app role alone grants nothing.** An owner can assign `IDemFlow.Admin` to
  themselves, but the backend accepts it only with the admin group
  ([above](#a-role-counts-only-with-its-group)).

Pass the same `-Owner` list on every run. An owner not named on *IDemFlow Self-Service*
makes the script refuse that registration and stop: a stranger's registration under
that public name is exactly what that check stops. One on the IDemFlow registration or
its enterprise application is reported as `[warn]` at the end of a run that gets there.

## Removing someone takes up to an hour

The backend reads the roles and groups from the ID token and never looks the membership
up. A removed Operator or Admin keeps their rights until that token expires: one hour
after it was issued, plus the minute of clock skew the backend allows.

When an account must lose access now:

1. A Privileged Role Administrator removes it from the group.
2. Revoke its sessions (*Users → the user → Revoke sessions*), so it gets no new token.
3. Wait out the ID token it already holds, up to about 61 minutes.

A token lifetime policy on IDemFlow's application object shortens that window. Its
`AccessTokenLifetime` sets the ID token's lifetime too, 10 minutes at least. Entra dates
`iat` and `nbf` 5 minutes back, so `exp` − `iat` reads 5 minutes longer than the token
lives (verified live: a 15-minute policy gave 20). An organization-wide token
lifetime policy takes precedence over one on the app. See Microsoft Learn,
[Configure token lifetime policies](https://learn.microsoft.com/entra/identity-platform/configure-token-lifetimes).

## Conditional Access

- **User-targeted policies are the control:** policies on the two groups and on
  privileged roles, applied to **All resources**. A policy that targets only IDemFlow
  blocks a new sign-in to IDemFlow (AADSTS53003) but does not end a session that is
  already running: its silent renewals are token requests for Microsoft Graph (verified
  live).
- **An app-targeted policy on IDemFlow** is an additional gate on signing in, and leaves
  app owners on *IDemFlow Self-Service* untouched. Use one for a **phishing-resistant
  authentication strength** on IDemFlow.
- **Privileged-role policies cover *IDemFlow Self-Service* too.** It gives every user a
  token with `Application.ReadWrite.All`, which an Application Administrator can use on
  every app. A policy on All resources includes it; do not exclude it.
- **Policies that name IDemFlow and must also hold for app owners** — at least MFA —
  name *IDemFlow Self-Service* as well.
- **No device-compliance requirement for guests on *IDemFlow Self-Service*.** A guest
  owner's device is not managed by your tenant, so such a policy blocks them and their
  apps count as unanswered — unless your cross-tenant access settings trust compliant
  devices from their home tenant.

## What the backend answers, and to whom

If you run [App Owner Attestation](../features/scheduled-jobs.md#the-owner-page), every
app owner must reach IDemFlow to answer, so the reverse proxy or firewall in front of
it cannot be limited to your admins. The backend's own sign-in and role checks then
protect the instance's data:

- **Open, no sign-in:** `GET /api/health` (status, the running version, when the
  process started, a timestamp and since when IDemFlow is paused, if it is; the liveness
  probe), `GET /api/branding` and `GET /api/branding/logo` — the logo, team name and colours the sign-in screen
  shows before anyone has signed in, and nothing else — and `GET /api/auth-config`: the
  tenant id and the client ids of IDemFlow and *IDemFlow Self-Service*, which the
  browser needs to start a sign-in and which every sign-in shows anyway.
- **App owners, on the owner page (`/api/me/…`):** any user of the home tenant,
  members and guests, signed in through *IDemFlow Self-Service*; a sign-in to IDemFlow
  is refused there. These routes answer only about apps of a running campaign that the
  user owns, as the job last read the owners; recording an answer also needs the user to
  own the app now.
- **IDemFlow Operators:** the instance settings (`GET /api/config`, with the client
  secret masked), the scheduled jobs and their run history, the job templates, the
  baselines' active postures and overrides, the Conditional Access governance (approved
  policy snapshots, declared break-glass accounts), the PIM last-activation history and
  the list of connected tenants. The jobs come without their internal state: a
  Permission Watch's holder list and the drift report's comparison data stay in the
  backend. The drift report's last result is handed out: the names of the drifted checks,
  their severity, counts and since when, never a setting value. So is the T0 Rights Watch's:
  the new holders of T0 rights of the last 7 days, the paths and who granted them, but not its
  list of every current holder. Operators can also switch the two data-scope toggles of the Groups page, and
  use `POST /api/exo/invoke`, the Access Analyzer's Exchange relay. The relay holds no
  credential of the instance: Exchange checks the caller's own token, and the relay
  sends only a fixed list of read-only cmdlets to Exchange Online, for connected
  tenants only.
- **IDemFlow Admins only:** every change to settings, mail templates, jobs, the desired
  state and connected tenants; running a job; every mail send; reading the mail
  templates and their preview, the backend identity and a job's Campaign tab; and
  updating the PIM last-activation history.

An active Global Administrator counts as both roles. Everyone else who signs in to
IDemFlow gets the domain pages, and every view of IDemFlow's own data says that it
needs IDemFlow Operator.

**Audit.** Every decision of a sign-in gate or a role check writes one JSON line to the
backend's standard output (`docker logs idemflow` for the container): the caller's
object id (`null` when the token failed verification), the method and path, and the
decision, with the status on a refusal:

```
{"audit":"api","at":"2026-10-20T09:15:02.113Z","oid":"<object id>","route":"GET /api/ca-governance","decision":"allow"}
{"audit":"api","at":"2026-10-20T09:15:07.480Z","oid":"<object id>","route":"PUT /api/config","decision":"deny","status":403}
```

Never a token, a header, a request body or a response. The open routes write none, and
neither do the routes a local backend without sign-in lets through. A request a gate admits
that reaches no role check — an unknown `/api` path, or a body the parser rejects — writes
none either. The owner page's sign-in is the exception: it writes the allow line itself, for
every `/api/me/…` request it admits.

**What remains.**

- Every Operator reads the data of every connected tenant; there is no per-tenant
  slicing. Choose Operators accordingly ([above](#who-should-be-an-operator)).
- Owners of the two registrations: those you named hold a T0 path
  ([above](#owners-are-t0)), any other until you remove them; and a direct assignment
  of either role, which gets an account to the domain pages
  ([above](#close-the-other-ways-in)).
- A removed Operator or Admin keeps their rights for up to about an hour
  ([above](#removing-someone-takes-up-to-an-hour)).
- While *Assignment required?* is No on IDemFlow, every member and every guest of your
  home tenant can sign in to the domain pages, where Entra limits them to their own
  roles. IDemFlow's own data stays with Operators and Admins.

**`ENTRA_TENANT_ID` / `ENTRA_CLIENT_ID` are mandatory**
([environment variables](reference.md#environment-variables)). Without them the backend
cannot tell who is calling, so it refuses: every route except the three open ones answers
503 ("Sign-in is not configured on this instance …"), and a Live App Owner Attestation run
refuses to start. Only a local development backend can be opened instead, with
`IDEMFLOW_INSECURE_NO_AUTH=1` ([local development](local-development.md)). The owner
page's routes also need `ENTRA_SELF_SERVICE_CLIENT_ID` and answer 503 without it, switch
or not.

**Scripts** that call any route except the three open ones must send a home-tenant ID
token for the IDemFlow app in the `X-IdemFlow-Id-Token` header (for `/api/me/…`, one
for *IDemFlow Self-Service*); the relay keeps the Exchange token on `Authorization`.
That token must carry `IDemFlow.Operator`, or `IDemFlow.Admin` for the Admin routes,
together with its group in `groups` — or an active Global Administrator assignment. A
refusal by these checks answers JSON with `gate: true` and the reason in `error`.

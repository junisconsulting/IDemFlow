# Desired-state baselines

Posture → drift → fix only what drifted

A baseline describes how one area of your tenant should be configured. IDemFlow reads
the live tenant through Microsoft Graph, lists every setting that differs from it, and
writes back only the settings you fix. Run it again tomorrow and it changes nothing,
unless something drifted. Find it in the sidebar under **More tools**.

<p align="center">
  <img src="../images/baselines.svg" alt="Verify and fix one area, with Tenant Authorization as the example: you pick the posture Hardened. Verify reads the authorization policy and shows the drifted setting blockMsolPowerShell, currently false, desired true, rated T0 Critical; nothing is written yet. Fix writes one setting, Fix all every drifted setting of the area: IDemFlow re-reads the live state first, sends only what drifted, and checks again afterwards. Conditional Access, PIM and the built-in authentication strength are reported, never written." width="100%">
</p>

## The seven areas

A **posture** is a set of desired settings, linked to its Microsoft Learn source. Pick
one per area on the **Baselines** page; the first posture named below is the default.
Only the settings a posture names are checked; everything else on the object is left
alone. The posture choice, overrides, the approved Conditional Access snapshot and the
declared break-glass accounts are shared by every admin of the instance, so only IDemFlow
Admins (the `IDemFlow.Admin` app role through the admin group, or an active Global
Administrator) can change them; an Operator sees these controls disabled. Reading them
needs IDemFlow Operator: without it the posture choices are unread, and Fix, Fix all and
Apply hold.

### Tenant Authorization · T0 · verifies and fixes

- **Hardened:** users cannot register apps, create tenants or create security groups;
  the legacy MSOL PowerShell module is blocked; only admins and Guest Inviters may
  invite guests; guests see only their own profile; email-verified users cannot join the
  tenant on their own; users cannot consent to apps Microsoft rates as risky; and
  administrators can no longer reset their own password, so another administrator must
  reset it. That last setting affects administrators only and can take up to 60 minutes
  to apply. Exclude administrators from your users' password reset policy too, or Entra
  still asks them to register.
- **Balanced:** the same, but users may create security groups, and whether
  administrators may reset their own password is not checked.

Until somebody sets the consent to risky apps, Graph returns it as `null`. IDemFlow reads
that as Microsoft's documented default, *not allowed*, so it is compliant.

### Authentication Methods · T0 · verifies and fixes

- **Phishing-resistant:** FIDO2 passkeys on, with attestation enforced; Microsoft
  Authenticator on, without software OATH codes; Temporary Access Pass on, valid for 1
  to 8 hours; SMS, voice call and email one-time passcode off; a user who signed in with
  a strong method may change the password without the current one (preview, needs Entra
  ID P1 or P2, read and fixed on Graph beta; IDemFlow reads the tenant's plans first and,
  without that licence, shows the setting as *Not available* instead of reading it);
  every user can report a suspicious MFA prompt (*Report suspicious activity* enabled for
  all users; read on Graph beta, *Not available* without P1 or P2, checked only: change it
  in the Entra admin center). *Microsoft managed* counts as drift there, because it means
  disabled today. That a report raises the user's risk needs Entra ID P2. Smart lockout
  (*Password protection*) locks an account after at most 10 failed sign-ins for at least
  60 seconds, Microsoft's defaults.
- **Modern:** the same, but Authenticator may also be used for software OATH codes.

Smart lockout is checked only, in both postures: change it under Entra ID → Authentication
methods → Password protection. A stricter value, fewer sign-ins or a longer lockout, is
compliant. Without Entra ID P1 or P2 the values cannot be changed, and the check shows as
*Not available*. The values come from an object that also holds your custom banned
password list; IDemFlow discards that list right after the read, so no page, export,
document, mail or log contains it.

### External Collaboration · T1 · verifies and fixes

- **Balanced:** MFA and compliant devices from other tenants are trusted, hybrid-joined
  devices are not; B2B direct connect is blocked inbound and outbound.
- **Closed:** additionally blocks inbound B2B collaboration (guest invitations into your
  tenant). Outbound B2B collaboration is checked by neither posture.

Both postures also check that guests cannot own Microsoft 365 groups
(`AllowGuestsToBeGroupOwner`, Microsoft's default). It is checked only: change it with
[Microsoft Graph PowerShell](https://learn.microsoft.com/en-us/entra/identity/users/groups-settings-cmdlets).
Without Entra ID P1 or P2 it shows as *Not available*.

### Authentication Strength · T0 · verifies only

- Microsoft's built-in *Phishing-resistant MFA* strength still allows only Windows Hello
  for Business, FIDO2 and certificate-based MFA. Graph does not accept writes to
  built-in strengths: reset it in the Entra admin center, or replace it with a custom
  strength.

### Conditional Access · T0 · verifies only

A wrong write here can lock every admin out, so drift is reported, never written. There
is no shipped posture; three checks run against your own policies:

- **Approved snapshot:** each policy matches the JSON export you uploaded on Tiering →
  **CA Audit** → *Governance* → *Upload snapshot*. Uploading it approves
  it. Reported per policy: changed, renamed, missing, or not in the snapshot.
- **Break-glass exclusion:** every policy that is on or report-only excludes every
  break-glass account you declared on the same page, directly or through a group.
- **Naming:** each policy name follows the
  [naming convention](../naming-convention/conditional-access.md) and promises no
  control its body does not have. Change the schema under Settings → Governance →
  Naming Conventions.

### PIM Tier Compliance · T0 · verifies only · needs Entra ID P2

Every Entra role's PIM settings are checked against its tier. Fix them on Tiering →
**PIM Overview**; no single write fixes many roles.

| Tier | Max activation | MFA on activation | Justification | Approval | Permanent active |
| --- | --- | --- | --- | --- | --- |
| T0 | 2 hours | required | required | required | not checked |
| T1 | 8 hours | required | required | required | not allowed |
| T2 | 12 hours | required | required | not checked | not checked |

Which roles each tier holds comes from IDemFlow's tier data
([tiering best practices](../eam/README.md)); a role the data does not list is not checked.
Without P2 the area shows *Not available — needs Microsoft Entra ID P2*: neither a drift
nor an error. The first drift
report after the update to the new tiers mails the moved PIM results once.

### Application Policies · T1 · verifies only

How apps may be configured (the tenant's default app management policy), whether users
may consent to apps themselves, and whether they can request admin consent instead. Fix
drift in the Entra admin center through the link on each result: Enterprise apps →
*Application policies*, and → *Consent and permissions*.
IDemFlow does not write here: a write would replace whole restriction lists and would have
to choose from which date a restriction applies, which decides whether the next secret
rotation of an existing app fails ([ADR 0023](../adr/0023-application-policies-a-verify-only-baseline-category.md)).

- **Balanced:** password and symmetric key lifetime at most 180 days, custom passwords
  blocked and certificate lifetime at most 365 days, for apps and for service principals;
  consumer-account apps blocked; identifier URIs must carry a unique tenant identifier;
  no credentials on the service principals of other tenants' apps; user consent only
  under Microsoft's managed policy and its mail-client policy; admin consent workflow on.
- **Hardened:** password and symmetric key addition blocked, custom passwords blocked and
  certificate lifetime at most 365 days, for apps and for service principals; multitenant
  and consumer-account apps blocked; only default identifier URIs, and only with a unique
  tenant identifier; no credentials on any service principal (passwords and certificates);
  user consent off; admin consent workflow on. Blocking passwords also blocks the client
  secret of IDemFlow's own backend identity: exempt its app registration with a custom app
  management policy, or run the backend with a managed identity (backlog I11).

How the check reads:

- **Per restriction, stricter is compliant.** Restrictions are matched by type, not by
  their position in a list. A blocked password addition satisfies the lifetime cap and the
  custom-password block; a shorter lifetime satisfies a longer one.
- **Only an enforced restriction for every app counts.** Any status but *On* (`enabled`)
  is drift, *audit* included. A restriction limited to apps created after a date is drift
  ("Applies only to apps created after …"); compliant is no date, or the one the admin
  center writes for *All applications*. A lifetime in years or months cannot be evaluated
  and counts as drift.
- **A switched-off policy** is one drift of its own; its restrictions are still compared, so their findings stay open in the drift report.
- **An override that sets a restriction's state to anything but `enabled`** stops watching that restriction.
- **User consent is an allowlist.** Every consent policy users may consent under must be
  on the posture's list; none at all is compliant. Allowing consent for any app (the
  *legacy* setting) is rated high. Developer and group-owner consent entries are not
  checked.
- **The admin consent workflow** is three settings: users can request admin consent,
  reviewers get a mail for each request, and a reminder before it expires. IDemFlow does
  not check who the reviewers are, and never switches the workflow on, because you must
  choose them.
- **Exceptions are shown, not counted.** Below the verify result on **Baselines**, the
  area lists every custom app management policy with its restrictions and the apps and
  service principals it applies to, and every restriction of the default policy that
  exempts objects by custom security attribute. This read uses your own
  `Application.Read.All`; when it fails the area says *Exceptions could not be read* and
  keeps its verify result. The Drift Overview and the drift report do not show it.

## See the drift

| Page | What it is for |
| --- | --- |
| **Baselines** | pick the posture per area, **Verify** one area, **Customize** it |
| **Drift Overview** | every area at once for the tenant you work in; this is where you fix and export |

A drift row shows the setting, its **current** value in red and the **desired** value in
green, and a severity such as *T0 · Critical*. One rule table rates every setting; an
area takes the worst rating of its settings.

## Fix it

- **Fix** on a row writes that one setting at once.
- **Fix all** writes every drifted setting of an area, after a dialog that lists each
  write and the settings it touches.
- **Only the drifted parts are sent**, with everything around them kept as it is now,
  one object at a time; verify-only areas are skipped with the reason.
- **It writes as you.** Your own Entra roles must allow the change; Graph checks them on
  every call, and the change appears under your name in the Entra audit log. The write
  permissions are `Policy.ReadWrite.Authorization`,
  `Policy.ReadWrite.AuthenticationMethod` and `Policy.ReadWrite.CrossTenantAccess`.

## Adjust a posture

**Customize** on an area opens its desired settings as JSON next to the shipped
recommendation. IDemFlow stores only the values you change, so later improvements to
the shipped posture still reach everything you did not touch; *Reset* returns to it.
Saving a change to a T0 area asks for confirmation. **Drift Overview** says
when overrides are active.

Overrides exist for Tenant Authorization, Authentication Methods, External
Collaboration, Authentication Strength and Application Policies. A list in an override
replaces the shipped list whole: an Application Policies restriction you delete from a
list is no longer checked. They are saved per posture, and, like the
posture choice, apply to every tenant of the instance.

## Export the configuration

**Export JSON** on **Drift Overview** checks every area of the active tenant
again and downloads one file with, per resource, the desired state next to the live
state Microsoft Graph returned: for your own scripts, or to keep the configuration
outside IDemFlow. The page then shows the same check the file holds.

- **One entry per resource**, in catalog order: `desired` (the active posture with your
  overrides), `actual` (the object as Graph returned it, `null` when it does not exist; for smart
  lockout and guests as group owners only the checked values),
  `status`, and `graphEndpoint` and `odataType` for your own calls. A drifted entry lists
  in `drifts` what differs, as the drift view shows it: for Conditional Access and PIM,
  the policy or role that fails the check.
- **`patch`** on every drifted policy IDemFlow fixes in place (Tenant Authorization,
  Authentication Methods, External Collaboration): the body **Fix all** would send,
  `@odata.type` included, computed from the live state at export time. Conditional
  Access, PIM and Application Policies carry none.
- **`desiredSchema`** says whether `desired` is a Graph body (`graph`) or IDemFlow's own
  rule (`idemflow`): the Conditional Access checks (break-glass accounts, approved
  snapshot, naming schema), the PIM tier targets, the app management policy and user
  consent of Application Policies, and smart lockout and guests as group owners, whose desired state is a rule (an allowlist, stricter is compliant). Their `actual` is what the check
  compared: every Conditional Access policy, or the role policies of the tier.
- **Operators and Admins** may export. The file holds your Conditional Access exclusions
  and break-glass account ids: treat it as T0 data.
- **No file** while the instance's posture choices or its Conditional Access governance
  cannot be read, or when nothing at all could be read. A resource that could not be
  read is in the file with its `error` and without `actual`.
- **Export only.** IDemFlow does not read the file back.

## The Baseline Drift Report

A scheduled job checks your **home tenant** against the same baselines and mails fixed
recipients **only when the result changes**: new or resolved drift, a check that failed
or recovered, a switched posture. The mail lists areas, checks, severities and counts,
never a setting value or a policy name. It is read-only, runs with the backend's own
identity, and needs five read permissions; setup is in
[docs/setup/backend-identity.md](../setup/backend-identity.md#baseline-drift-report), the job itself
in [Scheduled jobs](scheduled-jobs.md). The approved Conditional Access snapshots and the
break-glass account ids it checks against are readable by IDemFlow Operators and Admins
only.

- **Every 15 minutes or longer.** A new job runs every hour; *Every 15 minutes* runs at :00,
  :15, :30 and :45 UTC, later when jobs ahead of it run long.
- **Since when.** Every run stores its result, mail or not: the drifted checks with their
  severity and the time each started to drift, no values. The start page shows it as the
  row *Configuration drift* ([Dashboard](dashboard.md#configuration-drift)), the Drift Overview
  opens with it above its live check, and the mail names since when each check drifts.
- **How the mail reads.** It names the tenant with its ID, then shows one card per area in
  three groups: *Needs action* (areas with drift or a check that is not configured, worst
  severity first, one line per check with its severity, findings and since when), *Check
  failed* (with the reason, which is not drift) and *Matches baseline* (every check of the
  area matched, marked green). New and resolved findings show as counts on the area. The
  tenant's name comes from Entra; while that read fails, the mail uses the tenant's name
  in IDemFlow's tenant list.
- **The mail's button** opens the Drift Overview at the address in Settings → Notifications →
  Content (*IDemFlow URL*), the one Permission Watch uses; without it the mail has no
  button.

## Limits

- **List values are compared in order.** The same entries in a different order count as
  drift. Application Policies are the exception: their restrictions are matched by type
  and user consent as a set.
- **Application Policies read the default app management policy from Graph beta**:
  audiences, the service principal credential restrictions and the audit state exist on
  beta only (backlog P38). The drift report reads the global cloud's beta.
- **Two Authentication Methods settings are read from Graph beta**, because v1.0 does not
  return them: the password setting (backlog P40) and *Report suspicious activity* (P42).
- **Consent to risky apps has a second switch that IDemFlow does not read**: the directory
  setting `BlockUserConsentForRiskyApps`. Microsoft does not document which of the two wins.
- **A group setting nobody ever changed counts as Microsoft's default.** Smart lockout and
  guests as group owners live in objects that exist only after the first change; until then
  IDemFlow compares the defaults of the global cloud (10 sign-ins, 60 seconds, not allowed).
- **Deleting a setting from an override does not stop it being checked**; it falls back
  to the shipped value.
- **Conditional Access checks skip excluded roles** and every policy field outside the
  set the snapshot compares.
- **The PIM check tests that MFA is required, not which method.** Permanent active
  assignments are only checked for T1.
- **Renaming a Conditional Access policy** shows up once as one resolved and one new
  finding, so the drift report mails once.
- **The drift report runs in the global Microsoft cloud only.**
- **A posture changed after the last scheduled run** is not marked in the Drift Overview's
  scheduled block: the next run brings it up to date.
- **A check that needs a licence the tenant lacks** (PIM without Entra ID P2; the password
  setting, *Report suspicious activity*, smart lockout and guests as group owners without P1 or P2) is left out of the scheduled
  result, the start page, the mail and every error count; the Drift Overview and the verify dialog show it as *Not available*.

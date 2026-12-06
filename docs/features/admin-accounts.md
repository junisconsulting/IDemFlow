# Admin accounts

A new admin → a dedicated account → passkeys via a one-time pass

Privileged roles belong on a dedicated, cloud-only admin account, never on the account
someone reads mail with. IDemFlow creates those accounts for their owners, one at a time
or from a CSV file, and onboards them without a password anyone knows: the owner gets a
single-use Temporary Access Pass by mail and turns it into two device-bound passkeys.
Find it on **Users** → **Admin accounts** tab → **Create Admin Account** or **Bulk Create**.

<p align="center">
  <img src="../images/admin-onboarding.svg" alt="Onboarding a dedicated admin account, with one new admin at Contoso as the example: you create jane.doe_admin@contoso.onmicrosoft.com for its owner, Jane's office account, with a random password that is never shown. After the account's group memberships exist, IDemFlow issues one Temporary Access Pass, 8 hours by default, and mails it to the owner's inbox; re-sending revokes the old one. The pass works once. The owner uses it once on the phone, registers a first passkey there, and a second one on the computer via the phone. Passkey-only sign-in comes from your Conditional Access policies, not from IDemFlow." width="100%">
</p>

## Create one

**Create Admin Account** asks for:

- **Manager (corresponding Office user):** the owner. Picking them fills in the name.
- **First name, last name**, and **External employee** when an external prefix is set.
- **Notification email (optional):** where the pass goes instead of the owner's mailbox,
  for an owner without one.
- **Groups (optional):** typically the groups your admin Conditional Access and
  authentication-method policies target. Without one, the dialog warns that the account
  is covered only by policies that reach it another way, for example a dynamic group on
  the admin suffix.

A preview shows the display name and the sign-in name on the admin-account domain (see
[Account domain](#account-domain)), and whether an account with that name already exists
on any verified domain of the tenant. If one does, the dialog names it and the button
becomes **Resend Onboarding Mail**.

## Create many

**Bulk Create** reads a CSV with three columns, `firstName;lastName;manager`, where
`manager` is the owner's sign-in name or email; **Download CSV template** gives you one.
Before anything is written, every row is checked: names, duplicates in the file, accounts
that already exist on any verified domain (skipped, with the existing sign-in name), and
owners that are missing, ambiguous or disabled. Tick that you reviewed the list, keep the
tab open while it runs, and export the results afterwards. Re-importing the same file
skips what was already created. One group applies to the whole batch. The same sheet also
creates plain cloud-only users, without the admin suffix and on the cloud-only-user
domain. Each tab names the domain it creates on; a run reads it once when it starts, so
a change in Settings applies to the next run.

## What the account looks like

| Property | Value |
| --- | --- |
| Sign-in name | `firstname.lastname` + the admin suffix (default `_admin`) at the admin-account domain, by default the tenant's initial `onmicrosoft.com` domain and never a federated one (see [Account domain](#account-domain)) |
| Display name | `First Last` + the suffix |
| Manager | the owner's office account |
| Alternate email (`otherMails`) | the owner's mailbox, so Microsoft's admin notifications (billing, PIM) reach them |
| Mail | left empty: once set it can never be cleared again, and a plus address dies behind most mail gateways |
| Usage location | copied from the owner |
| Employee type | `admin`, for reporting |
| Password | random, 32 characters, shown to nobody |

No directory role, PIM eligibility or licence is assigned; that stays your decision.

## Account domain

Each connected tenant has two domains under **Settings → Governance → Admin Onboarding**:
the one new admin accounts get, and the one new cloud-only users from **Bulk Create**
get. They are independent, and both start at the tenant's initial `onmicrosoft.com`
domain. The card edits the tenant that is active in the tenant switcher and names it.
Only IDemFlow Admins change them; Operators see them read-only. Settings export and
import carry both values.

The card lists every verified domain of the tenant with its sign-in type, Managed or
Federated, and marks the initial and the default domain. A domain can be chosen when
Entra authenticates it itself (Managed) and it is not a subdomain of a federated domain;
further `onmicrosoft.com` domains can be chosen too. Federated domains and their
subdomains cannot: Entra sends a sign-in on them to the external identity provider,
which does not know a cloud-only account, so the account could never sign in. Each
blocked row says why.

IDemFlow checks the domain again before it creates anything. When it cannot read the
tenant's setting or its domains, or the domain is no longer a managed domain of the
tenant (removed, or federated since), nothing is created and the dialog names the reason;
it never falls back to `onmicrosoft.com`. Settings then shows a warning naming the
domain, so pick another one there.

A new domain applies to accounts created afterwards; existing accounts stay where they
are (see Limits). IDemFlow finds existing accounts on every verified domain: Create Admin
Account, Bulk Create and the onboarding re-send look an account up by the part of its
name before the `@`, and the job *Revoke Inactive Admin Account Sessions* and the
count of accounts with the suffix under Naming Conventions match the admin suffix on
every verified domain, federated ones included.

## Re-send the onboarding mail

Open **Create Admin Account** with the same owner and name. IDemFlow finds the account on
any verified domain, checks that it still belongs to that owner and is enabled, revokes
the existing pass, issues a new one and mails it. The dialog says beforehand that the old
pass stops working. When accounts with that name exist on more than one domain, it
refuses and names them instead of picking one.

## The mail

*[Action required] Set up your new admin account …* carries the sign-in name, the pass
itself and how long it is valid, and two buttons: **Start setup**, your own guide (set
it as the template's document link under Settings → Notifications → Content), and **Sign
in directly** to Microsoft's My Sign-Ins. Without a document link the first button is
left out.

## Which accounts count

Many tenants give their admins no dedicated account and protect the office account with
PIM and Conditional Access instead. So IDemFlow counts an account as an admin account
when it holds a T0 or T1 Entra role, active or eligible, directly, through a
role-assignable group or through PIM for Groups, exactly as [T0 Protection](tiering.md#t0-protection)
lists it, whatever the account is called. An account whose sign-in name carries an admin
suffix counts too, so a new admin account is listed before it holds a role. Azure roles
and T2 roles make no admin account. Decision: [ADR 0027](../adr/0027-admin-accounts-are-recognised-by-their-roles.md).

This applies to the Users list's *Admin accounts* tab and to the start page's
admin-account rows. The tab's *Admin because* column names the roles, or *Name suffix*.
A synced office account with such a role is read on its own and listed with *Synced*; it
is managed on-premises, so IDemFlow offers no change on it. Without Entra ID P2 only
active assignments are read, and the page says so. When the role read fails, only the
suffix counts, the page names the reason and the tab's number becomes a lower bound
(`3+`).

### Sign-in methods

On the *Admin accounts* tab, the *Sign-in methods* column shows how each enabled admin
account can sign in: its passkeys first, the same ones merged into one badge with their
count (*Windows Hello for Business (2)*, the tooltip listing each passkey, a Windows Hello one by its device), then the other method types
(Authenticator, Phone, Password …), never their values. A passkey is named by what
Microsoft reports: *Passkey in Microsoft Authenticator* and *Passkey on Windows* by their
AAGUID, *Security key · YubiKey 5 Series with NFC* when the key is attested,
*Device-bound passkey* or *Synced passkey* otherwise; the tooltip shows the AAGUID, the
name its owner gave it and the attestation. A synced passkey counts as a passkey, and its
tooltip says a device-bound one is safer, because a synced one can be copied to other
devices. Without attestation, make and type are what the authenticator says about itself.

The column filters by *No passkey* (password only and no methods included),
*Device-bound passkey*, *Synced passkey only*, *Password only* and *Unknown*; the start
page's passkey row opens the tab with *No passkey* set. Disabled and deleted accounts
are not read and say so. An account that could not be read shows *Unknown* with its
reason, never "no passkey". The methods are read once a session, only while the tab is
open, and again on **Refresh**. Decision: [ADR 0028](../adr/0028-admin-passkeys-are-read-per-account.md).

The job *Revoke Inactive Admin Account Sessions* still finds accounts by the suffix, and
the owner search of Create Admin Account leaves out suffix accounts only, so the office
account of a Global Administrator can own a new admin account.

## Settings

- **Settings → Governance → Naming Conventions:** the admin suffixes (the first one is
  used for new accounts, all of them to recognise accounts that hold no role yet) and the
  external prefix.
- **Settings → Governance → Admin Onboarding:** the pass lifetime, 8 hours by default and
  bounded by your tenant's Temporary Access Pass policy, and the account domains (see
  [Account domain](#account-domain)).

## Permissions

Created as you, with `User.ReadWrite.All`, `Group.ReadWrite.All` and
`UserAuthenticationMethod.ReadWrite.All`. Creating the account needs the directory
permission to create users, for example through User Administrator, active at that
moment; without it nothing is created, and the dialog names the missing permission. The
button does not check it beforehand. Microsoft lets only a Privileged
Authentication Administrator issue a pass for an account that already holds an admin
role. Sending the mail needs an IDemFlow admin: without that, the account and its pass
are created but the mail is refused, and the dialog says so. Reading the tenant's
verified domains needs no further permission.

The *Sign-in methods* column reads with `UserAuthenticationMethod.Read.All` and needs
Global Reader, Privileged Authentication Administrator or Global Administrator: Microsoft
lets no other role read an admin's methods. Without one, a notice above the table names
the roles and the cells say *Unknown*. Without admin consent for the permission, the
notice names it and offers **Grant permission**, which asks for it once; the tab never
asks by itself. No Entra ID licence is needed.

## Limits

- **The alternate email is also the self-service password reset address.** Switch
  self-service password reset off for admins tenant-wide rather than leave the account
  without a notification address.
- **The account is not disabled when its owner's account is.**
- **A dynamic group can outlast the pass.** IDemFlow waits about 90 seconds for new
  memberships to reach the pass policy; beyond that it asks you to issue the pass by hand
  in Entra.
- **Existing accounts are not moved.** A new account domain applies to accounts created
  afterwards. `scripts/tools/Switch-AdminAccountDomain.ps1` moves the sign-in name of chosen
  admin accounts from `onmicrosoft.com` to a verified domain that Entra authenticates
  itself, never a federated one; `-Revert` moves them back. IDemFlow keeps finding a
  moved account. The owner's passkeys should keep working (Microsoft confirms it for
  security keys) but show the old name until they are registered again: move one account
  and sign in with it first. Emergency access accounts stay on `onmicrosoft.com`.
- **A domain federated later locks its accounts out.** Once a domain is federated, no
  admin account or cloud-only user on it can sign in. IDemFlow then stops creating
  accounts there and the card shows a warning, but nothing warns about the accounts
  already on it. Before anyone federates a chosen domain, move its admin accounts back with
  `scripts/tools/Switch-AdminAccountDomain.ps1 -Revert` and pick another domain in Settings.
  The script moves admin accounts only; rename cloud-only users on that domain in
  Microsoft Entra.

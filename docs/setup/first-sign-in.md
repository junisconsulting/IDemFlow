# First sign-in

Sign in as a member of the admin group (or an active Global Administrator), then walk
**Settings** once. Nothing here is required to use the domain pages — but each item stays
unset until someone sets it.

Only the Entra ids live in configuration. The notification mailbox, auth mode, branding,
contacts and naming conventions are configured **here, in the app** — deliberately not via
environment variables, so a stray variable cannot silently override what you saved in the
UI.

## Walk Settings

| Settings → | What to decide | Consequence of leaving it |
| --- | --- | --- |
| **Notifications & Communication → Sending** | Backend auth mode: `delegated` (no credentials, manual runs only), `managed-identity` or `app-registration` (unattended scheduler possible), or `none` | `none` = notifications and automations are off |
| **Notifications & Communication → Sending / Content** | Notification mailbox (Sending); team name, IT-service contacts (Content) | Mails are unsigned and carry no contact block |
| **Notifications & Communication → Appearance / Content** | Mail branding (logo, colours) and the mail templates | Shipped defaults are used |
| **Governance** | Admin-account UPN suffixes, external-account prefix, TAP lifetime | Admin-account creation and recognition by suffix fall back to defaults; accounts with a T0 or T1 role still count as admin accounts |
| **Governance** | App-registration governance switches (purpose, owner, description, service management reference, required tags) | The shipped defaults apply: purpose, owner and description are required on new app registrations; a service management reference and tags are not |
| **Notifications & Communication → Dry Run** | **Scheduler master switch** — off by default | Automations run only when someone clicks Run Now. Configuring backend credentials never arms the scheduler by itself. |

Notification mails name IDemFlow in text only ("Powered by IDemFlow") and load no remote
image, so opening one loads nothing from `junis.de` or anywhere else. The logo you upload
under *Settings → Notifications & Communication → Appearance* travels inside each mail as
an embedded image, so it shows without the reader allowing images to download. Some mail
clients may additionally show a paperclip or an attachment entry for it.

## Check the setup end to end

- **Settings → About** lists every permission with a granted/not-granted marker.
  Anything ungranted here is a plane that will report "nothing found".
- **Settings → Connection → Application API Permissions** shows what the backend
  identity's token carries against what the deployed automations need. A grant that
  only a job not set up yet needs is listed as prepared for it; a grant no IDemFlow
  job needs is listed as one to remove (a Graph `Mail.Send` application permission is flagged).
  It reads a fresh app-only token, so it is the check that a grant actually arrived.
- Sign in as a member of the operator group: they should see the domain pages, and
  **no** Settings or Tenants entry in the sidebar. With *Assignment required?* = Yes,
  which a fresh install has, anyone in neither group except an active Global
  Administrator gets AADSTS50105 from Entra and never reaches IDemFlow.

**Claims only change with a new token.** Someone you just added to a group signs out and
back in — IDemFlow caches tokens in `sessionStorage`, so closing the tab is enough.

## Next

- Scheduled jobs and their mail: [Backend identity](backend-identity.md).
- Who may use IDemFlow, and how to remove someone: [Access](access.md).
- Another tenant: [More tenants](more-tenants.md).

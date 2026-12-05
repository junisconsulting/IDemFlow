# Security Policy

## Reporting a vulnerability

IDemFlow reads and writes Microsoft Entra ID configuration, so please treat security
issues with care. If you discover a vulnerability, **do not open a public GitHub
issue**. Report it privately through either of these channels:

- **GitHub Security Advisories**: use
  [private vulnerability reporting](https://github.com/junisconsulting/IDemFlow/security/advisories/new)
- **Email**: [support@junis.de](mailto:support@junis.de)

Please include:

- A description of the vulnerability and its security impact
- Steps to reproduce, or a proof of concept
- The IDemFlow version (Settings → About) and the deployment type (Docker, local
  `npm`, Azure App Service or similar)
- Relevant logs or screenshots **with tenant IDs, user names (UPNs), mail addresses,
  tokens, client secrets and the contents of `notification-config.json` redacted**.
  Screenshots only from a test tenant, please.

## Response timeline

- **Acknowledgement** of receipt: within 5 business days
- **Initial assessment** (confirmation or rejection): within 14 business days
- **Coordinated disclosure**: a public advisory is published once a fix is available,
  or 90 days after the initial report — whichever comes first

## Supported versions

Only the [latest release](https://github.com/junisconsulting/IDemFlow/releases/latest)
receives security fixes. Please check that the issue still exists there before you
report it.

## Scope

In scope:

- Bypassing the role checks (`auth-gate.cjs`): reading the instance's stores (the
  instance settings, scheduled jobs and their run history, the desired state, the PIM
  activation history, the connected tenants) without `IDemFlow.Operator` or
  `IDemFlow.Admin` held through its group, or an active Global Administrator
  assignment; changing instance settings, automations, connected tenants or the PIM
  activation history without `IDemFlow.Admin` held through its group, or an active
  Global Administrator assignment
- Using the backend's mail routes as a relay: sending mail through the configured
  notification mailbox without being an IDemFlow administrator
- Reading another user's data through the self-service routes (`/api/me`), or a
  self-service route that acts on the directory with the backend's own identity
- An instance with `ENTRA_TENANT_ID` / `ENTRA_CLIENT_ID` unset, and without
  `IDEMFLOW_INSECURE_NO_AUTH=1`, that does not answer 503 on every gated route
- A dry run that changes directory state
- An apply that writes properties the admin did not select
- Tokens or secrets leaking through logs, API responses or exports
- Bypassing the read-only cmdlet allowlist of the Exchange relay, or making the
  backend request URLs of an attacker's choice (SSRF)
- Script injection (XSS) through notification templates or other admin-editable
  content

Out of scope:

- An instance run with `IDEMFLOW_INSECURE_NO_AUTH=1` and `ENTRA_TENANT_ID` /
  `ENTRA_CLIENT_ID` unset: every gate except the App Owner Attestation owner routes is
  then off by design (the owner routes refuse every request instead), and the backend
  logs that at boot. Without the switch, such an instance answers 503 on every gated
  route
- Attacks that require the attacker to already hold access to the host, the
  `DATA_DIR` volume, or Global Administrator in the tenant
- Vulnerabilities in upstream dependencies — please report those to the upstream
  maintainers
- Behaviour of Microsoft Entra ID, Microsoft Graph or other Microsoft services

## Acknowledgements

Reporters who follow responsible disclosure are credited in the release notes of the
fixing version, unless they prefer to remain anonymous.

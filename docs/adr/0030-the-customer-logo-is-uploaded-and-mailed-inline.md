# The customer logo is uploaded and mailed as an inline attachment

2026-12-08 · Accepted

The customer logo used to be an HTTPS URL the admin hosted elsewhere: mails linked it, the GUI
showed it, and the Tenant Documentation downloaded it on every run, which failed for a logo behind
SharePoint sign-in. An Admin now uploads the logo to IDemFlow, which stores it as a file in
`DATA_DIR`, serves it to the GUI on a public route (the sign-in splash shows it before sign-in),
and attaches it to every mail as an inline attachment (`isInline`, `contentId`) that the mail body
references as `cid:`. The URL setting is removed.

Considered options:

- **Keep the URL**: needs a public host, and Outlook blocks remote images until the reader
  allows them, so most readers saw no logo.
- **The image as a `data:` URI in the mail body**: Outlook desktop strips it and Gmail blocks it.
- **A link to the logo route of the IDemFlow instance**: the instance is usually reachable only
  inside the company network, so a reader's mail client cannot load it.
- **The logo as Base64 in `notification-config.json`**: export and migration would need no change,
  but every config read, `GET /api/config` for Operators included, would carry it.
- **Accepting SVG and converting it to PNG at upload**: mail clients show no SVG and an SVG served
  from IDemFlow's own origin can run script, so it would only ever be stored as PNG. The conversion
  on the request path let a 400-byte file hang the backend (the SVG sniffing regex) or block it for
  minutes (resvg filters), for a step any graphics tool does. Only PNG and JPEG are accepted.

---
paths:
  - "src/gui/automation-engine.cjs"
  - "src/gui/server.cjs"
  - "src/gui/notification-templates.cjs"
---
- `renderTemplate` inserts a variable's value as it is, in the subject and in the HTML body. A value from the
  directory (an app or user display name) is set by its owner: pass it HTML-escaped for the body and raw for the
  subject (`renderAttestationMail`'s `subjectVars`), never one value for both. Jobs that still pass raw names: B66.

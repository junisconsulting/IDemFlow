# App owner attestations are stored in the backend, not on the app registration

2026-10-16 · Accepted

The answers of the App Owner Attestation campaign ("still needed" / "not needed", who answered and
when) and the campaign timeline live in a JSON store in `DATA_DIR`, like every other piece of
IDemFlow state. Nothing is written to the application object to mark it as attested.

## Considered options

- **A marker on the application object** (`tags` or `notes`, written with the owner's token).
  Tempting for a desired-state tool: the directory would carry its own attestation, survive an
  instance migration and need no non-admin backend endpoint. Rejected:
  - Tenants with many app registrations manage part of them with Terraform or Bicep. A marker
    IDemFlow writes shows up as drift on every apply, or the next apply removes it and the app
    looks unanswered.
  - Every answer becomes an "Update application" audit event on the app.
  - `PATCH` replaces the whole `tags` collection, so a write built from a stale read drops tags
    someone else set.

## Consequences

- The store is instance state: an instance migration has to copy it with the other stores
  (`src/gui/CLAUDE.md`, "Instance migration/backup"). A campaign is lost if it is not copied, and
  the next run starts a new one.
- See [0002](0002-app-owner-attestation-signed-in-page.md) for the endpoint that writes it.

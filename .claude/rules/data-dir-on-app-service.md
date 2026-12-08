---
paths:
  - "src/gui/store.cjs"
  - "src/gui/server.cjs"
  - "src/gui/automation-engine.cjs"
  - "src/gui/instance-guard.cjs"
  - "scripts/Deploy-IdemFlowWebApp.ps1"
  - "docs/setup/azure-app-service.md"
---
- On Azure App Service, `DATA_DIR` lives on `/home`, an SMB share (cifs 3.1.1, `cache=strict`, `actimeo=1`,
  `nobrl`) that every instance and both containers of a switch mount. Two instances on one share, measured live
  2026-12-07 (ADR 0029): while one replaced a file by rename (what `writeJsonAtomic` does), the other's reads of
  it failed with ENOENT in about 70% of attempts, and about half of the writer's renames failed with ENOENT and
  left the temp file behind; a rename of one file by both reported success to both in 4 of 1,000 rounds. An
  exclusive create (`wx`) never admitted two winners, but the run had no real contention, so that proves nothing.
- So no store works across two processes on `/home`: `readJsonOr` turns that ENOENT into its fallback, and a
  store that writes its fallback (`readAutomations` seeds an empty file) overwrites the real data. No file lock and
  no lockless read on the share; IDemFlow runs as one instance (ADR 0029). A second process on the
  same `DATA_DIR` makes IDemFlow pause jobs and saving (heartbeat files in `DATA_DIR/instances/`,
  `instance-guard.cjs`), so a store must never be read or written past that pause check.

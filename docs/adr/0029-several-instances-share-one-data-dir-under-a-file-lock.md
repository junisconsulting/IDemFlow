# Several instances share one data directory under a file lock

2026-12-07 · Accepted, file lock rejected by the live test; fallback applies

IDemFlow may run on several instances at once (an App Service plan scaled out, the old and the new
container side by side during an update, two containers on one volume), and each scheduled or
manual run still happens exactly once. Few operators know or can judge App Service's per-app
scaling, so IDemFlow protects itself instead of relying on the plan. Every store write becomes a
read-modify-write under a lock file in `DATA_DIR`, taken by an exclusive create, held for
milliseconds and broken when older than about 30 seconds. Only one instance at a time may break
a lock: the breaker first exclusive-creates a second file, `<lock>.break`, and re-checks the age
under it, because two breakers that judged the same lock stale would otherwise rename away the
fresh lock the first one had just created (reproduced in the review of the live test). Under that lock the claim of a run
(`enabled` → `running`) is atomic, so every instance may tick and only one claims a due job; no
leader is elected. A run carries the id of its instance and a heartbeat, and only a run whose
heartbeat is stale counts as interrupted, on boot and on every tick. The state stays in JSON
files.

Microsoft documents that the `/home` share of App Service (SMB) admits no exclusive locks, which is
why SQLite is ruled out there; whether an exclusive create admits exactly one instance is not
documented. A live test with two instances on `/home` is therefore the first implementation step.
If it fails, IDemFlow stays a single-instance app and detects a second instance instead: every
instance writes a heartbeat, and as soon as one sees another, the scheduler pauses on all of them
with a warning, because no run is safer than two.

**Live test, 2026-12-07: failed.** Two instances of a Linux plan (P0v3, two hosts, `/home` mounted
as `cifs vers=3.1.1, cache=strict, actimeo=1, closetimeo=1, nobrl`) contested files on `/home`.
A rename of one file by both instances reported success to both in 4 of 1,000 rounds, while only
one renamed file existed afterwards. A writer replacing a file by rename while the other instance
read it saw about half of its renames fail with ENOENT, leaving the temp file behind, and the
lockless reader got ENOENT on about 70 % of its reads. Exclusive create never admitted two
winners, but the share's rename semantics break both the stale-lock break and lockless reads,
so the file lock is not built and the fallback above applies.

Considered options:

- **Only the jobs, not the writes**: the claim would still be a racy read-modify-write, and a run's
  progress writes on one instance would overwrite an admin's change on another.
- **A blob lease in Azure Storage**: atomic by documentation, but it brings a storage account, a
  role for the managed identity, a new package and a second path for Docker.
- **A database instead of JSON files**: real multi-instance operation, far beyond what a tool for
  one team needs.
- **The scheduler on one fixed instance**: App Service names no primary instance to pin it to.
- **Keep relying on per-app scaling**: the deploy script enforces it, but an operator who scales
  the plan by hand or by a rule later is not protected, and Basic plans have no per-app scaling.

Consequences: the deploy script's per-app-scaling check, `numberOfWorkers = 1` and its warning
go, together with the matching paragraphs in `docs/setup/azure-app-service.md`, only once the
live test passed, in the same change. Backlog B61 closes with it.

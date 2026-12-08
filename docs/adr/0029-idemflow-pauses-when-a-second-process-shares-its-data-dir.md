# IDemFlow pauses when a second process shares its data directory

2026-12-07 · Accepted (replaces the file lock this ADR first decided, rejected by its live test)

IDemFlow keeps its state in JSON files in `DATA_DIR` and runs as one process on them. Several can
still meet there: an App Service plan scaled out, the old and the new container side by side
during an update, two containers on one volume. Few operators know or can judge App Service's
per-app scaling, so IDemFlow detects a second process itself and then stops everything that
writes: the scheduler and Run Now, the recovery of interrupted runs, and every explicit save through
the API, which answers 503 with a plain sentence and a marker the frontend can tell from an error.
`/api/health` stays 200, or App Service would never finish a container switch. Reads and the
browser's own Graph calls go on. No run is safer than two, and no save is safer than one that
replaces a store with its defaults (`.claude/rules/data-dir-on-app-service.md`).

Detection uses only what the live test found reliable on `/home`: creating, deleting and listing
files, never replacing one. Every 15 seconds each process creates a file in `DATA_DIR/instances/`
named by a random process id and the time, and deletes its previous one; it reads only the
listing, and a foreign name whose time lies within 60 seconds of now, in either direction, pauses
it; a process leaves the pause only after two listings in a row show none. A running process always has a
file, as it creates the new one before it deletes the old, so after boot a process only waits as
long as a foreign file takes to show in its listing (about 2 seconds: the live test measured at most
124 milliseconds, plus a 2-second margin) before it writes or starts a job: it then sees the old process and pauses, and until the
old one sees it too, only the old one writes. A run already going when the second process appears finishes and writes as
usual: the other process is new or paused and writes nothing, so the run is the only writer.
Writes a read makes on the side (the empty seed of `automations.json`, the home tenant
`ensure-home` adds) are skipped while paused, and an API read that finds a store missing then answers
503 instead of defaults (a running job and a mail send still read as usual, as several stores are
missing in normal operation): only the paused process reads during the other's renames, and a form
filled with defaults would otherwise write them back with the first save after the pause. On SIGTERM a process deletes its file and
exits at once, so the other never resumes while it still writes. Boot recovery runs only once the process is
alone, so a run counts as interrupted only when the process that ran it is gone. A paused tick
leaves `nextRunAt` alone, so a job that fell due during the pause runs once afterwards. A live test on two
App Service instances (2026-12-08) confirmed what this rests on: over 1,097 heartbeats a new file showed and a
deleted one disappeared within 124 milliseconds, and no listing ever lacked the file of a live process.
Accepted risk: a process whose access to the share hangs for more than about 45 seconds while a job
of it runs looks gone to the other, which then starts work, and the hung run writes on when the hang
ends, so for a short time two processes write. It needs a second process, a running job and a hang
on one host only; the live test saw no error and no listing slower than 169 milliseconds.

**Rejected after a live test: a file lock in `DATA_DIR`.** Every store write would have been a
read-modify-write under a lock file taken by an exclusive create, held for milliseconds, broken
when older than about 30 seconds by one breaker at a time, and the claim of a run atomic under it,
so that several instances could serve the app and each run still happened once. Microsoft documents
that the `/home` share admits no exclusive locks; whether an exclusive create admits exactly one
instance is not documented, so it was tested on 2026-12-07 with two instances of a Linux plan
(P0v3, two hosts, `/home` mounted as `cifs vers=3.1.1, cache=strict, actimeo=1, closetimeo=1,
nobrl`). A rename of one file by both instances reported success to both in 4 of 1,000 rounds,
while only one renamed file existed afterwards. A writer replacing a file by rename while the other
instance read it saw about half of its renames fail with ENOENT, leaving the temp file behind, and
the lockless reader got ENOENT on about 70 % of its reads. Exclusive create never admitted two
winners, but without real contention, and the share's rename semantics break both the stale-lock
break and lockless reads.

Other options considered:

- **Pause only the jobs, not the writes**: a save on one process can still replace a store with
  defaults the other read as missing, and a run's writes overwrite an admin's change.
- **A blob lease in Azure Storage**: atomic by documentation, but it brings a storage account, a
  role for the managed identity, a new package and a second path for Docker.
- **A database instead of JSON files**: real multi-instance operation, far beyond what a tool for
  one team needs.
- **The scheduler on one fixed instance**: App Service names no primary instance to pin it to, and
  the writes would still collide.
- **Rely on per-app scaling alone**: the deploy script sets it, but an operator who scales the plan
  by hand or by a rule later is not protected, Basic plans have no per-app scaling, and an update
  overlaps two containers on every plan.
- **The App Service instance list (ARM)**: sees a scale-out but not a container switch, where both
  containers carry the same `WEBSITE_INSTANCE_ID`, needs a role on the site and does not exist on
  Docker.

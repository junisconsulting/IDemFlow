---
name: release
description: Cut an IDemFlow release — preconditions, the release gate, choosing the version number (MAJOR/MINOR/PATCH rules for a self-hosted operator tool), finalising the release notes, tagging, the tag-triggered release workflow, and verifying the published release. Use when asked to release, cut a version, decide or bump a version number, tag, write or finalise release notes, or when a release failed and needs interpreting.
---

# Release

A release is one commit (collected notes renamed, version bumped) and one annotated tag. Pushing
the tag starts `.github/workflows/release.yml`, which builds and smokes the container image,
pushes it as `ghcr.io/junisconsulting/idemflow:X.Y.Z` (ADR 0007) — the image App Service
deployments pull — and then creates the GitHub release whose body is that notes file.
The expensive failure mode is not a red build; it is a
**release whose notes hide a required admin action**. A permission IDemFlow lacks usually surfaces
as "nothing found", not as an auth error (header of `src/gui/tests/setup-script-scopes.test.ts`),
so an operator nobody told to act sees an emptier tenant and trusts it.

All commands run from the repo root unless they `cd`.

## 1. Preconditions — check, do not assume

1. **`main` is clean and pushed:** `git status --porcelain` prints nothing; after `git fetch`,
   `git status -sb` shows neither `ahead` nor `behind`.
2. **The version is free:** `gh release list` and `git tag -l 'v*'` — tags are not reusable.
3. **`docs/release-notes/unreleased.md` exists** and covers the diff since the last tag. Every
   user-visible commit appends to it (root `CLAUDE.md`, Commit Style); if it is missing or thin,
   rebuild it from `git log` first — a release is never cut from memory.

## 2. Release gate — no green, no release

```bash
VERIFY_ALL=1 bash .claude/hooks/verify.sh          # every check over every tracked file
(cd src/gui && npm run build)                      # tsc + Vite + backend bundle
docker build -t idemflow:release-smoke \
  --build-arg VITE_ENTRA_CLIENT_ID=00000000-0000-0000-0000-000000000000 \
  --build-arg VITE_ENTRA_TENANT_ID=00000000-0000-0000-0000-000000000000 -f src/gui/Dockerfile .
docker run --rm -d -p 127.0.0.1:3039:3030 --name idemflow-smoke idemflow:release-smoke
curl -fsS http://127.0.0.1:3039/api/health && docker stop idemflow-smoke
```

The boot is part of the smoke: a module the image does not copy shows only as `MODULE_NOT_FOUND`
at start. Dummy IDs suffice for the backend; nobody can sign in to that image.

The same build and smoke run on the runner as a dry run of the release workflow, which pushes
nothing and creates no release. Run it once `main` is pushed, and wait for green:

```bash
gh workflow run release.yml --ref main
sleep 5   # the new run takes a moment to register
gh run watch --exit-status "$(gh run list --workflow release.yml --event workflow_dispatch -L 1 --json databaseId -q '.[0].databaseId')"
```

Integration tests against the DEV tenant run **only after an explicit yes**, via the
`integration-test` skill. Ask. Yes → a red run blocks the release like any other step. No →
release only on the user's explicit say-so, and say in the report that they did not run.

## 3. Choose the version — rules, not gut feeling

IDemFlow has no public API; its contract is what an **operator** (whoever runs the instance) or a
**tenant admin** (of any connected tenant) must do or will notice. Judge the **whole diff since the
last tag** and take the **highest** row that applies:

| Bump | Rule | IDemFlow examples |
| --- | --- | --- |
| **MAJOR** | Something that worked on the previous version needs operator or tenant-admin action before it works again | An **existing** feature needs a new or changed delegated scope on any of the four resources (Microsoft Graph, Azure Service Management, Exchange Online, Power BI Service), or an existing automation template gains an application permission (`requiredPermissions`) → re-run `scripts/Initialize-IdemFlowApp.ps1` and re-consent **in every connected tenant** (`-ConnectedTenant` there; without it the script builds the home-tenant objects in that tenant) · a new mandatory app role or manifest setting · an env var renamed, removed or made mandatory · a `DATA_DIR` file or the settings-export format changed **without** migration · the container contract changed: port 3030, `/app/data`, build args, the compose volume / `IDEMFLOW_DATA` · a naming-convention major under which existing names stop parsing · a persisted posture or template id removed · a template that writes or deletes **more** in Live mode with an unchanged configuration |
| **MINOR** | Admins notice something new or changed; nothing they already use needs action | A new page, baseline resource, posture or automation template — even one that needs a new permission, because it is opt-in (name the permission **in bold in the first line**) · a new feature with a new scope (the action **in bold in the first line**) · a changed desired value in an existing posture (shows as new drift; nothing is written without Apply) · a new optional setting or env var · a format change **with** automatic migration |
| **PATCH** | Same capabilities, working better | Fixes, resilience and throttling, texts and mail templates, docs, dependency bumps, scope reshuffles inside the already-consented surface · a security fix that needs no action — plus a GitHub Security Advisory |

Two questions decide almost every case: *"Must the operator or a tenant admin **do** anything so
that something which worked before keeps working?"* → MAJOR. *"Will they **notice** something new
or changed?"* → MINOR. Neither → PATCH. Edge rules:

- **The highest bump wins.** One MAJOR hunk among twenty fixes makes the release MAJOR.
- **Any required action goes bold in the first line, whatever the bump** — a MINOR whose new
  feature needs consent names it there too, with "in every connected tenant".
- **Until the first productive instance runs**, nothing makes a MAJOR: an action-required change
  is a MINOR, and the action still goes bold in the first line. A `DATA_DIR` file or the
  settings-export format changed without migration needs no migration and no operator step at
  all (root `CLAUDE.md`, "Quality Standards"). When the first productive instance starts, delete
  this rule; MAJOR applies again from the next release.
- **A security fix is a PATCH** and ships promptly; MAJOR only when the fix itself demands action.
- **1.0.0 was a declaration, not a count** — no 0.x escape hatch. **No prereleases** (`-rc`,
  `-beta`, `-local`).

The contract diff does not decide; it shows where a MAJOR hides:

```bash
LAST=$(git describe --tags --abbrev=0 --match 'v[0-9]*')
git log --oneline "$LAST"..HEAD
git diff --stat "$LAST"..HEAD -- scripts/Initialize-IdemFlowApp.ps1 src/gui/automation-templates.cjs \
  src/gui/.env.example src/gui/Dockerfile docker-compose.yml docs/naming-convention/ \
  src/gui/src/lib/baselines/postureCatalog.ts src/gui/src/lib/settings-backup.ts \
  src/gui/src/config/authConfig.ts
```

Read every hunk it lists against the table. `tests/setup-script-scopes.test.ts` pins the setup
script to `ALL_PERMISSION_SCOPES`, so a change there always means the consent surface moved — then
ask whether an **existing** feature needs it (MAJOR) or only a new one (MINOR).

## 4. Finalise the notes

```bash
git mv docs/release-notes/unreleased.md docs/release-notes/X.Y.Z.md   # no leading v
```

The body is already there; write the head and the Notes block:

```markdown
# IDemFlow X.Y.Z

**<Required action: what, where, in which tenants, before or after updating.>** <or: the release's theme in one sentence>

## New
- **<Standalone lead sentence.>** <What the admin notices, where in the UI, why.>

## Changed

## Fixed

## Notes
- Permissions: <"No new delegated scopes or application permissions." | the list, then "re-run scripts/Initialize-IdemFlowApp.ps1 in the home tenant and with -ConnectedTenant in every connected tenant, and grant admin consent in each">
- Data: <"DATA_DIR and settings exports carry over unchanged." | "migrated automatically on first start">
- Upgrading: `git fetch --tags && git checkout vX.Y.Z && docker compose up -d --build`; on Azure App Service, run `scripts/Deploy-IdemFlowWebApp.ps1` again from that checkout
```

Drop empty sections — never Notes: it states permissions, data and upgrade even when the answer is
"nothing to do". Every bullet opens with a bold sentence that stands alone. The notes are public:
no tenant names, UPNs, organisation names or internal hostnames.

## 5. Cut the release

The version lives in exactly three lines — `src/gui/package.json` line 4, `src/gui/package-lock.json`
lines 3 and 9. Edit them directly, never through `npm install` or `npm version`:

```bash
sed -i '4s/"version": "[^"]*"/"version": "X.Y.Z"/' src/gui/package.json
sed -i '3s/"version": "[^"]*"/"version": "X.Y.Z"/;9s/"version": "[^"]*"/"version": "X.Y.Z"/' src/gui/package-lock.json
git diff --stat -- src/gui/package.json src/gui/package-lock.json   # 3 insertions, 3 deletions

git add src/gui/package.json src/gui/package-lock.json docs/release-notes/
git commit -m "chore(release): X.Y.Z"
git tag -a vX.Y.Z -m "IDemFlow X.Y.Z"
git push --atomic origin main vX.Y.Z
```

That push is the whole trigger: the workflow publishes the image and then creates the GitHub
release from the notes file. Do not run `gh release create` beside it. `--atomic` keeps the tag
from landing without the branch, and the workflow refuses a tag whose commit is not on `main`. No assets — GitHub attaches
the source archives. If the `main` ruleset refuses the direct push, the
release commit goes through a pull request and the tag goes on the commit that lands on `main`
(a squash merge makes a new one), never on the local commit.

## 6. Verify the published release

- **The body is the file:** `gh release view vX.Y.Z --json body -q .body | diff - docs/release-notes/X.Y.Z.md`
  shows nothing beyond trailing whitespace.
- **A build from the tag shows the version:** deploy it with the notes' Upgrading line; Settings →
  About shows `vX.Y.Z` and the version badge opens this release — which also proves that line works.
- **The image is published and public:** the *Release* run of the tag is green
  (`gh run list --workflow release.yml --event push -L 1`), and an anonymous pull works:
  `docker logout ghcr.io; docker pull ghcr.io/junisconsulting/idemflow:X.Y.Z`. The run refuses a
  tag that does not match `package.json`, a tag whose commit is not on `main`, a tag without its
  notes file and a version already on GHCR; it pushes nothing then.
  **First release with an image only:** the package starts private. Make it public once
  (GitHub → the organisation → Packages → `idemflow` → Package settings → Change visibility →
  Public; the organisation must allow public packages). Until then every App Service deployment
  stops with "does not exist, or is not public" before it changes anything.

## 7. Traps

- **Tags are immutable.** Never re-point, recreate or force-push a published tag — ship the fix as
  the next PATCH. A re-run of the workflow builds the tag's commit again, so it helps only when
  the cause was outside the commit (`gh run rerun <id>`).
- **A run that failed after *Push* must not be re-run:** the image is published, and the re-run
  stops at "already published". Create the release by hand instead:
  `gh release create vX.Y.Z --title "IDemFlow X.Y.Z" --notes-file docs/release-notes/X.Y.Z.md --verify-tag`.
- **`--match 'v[0-9]*'` is not decoration.** Without it `git describe` returns the nearest tag of
  any kind, and the contract diff silently covers the wrong range.
- **The lockfile is CRLF and full of other `"version"` lines** — around line 2442 a Radix package
  carries `0.1.0` of its own, so no global replace; `npm install` re-serialises the file and drops
  its `"license"` lines. Line-addressed `sed` keeps the CRLF.
- **Never publish the working directory — only tracked files.** Ignored `.env`, `DATA_DIR` JSON
  and scratch folders sit beside the tree; the tag or `git archive HEAD` is the only safe source.

## Out of scope

- Prereleases, and re-tagging an existing version or re-pushing its image.

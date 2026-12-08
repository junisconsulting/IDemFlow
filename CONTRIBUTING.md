# Contributing to IDemFlow

IDemFlow is developed by
[junis GmbH](https://junis.de) and published under the
**GNU Affero General Public License v3.0 only** (see [LICENSE](LICENSE)).
Everyone taking part follows our [Code of Conduct](CODE_OF_CONDUCT.md).

## How to contribute

**Open an issue.** Bug reports and feature requests are welcome; the issue templates ask
for what we need. Leave out tenant ids, names, mail addresses and tokens.

**Pull requests are open to maintainers only, for now.** junis also offers IDemFlow under
commercial licences, so it needs the rights to every line it ships, and has no agreement
in place yet through which outside contributors could grant them. Until it has, we cannot
merge outside code, and the repository takes pull requests from collaborators only.

**Please do not paste a patch or code into an issue.** We cannot copy it into the code
base, for the same reason. Describe the problem and the behaviour you expect, and a
maintainer writes the change.

You are free to fork: the AGPL allows it ([Trademark](#trademark) says what applies to the
name).

## Ground rules for changes

For maintainers, and for anyone working on a fork.

- [CLAUDE.md](CLAUDE.md) is the instruction file for AI coding agents working
  in this repository, and binding for them. It is useful reading for you too: it
  holds the security group naming convention, the tiering model and platform
  facts verified against Microsoft Graph. `src/gui/CLAUDE.md` covers frontend
  and backend conventions.
- **Dependencies must be AGPL-compatible.** No proprietary, source-available
  (BSL, FSL, SSPL, Elastic License) or GPL-incompatible packages. If you are
  unsure about a license, ask before adding the dependency.
- Run the verify procedure before opening a PR — CI runs the same checks:

  ```bash
  cd src/gui
  npx tsc -b        # type-check, must be clean
  for f in *.cjs; do node --check "$f"; done   # backend syntax (no compiler there)
  npm test          # unit tests
  npm run build     # production build: tsc, Vite, backend bundle
  ```

- Never commit `.env` files, real tenant IDs, user names or mail addresses,
  client secrets, or Graph API tokens.
- Conventional commits: `feat:`, `fix:`, `refactor:`, `docs:`, `test:`,
  `chore:`.

## Claude Code configuration

The repository carries a Claude Code configuration in `.claude/`. When you open
the repository in Claude Code, `.claude/settings.json` registers three hooks, which
run as shell commands on your machine:

- **Before every shell command Claude runs** (`Bash`):
  `.claude/hooks/pre-commit-learning-check.sh` reads the command and refuses a
  `git commit` that does not start with `LEARNING_CHECK=done` or `LEARNING_CHECK=none`,
  so Claude first checks whether the session showed project knowledge missing or wrong.
  Every other command passes, and without `jq` on the `PATH` so does every commit.
- **After every edit** (`Edit`, `Write`, `MultiEdit`):
  `.claude/hooks/post-edit-check.sh` runs `node --check` on an edited `.cjs` file
  and parses an edited JSON file under `src/gui/` (except `package-lock.json`,
  `node_modules` and `dist`). Other files pass unchecked.
- **When Claude finishes a turn:** `.claude/hooks/verify.sh` runs what the files
  changed in the working tree need: `node --check` and JSON checks, the
  type-check (`tsc -b`) and the backend bundle (`npm run build:server`), the
  unit tests (`npm test`), a backend boot on 127.0.0.1, port 3031, with a
  temporary data directory and sign-in switched off, probing six API routes,
  and the PowerShell self-tests (`scripts/tests/*.Tests.ps1`). A failure keeps Claude
  working on the turn, at most three times per session; that cap needs `jq` on
  the `PATH`, without it every failure blocks.

`settings.json` also lets Claude, without asking, run the type-check, `vitest`
(which includes the integration suite against a real tenant once a test-tenant
sign-in is cached), the build, start and probe the backend on port 3030, stop
every process named `node server.cjs`, and fetch pages from junis.de. To switch
the hooks off, put `"disableAllHooks": true` into `.claude/settings.local.json`,
which is gitignored.

## Architecture at a glance

Two processes. This is **not** a pure single-page app — the frontend cannot
work without the backend.

| Process | Port | Responsibility |
| --- | --- | --- |
| Vite dev server (React SPA) | 5173 | Serves the UI, proxies `/api/*` to the backend |
| Express (`server.cjs`) | 3030 | Automation engine, persisted config, notification templates, scheduler |

`npm run dev:all` starts both. In the container, Express serves the API and the
built SPA together on port 3030. If `/api/*` requests fail with
`ECONNREFUSED`, the backend is not running.

**Stack:** React 18 · Vite 6 · TypeScript 5.8 (strict) · Tailwind CSS 4 ·
shadcn/ui · MSAL (`@azure/msal-react`) · TanStack Query v5 · TanStack Table ·
Express 5 (CommonJS).

Graph calls go through one engine (`src/gui/src/lib/graph/executeGraphFetch.ts`)
— plain `fetch` with typed helpers, no Graph SDK wrapper. The desired-state
engine lives in `src/gui/src/lib/baselines/`. Backend state is JSON files in
`DATA_DIR`; there is no database.

For the details — auth, Graph patterns, the baselines engine, backend and UX
conventions — see [src/gui/CLAUDE.md](src/gui/CLAUDE.md).

## Versioning & release notes

Versions follow semantic versioning, measured by what an operator has to do or
will notice after updating:

- **MAJOR** — the update needs you to act before something that already worked
  works again (for example, a new permission to consent in every tenant). The
  release notes say so in their first line.
- **MINOR** — a new or changed capability. Nothing to do for what you already
  use.
- **PATCH** — fixes.

Until the first productive instance runs, an update that needs you to act is a
MINOR, not a MAJOR. Whatever the number, an action you must take is always in
bold in the first line of the release notes.

A user-visible change appends a line to `docs/release-notes/unreleased.md` in
the same pull request (create the file if it does not exist yet). Maintainers
pick the version number when they cut the release.

## Security issues

Do **not** open a public issue for security vulnerabilities. See
[SECURITY.md](SECURITY.md) for how to report them privately.

## Trademark

The AGPL covers the source code. It does not grant rights to the name
"IDemFlow", the logo, or other junis GmbH trademarks. You may state that your
fork is *based on* IDemFlow; you may not distribute it *as* IDemFlow.

## Looking at someone else's fork

Run code from a fork only in a disposable container or VM. The Claude Code hooks,
`npm install` and the test suite execute that code with your user's rights, so it can
read your other checkouts, `~/.azure`, `~/.ssh` and cached sign-ins. On your own machine,
read the diff without running it: do not trust the folder in Claude Code (or set
`"disableAllHooks": true` in its `.claude/settings.local.json` first), and run no npm
command there.

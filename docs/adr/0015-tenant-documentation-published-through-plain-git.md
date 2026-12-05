# Tenant documentation is published through plain Git over HTTPS

2026-11-25 · Accepted

The planned tenant documentation job writes Markdown pages into a repository the customer owns,
so that every change of the tenant's configuration becomes a commit: Git keeps the history and
the diff, and a run in which nothing changed adds no commit. The backend pushes with plain Git
over HTTPS (clone, write the files, commit, push) rather than through each platform's REST API.
One code path then reaches an Azure DevOps project wiki (a Git repository, `<Project>.wiki`,
branch `wikiMain`), a code wiki published from any repository, a GitHub repository and a GitHub
wiki (`<repo>.wiki.git`, which has no REST API at all), and a commit of many files is atomic by
nature.

The first version authenticates to Azure DevOps only, with the backend identity's Entra access
token as a bearer header: no PAT and no new secret. The identity has to be added to the Azure
DevOps organization with the Basic access level, which is billed per organization, and given
Contribute on the target repository.

GitHub (added 2026-11-26) authenticates with a GitHub App: the instance stores the App's id and
private key in Settings, beside the backend identity's client secret, and every run exchanges
them for an installation token that lives one hour and reaches only the repositories the App is
installed on. The platform follows from the repository URL's host; there is no separate choice
of platform that could contradict it. The target is a folder in a GitHub repository, not the
GitHub wiki: a repository renders the pages as well, offers branch protection and review, and
needs no paid plan when private (backlog I27).

## Considered options

- **Each platform's REST API** (Azure DevOps Pushes API, GitHub Git Data API). Not chosen: two
  adapters instead of one, and GitHub wikis cannot be reached that way. Needs no Git binary and no
  checkout, which is its one advantage.
- **The Azure DevOps Wiki Pages API.** Rejected: one page per call, so a run is not atomic, and it
  cannot write the `.order` file that sets the page order.
- **A personal access token.** Rejected for Azure DevOps, where the backend identity works without
  one: a PAT is a long-lived secret bound to a person. Rejected for GitHub too: a fine-grained
  PAT expires and belongs to a person (or a machine user who takes a seat), a classic PAT
  reaches every repository its owner can.
- **The token in the job's parameters.** Rejected: Operators read job parameters, and the token
  is T0 material.
- **A platform dropdown with fields per platform.** Rejected: the only thing that differs per
  platform is the sign-in, which does not belong in job parameters, so the dropdown would only
  repeat the URL's host and could contradict it.

## Consequences

The backend runs the `git` CLI, not a JavaScript reimplementation such as isomorphic-git (MIT,
no system dependency, but unproven against Azure DevOps): the container image installs Git, and
the Node.js setup path lists it as a prerequisite. A run clones into a temporary working
directory. The job owns its target folder outright, rewriting it on every run and deleting pages
it no longer generates, so a rejected push (someone committed in between) simply fails the run
and the next run clones afresh; there is no fetch-and-retry loop. Because it deletes, it marks
its folder with a manifest file and refuses a non-empty folder without one. Because the token
is the backend identity's, the backend sends it only to Azure DevOps hosts, checked when the
job is saved and again at every run; a GitHub installation token goes only to `github.com`.

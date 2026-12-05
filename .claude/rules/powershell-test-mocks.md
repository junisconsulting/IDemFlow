---
paths:
  - "scripts/tests/*.Tests.ps1"
---
- Mock a cmdlet as an advanced function (`[CmdletBinding()]`, `[Parameter(Position = 0)]`), never a plain `param()`:
  a plain function swallows extra arguments into `$args`, so a call the real cmdlet refuses passes the suite.
  Found 2026-11-10: a role prompt with `""` nested inside `"$(Read-Host "…")"` split into several arguments,
  passed the offline suite and failed live. The Read-Host mocks of the
  Initialize-IdemFlowBackendIdentity and Switch-AdminAccountDomain suites are still plain.
- A Graph error fixture carries a `Response`, like the module's own exception:
  `[Microsoft.PowerShell.Commands.HttpResponseException]::new($msg, [System.Net.Http.HttpResponseMessage]::new($Status))`.
  Without it the script's error helper finds no status, and a branch on the status never runs. Found 2026-11-11: a
  status-less fixture hid that every answered error is an `HttpRequestException`. The fixtures of the
  Set-EntraRoleAuthenticationContext and Switch-AdminAccountDomain suites are still status-less.
- `ShouldProcess` writes its "What if:" line straight to the host, past every stream, so `*>&1` sees nothing:
  wrap the run in `Start-Transcript` and read the file to assert on it (pwsh 7.6, 2026-11-12).
- A Graph list mock returns only the fields in `$select` (plus the `$expand`ed ones), as Graph does. Found
  2026-11-12: a mock returning the whole fixture hid that `externalUserState` was not selected, which would
  have let `DisableInactive` disable pending guests. Initialize-IdemFlowApp's mock projects every GET
  (`Select-Projection`, 2026-11-23); the other suites' mocks do not look at `$select` yet.
- The suite cannot answer a `-Confirm` prompt in-process: `ShouldProcess` asks the host, not `Read-Host`. A one-off
  check pipes the answer into a child pwsh that loads the suite's mocks, `printf 'L\n' | pwsh -File harness.ps1`
  (L = No to All, 2026-11-12).
- A mock reads fixture values only from `$global:Fixture*` variables, never from a variable of the test file:
  inside the script under test, dynamic scoping resolves it case-insensitively to the script's own variable of
  that name. Found 2026-11-16: `$SITE` in the Deploy-IdemFlowWebApp health mock read the script's `$site` object.
- A second `-match` in the same expression overwrites `$Matches`: copy the capture into a variable first. Found
  2026-11-19: a manifest mock read `$Matches[1]` after matching the Authorization header, and every tag looked missing.
  And a `[CmdletBinding()]` mock gets `-ErrorAction` as a common parameter: declaring it too fails every call.
- A Graph GET mock answers a `$filter=id eq` for an unknown id with a 404 `HttpResponseException` (with `Response`), as
  Graph does, never an empty list. Found 2026-12-02: the empty list hid that `-IdentityId` given an app registration's
  object id stopped Initialize-IdemFlowBackendIdentity.ps1 live. That suite's mock does it now; the others do not yet.
- A `Read-Host` mock without an answer returns nothing (`if ($null -ne $answer) { return $answer }`), as the cmdlet does
  at the end of stdin; `return $null` hands back a real `$null`, which hid that end of input answered yes in
  Deploy-IdemFlowWebApp.ps1 (2026-12-03). The other suites' mocks still return `$null`.

---
paths:
  - "scripts/**/*.ps1"
---
- `Invoke-MgGraphRequest` sends a request again by itself after 429, 503 or 504, writes included: Kiota's `RetryHandler`
  retries every method without a streamed body (`Set-MgRequestContext -MaxRetry`). So a 404 after a DELETE, or
  "already exists" after a POST, can answer the request's own earlier try. Read in the SDK source 2026-11-11, not seen live.
- Its `HttpResponseException` for an answered request is a `System.Net.Http.HttpRequestException`, so that type alone
  never means "no answer": check the HTTP status (`.Exception.Response`) and the Graph error code first. A missing
  sign-in throws `Microsoft.Graph.PowerShell.Authentication.AuthenticationException` with neither (module 2.39, 2026-11-11).
- A script writes its default output next to itself (`$PSScriptRoot`, `Get-Location` only
  when that is empty), never to the current directory, and `.gitignore` covers every file it
  can write, fallbacks included: the repo is public and these files hold tenant data.
  Found 2026-11-11: a run from `src/gui` wrote the guest list there, and the `.xlsx.csv`
  fallback was ignored nowhere.
- Never name an object property `Address` (or another member of `System.Array`, such as
  `Length`, `Rank`, `Count`) when the objects end up in an array: `$items.Address` then calls
  `Array.Address()` instead of enumerating the property, with no error. Found 2026-11-11:
  the mail column of a guest cleanup script sized itself to a method's text.
- `ForEach-Object <Name>` (the member form) honours -WhatIf in a script with SupportsShouldProcess:
  it prints "What if: … Retrieve the value for property" and returns nothing. Use a script block,
  `ForEach-Object { $_.Length }`. Found 2026-11-12: a column width fell to its minimum under -WhatIf.
- A typed confirmation word built from a variable is upper-cased with `ToUpperInvariant()`: `ToUpper()`
  follows the culture and makes `DİSABLE` of disable under tr-TR, so the documented word cancels (2026-11-12).
- In a script with `SupportsShouldProcess`, a built-in cmdlet that must always run, such as the `.csv` fallback
  of the result file, takes `-WhatIf:$false -Confirm:$false`: under `-Confirm` it asks on its own, and a No
  loses the record while the script reports it written (Export-Csv, 2026-11-12).
- `ConvertFrom-Json` turns an ISO date-time string into `[DateTime]`, and `"$value"` prints it back in another
  format, offset gone. A script that sends read values back (app settings, any read-modify-write) parses with
  `-DateKind String` (pwsh 7.5+). Found 2026-11-16, offline: Deploy-IdemFlowWebApp.ps1 rewrote a foreign app setting.
- `Connect-ExchangeOnline` takes no tenant for a delegated sign-in: it authorizes against `/organizations` and lands in
  the account's home tenant, a guest account included. Pin it like Graph: compare the `TenantID` of EVERY
  `Get-ConnectionInformation` entry (module 3+) with the target tenant before the first Exchange write: a reused session
  holds several connections, in no documented order. From Microsoft's cmdlet reference, not seen live (2026-11-16).
- PowerShell variable names ignore case: a new `$registry` overwrote the constant `$REGISTRY = 'ghcr.io'` and broke
  every GHCR check of Deploy-IdemFlowWebApp.ps1 (offline suite, 2026-11-19). Grep the script for a name in any case
  before introducing it.
- `Get-AzAccessToken` (Az.Accounts 5) hands `.Token` out as a `SecureString` only, `-AsSecureString` or not; convert
  with `ConvertFrom-SecureString -AsPlainText`. For a registry token ask `-ResourceUrl https://containerregistry.azure.net`
  (Learn, 2026-11-19).
- A `[securestring]` parameter binds only within one PowerShell session: `pwsh -File script.ps1 -S (Read-Host
  -AsSecureString)` hands the new process the text "System.Security.SecureString" and the binding fails (reproduced
  2026-11-19). Document such a call as `./scripts/<script>.ps1 …` in a pwsh session, never as `pwsh -File`.
- `pwsh -File script.ps1 -List a,b` binds `a,b` to a `[string[]]` parameter as ONE string. A list parameter of a script the
  docs call with `pwsh -File` splits each value on commas itself (`-Owner` and `-RedirectUri` of Initialize-IdemFlowApp.ps1, 2026-11-23 and 2026-12-02).
- `GET /<collection>?$filter=id eq '<id>'` answers **404 `Request_ResourceNotFound`** for an id that does not exist, not an
  empty list (`/servicePrincipals` given an app registration's id, 2026-12-02). A lookup that tries several id kinds treats
  that 404 as "none" (`Get-GraphFirst` in Initialize-IdemFlowBackendIdentity.ps1), or the next kind is never tried.
- Exchange Online, seen live 2026-12-02: a management scope name over 64 characters is refused ("The length of the property
  is too long"); `New-ServicePrincipal` for an Entra service principal created seconds earlier answers
  `AADServicePrincipalNotFound` until Entra has replicated it; `Test-ServicePrincipalAuthorization` returns `InScope` as
  the TEXT `'True'`/`'False'`, so compare `"$($_.InScope)" -eq 'True'` (the text `'False'` is truthy).
  `Set-ManagementRoleAssignment -CustomResourceScope` asks no confirmation: it ran under `pwsh -File` with stdin closed.
- At the end of stdin (`</dev/null`, a closed pipe, a scheduler) `Read-Host` returns NOTHING, not `$null`, and
  `$answer -notmatch '^y$'` on nothing is empty, hence false: a `[y/N]` check written that way goes on. Compare the
  text, `"$answer" -notmatch …` (Deploy-IdemFlowWebApp.ps1's create question, reproduced 2026-12-03). The forms
  `(Read-Host …) -ne 'WORD'` and `"$(Read-Host …)"` stop correctly.

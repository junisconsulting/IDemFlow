<#
.SYNOPSIS
    Offline self-check for Switch-AdminAccountDomain.ps1. No tenant, no network, no framework.

.DESCRIPTION
    Shadows Import-Module, Connect-MgGraph, Get-MgContext, Invoke-MgGraphRequest and
    Read-Host with mocks (a PowerShell function shadows a cmdlet of the same name in the
    caller's scope chain), runs the switch against a fixture directory with scripted
    answers, and asserts on the PATCHes it sent.

    What is worth pinning, because a mistake here renames privileged accounts:
      * only verified, managed custom domains can be chosen: never a federated one, a
        subdomain of a federated root (also when a managed root above it sorts first), an
        unverified one or an onmicrosoft.com one
      * only cloud-only accounts carrying an admin suffix are offered; every suffix counts
      * "all", "1,3" and "2-3" pick exactly those accounts; an answer not understood asks again
      * nothing is written under -WhatIf, without the typed SWITCH, or on cancel
      * a name another user already holds, or that two chosen accounts would share, is skipped
      * a refused PATCH is reported with the role hint and does not stop the others
      * -Revert moves custom-domain accounts back to the initial domain
      * a comma list in one -AdminSuffix value, as pwsh -File passes it, counts as several

    Run:  pwsh -NoProfile -File scripts/tests/Switch-AdminAccountDomain.Tests.ps1
    Exits non-zero on any failing assertion.
#>

$ErrorActionPreference = 'Stop'

$SCRIPT = Join-Path $PSScriptRoot '../tools/Switch-AdminAccountDomain.ps1'
$TENANT = '11111111-1111-1111-1111-111111111111'

$script:Failures = 0

# Prints one check line and counts failures, so the suite reports every broken rule at once.
function Assert-True {
    param([bool]$Condition, [string]$Because)
    if ($Condition) {
        Write-Host "  ok   $Because" -ForegroundColor DarkGray
    } else {
        Write-Host "  FAIL $Because" -ForegroundColor Red
        $script:Failures++
    }
}

# A Graph failure in the shape Invoke-MgGraphRequest throws: the status in the message, the
# HTTP trace and the JSON body in ErrorDetails.
function graphError {
    param([int]$Status, [string]$Code, [string]$Message)
    $err = [System.Management.Automation.ErrorRecord]::new(
        [System.Exception]::new("Response status code does not indicate success: $Status."),
        'GraphError', [System.Management.Automation.ErrorCategory]::InvalidResult, $null)
    $err.ErrorDetails = [System.Management.Automation.ErrorDetails]::new(
        ("GET https://graph.microsoft.com/v1.0/x`nHTTP/1.1 $Status`nContent-Type: application/json`n`n" +
         "{`"error`":{`"code`":`"$Code`",`"message`":`"$Message`"}}"))
    return $err
}

# Fixture state lives in $global: with Fixture* names: the mocks run inside the script under
# test, and PowerShell's dynamic scoping would let a script variable of the same name
# (case-insensitive, e.g. its $domains) shadow a plainly named fixture variable.
$global:FixtureAllDomains = @(
    @{ id = 'contoso.onmicrosoft.com';      isVerified = $true;  isInitial = $true;  isRoot = $true;  authenticationType = 'Managed' }
    @{ id = 'contoso.mail.onmicrosoft.com'; isVerified = $true;  isInitial = $false; isRoot = $false; authenticationType = 'Managed' }
    @{ id = 'contoso.com';                  isVerified = $true;  isInitial = $false; isRoot = $true;  authenticationType = 'Managed'; isDefault = $true }
    # Managed subdomain of a managed root: a valid target.
    @{ id = 'eu.contoso.com';               isVerified = $true;  isInitial = $false; isRoot = $false; authenticationType = 'Managed' }
    @{ id = 'fabrikam.com';                 isVerified = $true;  isInitial = $false; isRoot = $true;  authenticationType = 'Federated' }
    # Reports Managed itself, but its root is federated: must not be offered.
    @{ id = 'hr.fabrikam.com';              isVerified = $true;  isInitial = $false; isRoot = $false; authenticationType = 'Managed' }
    # A subdomain whose root is not in the list: its sign-in cannot be judged, so it stays out.
    @{ id = 'orphan.example.net';           isVerified = $true;  isInitial = $false; isRoot = $false; authenticationType = 'Managed' }
    # A promoted, federated subdomain of contoso.com and a child that reports Managed itself:
    # the child must not be offered, although the managed root contoso.com sorts first.
    @{ id = 'sso.contoso.com';              isVerified = $true;  isInitial = $false; isRoot = $true;  authenticationType = 'Federated' }
    @{ id = 'x.sso.contoso.com';            isVerified = $true;  isInitial = $false; isRoot = $false; authenticationType = 'Managed' }
    @{ id = 'unverified.example';           isVerified = $false; isInitial = $false; isRoot = $false; authenticationType = 'Managed' }
)
# Two pages, so the sweep has to follow @odata.nextLink.
$global:FixtureUserPage1 = @(
    @{ id = 'admin-1'; displayName = 'Alex Admin'; userPrincipalName = 'alex_admin@contoso.onmicrosoft.com' }
    # Second configured suffix: only offered when that suffix is passed.
    @{ id = 'admin-2'; displayName = 'Kim Eadm'; userPrincipalName = 'kim_eadm@contoso.onmicrosoft.com' }
    # Synced account with the suffix: owned by on-premises AD, never offered.
    @{ id = 'synced-1'; displayName = 'Max Admin'; userPrincipalName = 'max_admin@contoso.onmicrosoft.com'; onPremisesSyncEnabled = $true }
    # Ordinary user: not an admin account.
    @{ id = 'user-1'; displayName = 'Jane Doe'; userPrincipalName = 'jane.doe@contoso.onmicrosoft.com' }
)
$global:FixtureUserPage2 = @(
    @{ id = 'admin-3'; displayName = 'Erin Admin'; userPrincipalName = 'erin_admin@contoso.onmicrosoft.com' }
    # Already on the custom domain: only -Revert offers it.
    @{ id = 'admin-4'; displayName = 'Sam Admin'; userPrincipalName = 'sam_admin@contoso.com' }
)

$global:Patches = [System.Collections.Generic.List[object]]::new()
$global:Answers = [System.Collections.Generic.Queue[string]]::new()

# Mocks: no module load and no sign-in; reads answer from the fixture, writes are recorded.
function Import-Module { }
function Connect-MgGraph { }
function Get-MgContext { [pscustomobject]@{ TenantId = $global:FixtureContextTenant } }
function Read-Host {
    param([string]$Prompt)
    # An empty queue answers Enter, which every prompt treats as cancel — no test can hang.
    if ($global:Answers.Count -eq 0) { return '' }
    return $global:Answers.Dequeue()
}
function Invoke-MgGraphRequest {
    param([string]$Method, [string]$Uri, $Body)
    if ($Method -eq 'PATCH') {
        if ($global:FixtureDenyPatchId -and $Uri -eq "/v1.0/users/$global:FixtureDenyPatchId") {
            throw (graphError 403 'Authorization_RequestDenied' 'Insufficient privileges to complete the operation.')
        }
        $global:Patches.Add([pscustomobject]@{ Id = ($Uri -replace '^/v1\.0/users/', ''); Upn = $Body.userPrincipalName })
        return
    }
    switch -Regex ($Uri) {
        '^/v1\.0/domains$' { return @{ value = $global:FixtureDomains } }
        'skiptoken' { return @{ value = @($global:FixtureUserPage2) + @($global:FixtureExtraUsers) } }
        '^/v1\.0/users\?' { return @{ value = $global:FixtureUserPage1; '@odata.nextLink' = 'https://graph.microsoft.com/v1.0/users?$skiptoken=page2' } }
    }
    throw "Unexpected GET $Uri"
}

# Runs the switch once with fresh bookkeeping and the given answers. Returns the thrown
# message, or $null; host lines land in $global:Output, result rows in $global:Rows.
function Invoke-Switch {
    param([string[]]$Reply = @(), [hashtable]$Params = @{})
    $global:Patches.Clear()
    $global:Answers.Clear()
    foreach ($line in $Reply) { $global:Answers.Enqueue($line) }
    $global:Output = [System.Collections.Generic.List[string]]::new()
    $global:Rows = [System.Collections.Generic.List[object]]::new()
    try {
        & $SCRIPT -TenantId $TENANT @Params *>&1 | ForEach-Object {
            if ($_ -is [System.Management.Automation.InformationRecord] -or $_ -is [System.Management.Automation.WarningRecord]) { $global:Output.Add("$_") }
            elseif ($_.PSObject.Properties['Result']) { $global:Rows.Add($_) }
        }
        return $null
    } catch {
        return $_.Exception.Message
    }
}

# Fixture defaults, restored before every case.
function Reset-Fixture {
    $global:FixtureDomains = $global:FixtureAllDomains
    $global:FixtureExtraUsers = @()
    $global:FixtureDenyPatchId = $null
    $global:FixtureContextTenant = $TENANT
}

# "id=newUpn" pairs of the PATCHes sent, in order, for compact assertions.
function Get-Sent { return (@($global:Patches | ForEach-Object { "$($_.Id)=$($_.Upn)" }) -join ', ') }

Write-Host 'domain choice'
Reset-Fixture
$err = Invoke-Switch -Reply @('1', 'all', 'SWITCH')
$text = $global:Output -join "`n"
Assert-True ($null -eq $err) "runs without error (got: $err)"
Assert-True ((Get-Sent) -eq 'admin-1=alex_admin@contoso.com, admin-3=erin_admin@contoso.com') "the two cloud-only _admin accounts move to contoso.com (got: $(Get-Sent))"
Assert-True ($text -match '\[ 1\]\s+contoso\.com' -and $text -match '\[ 2\]\s+eu\.contoso\.com') 'only contoso.com and eu.contoso.com are numbered'
Assert-True ($text -match 'fabrikam\.com\s+federated') 'a federated domain is listed as not selectable'
Assert-True ($text -match 'hr\.fabrikam\.com\s+subdomain of the federated domain fabrikam\.com') 'a subdomain of a federated root is not selectable'
Assert-True ($text -match 'orphan\.example\.net\s+its root domain is not in the list') 'a subdomain without its root in the list is not selectable'
Assert-True ($text -match 'x\.sso\.contoso\.com\s+subdomain of the federated domain sso\.contoso\.com') 'a subdomain under a promoted federated root is not selectable, although a managed root sorts first'
Assert-True ($text -match 'unverified\.example\s+not verified') 'an unverified domain is not selectable'
Assert-True ($text -match 'contoso\.mail\.onmicrosoft\.com\s+onmicrosoft\.com domain') 'no onmicrosoft.com domain is selectable'

Write-Host 'domain number out of range asks again'
Reset-Fixture
$null = Invoke-Switch -Reply @('3', '2', 'all', 'SWITCH')
Assert-True (($global:Output -join "`n") -match "Not understood: '3'") 'an out-of-range number is refused'
Assert-True ((Get-Sent) -eq 'admin-1=alex_admin@eu.contoso.com, admin-3=erin_admin@eu.contoso.com') "the second answer picks eu.contoso.com (got: $(Get-Sent))"

Write-Host 'several suffixes and account selection'
Reset-Fixture
$both = @{ AdminSuffix = @('_admin', '_eadm') }
$null = Invoke-Switch -Reply @('1', 'all', 'SWITCH') -Params $both
Assert-True ((@($global:Patches.Id) -join ',') -eq 'admin-1,admin-3,admin-2') "every suffix counts, synced and ordinary users never (got: $(Get-Sent))"
$null = Invoke-Switch -Reply @('1', 'all', 'SWITCH') -Params @{ AdminSuffix = '_admin,_eadm' }
Assert-True ((@($global:Patches.Id) -join ',') -eq 'admin-1,admin-3,admin-2') "a comma list in one value, as pwsh -File passes it, counts as both suffixes (got: $(Get-Sent))"
$null = Invoke-Switch -Reply @('1', 'all', 'SWITCH') -Params @{ AdminSuffix = '_admin,' }
Assert-True ((@($global:Patches.Id) -join ',') -eq 'admin-1,admin-3') "a trailing comma adds no suffix and stops nothing (got: $(Get-Sent))"
$null = Invoke-Switch -Reply @('1', '1,3', 'SWITCH') -Params $both
Assert-True ((@($global:Patches.Id) -join ',') -eq 'admin-1,admin-2') "'1,3' picks exactly those two (got: $(Get-Sent))"
$null = Invoke-Switch -Reply @('1', 'x', '0', '4', '99999999999', '2-3', 'SWITCH') -Params $both
Assert-True ((@($global:Patches.Id) -join ',') -eq 'admin-3,admin-2') "'x', '0', '4' of 3 and an over-long number ask again, then '2-3' picks that range (got: $(Get-Sent))"

Write-Host 'nothing written without consent'
Reset-Fixture
$null = Invoke-Switch -Reply @('1', 'all') -Params @{ WhatIf = $true }
Assert-True ($global:Patches.Count -eq 0) "-WhatIf writes nothing (got: $(Get-Sent))"
Assert-True (($global:Output -join "`n") -notmatch 'Aborted') '-WhatIf goes on to the changes without asking for SWITCH'
$null = Invoke-Switch -Reply @('1', 'all', 'no')
Assert-True ($global:Patches.Count -eq 0) "anything but SWITCH writes nothing (got: $(Get-Sent))"
$err = Invoke-Switch -Reply @()
Assert-True ($null -eq $err -and $global:Patches.Count -eq 0) "Enter at the first prompt cancels quietly (got: $err)"

Write-Host 'taken name'
Reset-Fixture
# A synced user holds the name: never offered itself, but its name is still taken.
$global:FixtureExtraUsers = @(@{ id = 'synced-2'; displayName = 'Alex Synced'; userPrincipalName = 'ALEX_admin@contoso.com'; onPremisesSyncEnabled = $true })
$null = Invoke-Switch -Reply @('1', 'all', 'SWITCH')
Assert-True ((Get-Sent) -eq 'admin-3=erin_admin@contoso.com') "the account whose new name is taken is skipped, whatever its case (got: $(Get-Sent))"
Assert-True (($global:Output -join "`n") -match 'skip\s+alex_admin@contoso\.onmicrosoft\.com') 'the plan says so before the confirmation'
Reset-Fixture
# Two custom-domain accounts with the same local part would both revert to one name.
$global:FixtureExtraUsers = @(@{ id = 'admin-5'; displayName = 'Sam Other'; userPrincipalName = 'sam_admin@eu.contoso.com' })
$null = Invoke-Switch -Reply @('all', 'SWITCH') -Params @{ Revert = $true }
Assert-True ((Get-Sent) -eq 'admin-4=sam_admin@contoso.onmicrosoft.com') "only the first of two accounts that would share a name moves (got: $(Get-Sent))"
Assert-True (($global:Output -join "`n") -match 'skip\s+sam_admin@eu\.contoso\.com') 'the plan names the second one as skipped'

Write-Host 'refused write'
Reset-Fixture
$global:FixtureDenyPatchId = 'admin-1'
$null = Invoke-Switch -Reply @('1', 'all', 'SWITCH')
$alex = @($global:Rows | Where-Object { $_.OldUpn -like 'alex_*' })[0]
$erin = @($global:Rows | Where-Object { $_.OldUpn -like 'erin_*' })[0]
Assert-True ($alex.Result -eq 'Failed' -and $alex.Detail -match 'Privileged Authentication Administrator') "a 403 is reported with the role hint (got: $($alex.Result) $($alex.Detail))"
Assert-True ($erin.Result -eq 'Switched' -and (Get-Sent) -eq 'admin-3=erin_admin@contoso.com') 'the next account is still switched'
Assert-True (($global:Output -join "`n") -match 'alex_admin@contoso\.onmicrosoft\.com: .*Privileged Authentication Administrator') 'the full reason is printed as a warning, not only in the cut-off table'

Write-Host '-Revert'
Reset-Fixture
$null = Invoke-Switch -Reply @('all', 'SWITCH') -Params @{ Revert = $true }
Assert-True ((Get-Sent) -eq 'admin-4=sam_admin@contoso.onmicrosoft.com') "only the custom-domain account moves back to the initial domain (got: $(Get-Sent))"

Write-Host 'guards'
Reset-Fixture
$global:FixtureDomains = @($global:FixtureAllDomains | Where-Object { $_.id -in 'contoso.onmicrosoft.com', 'fabrikam.com' })
$err = Invoke-Switch -Reply @('1', 'all', 'SWITCH')
Assert-True ($err -match 'No verified, managed custom domain' -and $global:Patches.Count -eq 0) "no selectable domain stops before anything is written (got: $err)"
Reset-Fixture
$global:FixtureContextTenant = '22222222-2222-2222-2222-222222222222'
$err = Invoke-Switch -Reply @('1', 'all', 'SWITCH')
Assert-True ($err -match "Connected to tenant '22222222" -and $global:Patches.Count -eq 0) "a session in another tenant is refused (got: $err)"

Write-Host ""
if ($script:Failures -gt 0) {
    Write-Host "$($script:Failures) assertion(s) failed" -ForegroundColor Red
    exit 1
}
Write-Host "Switch-AdminAccountDomain.ps1: all assertions passed" -ForegroundColor Green

<#
.SYNOPSIS
    Offline self-check for Set-EntraRoleAuthenticationContext.ps1. No tenant, no network, no framework.

.DESCRIPTION
    Shadows Import-Module, Connect-MgGraph, Get-MgContext, Invoke-MgGraphRequest and
    Read-Host with mocks (a PowerShell function shadows a cmdlet of the same name in the
    caller's scope chain), runs the script against a fixture tenant with scripted answers,
    and asserts on the PATCHes it sent.

    What is worth pinning, because a mistake here changes how every admin role is activated:
      * the role list shows absolute states (none, MFA, cX · name, no PIM policy) before the
        targets; a context unpublished or without an enabled CA policy cannot be chosen, MFA
        and none always can, also when no context can
      * rounds: one target, then its roles; Enter on the target prompt cancels in the first
        round and ends the rounds later; Enter on the role prompt drops only that round; a
        role picked again takes the later target and the plan says which it replaced
      * write order: MFA out before a context goes in, the context off before MFA goes in
        (the mock refuses both at once, as Graph does since the live run of 2026-11-10); a
        failed second step puts the first back
      * enabledRules keeps Justification/Ticketing and loses or gains only MultiFactorAuthentication
      * a role already in its target state is not written; a role without a PIM policy is skipped
      * nothing is written under -WhatIf, without the typed APPLY, or on cancel
      * a refused PATCH is reported with the role hint and does not stop the others
      * a read-back that does not show the change reads Failed; a role left with neither says so
      * AadPremiumLicenseRequired on the PIM read stops the run

    Run:  pwsh -NoProfile -File scripts/tests/Set-EntraRoleAuthenticationContext.Tests.ps1
    Exits non-zero on any failing assertion.
#>

$ErrorActionPreference = 'Stop'

$SCRIPT = Join-Path $PSScriptRoot '../tools/Set-EntraRoleAuthenticationContext.ps1'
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
# HTTP trace and the JSON body in ErrorDetails (same fixture as Switch-AdminAccountDomain.Tests.ps1).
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

# The two rules of a PIM policy the script reads and writes, in the shape Graph reads them back.
function New-Rules {
    param([string[]]$EnabledRules, [bool]$ContextOn = $false, [string]$Claim = $null)
    $target = @{ caller = 'EndUser'; operations = @('all'); level = 'Assignment'; inheritableSettings = @(); enforcedSettings = @() }
    return @(
        @{ '@odata.type' = '#microsoft.graph.unifiedRoleManagementPolicyEnablementRule'; id = 'Enablement_EndUser_Assignment'; enabledRules = $EnabledRules; target = $target }
        @{ '@odata.type' = '#microsoft.graph.unifiedRoleManagementPolicyAuthenticationContextRule'; id = 'AuthenticationContext_EndUser_Assignment'; isEnabled = $ContextOn; claimValue = $Claim; target = $target }
        # A rule the script must never touch.
        @{ '@odata.type' = '#microsoft.graph.unifiedRoleManagementPolicyExpirationRule'; id = 'Expiration_EndUser_Assignment'; maximumDuration = 'PT8H'; target = $target }
    )
}

# Fixture state lives in $global: with Fixture* names: the mocks run inside the script under
# test, and PowerShell's dynamic scoping would let a script variable of the same name
# (case-insensitive, e.g. its $roles) shadow a plainly named fixture variable.
# Rebuilt before every case, because the PATCH mock writes into the rules.
function Reset-Fixture {
    $global:FixtureContexts = @(
        @{ id = 'c2'; displayName = 'Tier 1 activation'; isAvailable = $true }
        @{ id = 'c1'; displayName = 'Tier 0 activation'; isAvailable = $true }
        @{ id = 'c3'; displayName = 'Draft context';     isAvailable = $false }
    )
    $global:FixtureCaPolicies = @(
        @{ displayName = 'CA100 - T0 activation';  state = 'enabled';  conditions = @{ applications = @{ includeAuthenticationContextClassReferences = @('c1') } } }
        @{ displayName = 'CA101 - T1 report-only'; state = 'enabledForReportingButNotEnforced'; conditions = @{ applications = @{ includeAuthenticationContextClassReferences = @('c2') } } }
        @{ displayName = 'CA102 - T1 disabled';    state = 'disabled'; conditions = @{ applications = @{ includeAuthenticationContextClassReferences = @('c2') } } }
        @{ displayName = 'CA001 - all users MFA';  state = 'enabled';  conditions = @{ applications = @{ includeAuthenticationContextClassReferences = @() } } }
    )
    # Listed unsorted: the script sorts by name. Global Reader has no PIM policy assignment.
    $global:FixtureRoleDefinitions = @(
        @{ id = 'role-grp';  displayName = 'Groups Administrator';      isBuiltIn = $true }
        @{ id = 'role-app';  displayName = 'Application Administrator'; isBuiltIn = $true }
        @{ id = 'role-read'; displayName = 'Global Reader';             isBuiltIn = $true }
        @{ id = 'role-cust'; displayName = 'Custom Helpdesk';           isBuiltIn = $false }
        @{ id = 'role-bill'; displayName = 'Billing Administrator';     isBuiltIn = $true }
    )
    $global:FixturePolicies = @{
        'pol-app'  = New-Rules @('MultiFactorAuthentication', 'Justification', 'Ticketing')
        'pol-bill' = New-Rules @('Justification') $true 'c1'
        'pol-cust' = New-Rules @('Justification') $true 'c2'
        'pol-grp'  = New-Rules @('MultiFactorAuthentication')
    }
    $global:FixtureContextTenant = $TENANT
    # "policy/rule" patterns (-like): PATCHes that Graph refuses, or accepts without the
    # change showing in the read-back.
    $global:FixtureDeny = $null
    $global:FixtureNoLand = $null
    $global:FixtureNoP2 = $false
    $global:FixtureOnApply = $null
}

# One role policy assignment, as the $expand=policy($expand=rules) read returns it.
function New-Assignment {
    param([string]$RoleId, [string]$PolicyId)
    return @{ policyId = $PolicyId; roleDefinitionId = $RoleId; policy = @{ id = $PolicyId; rules = $global:FixturePolicies[$PolicyId] } }
}

$global:Patches = [System.Collections.Generic.List[object]]::new()
$global:Answers = [System.Collections.Generic.Queue[string]]::new()

# Mocks: no module load and no sign-in; reads answer from the fixture, writes are recorded.
function Import-Module { }
function Connect-MgGraph { }
function Get-MgContext { [pscustomobject]@{ TenantId = $global:FixtureContextTenant; Account = 'pra@contoso.com' } }
function Read-Host {
    # Advanced, like the real cmdlet: a prompt that parses into several arguments is refused, not swallowed.
    [CmdletBinding()]
    param([Parameter(Position = 0)][string]$Prompt)
    $global:Prompts.Add($Prompt)
    # Lets a case change the tenant between planning and writing, as a colleague in the portal would.
    if ($Prompt -match 'Type APPLY' -and $global:FixtureOnApply) { & $global:FixtureOnApply }
    # An empty queue answers Enter, which every prompt treats as cancel — no test can hang.
    if ($global:Answers.Count -eq 0) { return '' }
    return $global:Answers.Dequeue()
}
function Invoke-MgGraphRequest {
    param([string]$Method, [string]$Uri, $Body, [string]$ContentType)
    if ($Method -eq 'PATCH') {
        if ($Uri -notmatch '^/v1\.0/policies/roleManagementPolicies/([^/]+)/rules/([^/]+)$') { throw "Unexpected PATCH $Uri" }
        $policyId, $ruleId = $Matches[1], $Matches[2]
        if ($global:FixtureDeny -and "$policyId/$ruleId" -like $global:FixtureDeny) {
            throw (graphError 403 'Authorization_RequestDenied' 'Insufficient privileges to complete the operation.')
        }
        $sent = $Body | ConvertFrom-Json
        # Graph refuses a context while MFA is set, and MFA while a context is set: 400
        # MfaAndAcrsConflict (both directions verified live, 2026-11-10).
        $current = $global:FixturePolicies[$policyId]
        $contextOn = (@($current | Where-Object { $_.id -eq 'AuthenticationContext_EndUser_Assignment' })[0]).isEnabled -eq $true
        $mfaOn = 'MultiFactorAuthentication' -in @((@($current | Where-Object { $_.id -eq 'Enablement_EndUser_Assignment' })[0]).enabledRules)
        if (($ruleId -like 'AuthenticationContext*' -and $sent.isEnabled -eq $true -and $mfaOn) -or
            ($ruleId -like 'Enablement*' -and 'MultiFactorAuthentication' -in @($sent.enabledRules) -and $contextOn)) {
            throw (graphError 400 'MfaAndAcrsConflict' 'The Mfa and Acrs policy settings cannot be enabled simultaneously.')
        }
        $global:Patches.Add([pscustomobject]@{ Policy = $policyId; Rule = $ruleId; Body = $sent })
        if ($global:FixtureNoLand -and "$policyId/$ruleId" -like $global:FixtureNoLand) { return }
        # Lands like Graph would, so the read-back sees it.
        $rule = @($global:FixturePolicies[$policyId] | Where-Object { $_.id -eq $ruleId })[0]
        foreach ($p in $sent.PSObject.Properties) { if ($p.Name -notin '@odata.type', 'id', 'target') { $rule[$p.Name] = $p.Value } }
        return
    }
    switch -Regex ($Uri) {
        '^/v1\.0/policies/roleManagementPolicies/([^/]+)/rules$' { return @{ value = $global:FixturePolicies[$Matches[1]] } }
        '^/v1\.0/policies/roleManagementPolicyAssignments\?' {
            if ($global:FixtureNoP2) { throw (graphError 400 'AadPremiumLicenseRequired' 'The tenant needs an AAD Premium 2 license.') }
            # Two pages, so the read has to follow @odata.nextLink.
            if ($Uri -match 'skiptoken') { return @{ value = @((New-Assignment 'role-grp' 'pol-grp')) } }
            return @{
                value = @((New-Assignment 'role-app' 'pol-app'), (New-Assignment 'role-bill' 'pol-bill'), (New-Assignment 'role-cust' 'pol-cust'))
                '@odata.nextLink' = '/v1.0/policies/roleManagementPolicyAssignments?$skiptoken=page2'
            }
        }
        '^/v1\.0/roleManagement/directory/roleDefinitions' { return @{ value = $global:FixtureRoleDefinitions } }
        '^/v1\.0/identity/conditionalAccess/authenticationContextClassReferences$' { return @{ value = $global:FixtureContexts } }
        '^/v1\.0/identity/conditionalAccess/policies$' { return @{ value = $global:FixtureCaPolicies } }
    }
    throw "Unexpected GET $Uri"
}

# Runs the script once with fresh bookkeeping and the given answers. Returns the thrown
# message, or $null; host lines land in $global:Output, result rows in $global:Rows.
function Invoke-Run {
    param([string[]]$Reply = @(), [hashtable]$Params = @{})
    $global:Patches.Clear()
    $global:Answers.Clear()
    foreach ($line in $Reply) { $global:Answers.Enqueue($line) }
    $global:Output = [System.Collections.Generic.List[string]]::new()
    $global:Prompts = [System.Collections.Generic.List[string]]::new()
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

# "policy/rule" of the PATCHes sent, in order, for compact assertions.
function Get-Sent { return (@($global:Patches | ForEach-Object { "$($_.Policy)/$($_.Rule -replace '_EndUser_Assignment$', '')" }) -join ', ') }

# The body of the PATCH sent to one rule of one policy.
function Get-Body {
    param([string]$PolicyId, [string]$RuleId)
    return @($global:Patches | Where-Object { $_.Policy -eq $PolicyId -and $_.Rule -eq $RuleId })[0].Body
}

$C1 = 'c1 · Tier 0 activation'
$C2 = 'c2 · Tier 1 activation'

# "Role=Result:After" of every result row, for compact assertions.
function Get-RowSummary { return (@($global:Rows | ForEach-Object { "$($_.Role)=$($_.Result):$($_.After)" }) -join ', ') }

Write-Host 'role list, targets, plan and writes'
Reset-Fixture
$err = Invoke-Run -Reply @('4', '1', 'all', '', 'APPLY')
$text = $global:Output -join "`n"
Assert-True ($null -eq $err) "runs without error (got: $err)"
Assert-True ($text.IndexOf('Directory roles and what') -lt $text.IndexOf('Targets: what activation')) 'the role list comes before the targets'
Assert-True ($text -match '\[  1\]\s+Application Administrator\s+built-in\s+MFA' -and $text -match '\[  5\]\s+Groups Administrator\s+built-in\s+MFA') 'roles are sorted by name, the second PIM page included'
Assert-True ($text -match "Billing Administrator\s+built-in\s+$C1") 'a role on a context shows its id and name'
Assert-True ($text -match "Custom Helpdesk\s+custom\s+$C2 \(not enforced: no enabled CA policy\)") 'a role on a context without an enabled CA policy is marked as not enforced'
Assert-True ($text -notmatch "Billing Administrator\s+built-in\s+$C1 \(not enforced") 'a role on an enforced context is not'
Assert-True ($text -match 'Global Reader\s+built-in\s+no PIM policy') 'a role without a policy assignment reads "no PIM policy"'
Assert-True ($text -match '\[ 1\]\s+c1\s+Tier 0 activation') 'a context with an enabled CA policy is numbered'
Assert-True ($text -match '\s{8}c2\s+Tier 1 activation\s+no enabled Conditional Access policy') 'a context with only report-only and disabled policies cannot be chosen'
Assert-True ($text -match '\s{8}c3\s+Draft context\s+not published to apps') 'an unpublished context cannot be chosen'
Assert-True ($text -match 'CA policy: CA100 - T0 activation \(enabled\)' -and $text -match 'CA policy: CA101 - T1 report-only \(report-only\)' -and $text -match 'CA policy: CA102 - T1 disabled \(disabled\)' -and $text -notmatch 'CA001') 'each context lists the CA policies that include it, with their state'
Assert-True (@($global:Output | Where-Object { $_ -match 'no re-prompt within the session: no enabled policy sets sign-in frequency' }).Count -eq @($global:Output | Where-Object { $_ -match '^Targets:' }).Count -and $text -match 'CA policy: CA100 - T0 activation \(enabled\)\n\s+no re-prompt within the session') 'only the choosable context without sign-in frequency "Every time" is marked, once per target list (c1; c2 and c3 cannot be chosen)'
Assert-True ($text -match '\[ 2\]\s+MFA\s+PIM''s own' -and $text -match '\[ 3\]\s+none\s') 'MFA and none follow the contexts'
Assert-True ($text -match "Not understood: '4'") 'a number past the targets is refused'
Assert-True ($text -match "Application Administrator .*→ $C1") 'the second round shows what is planned so far'
Assert-True ($text -match 'Role\s+Today\s+Planned\s+Note') 'the plan has a header row'
Assert-True ($text -match "Billing Administrator\s+$C1\s+$C1\s+already set") 'the plan marks the role already in its target state'
Assert-True ($text -match "Custom Helpdesk\s+$C2\s+$C1\s+not enforced today: no enabled CA policy") 'the plan shows a replaced context by both names, with the note'
Assert-True ($text -match 'Global Reader\s+no PIM policy\s+skip') 'the plan skips the role without a PIM policy'
Assert-True ($text -match 'Conditional Access Administrators and Security Administrators' -and $text -match "enforce $C1," -and $text -match 'permanently active' -and $text -match 'Activations started before') 'the warnings name the context before the confirmation'
$expected = 'pol-app/Enablement, pol-app/AuthenticationContext, pol-cust/AuthenticationContext, pol-grp/Enablement, pol-grp/AuthenticationContext'
Assert-True ((Get-Sent) -eq $expected) "MFA leaves before the context comes; nothing for the role already set (got: $(Get-Sent))"
$appContext = Get-Body 'pol-app' 'AuthenticationContext_EndUser_Assignment'
Assert-True ($appContext.isEnabled -eq $true -and $appContext.claimValue -eq 'c1') 'the context rule is enabled with c1'
Assert-True ($appContext.'@odata.type' -match 'AuthenticationContextRule' -and $appContext.id -eq 'AuthenticationContext_EndUser_Assignment' -and $appContext.target.level -eq 'Assignment' -and @($appContext.target.operations) -contains 'all') 'the PATCH carries @odata.type, id and target as read back'
Assert-True ((@((Get-Body 'pol-app' 'Enablement_EndUser_Assignment').enabledRules) -join ',') -eq 'Justification,Ticketing') 'enabledRules keeps Justification and Ticketing and loses only MFA'
$grpRules = (Get-Body 'pol-grp' 'Enablement_EndUser_Assignment').enabledRules
Assert-True ($null -ne $grpRules -and @($grpRules).Count -eq 0) "MFA as the only entry leaves an empty list, not a missing one (got: $($grpRules | ConvertTo-Json -Compress))"
Assert-True (-not @($global:Patches | Where-Object { $_.Rule -like 'Expiration*' })) 'no other rule is touched'
Assert-True ((Get-RowSummary) -eq "Application Administrator=Set:$C1, Custom Helpdesk=Set:$C1, Groups Administrator=Set:$C1") "one row per written role, read back with the context (got: $(Get-RowSummary))"
Assert-True (@($global:Rows)[0].Before -eq 'MFA' -and @($global:Rows)[1].Before -eq $C2) 'Before records the old requirement in the same words'

Write-Host 'sign-in frequency on the enforcing policy'
Reset-Fixture
$global:FixtureCaPolicies[0].sessionControls = @{ signInFrequency = @{ isEnabled = $true; frequencyInterval = 'timeBased'; type = 'hours'; value = 4 } }
$null = Invoke-Run -Reply @('')
Assert-True (($global:Output -join "`n") -match 'no re-prompt within the session: no enabled policy') 'a time-based sign-in frequency still gets the note'
Reset-Fixture
$global:FixtureCaPolicies += @{ displayName = 'CA103 - T0 every time'; state = 'enabled'; sessionControls = @{ signInFrequency = @{ isEnabled = $true; frequencyInterval = 'everyTime'; authenticationType = 'primaryAndSecondaryAuthentication' } }; conditions = @{ applications = @{ includeAuthenticationContextClassReferences = @('c1') } } }
$null = Invoke-Run -Reply @('')
Assert-True (($global:Output -join "`n") -notmatch 'no re-prompt within the session: no enabled policy') 'one enabled policy with "Every time" on the context is enough'
Reset-Fixture
$global:FixtureCaPolicies += @{ displayName = 'CA104 - T0 every time, off'; state = 'disabled'; sessionControls = @{ signInFrequency = @{ isEnabled = $true; frequencyInterval = 'everyTime' } }; conditions = @{ applications = @{ includeAuthenticationContextClassReferences = @('c1') } } }
$null = Invoke-Run -Reply @('')
Assert-True (($global:Output -join "`n") -match 'no re-prompt within the session: no enabled policy') 'a disabled policy with "Every time" does not count'

Write-Host 'selection and idempotency'
Reset-Fixture
$null = Invoke-Run -Reply @('1', 'x', '0', '6', '1,3', '', 'APPLY')
Assert-True ((Get-Sent) -eq 'pol-app/Enablement, pol-app/AuthenticationContext, pol-cust/AuthenticationContext') "'x', '0' and '6' of 5 ask again, then '1,3' picks exactly those (got: $(Get-Sent))"
Reset-Fixture
$null = Invoke-Run -Reply @('1', '2', '', 'APPLY')
Assert-True ($global:Patches.Count -eq 0 -and ($global:Output -join "`n") -match 'Nothing left to change') "a role already set is not written (got: $(Get-Sent))"

Write-Host 'several targets in one run'
Reset-Fixture
$null = Invoke-Run -Reply @('1', '1,5', '2', '3', '3', '5', '', 'APPLY')
$text = $global:Output -join "`n"
$expected = 'pol-app/Enablement, pol-app/AuthenticationContext, pol-cust/AuthenticationContext, pol-cust/Enablement, pol-grp/Enablement'
Assert-True ((Get-Sent) -eq $expected) "c1, MFA and none in one run; the context goes off before MFA comes (got: $(Get-Sent))"
$custContext = Get-Body 'pol-cust' 'AuthenticationContext_EndUser_Assignment'
Assert-True ($custContext.isEnabled -eq $false -and $null -eq $custContext.claimValue) 'switching to MFA disables the context with an empty claim value'
Assert-True ((@((Get-Body 'pol-cust' 'Enablement_EndUser_Assignment').enabledRules) -join ',') -eq 'Justification,MultiFactorAuthentication') 'MFA is added and Justification kept'
Assert-True ((Get-RowSummary) -eq "Application Administrator=Set:$C1, Custom Helpdesk=Set:MFA, Groups Administrator=Set:none") "each role reads back its own target (got: $(Get-RowSummary))"
Assert-True (-not (@($global:Rows)[2].Detail)) 'a role set to none on purpose is not reported as left with neither'
Assert-True ($text -match "Groups Administrator\s+MFA\s+none\s+activation without MFA or context; changed from $C1") 'the later round wins, and the plan marks none and what it replaced'
Assert-True ($text -match "Groups Administrator .*→ none \(changed from $C1\)") 'the role list marks the change too'
Assert-True ($text -match '1 role\(s\) will be activatable without MFA or an authentication context') 'the confirmation counts the roles left without either'
$applyPrompts = @($global:Prompts | Where-Object { $_ -match 'Type APPLY' })
Assert-True ($applyPrompts.Count -eq 1 -and $applyPrompts[0] -match 'activation of 3 role\(s\)') "one APPLY covers every round (got: $($applyPrompts -join ' | '))"
Reset-Fixture
$null = Invoke-Run -Reply @('3', '5', '', 'APPLY')
Assert-True ((Get-Sent) -eq 'pol-grp/Enablement' -and ($global:Output -join "`n") -notmatch 'Conditional Access Administrators') "without a context target the CA administrators note is left out (got: $(Get-Sent))"
Reset-Fixture
$global:FixturePolicies['pol-grp'] = New-Rules @()
$null = Invoke-Run -Reply @('2', '5', '', 'APPLY')
$grpRules = (Get-Body 'pol-grp' 'Enablement_EndUser_Assignment').enabledRules
Assert-True ($grpRules -is [array] -and (@($grpRules) -join ',') -eq 'MultiFactorAuthentication') "MFA into an empty list is sent as a list (got: $($grpRules | ConvertTo-Json -Compress))"

Reset-Fixture
$null = Invoke-Run -Reply @('3', '2', '', 'APPLY')
Assert-True ((Get-Sent) -eq 'pol-bill/AuthenticationContext' -and @($global:Rows)[0].After -eq 'none') "a role on a context goes to none with only the context switched off (got: $(Get-Sent))"
$billContext = Get-Body 'pol-bill' 'AuthenticationContext_EndUser_Assignment'
Assert-True ($billContext.isEnabled -eq $false -and $null -eq $billContext.claimValue) 'with isEnabled false and an empty claim value'
Reset-Fixture
$null = Invoke-Run -Reply @('1', '1', '2', '1', '', 'APPLY')
Assert-True (($global:Output -join "`n") -match "Application Administrator\s+MFA\s+MFA\s+already set; changed from $C1") 'an already-set role still says which planned target it replaced'

Reset-Fixture
# New rule objects, as a fresh Graph read would return them, with Ticketing added meanwhile.
$global:FixtureOnApply = { $global:FixturePolicies['pol-grp'] = New-Rules @('MultiFactorAuthentication', 'Ticketing') }
$null = Invoke-Run -Reply @('1', '5', '', 'APPLY')
Assert-True ((@((Get-Body 'pol-grp' 'Enablement_EndUser_Assignment').enabledRules) -join ',') -eq 'Ticketing') "a change made between planning and APPLY is kept (got: $((Get-Body 'pol-grp' 'Enablement_EndUser_Assignment').enabledRules -join ','))"

Write-Host 'Enter on the prompts'
Reset-Fixture
$err = Invoke-Run -Reply @()
Assert-True ($null -eq $err -and $global:Patches.Count -eq 0 -and ($global:Output -join "`n") -match 'Cancelled — nothing was changed') "Enter at the first target prompt cancels quietly (got: $err)"
Reset-Fixture
$null = Invoke-Run -Reply @('1', '1', '2', '', '', 'APPLY')
Assert-True ((Get-Sent) -eq 'pol-app/Enablement, pol-app/AuthenticationContext') "Enter at a role prompt drops that round only (got: $(Get-Sent))"
Reset-Fixture
$null = Invoke-Run -Reply @('1', '', '', 'APPLY')
Assert-True ($global:Patches.Count -eq 0 -and ($global:Output -join "`n") -match 'Cancelled — nothing was changed' -and $global:Prompts[2] -match 'Enter = cancel') 'after a dropped round with nothing planned, Enter still cancels'
Reset-Fixture
$null = Invoke-Run -Reply @('1', '1', '', 'APPLY')
Assert-True ($global:Prompts[2] -match 'Enter = done') 'once something is planned, Enter ends the rounds'

Write-Host 'nothing written without consent'
Reset-Fixture
$null = Invoke-Run -Reply @('1', 'all', '') -Params @{ WhatIf = $true }
Assert-True ($global:Patches.Count -eq 0) "-WhatIf writes nothing (got: $(Get-Sent))"
Assert-True (($global:Output -join "`n") -notmatch 'Aborted') '-WhatIf goes on to the changes without asking for APPLY'
$null = Invoke-Run -Reply @('1', 'all', '', 'apply')
Assert-True ($global:Patches.Count -eq 0 -and ($global:Output -join "`n") -match 'Aborted') "anything but APPLY writes nothing (got: $(Get-Sent))"

Write-Host 'refused writes and rollback'
Reset-Fixture
$global:FixtureDeny = 'pol-app/*'
$null = Invoke-Run -Reply @('1', 'all', '', 'APPLY')
$app = @($global:Rows)[0]
Assert-True ($app.Result -eq 'Failed' -and $app.Detail -match 'Privileged Role Administrator' -and $app.After -eq 'MFA') "a 403 is reported with the role hint, and the role keeps MFA (got: $($app.Result) $($app.After) $($app.Detail))"
Assert-True ((Get-Sent) -eq 'pol-cust/AuthenticationContext, pol-grp/Enablement, pol-grp/AuthenticationContext') "the next roles are still written (got: $(Get-Sent))"
Assert-True (($global:Output -join "`n") -match 'Application Administrator: .*Privileged Role Administrator') 'the full reason is printed as a warning, not only in the cut-off table'
Assert-True (($global:Output -join "`n") -match 'Result: 2 set, 1 failed') 'the summary counts both'
Reset-Fixture
$global:FixtureDeny = 'pol-app/AuthenticationContext_EndUser_Assignment'
$null = Invoke-Run -Reply @('1', '1', '', 'APPLY')
$app = @($global:Rows)[0]
Assert-True ((Get-Sent) -eq 'pol-app/Enablement, pol-app/Enablement') "a refused context puts MFA back at once (got: $(Get-Sent))"
Assert-True ((@($global:Patches[1].Body.enabledRules) -join ',') -eq 'MultiFactorAuthentication,Justification,Ticketing') 'the rollback sends the list as it was'
Assert-True ($app.Result -eq 'Failed' -and $app.After -eq 'MFA' -and $app.Detail -match 'Privileged Role Administrator') "the row reads Failed with the role kept on MFA (got: $($app.Result) $($app.After) $($app.Detail))"
Reset-Fixture
$global:FixtureDeny = 'pol-cust/Enablement_EndUser_Assignment'
$null = Invoke-Run -Reply @('2', '3', '', 'APPLY')
$cust = @($global:Rows)[0]
Assert-True ((Get-Sent) -eq 'pol-cust/AuthenticationContext, pol-cust/AuthenticationContext') "a refused MFA puts the old context back at once (got: $(Get-Sent))"
$back = $global:Patches[1].Body
Assert-True ($back.isEnabled -eq $true -and $back.claimValue -eq 'c2') 'the rollback restores c2'
Assert-True ($cust.Result -eq 'Failed' -and $cust.After -eq $C2) "the row reads Failed with the role kept on c2 (got: $($cust.Result) $($cust.After))"

Write-Host 'unconfirmed writes and a missing rule'
Reset-Fixture
$global:FixtureNoLand = 'pol-grp/AuthenticationContext_EndUser_Assignment'
$null = Invoke-Run -Reply @('1', '5', '', 'APPLY')
$grp = @($global:Rows)[0]
Assert-True ($grp.Result -eq 'Failed' -and $grp.After -eq 'none' -and $grp.Detail -match "Read back as 'none'") "a change the read-back does not show reads Failed (got: $($grp.Result) $($grp.After) $($grp.Detail))"
Assert-True ($grp.Detail -match '^Role has neither MFA nor an authentication context') "a role left with neither says so first (got: $($grp.Detail))"
Reset-Fixture
$global:FixturePolicies['pol-grp'] = @(New-Rules @('MultiFactorAuthentication') | Where-Object { $_.id -ne 'AuthenticationContext_EndUser_Assignment' })
$null = Invoke-Run -Reply @('1', '5', '', 'APPLY')
$grp = @($global:Rows)[0]
Assert-True ($global:Patches.Count -eq 0 -and $grp.Result -eq 'Failed' -and $grp.Detail -match 'no AuthenticationContext_EndUser_Assignment rule') "a policy without the context rule is not PATCHed and says why (got: $($grp.Result) $($grp.Detail))"

Write-Host 'no context to choose'
Reset-Fixture
$global:FixtureContexts = @($global:FixtureContexts | Where-Object { $_.id -eq 'c3' })
$err = Invoke-Run -Reply @('1', '3', '', 'APPLY')
$text = $global:Output -join "`n"
Assert-True ($null -eq $err -and $text -match 'No authentication context can be chosen' -and $text -match '\[ 1\]\s+MFA' -and $text -match '\[ 2\]\s+none') "the run goes on with MFA and none only (got: $err)"
Assert-True ($text -match 'Custom Helpdesk\s+custom\s+c2 \(not enforced') 'a context the tenant no longer has is shown by its id'
Assert-True ((Get-Sent) -eq 'pol-cust/AuthenticationContext, pol-cust/Enablement' -and @($global:Rows)[0].After -eq 'MFA') "and a role on it moves to MFA (got: $(Get-Sent))"

Write-Host 'guards'
Reset-Fixture
$global:FixtureNoP2 = $true
$err = Invoke-Run -Reply @('1', 'all', '', 'APPLY')
Assert-True ($err -match 'Entra ID P2' -and $global:Patches.Count -eq 0 -and $global:Answers.Count -eq 4) "AadPremiumLicenseRequired stops before any question (got: $err)"
Reset-Fixture
$global:FixtureContextTenant = '22222222-2222-2222-2222-222222222222'
$err = Invoke-Run -Reply @('1', 'all', '', 'APPLY')
Assert-True ($err -match "Connected to tenant '22222222" -and $global:Patches.Count -eq 0) "a session in another tenant is refused (got: $err)"

Write-Host ""
if ($script:Failures -gt 0) {
    Write-Host "$($script:Failures) assertion(s) failed" -ForegroundColor Red
    exit 1
}
Write-Host "Set-EntraRoleAuthenticationContext.ps1: all assertions passed" -ForegroundColor Green

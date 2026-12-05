<#
.SYNOPSIS
    Sets what the PIM activation of one, several or all Entra roles requires: a Conditional
    Access authentication context, PIM's own MFA, or nothing.

.DESCRIPTION
    PIM's "Azure MFA" on activation does not ask again when the admin already did MFA earlier
    in the session. An authentication context hands the activation to Conditional Access, and
    the policy that enforces the context decides. Its grant controls alone (an authentication
    strength such as phishing-resistant MFA) are met by a session that already used such a
    method, so they do not prompt either. Only the session control sign-in frequency "Every
    time" forces a new sign-in on activation; Microsoft documents a 5-minute clock skew and a
    10-minute window in which further activations do not ask again.

    The script first lists every directory role, built-in and custom, with what its activation
    requires today: none, MFA, an authentication context (id and name), or no PIM policy.

    Then it lists the targets: every authentication context of the tenant with the Conditional
    Access policies that include it and their state, followed by MFA and none. A context can be
    chosen only when it is published to apps and at least one enabled policy includes it:
    report-only and disabled policies do not count, as PIM would then let activations through
    without any requirement. A choosable context that no enabled policy gives sign-in frequency
    "Every time" is marked: it can still be chosen, but it will not prompt within a session.
    MFA and none can always be chosen. It never creates a context or a policy.

    You work in rounds: pick a target, pick the roles for it, then the next target (Enter when
    done). A role picked again in a later round takes the later target. One plan covers every
    round, and the script changes the roles only after you type APPLY.

    Per role only the rule AuthenticationContext_EndUser_Assignment and the entry
    MultiFactorAuthentication in enabledRules of Enablement_EndUser_Assignment change.
    Justification, ticketing and every other rule stay as they are. Graph refuses a context
    while MFA is set and MFA while a context is set (verified live 2026-11-10), so the script
    removes MFA before it sets a context and disables the context before it adds MFA; if the
    second step fails, the first is undone at once. A role already in its target state is
    shown as "already set" and not written, so running the script again changes nothing.

    To follow IDemFlow's tier best practices (docs/eam/README.md), pick one context for the
    T0 roles and another for the T1 roles, in two rounds of the same run.

.PARAMETER TenantId
    Tenant ID (GUID) to sign in to.

.EXAMPLE
    ./Set-EntraRoleAuthenticationContext.ps1 -TenantId 00000000-0000-0000-0000-000000000000 -WhatIf
    Walks through the same choices and shows what would change, changing nothing.

.EXAMPLE
    ./Set-EntraRoleAuthenticationContext.ps1 -TenantId 00000000-0000-0000-0000-000000000000 | Export-Csv activation-requirement.csv
    Changes the chosen roles and keeps one row per changed role: before, after, result. Roles
    already set or without a PIM policy are listed in the plan only.

.NOTES
    Needs Microsoft Entra ID P2 (PIM) and an active Privileged Role Administrator or Global
    Administrator role for the writes.
    Delegated Graph permissions: RoleManagementPolicy.ReadWrite.Directory,
    AuthenticationContext.Read.All, Policy.Read.All.
#>
[CmdletBinding(SupportsShouldProcess)]
param(
    # A GUID, not a domain name: the signed-in session is checked against it before anything is read.
    [Parameter(Mandatory)][guid]$TenantId
)

$ErrorActionPreference = 'Stop'

Import-Module Microsoft.Graph.Authentication -ErrorAction Stop
Connect-MgGraph -TenantId $TenantId -Scopes 'RoleManagementPolicy.ReadWrite.Directory', 'AuthenticationContext.Read.All', 'Policy.Read.All' -NoWelcome
if ((Get-MgContext).TenantId -ne "$TenantId") {
    throw "Connected to tenant '$((Get-MgContext).TenantId)', not '$TenantId'. Run Disconnect-MgGraph and try again."
}
# Said before the first prompt: a missing role otherwise shows only as failed writes after APPLY.
Write-Host "Signed in as $((Get-MgContext).Account). Changing PIM role settings needs an active Privileged Role Administrator or Global Administrator role."

# Graph's HTTP status, error code and message from an Invoke-MgGraphRequest failure.
# ErrorDetails.Message holds the whole HTTP trace; the JSON body follows the first blank line.
function Get-GraphError {
    param($ErrorRecord)
    $info = [pscustomobject]@{ Status = $null; Code = $null; Message = $ErrorRecord.Exception.Message }
    $response = $ErrorRecord.Exception.Response
    if ($response -and $response.StatusCode) { $info.Status = [int]$response.StatusCode }
    $raw = "$($ErrorRecord.ErrorDetails.Message)"
    $split = [regex]::Match($raw, '\r?\n\r?\n')
    $body = if ($split.Success) { $raw.Substring($split.Index + $split.Length) } else { $raw }
    try {
        $parsed = $body | ConvertFrom-Json
        if ($parsed.error) { $info.Code = $parsed.error.code; $info.Message = $parsed.error.message }
    } catch { }
    return $info
}

# Turns "1,3,5-7" or "all" into zero-based indexes, or $null when the answer is not understood.
function ConvertFrom-Selection {
    param([string]$Answer, [int]$Count)
    if ($Answer -eq 'all') { return ,@(0..($Count - 1)) }
    $picked = [System.Collections.Generic.SortedSet[int]]::new()
    foreach ($part in @($Answer -split '[,\s]+' | Where-Object { $_ })) {
        # Nine ASCII digits always fit [int]; \d would also take an over-long or non-Latin number.
        if ($part -notmatch '^([0-9]{1,9})(?:-([0-9]{1,9}))?$') { return $null }
        $from = [int]$Matches[1]
        $to = if ($Matches[2]) { [int]$Matches[2] } else { $from }
        if ($from -lt 1 -or $to -gt $Count -or $from -gt $to) { return $null }
        foreach ($n in $from..$to) { [void]$picked.Add($n - 1) }
    }
    if ($picked.Count -eq 0) { return $null }
    return ,@($picked)
}

# Every item of a Graph collection, following @odata.nextLink across pages.
function Get-GraphAll {
    param([string]$Uri)
    while ($Uri) {
        $page = Invoke-MgGraphRequest -Method GET -Uri $Uri
        $page.value
        $Uri = $page.'@odata.nextLink'
    }
}

# One rule of a PIM policy by its id, e.g. Enablement_EndUser_Assignment.
function Get-Rule {
    param($Rules, [string]$Id)
    return @($Rules | Where-Object { $_.id -eq $Id })[0]
}

# "c1 · Tier 0 activation", or the id alone for a context the tenant no longer has.
function Get-ContextLabel {
    param([string]$ContextId)
    $name = $script:contextNames[$ContextId]
    if ($name) { return "$ContextId · $name" }
    return $ContextId
}

# What a role's activation requires, in absolute words: none, MFA, a context, or no PIM policy.
# The same words name the targets, so a role is in its target state when the two are equal.
# $Rules is $null for a role without a PIM policy assignment.
function Get-Requirement {
    param($Rules)
    if ($null -eq $Rules) { return 'no PIM policy' }
    $context = Get-Rule $Rules 'AuthenticationContext_EndUser_Assignment'
    $mfa = 'MultiFactorAuthentication' -in @((Get-Rule $Rules 'Enablement_EndUser_Assignment').enabledRules)
    if ($context.isEnabled -eq $true) {
        $label = Get-ContextLabel $context.claimValue
        if ($mfa) { $label += ' + MFA' }
        return $label
    }
    if ($mfa) { return 'MFA' }
    return 'none'
}

# A role on a context that no enabled CA policy includes looks protected but is not: PIM then
# lets the activation through without any requirement. Display only; the labels stay as they are.
function Get-EnforcementNote {
    param($Rules)
    $context = Get-Rule $Rules 'AuthenticationContext_EndUser_Assignment'
    if ($context.isEnabled -eq $true -and $context.claimValue -notin $script:enforcedContexts) { return ' (not enforced: no enabled CA policy)' }
    return ''
}

# PATCHes one rule of a PIM policy: its @odata.type, id and target as read back, plus the changes.
function Send-RuleUpdate {
    param([string]$PolicyId, $Rule, [hashtable]$Changes)
    $body = @{ '@odata.type' = $Rule.'@odata.type'; id = $Rule.id; target = $Rule.target } + $Changes
    Invoke-MgGraphRequest -Method PATCH -Uri "/v1.0/policies/roleManagementPolicies/$PolicyId/rules/$($Rule.id)" `
        -Body ($body | ConvertTo-Json -Depth 10) -ContentType 'application/json' | Out-Null
}

# Moves one role's activation requirement to the target. Graph refuses a context while MFA is
# in enabledRules, so the step that clears the old requirement goes first; when the step that
# sets the new one fails, the old one is put back at once so the role is not left with neither.
# A rollback that fails too is not raised: the read-back after this call reports the state.
# Rules already right are not sent. Every other entry of enabledRules is sent back unchanged.
function Set-RoleActivation {
    param([string]$PolicyId, $Rules, $Target)
    $context = Get-Rule $Rules 'AuthenticationContext_EndUser_Assignment'
    if (-not $context) { throw "The role's PIM policy has no AuthenticationContext_EndUser_Assignment rule." }
    $enablement = Get-Rule $Rules 'Enablement_EndUser_Assignment'
    if (-not $enablement) { throw "The role's PIM policy has no Enablement_EndUser_Assignment rule." }
    # Where-Object drops a $null list instead of turning it into one $null entry.
    $current = @($enablement.enabledRules | Where-Object { $_ })
    $hasMfa = 'MultiFactorAuthentication' -in $current
    $withoutMfa = @($current | Where-Object { $_ -ne 'MultiFactorAuthentication' })
    # Kept apart from the rule object, so the rollback sends the value as it was before any write.
    $contextOn = $context.isEnabled -eq $true
    $previousClaim = $context.claimValue
    $contextOff = @{ isEnabled = $false; claimValue = $null }

    switch ($Target.Kind) {
        'context' {
            if ($hasMfa) { Send-RuleUpdate $PolicyId $enablement @{ enabledRules = $withoutMfa } }
            if (-not ($contextOn -and $previousClaim -eq $Target.ContextId)) {
                try {
                    Send-RuleUpdate $PolicyId $context @{ isEnabled = $true; claimValue = $Target.ContextId }
                } catch {
                    if ($hasMfa) { try { Send-RuleUpdate $PolicyId $enablement @{ enabledRules = $current } } catch { } }
                    throw
                }
            }
        }
        'mfa' {
            if ($contextOn) { Send-RuleUpdate $PolicyId $context $contextOff }
            if (-not $hasMfa) {
                try {
                    Send-RuleUpdate $PolicyId $enablement @{ enabledRules = @($current + 'MultiFactorAuthentication') }
                } catch {
                    if ($contextOn) { try { Send-RuleUpdate $PolicyId $context @{ isEnabled = $true; claimValue = $previousClaim } } catch { } }
                    throw
                }
            }
        }
        'none' {
            if ($hasMfa) { Send-RuleUpdate $PolicyId $enablement @{ enabledRules = $withoutMfa } }
            if ($contextOn) { Send-RuleUpdate $PolicyId $context $contextOff }
        }
    }
}

# ── 1. PIM policies and roles ────────────────────────────────────────────────

# Read first, so a tenant without P2 stops before any question is asked.
try {
    $assignments = @(Get-GraphAll '/v1.0/policies/roleManagementPolicyAssignments?$filter=scopeId eq ''/'' and scopeType eq ''DirectoryRole''&$expand=policy($expand=rules)')
} catch {
    if ((Get-GraphError $_).Code -eq 'AadPremiumLicenseRequired') {
        throw 'PIM role settings need Microsoft Entra ID P2, which this tenant does not have. Nothing was changed.'
    }
    throw
}
$policyByRole = @{}
foreach ($assignment in $assignments) { $policyByRole[$assignment.roleDefinitionId] = $assignment }

# Contexts are read before the roles are labelled, so every label carries the context's name.
$contexts = @(Get-GraphAll '/v1.0/identity/conditionalAccess/authenticationContextClassReferences' | Sort-Object { $_.id })
$contextNames = @{}
foreach ($context in $contexts) { $contextNames[$context.id] = $context.displayName }
$caPolicies = @(Get-GraphAll '/v1.0/identity/conditionalAccess/policies' | Sort-Object { $_.displayName })
$enforcedContexts = @($caPolicies | Where-Object { $_.state -eq 'enabled' } | ForEach-Object { $_.conditions.applications.includeAuthenticationContextClassReferences } | Where-Object { $_ } | Sort-Object -Unique)

$roles = @(Get-GraphAll '/v1.0/roleManagement/directory/roleDefinitions?$select=id,displayName,isBuiltIn' | Sort-Object { $_.displayName } | ForEach-Object {
    $assignment = $policyByRole[$_.id]
    $rules = if ($assignment) { @($assignment.policy.rules) } else { $null }
    [pscustomobject]@{
        Name     = $_.displayName
        Type     = if ($_.isBuiltIn) { 'built-in' } else { 'custom' }
        PolicyId = $assignment.policyId
        Rules    = $rules
        Before   = Get-Requirement $rules
        Target   = $null   # the target planned in this run
        Previous = $null   # the label of an earlier round's target this role was moved away from
    }
})

# ── 2. Targets ───────────────────────────────────────────────────────────────

# Contexts that can be chosen (published to apps, with an enabled CA policy), then MFA and none.
$targets = [System.Collections.Generic.List[object]]::new()
$contextLines = foreach ($context in $contexts) {
    $enforcing = @($caPolicies | Where-Object { @($_.conditions.applications.includeAuthenticationContextClassReferences) -contains $context.id })
    $reason = if ($context.isAvailable -ne $true) { 'not published to apps' }
              elseif (-not @($enforcing | Where-Object { $_.state -eq 'enabled' })) { 'no enabled Conditional Access policy' }
    if (-not $reason) { $targets.Add([pscustomobject]@{ Kind = 'context'; ContextId = $context.id; Label = Get-ContextLabel $context.id }) }
    # Conditional Access combines every enabled policy, so one with sign-in frequency "Every time" is enough.
    $reprompts = [bool]@($enforcing | Where-Object { $_.state -eq 'enabled' -and $_.sessionControls.signInFrequency.isEnabled -eq $true -and $_.sessionControls.signInFrequency.frequencyInterval -eq 'everyTime' })
    [pscustomobject]@{ Context = $context; Reason = $reason; Enforcing = $enforcing; Reprompts = $reprompts; Number = if (-not $reason) { $targets.Count } }
}
$choosableContexts = $targets.Count
$targets.Add([pscustomobject]@{ Kind = 'mfa'; ContextId = $null; Label = 'MFA' })
$targets.Add([pscustomobject]@{ Kind = 'none'; ContextId = $null; Label = 'none' })

# Prints the targets; called once per round so the numbers are on screen when asked for.
function Show-Targets {
    Write-Host ''
    Write-Host 'Targets: what activation should require' -ForegroundColor Cyan
    foreach ($line in $contextLines) {
        if ($line.Number) {
            Write-Host ('  [{0,2}]  {1,-5} {2}' -f $line.Number, $line.Context.id, $line.Context.displayName)
        } else {
            Write-Host ('        {0,-5} {1,-40} {2}' -f $line.Context.id, $line.Context.displayName, $line.Reason) -ForegroundColor DarkGray
        }
        # One labelled line per including policy, under the context's name, so its state reads as the policy's.
        foreach ($policy in $line.Enforcing) {
            $state = switch ($policy.state) { 'enabledForReportingButNotEnforced' { 'report-only' } default { $policy.state } }
            Write-Host ('              CA policy: {0} ({1})' -f $policy.displayName, $state) -ForegroundColor $(if ($policy.state -eq 'enabled' -and $line.Number) { 'Gray' } else { 'DarkGray' })
        }
        if ($line.Number -and -not $line.Reprompts) {
            Write-Host '              no re-prompt within the session: no enabled policy sets sign-in frequency "Every time"' -ForegroundColor Yellow
        }
    }
    if ($choosableContexts -eq 0) {
        Write-Host '  No authentication context can be chosen: each needs "Publish to apps" and an enabled Conditional Access policy that includes it. MFA and none remain.' -ForegroundColor Yellow
    }
    Write-Host ('  [{0,2}]  MFA   PIM''s own; no re-prompt within the session' -f ($targets.Count - 1))
    Write-Host ('  [{0,2}]  none  neither MFA nor an authentication context' -f $targets.Count)
}

# Prints every role with its current requirement and, once something is planned, its target.
function Show-Roles {
    Write-Host ''
    Write-Host 'Directory roles and what their activation requires today:' -ForegroundColor Cyan
    for ($i = 0; $i -lt $roles.Count; $i++) {
        $role = $roles[$i]
        $unenforced = Get-EnforcementNote $role.Rules
        $line = '  [{0,3}]  {1,-50} {2,-9} {3}{4}' -f ($i + 1), $role.Name, $role.Type, $role.Before, $unenforced
        if (-not $role.Target) { Write-Host $line -ForegroundColor $(if ($unenforced) { 'Yellow' } else { 'Gray' }); continue }
        $note = if ($role.Previous) { " (changed from $($role.Previous))" } else { '' }
        Write-Host ('{0,-110} → {1}{2}' -f $line, $role.Target.Label, $note) -ForegroundColor $(if ($role.Previous) { 'Yellow' } else { 'Gray' })
    }
}

# ── 3. Rounds: a target, then its roles ──────────────────────────────────────

while ($true) {
    # Enter cancels while nothing is planned, and ends the rounds once something is.
    $nothingPlanned = -not @($roles | Where-Object { $_.Target })
    Show-Roles
    Show-Targets
    $target = $null
    while (-not $target) {
        $prompt = if ($nothingPlanned) { 'Target number (Enter = cancel)' } else { 'Next target number (Enter = done)' }
        $answer = "$(Read-Host $prompt)".Trim()
        if (-not $answer) { break }
        $number = 0
        if ([int]::TryParse($answer, [ref]$number) -and $number -ge 1 -and $number -le $targets.Count) {
            $target = $targets[$number - 1]
        } else {
            Write-Host "  Not understood: '$answer' — expected a number from 1 to $($targets.Count)." -ForegroundColor Yellow
        }
    }
    if (-not $target) {
        if ($nothingPlanned) { Write-Host 'Cancelled — nothing was changed.' -ForegroundColor Yellow; return }
        break
    }

    $indexes = $null
    while ($null -eq $indexes) {
        # Built apart: "" nested inside "$(…)" splits into several arguments, which Read-Host refuses.
        $rolePrompt = "Roles for $($target.Label): numbers such as 1,3,5-7, or ""all"" (Enter = back)"
        $answer = "$(Read-Host $rolePrompt)".Trim()
        if (-not $answer) { break }
        $indexes = ConvertFrom-Selection $answer $roles.Count
        if ($null -eq $indexes) {
            Write-Host "  Not understood: '$answer' — expected numbers from 1 to $($roles.Count), ranges like 2-4, or all." -ForegroundColor Yellow
        }
    }
    # Enter drops only this round; earlier rounds stay planned.
    if ($null -eq $indexes) { continue }
    foreach ($index in $indexes) {
        $role = $roles[$index]
        # The later round wins; the plan says which target it replaced.
        if ($role.Target -and $role.Target.Label -ne $target.Label) { $role.Previous = $role.Target.Label }
        $role.Target = $target
    }
}

# ── 4. Plan and confirmation ─────────────────────────────────────────────────

$planned = @($roles | Where-Object { $_.Target })
Write-Host ''
Write-Host 'Planned changes:' -ForegroundColor Cyan
# One table row per role: today, planned, and the notes; each column takes its longest value's width.
$planRows = foreach ($role in $planned) {
    $notes = [System.Collections.Generic.List[string]]::new()
    $plannedCell = $role.Target.Label
    if ($null -eq $role.Rules) { $plannedCell = 'skip'; $color = 'Yellow' }
    elseif ($role.Before -eq $role.Target.Label) { $notes.Add('already set'); $color = 'DarkGray' }
    elseif ($role.Target.Kind -eq 'none') { $notes.Add('activation without MFA or context'); $color = 'Red' }
    else { $color = if ($role.Previous -or (Get-EnforcementNote $role.Rules)) { 'Yellow' } else { 'Gray' } }
    if (Get-EnforcementNote $role.Rules) { $notes.Add('not enforced today: no enabled CA policy') }
    if ($role.Previous) { $notes.Add("changed from $($role.Previous)") }
    [pscustomobject]@{ Cells = @($role.Name, $role.Before, $plannedCell, ($notes -join '; ')); Color = $color }
}
$header = @('Role', 'Today', 'Planned', 'Note')
$widths = foreach ($column in 0..2) { (@($header[$column]) + @($planRows | ForEach-Object { $_.Cells[$column] }) | Measure-Object -Property Length -Maximum).Maximum }
$rowFormat = "  {0,-$($widths[0])}   {1,-$($widths[1])}   {2,-$($widths[2])}   {3}"
Write-Host ($rowFormat -f $header) -ForegroundColor DarkCyan
foreach ($row in $planRows) { Write-Host (($rowFormat -f $row.Cells).TrimEnd()) -ForegroundColor $row.Color }
$ready = @($planned | Where-Object { $null -ne $_.Rules -and $_.Before -ne $_.Target.Label })
if ($ready.Count -eq 0) {
    Write-Host 'Nothing left to change. Nothing was changed.' -ForegroundColor Yellow
    return
}

Write-Host ''
Write-Host 'Before you confirm:' -ForegroundColor Cyan
$usedContexts = @($ready | Where-Object { $_.Target.Kind -eq 'context' } | ForEach-Object { $_.Target.Label } | Sort-Object -Unique)
if ($usedContexts) {
    Write-Host "  - Conditional Access Administrators and Security Administrators can change the policies that"
    Write-Host "    enforce $($usedContexts -join ', '), and so control the activation of every role set to them."
}
$unprotected = @($ready | Where-Object { $_.Target.Kind -eq 'none' }).Count
if ($unprotected) {
    Write-Host "  - $unprotected role(s) will be activatable without MFA or an authentication context." -ForegroundColor Red
}
Write-Host '  - Emergency access accounts need a permanently active assignment, not an eligible one.'
Write-Host '  - Activations started before the change are unaffected.'

if (-not $WhatIfPreference) {
    if ((Read-Host "Type APPLY to change the activation of $($ready.Count) role(s) (anything else cancels)") -cne 'APPLY') {
        Write-Host 'Aborted — nothing was changed.' -ForegroundColor Yellow
        return
    }
}

# ── 5. Apply ─────────────────────────────────────────────────────────────────

$results = [System.Collections.Generic.List[object]]::new()
foreach ($role in $ready) {
    # -Confirm asks again per role; -WhatIf prints the change instead of sending it.
    if (-not $PSCmdlet.ShouldProcess($role.Name, "Set activation requirement to $($role.Target.Label)")) { continue }
    $result, $detail = 'Set', ''
    try {
        # Read again right before writing: the plan may be minutes old, and enabledRules is sent
        # whole, so a change made meanwhile (e.g. Ticketing added in the portal) must not be lost.
        $rules = @(Get-GraphAll "/v1.0/policies/roleManagementPolicies/$($role.PolicyId)/rules")
        Set-RoleActivation $role.PolicyId $rules $role.Target
    } catch {
        $info = Get-GraphError $_
        $result = 'Failed'
        $detail = $info.Message
        if ($info.Status -eq 403 -or $info.Code -eq 'Authorization_RequestDenied') {
            $detail += ' Needs an active Privileged Role Administrator or Global Administrator role.'
        }
    }
    # The read-back is the proof, also after a failure: it tells what the role is left with.
    try {
        $after = Get-Requirement @(Get-GraphAll "/v1.0/policies/roleManagementPolicies/$($role.PolicyId)/rules")
    } catch {
        $after = 'unknown'
        if ($result -eq 'Set') { $result, $detail = 'Failed', "Read-back failed: $((Get-GraphError $_).Message)" }
    }
    if ($result -eq 'Set' -and $after -ne $role.Target.Label) { $result, $detail = 'Failed', "Read back as '$after'." }
    if ($after -eq 'none' -and $role.Target.Kind -ne 'none') { $detail = "Role has neither MFA nor an authentication context. $detail".Trim() }
    # The result table cuts Detail off, so the full reason goes to the screen here.
    if ($result -eq 'Failed') { Write-Warning "$($role.Name): $detail" }
    # Each row goes out at once, so a run stopped halfway still records which roles were changed.
    $row = [pscustomobject]@{ Role = $role.Name; Before = $role.Before; After = $after; Result = $result; Detail = $detail }
    $results.Add($row)
    $row
}

if ($results.Count -gt 0) {
    $failed = @($results | Where-Object { $_.Result -eq 'Failed' }).Count
    Write-Host ''
    Write-Host "--- Result: $($results.Count - $failed) set, $failed failed ---" -ForegroundColor $(if ($failed) { 'Yellow' } else { 'Green' })
}

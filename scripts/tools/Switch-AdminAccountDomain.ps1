<#
.SYNOPSIS
    Moves the sign-in name (UPN) of one, several or all admin accounts from the tenant's
    onmicrosoft.com domain to a verified custom domain, or back with -Revert.

.DESCRIPTION
    IDemFlow creates new admin accounts on the domain set under Settings → Governance →
    Admin Onboarding, by default the tenant's initial onmicrosoft.com domain. This script
    moves existing ones to a custom domain of the same tenant. It lists the tenant's
    domains with the reason each one can or cannot be chosen, lets you pick the target
    domain and the accounts, shows the planned changes, and switches only after you type
    SWITCH. Only the domain part changes; firstname.lastname_admin stays as it is.

    Only verified domains that Entra authenticates itself (authenticationType Managed) can
    be chosen. On a federated domain, or a subdomain of a federated root, Entra would send
    the cloud-only admin account to an identity provider that does not know it, and the
    account could no longer sign in. Every *.onmicrosoft.com domain is left out as a target.
    The moved accounts then depend on the domain staying managed: before anyone federates
    it, move them back with -Revert. Leave emergency access accounts on onmicrosoft.com, as
    Microsoft recommends.

    An account counts as an admin account when it is cloud-only and its UPN local part ends
    with one of the -AdminSuffix values. Synced users are never touched. A name that another
    user already holds, or that two chosen accounts would share, is reported in the plan and
    skipped.

    What changes for the account owner:
      * They sign in with the new name; the old one no longer works.
      * Their passkeys should keep working: a passkey is found by its credential ID, not by
        the UPN. Microsoft confirms it for security keys only. A passkey keeps showing the
        old name; Microsoft's advice is to delete it in Security info and on the device and
        register it again. Do that one passkey at a time, signing in with the other.
      * An onboarding mail they have not used yet names the old sign-in name.

    What changes for IDemFlow:
      * Create Admin Account, the CSV import and the onboarding re-send find a switched
        account on its new domain, and the job "Revoke Inactive Admin Account Sessions"
        keeps it in scope: they look on every verified domain of the tenant.
      * New admin accounts keep going to the domain set under Settings → Governance →
        Admin Onboarding; switching existing ones does not change it. Set the same domain
        there to create new accounts where you switched the others.

    Switch one account first and sign in with it before you switch the rest. -Revert moves
    accounts back to the initial onmicrosoft.com domain the same way.

.PARAMETER TenantId
    Tenant ID (GUID) to sign in to.

.PARAMETER AdminSuffix
    UPN suffix(es) of the admin accounts — pass every suffix configured under Settings →
    Governance → Naming Conventions, e.g. _eadm.

.PARAMETER Revert
    Moves admin accounts from a custom domain back to the tenant's initial onmicrosoft.com
    domain. There is no domain to choose then.

.EXAMPLE
    ./Switch-AdminAccountDomain.ps1 -TenantId 00000000-0000-0000-0000-000000000000 -AdminSuffix _eadm -WhatIf
    Walks through the same choices and shows what would change, changing nothing.

.EXAMPLE
    ./Switch-AdminAccountDomain.ps1 -TenantId 00000000-0000-0000-0000-000000000000 -AdminSuffix _eadm | Export-Csv switched.csv
    Switches the chosen accounts and keeps one row per account: old name, new name, result.

.EXAMPLE
    ./Switch-AdminAccountDomain.ps1 -TenantId 00000000-0000-0000-0000-000000000000 -AdminSuffix _eadm -Revert
    Moves chosen accounts back to the onmicrosoft.com domain.

.NOTES
    Needs an active Privileged Authentication Administrator or Global Administrator role:
    the UPN is a sensitive attribute, and only these two roles may change it on an account
    that holds a privileged role. An account in a restricted management administrative unit
    refuses every tenant-wide role, and Microsoft documents no unit-scoped role that changes
    sensitive properties of an admin. A Global Administrator or Privileged Role
    Administrator takes it out of the unit for the switch and adds it back afterwards.
    Delegated Graph permissions: User.ReadWrite.All, Domain.Read.All.
#>
[CmdletBinding(SupportsShouldProcess)]
param(
    # A GUID, not a domain name: the signed-in session is checked against it before anything is read.
    [Parameter(Mandatory)][guid]$TenantId,
    [ValidateNotNullOrEmpty()][string[]]$AdminSuffix = @('_admin'),
    [switch]$Revert
)

$ErrorActionPreference = 'Stop'

# pwsh -File hands "-AdminSuffix _admin,_eadm" over as one string, so split it. Empty parts
# (a trailing comma) are dropped: [ValidateNotNullOrEmpty()] checks this assignment too.
$AdminSuffix = @($AdminSuffix -split '[,\s]+' | Where-Object { $_ })

Import-Module Microsoft.Graph.Authentication -ErrorAction Stop
Connect-MgGraph -TenantId $TenantId -Scopes 'User.ReadWrite.All', 'Domain.Read.All' -NoWelcome
if ((Get-MgContext).TenantId -ne "$TenantId") {
    throw "Connected to tenant '$((Get-MgContext).TenantId)', not '$TenantId'. Run Disconnect-MgGraph and try again."
}
# Said before the first prompt: a missing role otherwise shows only as failed writes after SWITCH.
Write-Host "Signed in as $((Get-MgContext).Account). Changing a sign-in name needs an active Privileged Authentication Administrator or Global Administrator role."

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

# ── 1. Target domain ─────────────────────────────────────────────────────────

# GET /domains ignores $filter (Graph known issue), so every rule is applied here.
$domains = @((Invoke-MgGraphRequest -Method GET -Uri '/v1.0/domains').value | Sort-Object { $_.id })

if ($Revert) {
    $targetDomain = @($domains | Where-Object { $_.isInitial })[0].id
    if (-not $targetDomain) { throw 'The initial onmicrosoft.com domain was not found. Nothing was changed.' }
    Write-Host ''
    Write-Host "Target domain: $targetDomain (initial domain)" -ForegroundColor Cyan
} else {
    $choices = [System.Collections.Generic.List[string]]::new()
    Write-Host ''
    Write-Host 'Domains of the tenant:' -ForegroundColor Cyan
    foreach ($domain in $domains) {
        $blocker = if (-not $domain.isVerified) { 'not verified' }
                   elseif ($domain.id -match '\.onmicrosoft\.com$') { 'onmicrosoft.com domain' }
                   elseif ($domain.authenticationType -ne 'Managed') { 'federated: the admin account could not sign in' }
                   elseif (-not $domain.isRoot) {
                       # Microsoft documents that a subdomain inherits its root's authentication type, but
                       # not whether its own authenticationType follows when the root is federated later,
                       # so the roots above it are checked too: every one, as a promoted subdomain is a root
                       # of its own. A root missing from the list rules the subdomain out.
                       $roots = @($domains | Where-Object { $_.isRoot -and $domain.id.EndsWith(".$($_.id)", [System.StringComparison]::OrdinalIgnoreCase) })
                       $federatedRoot = @($roots | Where-Object { $_.authenticationType -ne 'Managed' })[0]
                       if (-not $roots) { 'its root domain is not in the list' }
                       elseif ($federatedRoot) { "subdomain of the federated domain $($federatedRoot.id)" }
                   }
        if ($blocker) {
            Write-Host ('        {0,-40} {1}' -f $domain.id, $blocker) -ForegroundColor DarkGray
            continue
        }
        $choices.Add($domain.id)
        Write-Host ('  [{0,2}]  {1,-40} {2}' -f $choices.Count, $domain.id, $(if ($domain.isDefault) { 'default domain' }))
    }
    if ($choices.Count -eq 0) {
        throw 'No verified, managed custom domain to move the accounts to. Nothing was changed. Add and verify one in the Microsoft Entra admin center under Entra ID > Domain names, then run again.'
    }

    $targetDomain = $null
    while (-not $targetDomain) {
        $answer = "$(Read-Host 'Target domain number (Enter = cancel)')".Trim()
        if (-not $answer) { Write-Host 'Cancelled — nothing was changed.' -ForegroundColor Yellow; return }
        $number = 0
        if ([int]::TryParse($answer, [ref]$number) -and $number -ge 1 -and $number -le $choices.Count) {
            $targetDomain = $choices[$number - 1]
        } else {
            Write-Host "  Not understood: '$answer' — expected a number from 1 to $($choices.Count)." -ForegroundColor Yellow
        }
    }
}

# ── 2. Accounts ──────────────────────────────────────────────────────────────

# One paged sweep, matched client-side: exact, and
# free of the eventual consistency an endsWith() advanced query would bring. It also
# collects every user's sign-in name, so the plan tells a taken name without more reads.
$accounts = [System.Collections.Generic.List[object]]::new()
$taken = [System.Collections.Generic.HashSet[string]]::new([System.StringComparer]::OrdinalIgnoreCase)
$uri = '/v1.0/users?$select=id,displayName,userPrincipalName,onPremisesSyncEnabled&$top=999'
while ($uri) {
    $page = Invoke-MgGraphRequest -Method GET -Uri $uri
    foreach ($user in $page.value) {
        [void]$taken.Add($user.userPrincipalName)
        if ($user.onPremisesSyncEnabled -eq $true) { continue }
        $localPart, $domainPart = $user.userPrincipalName -split '@', 2
        if (-not @($AdminSuffix | Where-Object { $localPart.EndsWith($_, [System.StringComparison]::OrdinalIgnoreCase) })) { continue }
        # Forward: accounts still on onmicrosoft.com. -Revert: accounts on a custom domain.
        if (($domainPart -match '\.onmicrosoft\.com$') -eq $Revert.IsPresent) { continue }
        $accounts.Add([pscustomobject]@{
            Id          = $user.id
            DisplayName = $user.displayName
            OldUpn      = $user.userPrincipalName
            NewUpn      = "$localPart@$targetDomain"
            Blocker     = $null
        })
    }
    $uri = $page.'@odata.nextLink'
}

if ($accounts.Count -eq 0) {
    $where = if ($Revert) { 'a custom domain' } else { 'an onmicrosoft.com domain' }
    Write-Host "No cloud-only admin account ending in $($AdminSuffix -join ' or ') on $where. Nothing was changed." -ForegroundColor Yellow
    Write-Host 'If your admin accounts end in another suffix, pass it with -AdminSuffix (Settings → Governance → Naming Conventions).' -ForegroundColor Yellow
    return
}

$accounts = @($accounts | Sort-Object OldUpn)
Write-Host ''
Write-Host "Admin accounts that can move to $($targetDomain):" -ForegroundColor Cyan
for ($i = 0; $i -lt $accounts.Count; $i++) {
    Write-Host ('  [{0,2}]  {1,-50} {2}' -f ($i + 1), $accounts[$i].OldUpn, $accounts[$i].DisplayName)
}
# Advice on what to pick comes before the pick: after the plan, following it means starting over.
Write-Host ''
Write-Host '  Switch one account first, sign in with it, then run again for the rest.' -ForegroundColor Yellow
if (-not $Revert) { Write-Host '  Leave emergency access accounts out: they stay on onmicrosoft.com.' -ForegroundColor Yellow }

$selected = $null
while ($null -eq $selected) {
    $answer = "$(Read-Host 'Accounts: numbers such as 1,3,5-7, or "all" (Enter = cancel)')".Trim()
    if (-not $answer) { Write-Host 'Cancelled — nothing was changed.' -ForegroundColor Yellow; return }
    $indexes = ConvertFrom-Selection $answer $accounts.Count
    if ($null -ne $indexes) {
        $selected = @($indexes | ForEach-Object { $accounts[$_] })
    } else {
        Write-Host "  Not understood: '$answer' — expected numbers from 1 to $($accounts.Count), ranges like 2-4, or all." -ForegroundColor Yellow
    }
}

# ── 3. Plan and confirmation ─────────────────────────────────────────────────

# A taken name shows up in the plan, before the confirmation, not as a failed write after it.
# Add() also claims the name, so a second chosen account with the same new name is caught too.
foreach ($account in $selected) {
    if (-not $taken.Add($account.NewUpn)) { $account.Blocker = 'another account already has this name, or gets it in this run' }
}

Write-Host ''
Write-Host 'Planned changes:' -ForegroundColor Cyan
foreach ($account in $selected) {
    if ($account.Blocker) {
        Write-Host ('  skip  {0} — {1}' -f $account.OldUpn, $account.Blocker) -ForegroundColor Yellow
    } else {
        Write-Host ('        {0}  ->  {1}' -f $account.OldUpn, $account.NewUpn)
    }
}
$ready = @($selected | Where-Object { -not $_.Blocker })
if ($ready.Count -eq 0) {
    Write-Host 'Nothing left to switch. Nothing was changed.' -ForegroundColor Yellow
    return
}

Write-Host ''
Write-Host 'Before you confirm:' -ForegroundColor Cyan
Write-Host '  - The owners sign in with the new name; the old one no longer works.'
Write-Host '  - Their passkeys should keep working (Microsoft confirms it for security keys) but'
Write-Host '    go on showing the old name until re-registered: one at a time, signing in with the other.'
Write-Host '  - An onboarding mail not used yet names the old name.'
if (-not $Revert) {
    Write-Host "  - If $targetDomain is ever federated, these accounts can no longer sign in: move them"
    Write-Host '    back with -Revert first.'
}

if (-not $WhatIfPreference) {
    if ((Read-Host "Type SWITCH to change $($ready.Count) sign-in name(s) (anything else cancels)") -ne 'SWITCH') {
        Write-Host 'Aborted — nothing was changed.' -ForegroundColor Yellow
        return
    }
}

# ── 4. Switch ────────────────────────────────────────────────────────────────

$results = [System.Collections.Generic.List[object]]::new()
foreach ($account in $ready) {
    # -Confirm asks again per account; -WhatIf prints the change instead of sending it.
    if (-not $PSCmdlet.ShouldProcess($account.OldUpn, "Change the sign-in name to $($account.NewUpn)")) { continue }
    $result, $detail = 'Switched', ''
    try {
        Invoke-MgGraphRequest -Method PATCH -Uri "/v1.0/users/$($account.Id)" -Body @{ userPrincipalName = $account.NewUpn } | Out-Null
    } catch {
        $info = Get-GraphError $_
        $result = 'Failed'
        $detail = $info.Message
        if ($info.Status -eq 403 -or $info.Code -eq 'Authorization_RequestDenied') {
            $detail += ' Needs an active Privileged Authentication Administrator or Global Administrator role. If the account is in a restricted management administrative unit, no tenant-wide role can change it: a Global Administrator or Privileged Role Administrator takes it out of the unit for the switch and adds it back afterwards.'
        }
        # The result table cuts Detail off, so the full reason goes to the screen here.
        Write-Warning "$($account.OldUpn): $detail"
    }
    # Each row goes out at once, so a run stopped halfway still records which accounts were switched.
    $row = [pscustomobject]@{ OldUpn = $account.OldUpn; NewUpn = $account.NewUpn; Result = $result; Detail = $detail }
    $results.Add($row)
    $row
}

if ($results.Count -gt 0) {
    $failed = @($results | Where-Object { $_.Result -eq 'Failed' }).Count
    Write-Host ''
    Write-Host "--- Result: $($results.Count - $failed) switched, $failed failed ---" -ForegroundColor $(if ($failed) { 'Yellow' } else { 'Green' })
    if ($results.Count -gt $failed) {
        Write-Host "Next: sign in with a switched account. For new admin accounts to get $targetDomain too, set it under Settings → Governance → Admin Onboarding."
    }
}

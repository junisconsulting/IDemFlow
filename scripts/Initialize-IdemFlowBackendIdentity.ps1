<#
.SYNOPSIS
    Sets up the identity IDemFlow's backend runs its scheduled reports and the tenant
    documentation with, and on request App Owner Attestation and Hard Deletion Protection. Idempotent.

.DESCRIPTION
    The Baseline Drift Report, the T0 Rights Watch, Permission Watch and Tenant
    Documentation run in the backend, headless, with an app-only identity of their own. This script makes an Entra identity fit for
    that, and brings it back in line after an IDemFlow update:

      * the identity            — an existing managed identity or app registration
                                  (-IdentityId), or a new app registration (-CreateNew)
      * application permissions — exactly what the chosen automations declare, with
                                  admin consent (one app role assignment each), and
                                  declared on an app registration
      * a client secret         — for a new app registration, or on request
      * Exchange Online         — "Application Mail.Send" scoped to ONE sender mailbox,
                                  so the identity can send IDemFlow's mail and nothing else

    PREFER A MANAGED IDENTITY when IDemFlow runs on Azure App Service, Azure Functions
    or Azure Container Apps: Azure issues its token, so there is no secret to store,
    rotate or leak. Run without an identity to be told how to switch one on.

    Idempotent: a repeat run adds only what is missing — which also makes it the retry
    for a run that stopped half-way. It never removes anything: a permission the
    identity holds beyond what IDemFlow needs is reported, not revoked, and Graph's
    Mail.Send is reported loudly, because it would let the identity send as ANY mailbox.

    By default it covers the read-only jobs: the two reports, the T0 Rights Watch and Tenant Documentation,
    whose Azure DevOps membership and Foundry role stay manual steps (see
    docs/setup/backend-identity.md). App Owner Attestation only when
    named in -Automations: its owner page cannot work without this identity, but the
    job deactivates apps, and its Application.ReadWrite.All can add a password to
    every app registration and sign in as it, and delete any (T0). Hard Deletion Protection only when
    named too: its HardDeletionSetting.ReadWrite.Enable can only switch the protection on, but that
    cannot be undone; the identity gets no directory role for it, and its optional Azure Reader on the
    tenant root management group stays a manual step. The other cleanup automations write to the
    tenant too; their permissions are a decision per automation, listed on its page.

.PARAMETER TenantId
    Directory (tenant) ID — the GUID, as IDemFlow's Settings expect it.

.PARAMETER IdentityId
    An existing managed identity or app registration: its client (application) ID, or
    the object ID of its enterprise application or app registration.

.PARAMETER CreateNew
    Create a new app registration named -DisplayName, with a client secret. Without
    -IdentityId and -CreateNew the script explains the managed identity and asks.

.PARAMETER DisplayName
    Name of the app registration -CreateNew creates. Ignored with -IdentityId.

.PARAMETER Automations
    Which backend automations the identity is prepared for. Default: every read-only one
    (the two reports, T0RightsWatch and TenantDocumentation), so a plain re-run after an IDemFlow update
    also covers a job the update added.
    AppOwnerAttestation and HardDeletionProtection only when named here, e.g. -Automations AppOwnerAttestation.
    A list (A, B) needs a call inside PowerShell; pwsh -File passes it as one word.

.PARAMETER SenderMailbox
    The mailbox IDemFlow sends as — a user or shared MAILBOX, not a group. Required
    unless -SkipExchange; asked for when left out. Set the same address as IDemFlow's
    sender mailbox.

.PARAMETER SkipExchange
    Leave Exchange Online alone, e.g. for a test identity that never sends mail.

.PARAMETER NewSecret
    Add a new client secret (valid 6 months) to an existing app registration.

.EXAMPLE
    pwsh -File scripts/Initialize-IdemFlowBackendIdentity.ps1 -TenantId 22222222-... `
         -IdentityId <managed identity object id> -SenderMailbox idemflow@contoso.com

    IDemFlow on Azure Container Apps with its system-assigned identity switched on.

.EXAMPLE
    pwsh -File scripts/Initialize-IdemFlowBackendIdentity.ps1 -TenantId 22222222-... `
         -CreateNew -SenderMailbox idemflow@contoso.com -WhatIf

    Self-hosted instance: shows what a new app registration would get, writing nothing.

.NOTES
    Requires Microsoft.Graph.Authentication, plus ExchangeOnlineManagement unless
    -SkipExchange. The account needs Global Administrator — or Privileged Role
    Administrator (admin consent) together with Application Administrator or Cloud
    Application Administrator (the app registration, its secret and its declared
    permissions) — and, for the Exchange part, Exchange Administrator.

    New permissions reach an app registration's next token; IDemFlow fetches one per
    run. A managed identity's token is cached by Azure for up to 24 hours.
#>

#Requires -Modules Microsoft.Graph.Authentication

[CmdletBinding(SupportsShouldProcess)]
param(
    [Parameter(Mandatory = $true)]
    [guid]$TenantId,

    [guid]$IdentityId,

    [switch]$CreateNew,

    [string]$DisplayName = 'IDemFlow Backend',

    # No default here on purpose: empty means every entry of the table below that is not OptIn.
    [ValidateSet('PermissionWatch', 'T0RightsWatch', 'DriftReport', 'TenantDocumentation', 'AppOwnerAttestation', 'HardDeletionProtection')]
    [string[]]$Automations,

    [ValidatePattern('^[^\s@]+@[^\s@]+\.[^\s@]+$')]
    [string]$SenderMailbox,

    [switch]$SkipExchange,

    [switch]$NewSecret
)

$ErrorActionPreference = 'Stop'

# A run that stops after creating the app registration is finished by running it
# again against that app — say so, instead of leaving a raw Graph error to decode.
# The secret may not exist yet (the enterprise application comes first), so the
# re-run asks for one when none was printed.
$resumeAppId = $null
$secret = $null
trap {
    if ($resumeAppId) {
        $again = "-IdentityId $resumeAppId$(if (-not $secret) { ' -NewSecret' })"
        Write-Host "`nThe app registration exists now (client ID $resumeAppId). Run again with $again to finish$(if ($secret) { ' — the secret printed above stays valid' })." -ForegroundColor Yellow
    }
    break
}

# ── What the backend automations need ────────────────────────────────────────
# Microsoft Graph APPLICATION permissions per automation — the permission NAMES are
# the contract, resolved to app role ids from the tenant at runtime. Pinned against
# each template's requiredPermissions (automation-templates.cjs) by
# src/gui/tests/backend-identity-script.test.ts, which also fails when a new
# backend-identity template is missing here, and when an automation that writes is
# not OptIn (granted only when -Automations names it).
$AUTOMATION_PERMISSIONS = @(
    @{
        Name        = 'PermissionWatch'
        TemplateId  = 'permission-watch'
        Permissions = @(
            'Directory.Read.All'
            'RoleManagement.Read.Directory'
            'PrivilegedEligibilitySchedule.Read.AzureADGroup'
            'PrivilegedAssignmentSchedule.Read.AzureADGroup'
            'AuditLog.Read.All'
        )
    }
    @{
        Name        = 'T0RightsWatch'
        TemplateId  = 't0-rights-watch'
        Permissions = @(
            'Directory.Read.All'
            'RoleManagement.Read.Directory'
            'PrivilegedEligibilitySchedule.Read.AzureADGroup'
            'PrivilegedAssignmentSchedule.Read.AzureADGroup'
            'AuditLog.Read.All'
            'Policy.Read.PermissionGrant'
        )
    }
    @{
        Name        = 'DriftReport'
        TemplateId  = 'baseline-drift-report'
        Permissions = @(
            'Policy.Read.All'
            'Policy.Read.AuthenticationMethod'
            'User.Read.All'
            'RoleManagementPolicy.Read.Directory'
            'GroupSettings.Read.All'
        )
    }
    @{
        Name        = 'TenantDocumentation'
        TemplateId  = 'tenant-documentation'
        Permissions = @(
            'Policy.Read.All'
            'Policy.Read.AuthenticationMethod'
            'User.Read.All'
            'RoleManagementPolicy.Read.Directory'
            'Directory.Read.All'
        )
    }
    @{
        Name        = 'AppOwnerAttestation'
        TemplateId  = 'app-owner-attestation'
        Permissions = @(
            'Application.ReadWrite.All'
            'Directory.Read.All'
        )
        OptIn       = $true
    }
    @{
        # No directory role: the permission alone protects users, cloud groups, app registrations and
        # service principals (DEV 2026-12-19); role-assignable groups would need Privileged Role
        # Administrator, which the job leaves out instead (ADR 0031).
        Name        = 'HardDeletionProtection'
        TemplateId  = 'hard-deletion-protection'
        Permissions = @(
            'Directory.Read.All'
            'Policy.Read.All'
            'RoleManagement.Read.Directory'
            'PrivilegedEligibilitySchedule.Read.AzureADGroup'
            'Policy.Read.PermissionGrant'
            'HardDeletionSetting.ReadWrite.Enable'
        )
        OptIn       = $true
    }
)

$GRAPH_APP_ID       = '00000003-0000-0000-c000-000000000000'
$EXCHANGE_SEND_ROLE = 'Application Mail.Send'
# Short on purpose: a leaked secret reads the tenant's privileged access and sends
# mail from a trusted sender (and, with App Owner Attestation, changes or deletes every app).
$SECRET_MONTHS      = 6

$MANAGED_IDENTITY_ADVICE = @"

A managed identity is the better backend identity when IDemFlow runs on Azure App
Service, Azure Functions or Azure Container Apps: Azure issues its token, so there is
no client secret to store, rotate or leak. IDemFlow cannot use one on a VM, a
self-hosted Docker host or any server outside Azure — create an app registration
there (-CreateNew).

To switch one on: Azure portal -> your App Service / Function App / Container App ->
Identity -> System assigned -> Status: On -> Save. Copy the 'Object (principal) ID'
and run this script with -IdentityId <that id>. A user-assigned identity works too;
then also enter its client ID in IDemFlow's Settings.

"@

# ── Helpers (same as Initialize-IdemFlowApp.ps1, so each script stands alone) ──

<# Colour-coded progress line. Under -WhatIf nothing was created or updated, so those lines are withheld. #>
function Write-Step {
    param([string]$Text, [ValidateSet('created', 'updated', 'exists', 'info', 'warn')][string]$Kind = 'info')
    if ($WhatIfPreference -and $Kind -in @('created', 'updated')) { return }
    $colour = @{ created = 'Green'; updated = 'Yellow'; exists = 'DarkGray'; info = 'Cyan'; warn = 'Yellow' }[$Kind]
    $label  = @{ created = '  [created] '; updated = '  [updated] '; exists = '  [exists]  '; info = ''; warn = '  [warn]    ' }[$Kind]
    Write-Host "$label$Text" -ForegroundColor $colour
}

<# One Graph write, honouring -WhatIf: under it, say what would happen and send nothing. #>
function Invoke-GraphWrite {
    param([string]$Uri, [hashtable]$Body, [string]$Description, [ValidateSet('POST', 'PATCH')][string]$Method = 'POST')
    if ($WhatIfPreference) {
        Write-Host "  What if: $Description" -ForegroundColor Magenta
        return $null
    }
    return Invoke-MgGraphRequest -Method $Method -Uri $Uri -OutputType PSObject `
        -Body ($Body | ConvertTo-Json -Depth 10) -ContentType 'application/json'
}

<#
 One Exchange write, honouring -WhatIf the same way — EXO's own -WhatIf is not relied
 on. Every action passes -ErrorAction Stop: EXO cmdlets do not reliably inherit the
 caller's preference, and a swallowed failure would be reported as [created].
#>
function Invoke-ExchangeWrite {
    param([scriptblock]$Action, [string]$Description)
    if ($WhatIfPreference) { Write-Host "  What if: $Description" -ForegroundColor Magenta; return }
    & $Action | Out-Null
}

<# First object of a filtered collection read, or $null. #>
function Get-GraphFirst {
    param([string]$Uri)
    # A filter on an id that does not exist answers 404 Request_ResourceNotFound, not an empty
    # list (seen live 2026-12-02: servicePrincipals?$filter=id eq '<an app registration's id>').
    try { return (Invoke-MgGraphRequest -Method GET -Uri $Uri -OutputType PSObject).value | Select-Object -First 1 }
    catch { if ($_.Exception.Response -and [int]$_.Exception.Response.StatusCode -eq 404) { return $null }; throw }
}

<#
 Ask for an input the call left out. A run that cannot answer — -NonInteractive, or a
 stdin that has ended — stops with $Missing, so the caller learns which parameter to
 pass. A pipe that stays open but never sends would wait: unattended runs pass every
 parameter.
#>
function Read-Answer {
    param([string]$Prompt, [string]$Missing)
    try { $answer = Read-Host $Prompt } catch [System.Management.Automation.PSInvalidOperationException] { $answer = $null }
    if ($null -eq $answer) { throw "$Missing Nothing was changed." }
    return $answer.Trim()
}

<#
 An Exchange object by identity, or $null. "Not found" is not guaranteed to honour
 -ErrorAction across module versions, so any failure reads as absent — a real
 connection problem then surfaces on the write that follows.
#>
function Get-ExchangeObject {
    param([string]$Command, [string]$Identity)
    try { return & $Command -Identity $Identity -ErrorAction Stop } catch { return $null }
}

# ── 0. Check the input before touching anything ──────────────────────────────

if ($CreateNew -and $IdentityId) {
    throw "Pass either -IdentityId or -CreateNew, not both. Nothing was changed."
}
# Only for a -CreateNew passed in: whoever answers 'new' below has just read the advice.
if ($CreateNew) {
    Write-Step "A new app registration authenticates with a client secret. On Azure App Service, Functions or Container Apps a managed identity needs none — run without -CreateNew to see how." 'warn'
}
# Before the questions, and before the first write: failing after either wastes the
# answers or leaves a half-configured identity.
# Get-ConnectionInformation, not Connect-ExchangeOnline: the tenant check below needs version 3.
if (-not $SkipExchange -and -not (Get-Command Get-ConnectionInformation -ErrorAction SilentlyContinue)) {
    throw "The ExchangeOnlineManagement module, version 3 or later, is missing (Install-Module ExchangeOnlineManagement -Scope CurrentUser), or pass -SkipExchange. Nothing was changed."
}
# A cancel is thrown, not `exit 1`: a wrapping script must not mistake it for a
# finished setup, and under `#Requires -Modules Microsoft.Graph.Authentication`
# `pwsh -File` reports exit code 0 for any `exit N` (pwsh 7.6.5, verified 2026-10-01).
if (-not $CreateNew -and -not $IdentityId) {
    # Asked after the advice, not before it: the advice is what this choice needs.
    Write-Host $MANAGED_IDENTITY_ADVICE
    $answer = Read-Answer "Client or object ID of the identity to use, or 'new' for a new app registration (Enter cancels)" `
        'No identity given: pass -IdentityId <client or object ID> for an existing one, or -CreateNew for a new app registration.'
    if (-not $answer) { throw 'Cancelled. Nothing was changed.' }
    if ($answer -eq 'new') { $CreateNew = $true } else { $IdentityId = $answer }   # the parameter's [guid] type rejects anything else
}
if (-not $SkipExchange -and -not $SenderMailbox) {
    $answer = Read-Answer 'Mailbox IDemFlow sends as, e.g. idemflow@contoso.com (Enter cancels; -SkipExchange leaves Exchange alone)' `
        'No -SenderMailbox given: the mailbox IDemFlow sends as (or pass -SkipExchange).'
    if (-not $answer) { throw 'Cancelled. Nothing was changed.' }
    $SenderMailbox = $answer   # the parameter's ValidatePattern checks the address on assignment
}
if (-not $Automations) { $Automations = @($AUTOMATION_PERMISSIONS | Where-Object { -not $_.OptIn } | ForEach-Object { $_.Name }) }
$required = @($AUTOMATION_PERMISSIONS | Where-Object { $_.Name -in $Automations } | ForEach-Object { $_.Permissions }) |
    Select-Object -Unique

# ── 1. Sign in ───────────────────────────────────────────────────────────────

Write-Host ""
Write-Host "IDemFlow backend identity setup — $($Automations -join ', ')" -ForegroundColor White
Write-Host ""
Connect-MgGraph -TenantId $TenantId -NoWelcome -Scopes 'Application.ReadWrite.All', 'AppRoleAssignment.ReadWrite.All'
if ((Get-MgContext).TenantId -ne "$TenantId") {
    throw "Connected to tenant '$((Get-MgContext).TenantId)', not '$TenantId'. Run Disconnect-MgGraph and try again."
}
# The tenant is pinned, the account only shown: a saved session signs in silently as whoever it holds.
Write-Step "Signed in to Microsoft Graph as $((Get-MgContext).Account)"
# Exchange is signed in to before the first write too: what it can refuse stops the run
# with nothing changed, not halfway.
if (-not $SkipExchange) {
    Connect-ExchangeOnline -ShowBanner:$false
    # Connect-ExchangeOnline takes no tenant: it lands in the account's home tenant, so a
    # guest account would put every Exchange write into another organization than Graph's.
    # Every connection of the session counts: a reused session can hold an older one, and
    # which of them is listed last, or answers the cmdlets below, is not documented.
    $exoConnections = @(Get-ConnectionInformation)
    $exoTenants = @($exoConnections | ForEach-Object { "$($_.TenantID)" } | Select-Object -Unique)
    if ($exoTenants.Count -ne 1 -or $exoTenants[0] -ne "$TenantId") {
        throw "Exchange Online connected to tenant '$($exoTenants -join "' and '")', not '$TenantId' alone. Sign in with an account of tenant $TenantId (Disconnect-ExchangeOnline first, which closes every connection). Nothing was changed."
    }
    Write-Step "Signed in to Exchange Online as $(@($exoConnections | ForEach-Object { $_.UserPrincipalName } | Select-Object -Unique) -join ' and ')"
    # The scope matches the primary address only: an alias or a typo would scope it to no
    # mailbox while every step reports success. Exchange's own words name a missing role too.
    try { $mailbox = Get-Mailbox -Identity $SenderMailbox -ErrorAction Stop }
    catch { throw "Exchange Online returned no mailbox '$SenderMailbox' (a user or shared mailbox, not a group). Exchange said: $_ Nothing was changed." }
    $SenderMailbox = "$($mailbox.PrimarySmtpAddress)"
    # A never-customized organization refuses the scope below until Enable-OrganizationCustomization
    # has run once. That switch is organization-wide and cannot be undone, so it stays the admin's call.
    if ((Get-OrganizationConfig).IsDehydrated) {
        $hydrate = 'This Exchange Online organization has never been customized, so Exchange refuses the management scope IDemFlow needs. Run Enable-OrganizationCustomization once (it applies to the whole organization and cannot be undone), then run this script again.'
        if ($WhatIfPreference) { Write-Step $hydrate 'warn' }
        else { throw "$hydrate Nothing was changed." }
    }
}

# ── 2. Microsoft Graph's permissions ─────────────────────────────────────────

$graphSp = Get-GraphFirst "/v1.0/servicePrincipals?`$filter=appId eq '$GRAPH_APP_ID'&`$select=id,appRoles"
if (-not $graphSp) { throw "Could not read Microsoft Graph's service principal. Nothing was written." }
$roleIdByName = @{}
$nameByRoleId = @{}
foreach ($role in $graphSp.appRoles | Where-Object { $_.allowedMemberTypes -contains 'Application' }) {
    $roleIdByName[$role.value] = $role.id
    $nameByRoleId[$role.id] = $role.value
}
$unknown = @($required | Where-Object { -not $roleIdByName.ContainsKey($_) })
if ($unknown) { throw "Microsoft Graph offers no application permission named $($unknown -join ', '). Nothing was written." }

# ── 3. The identity ──────────────────────────────────────────────────────────

$app = $null   # the app registration, when there is one in this tenant
if ($CreateNew) {
    $existing = Get-GraphFirst ("/v1.0/applications?`$filter=displayName eq '{0}'&`$select=appId" -f [uri]::EscapeDataString($DisplayName.Replace("'", "''")))
    if ($existing) {
        throw "An app registration named '$DisplayName' already exists (client ID $($existing.appId)). Run again with -IdentityId $($existing.appId) — add -NewSecret if you have no secret for it. Nothing was written."
    }
    if ($WhatIfPreference) {
        # Nothing to look up in a tenant where the identity does not exist yet: the plan is the answer.
        Write-Host "  What if: create app registration '$DisplayName', its enterprise application and a client secret" -ForegroundColor Magenta
        foreach ($name in $required) { Write-Host "  What if: grant $name (admin consent)" -ForegroundColor Magenta }
        if (-not $SkipExchange) { Write-Host "  What if: let it send as $SenderMailbox ($EXCHANGE_SEND_ROLE)" -ForegroundColor Magenta }
        return
    }
    # Born declaring what it is granted below — the portal's API permissions page and
    # IDemFlow's own App Registrations page read this list, not the grants.
    $app = Invoke-GraphWrite -Uri '/v1.0/applications' -Description "create '$DisplayName'" -Body @{
        displayName            = $DisplayName
        signInAudience         = 'AzureADMyOrg'
        requiredResourceAccess = @(@{ resourceAppId = $GRAPH_APP_ID; resourceAccess = @($required | ForEach-Object { @{ id = $roleIdByName[$_]; type = 'Role' } }) })
    }
    $resumeAppId = $app.appId
    $sp = Invoke-GraphWrite -Uri '/v1.0/servicePrincipals' -Description 'create its enterprise application' -Body @{ appId = $app.appId }
    Write-Step "App registration '$DisplayName' ($($app.appId)) and its enterprise application" 'created'
} else {
    $select = 'id,appId,displayName,servicePrincipalType'
    $sp = Get-GraphFirst "/v1.0/servicePrincipals?`$filter=appId eq '$IdentityId'&`$select=$select"
    if (-not $sp) { $sp = Get-GraphFirst "/v1.0/servicePrincipals?`$filter=id eq '$IdentityId'&`$select=$select" }
    if (-not $sp) {
        # An app registration, by client or object ID — including one whose enterprise
        # application is missing, e.g. after a -CreateNew that stopped half-way.
        $registration = Get-GraphFirst "/v1.0/applications?`$filter=appId eq '$IdentityId'&`$select=appId"
        if (-not $registration) { $registration = Get-GraphFirst "/v1.0/applications?`$filter=id eq '$IdentityId'&`$select=appId" }
        if ($registration) {
            $sp = Get-GraphFirst "/v1.0/servicePrincipals?`$filter=appId eq '$($registration.appId)'&`$select=$select"
            if (-not $sp) {
                if ($WhatIfPreference) { Write-Host "  What if: create the missing enterprise application of $($registration.appId), then run again" -ForegroundColor Magenta; return }
                $sp = Invoke-GraphWrite -Uri '/v1.0/servicePrincipals' -Description 'create its enterprise application' -Body @{ appId = $registration.appId }
                Write-Step "Enterprise application of $($registration.appId)" 'created'
            }
        }
    }
    if (-not $sp) {
        throw "No managed identity, enterprise application or app registration with ID '$IdentityId' in this tenant. Nothing was written."
    }
    $isManaged = $sp.servicePrincipalType -eq 'ManagedIdentity'
    if ($isManaged -and $NewSecret) { throw "A managed identity has no client secret — that is the point of using one. Drop -NewSecret. Nothing was written." }
    Write-Step "$(if ($isManaged) { 'Managed identity' } else { 'App registration' }) '$($sp.displayName)' ($($sp.appId))" 'exists'
    if (-not $isManaged) {
        $app = Get-GraphFirst "/v1.0/applications?`$filter=appId eq '$($sp.appId)'&`$select=id"
        if (-not $app) { throw "'$($sp.displayName)' has no app registration in this tenant — IDemFlow's backend identity must be one of your own. Nothing was written." }
    }
}

# ── 4. Client secret ─────────────────────────────────────────────────────────
# Before the permissions, and printed at once: Graph shows the secret text exactly
# once, so a later failure must not take it with it.

if ($CreateNew -or $NewSecret) {
    try {
        $secret = Invoke-GraphWrite -Uri "/v1.0/applications/$($app.id)/addPassword" -Description "add a client secret valid $SECRET_MONTHS months" -Body @{
            passwordCredential = @{
                displayName = "IDemFlow backend $(Get-Date -Format yyyy-MM-dd)"
                endDateTime = (Get-Date).AddMonths($SECRET_MONTHS).ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ssZ')
            }
        }
    } catch {
        # An app management policy that forbids client secrets (seen live 2026-11-18).
        # The rest of the setup does not need the secret, so it goes on.
        if ("$_" -notmatch 'CredentialTypeNotAllowedAsPerAppPolicy') { throw }
        $refused = "An app management policy forbids a client secret for this app registration, so it has none and IDemFlow cannot sign in with it yet. Better: a managed identity, where IDemFlow runs on Azure. Otherwise exempt this app (assign it its own app management policy that allows passwords), then run again with -IdentityId $($sp.appId) -NewSecret."
        # A -NewSecret run asked for the secret above all: it fails, so a rotation job notices.
        if (-not $CreateNew) { throw $refused }
        Write-Step $refused 'warn'
    }
    if ($secret) {
        Write-Host "`n  BACKEND_CLIENT_SECRET=$($secret.secretText)" -ForegroundColor Yellow
        Write-Host "  Shown ONCE — store it now. Expires $($secret.endDateTime); run again with -NewSecret before that." -ForegroundColor DarkGray
        Write-Host "  Whatever recorded this run (a transcript, a CI log, the terminal's scrollback) holds it too: clear that.`n" -ForegroundColor DarkGray
    }
}

# ── 5. Application permissions + admin consent ───────────────────────────────

# shortcut: one page — an identity holds a handful of grants; page on @odata.nextLink if one ever holds 100+.
$assignments = Invoke-MgGraphRequest -Method GET -OutputType PSObject -Uri "/v1.0/servicePrincipals/$($sp.id)/appRoleAssignments"
$granted = @($assignments.value | Where-Object { $_.resourceId -eq $graphSp.id } | ForEach-Object { $nameByRoleId[$_.appRoleId] })
foreach ($name in $required) {
    if ($name -in $granted) { Write-Step "Permission $name" 'exists'; continue }
    Invoke-GraphWrite -Uri "/v1.0/servicePrincipals/$($sp.id)/appRoleAssignments" -Description "grant $name (admin consent)" -Body @{
        principalId = $sp.id; resourceId = $graphSp.id; appRoleId = $roleIdByName[$name]
    } | Out-Null
    Write-Step "Permission $name" 'created'
}

# Declared too, as a new app registration is born declaring them (step 3): the
# portal's API permissions page and IDemFlow's App Registrations page read this list,
# not the grants. After the grants, and a failure only warns: tokens carry the grants,
# so a declaration must never cost one. The PATCH replaces the whole list, so it is
# built from a read just before it and keeps every entry — delegated scopes and other
# APIs too.
if ($app -and -not $CreateNew) {
    $declaredList = (Invoke-MgGraphRequest -Method GET -OutputType PSObject -Uri "/v1.0/applications/$($app.id)?`$select=requiredResourceAccess").requiredResourceAccess
    $graphAccess = @($declaredList | Where-Object { $_.resourceAppId -eq $GRAPH_APP_ID } |
        ForEach-Object { $_.resourceAccess } | Where-Object { $_ })
    $declaredRoles = @($graphAccess | Where-Object { $_.type -eq 'Role' } | ForEach-Object { $_.id })
    $undeclared = @($required | Where-Object { $roleIdByName[$_] -notin $declaredRoles })
    if ($undeclared) {
        $others = @($declaredList | Where-Object { $_ -and $_.resourceAppId -ne $GRAPH_APP_ID })
        $graphAccess += @($undeclared | ForEach-Object { @{ id = $roleIdByName[$_]; type = 'Role' } })
        try {
            Invoke-GraphWrite -Method PATCH -Uri "/v1.0/applications/$($app.id)" -Description "declare $($undeclared -join ', ') on the app registration" -Body @{
                requiredResourceAccess = $others + @(@{ resourceAppId = $GRAPH_APP_ID; resourceAccess = $graphAccess })
            } | Out-Null
            Write-Step "Declared on the app registration: $($undeclared -join ', ')" 'updated'
        } catch {
            Write-Step "Granted, but not declared on the app registration (needs Application Administrator, Cloud Application Administrator or ownership): $($_.Exception.Message)" 'warn'
        }
    } else {
        Write-Step 'Permissions declared on the app registration' 'exists'
    }
}

# Reported, never revoked (see DESCRIPTION). Measured against this run's automations, so
# a re-run that forgets -Automations AppOwnerAttestation lists that job's grants here.
$extra = @($granted | Where-Object { $_ -and $_ -notin $required })
if ('Mail.Send' -in $extra) {
    Write-Step "The identity holds Graph Mail.Send — it may send as ANY mailbox, and Exchange's scope below cannot narrow that. Remove it in the portal unless another tool needs it." 'warn'
}
$otherExtra = @($extra | Where-Object { $_ -ne 'Mail.Send' })
if ($otherExtra) { Write-Step "Also held, needed by none of $($Automations -join ', ') (left as is): $($otherExtra -join ', ')" 'warn' }

# ── 6. Exchange Online: send as the sender mailbox only ──────────────────────

$clientId = $sp.appId
if ($SkipExchange) {
    Write-Step "Exchange Online skipped (-SkipExchange) — this identity cannot send IDemFlow's mail." 'info'
} else {
    # Exchange's own pointer to the Entra service principal.
    if (Get-ExchangeObject 'Get-ServicePrincipal' $clientId) {
        Write-Step "Exchange service principal" 'exists'
    } else {
        Invoke-ExchangeWrite -Description 'register the identity in Exchange Online' -Action {
            # Exchange finds a service principal created seconds ago only once Entra has replicated it
            # (AADServicePrincipalNotFound right after -CreateNew, seen live 2026-12-02): retry for two minutes.
            for ($try = 1; ; $try++) {
                try { New-ServicePrincipal -AppId $clientId -ObjectId $sp.id -DisplayName $sp.displayName -ErrorAction Stop; break }
                catch { if ($try -ge 12 -or "$_" -notmatch 'AADServicePrincipalNotFound') { throw }; Start-Sleep -Seconds 10 }
            }
        }
        Write-Step "Exchange service principal" 'created'
    }

    # One scope per sender mailbox, shared by every identity that sends as it and never
    # changed: changing a scope would move every identity assigned within it. A changed
    # sender mailbox moves the role assignment instead. Exchange refuses a second scope
    # with the same filter (seen live 2026-11-18: the scope of an earlier, deleted
    # identity), so any regular scope with that filter is used, whatever its name.
    # OPATH escapes a quote by doubling it; Exchange may store the filter in brackets.
    $filter = "PrimarySmtpAddress -eq '$($SenderMailbox.Replace("'", "''"))'"
    $scope = @(Get-ManagementScope -ErrorAction Stop) | Where-Object {
        "$($_.RecipientFilter)".Trim('(', ')', ' ') -eq $filter -and -not $_.RecipientRoot -and -not $_.Exclusive
    } | Select-Object -First 1
    if ($scope) {
        $scopeName = $scope.Name
        Write-Step "Scope '$scopeName' -> $SenderMailbox" 'exists'
    } else {
        $scopeName = "IDemFlow sender $SenderMailbox"
        # Exchange refuses a scope name over 64 characters ("The length of the property is too long",
        # seen live 2026-12-02). The scope is found by its filter, so the name only has to be unique:
        # a long address is cut and ends in a hash of the whole address.
        if ($scopeName.Length -gt 64) {
            $bytes = [Security.Cryptography.SHA256]::Create().ComputeHash([Text.Encoding]::UTF8.GetBytes($SenderMailbox.ToLowerInvariant()))
            $hash = -join ($bytes[0..3] | ForEach-Object { $_.ToString('x2') })
            $scopeName = "$($scopeName.Substring(0, 55))-$hash"
        }
        Invoke-ExchangeWrite -Description "create scope '$scopeName'" -Action {
            New-ManagementScope -Name $scopeName -RecipientRestrictionFilter $filter -ErrorAction Stop
        }
        Write-Step "Scope '$scopeName' -> $SenderMailbox" 'created'
    }

    $assignmentName = "IDemFlow Mail.Send $clientId"
    $assignment = Get-ExchangeObject 'Get-ManagementRoleAssignment' $assignmentName
    # -match, not -eq: matched live (2026-11-18, a re-run read [exists]), but whether Exchange
    # renders the scope as its name or a DN is still unknown.
    if ($assignment -and "$($assignment.CustomResourceScope)" -match "(^|=)$([regex]::Escape($scopeName))(,|$)") {
        Write-Step "Role '$EXCHANGE_SEND_ROLE' within '$scopeName'" 'exists'
    } elseif ($assignment) {
        # Another sender mailbox.
        Invoke-ExchangeWrite -Description "move '$EXCHANGE_SEND_ROLE' to scope '$scopeName' (was: $($assignment.CustomResourceScope))" -Action {
            Set-ManagementRoleAssignment -Identity $assignmentName -CustomResourceScope $scopeName -ErrorAction Stop
        }
        Write-Step "Role '$EXCHANGE_SEND_ROLE' within '$scopeName'" 'updated'
    } else {
        try {
            Invoke-ExchangeWrite -Description "assign '$EXCHANGE_SEND_ROLE' within '$scopeName'" -Action {
                New-ManagementRoleAssignment -Name $assignmentName -Role $EXCHANGE_SEND_ROLE -App $clientId -CustomResourceScope $scopeName -ErrorAction Stop
            }
        } catch {
            # Seen on a newly customized organization (2026-10-21): refused for a Global
            # Administrator who belonged to Organization Management only through that role.
            if ("$_" -notmatch 'delegating role assignment') { throw }
            throw "Exchange did not let this account assign '$EXCHANGE_SEND_ROLE'. That needs a member of the Organization Management role group. If you are one only through the Global Administrator role, add your account directly (Add-RoleGroupMember 'Organization Management' -Member <your account>), sign in again and run this script again. Exchange said: $_"
        }
        Write-Step "Role '$EXCHANGE_SEND_ROLE' within '$scopeName'" 'created'
    }
}

# ── 7. What the admin still has to do ────────────────────────────────────────

$auth = if ($app) {
    "App Registration — BACKEND_CLIENT_ID=$clientId (signs in to tenant $TenantId, which must be IDemFlow's ENTRA_TENANT_ID)" +
        $(if ($secret) { ", BACKEND_CLIENT_SECRET=<printed above>" }) +
        # On App Service the deploy script sets both on the web app, the secret without echoing it.
        # A run without a new secret may finish one that printed it: the web app may still lack it.
        "`n   On Azure App Service the deploy script sets both on the web app; add to its call, run as" +
        "`n   ./scripts/Deploy-IdemFlowWebApp.ps1 in a PowerShell 7.5 session (pwsh -File passes a SecureString on as text):" +
        "`n      -BackendClientId $clientId -BackendClientSecret (Read-Host -AsSecureString 'Client secret')" +
        $(if (-not $secret) { "`n   Leave out -BackendClientSecret when the web app already holds this app's secret." }) +
        $(if ($secret) { "`n   Elsewhere the secret goes into the container environment, not the Settings field." })
} else {
    "Managed Identity (a user-assigned one: client ID $clientId). Azure caches its token for up to 24 hours."
}
$mail = if ($SkipExchange) { '' } else { @"
   Sender mailbox:         $SenderMailbox

Check the configuration at once (InScope must be True — this test bypasses Exchange's cache):
   Test-ServicePrincipalAuthorization -Identity $clientId -Resource $SenderMailbox
Sending itself works once that cache refreshes, within 30 minutes to 2 hours.
"@ }
Write-Host @"

Next steps in IDemFlow (Settings -> Notifications & Communication -> Sending)
   Backend authentication: $auth
$mail
Settings -> Connection -> Application API Permissions shows whether the token carries every permission.
Full walkthrough: docs/setup/backend-identity.md

"@

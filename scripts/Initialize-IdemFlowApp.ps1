<#
.SYNOPSIS
    Creates or updates the Entra app registrations IDemFlow signs in with. Idempotent.

.DESCRIPTION
    First-run setup for an IDemFlow instance, and for every additional tenant you
    connect to it. Run it once in the home tenant (the tenant the instance lives in),
    and once with -ConnectedTenant in every other tenant you connect.

    In the home tenant it configures, in this order:
      * IDemFlow               — the admins' app registration: SPA platform + redirect
                                 URIs, the delegated API permissions across the four
                                 resources IDemFlow talks to (Microsoft Graph, Azure
                                 Service Management, Office 365 Exchange Online, Power
                                 BI), the app roles IDemFlow.Admin and IDemFlow.Operator,
                                 and groupMembershipClaims (`wids` for the Global
                                 Administrator path, `groups` for the two groups below)
      * its enterprise app     — created with "Assignment required" = Yes, so only
                                 assigned users and active Global Administrators get a
                                 token. An existing one is switched by -RequireAssignment
      * IDemFlow Self-Service  — the app owners' app registration: SPA redirect URIs
                                 {origin}/me, delegated User.Read and
                                 Application.ReadWrite.All only, no app roles. Every user
                                 and guest of the tenant may sign in to it
      * its enterprise app
      * two role-assignable groups, assigned IDemFlow.Admin and IDemFlow.Operator.
        Role-assignable makes their members protected users, and only a Privileged Role
        Administrator or Global Administrator can change their membership

    Both registrations get IDemFlow's logo, internal notes (purpose, who set
    them up, the source repository), the instance as home page URL and the repository as
    marketing URL, each only where the field is still empty, so what an admin wrote in
    the portal stays. Owners come from -Owner only; the signed-in user does not become one.

    In a connected tenant (-ConnectedTenant) it configures only the IDemFlow registration
    and its enterprise app: the instance and its data live in the home tenant, so the
    roles, the groups and the Self-Service app have no use there.

    Idempotent: every object is looked up before it is written. A second run creates
    nothing; it re-applies the two registrations (printed as [updated]). IDemFlow's
    redirect URIs and app roles are merged, so nothing added by hand is lost; its API
    permission list IS replaced with the canonical set, which is the point of running it
    again after an upgrade (a removed permission keeps its consent grant until an admin
    revokes it in the portal). The Self-Service registration is reset to its shape on
    every run: its redirect URIs follow IDemFlow's, each with /me appended.

    It refuses (throws; nothing is written for that object or after it) an existing
    object it would adopt that is not in the shape it creates: a group that is not
    role-assignable, has an owner, has dynamic membership or is not a security group; a
    Self-Service registration with an owner not named in -Owner, a credential, a non-SPA redirect URI,
    implicit grant, an exposed API or app roles; and a display name that matches more
    than one object. It never removes anything: owners of the IDemFlow registration or
    its enterprise app not named in -Owner, and IDemFlow roles assigned to anyone but the
    two groups, are reported as [warn] at the end of every run not refused before, for
    you to remove.

    What it does NOT do:
      * grant admin consent — it prints where; a Global Administrator does it once per
        registration
      * add members to the groups — a Privileged Role Administrator does that
      * configure the IDemFlow instance — the environment variables it prints go into
        .env (local) or the container environment

.PARAMETER TenantId
    Directory (tenant) ID the app registrations are created in. The GUID, not the
    domain: it is echoed into the environment variables this script prints, and the
    backend compares it against the `tid` claim, which is always a GUID.

.PARAMETER DisplayName
    Name of the IDemFlow app registration. Also the lookup key on a repeat run unless
    -AppId is passed. Rename the app in the portal and the next run creates a new one.

.PARAMETER SelfServiceDisplayName
    Name of the Self-Service app registration; defaults to "<DisplayName> Self-Service".
    Also the lookup key on a repeat run unless -SelfServiceAppId is passed, so pass the
    same name every time.

.PARAMETER Owner
    UPNs of the users who own both app registrations: the system owners IDemFlow is
    handed over to. Added, never removed. An owner can add redirect URIs or secrets and
    so collect the tokens of everyone who signs in, which makes every owner a T0 path:
    name dedicated admin accounts only. Pass the same list on every run: an owner not
    named on the Self-Service registration is refused, which stops the run there; one on
    the IDemFlow registration or its enterprise app is reported as [warn] at the end.

.PARAMETER RedirectUri
    SPA redirect URIs of IDemFlow. Must match the origin IDemFlow is served from,
    exactly. Defaults to the local dev server; pass your deployed origin for a container
    deployment (e.g. https://idemflow.example.com). Several addresses are passed
    comma-separated (https://a.example,https://b.example). Added to the URIs already
    registered; the Self-Service registration gets each of them with /me appended.

.PARAMETER AppId
    Client id of the IDemFlow app registration to update, when more than one is called
    -DisplayName (the script refuses to pick one).

.PARAMETER AdminGroupName
    Role-assignable group that is assigned IDemFlow.Admin: its members change the
    instance's settings, jobs and desired state. Found by name, or created.

.PARAMETER AdminGroupId
    Object id of an existing role-assignable group to use as the admin group instead of
    looking one up by name.

.PARAMETER OperatorGroupName
    Role-assignable group that is assigned IDemFlow.Operator: its members read the
    instance's data (jobs and their history, the desired state, the PIM activation
    history, the connected tenants). Meant for T0/T1 admins who use the domain pages.

.PARAMETER OperatorGroupId
    Object id of an existing role-assignable group to use as the operator group.

.PARAMETER SelfServiceAppId
    Client id of the Self-Service app registration to update, when more than one is
    called -SelfServiceDisplayName.

.PARAMETER ConnectedTenant
    The tenant is not the instance's home tenant: configure only the IDemFlow
    registration and its enterprise app, with "Assignment required" left as it is.

.PARAMETER RequireAssignment
    Switch an existing IDemFlow enterprise app to "Assignment required" = Yes. Refused
    while the admin group has no direct member, which would leave only active Global
    Administrators able to sign in. The script never sets it back to No.

.EXAMPLE
    pwsh -File scripts/Initialize-IdemFlowApp.ps1 -TenantId 22222222-... -WhatIf

    Shows every write the script would make, without touching the tenant.

.EXAMPLE
    pwsh -File scripts/Initialize-IdemFlowApp.ps1 -TenantId 22222222-... `
         -RedirectUri https://idemflow.example.com

    Home tenant, container deployment: one redirect URI, pointing at the deployed origin.

.EXAMPLE
    pwsh -File scripts/Initialize-IdemFlowApp.ps1 -TenantId 33333333-... -ConnectedTenant `
         -RedirectUri https://idemflow.example.com

    A tenant connected to that instance.

.NOTES
    Requires the Microsoft.Graph.Authentication module. In the home tenant run it as a
    Global Administrator, or as Privileged Role Administrator plus Application
    Administrator (tested): creating a role-assignable group takes
    RoleManagement.ReadWrite.Directory, which Connect-MgGraph asks for — consent for
    yourself only, not on behalf of your organization. In a connected tenant,
    Application Administrator is enough.
#>

#Requires -Modules Microsoft.Graph.Authentication

[CmdletBinding(SupportsShouldProcess)]
param(
    # [guid], not [string]: Connect-MgGraph happily takes a domain name, but the
    # value is echoed into VITE_ENTRA_TENANT_ID / ENTRA_TENANT_ID, where the backend
    # compares it against the `tid` claim — a GUID. A domain there rejects every
    # admin with a 403 that looks like a broken role assignment.
    [Parameter(Mandatory = $true)]
    [guid]$TenantId,

    [string]$DisplayName = 'IDemFlow',

    [string]$SelfServiceDisplayName = "$DisplayName Self-Service",

    [string[]]$Owner,

    # Not [Parameter(Mandatory)] on purpose — a mandatory array parameter refuses an
    # empty array instead of falling back to this default.
    [ValidatePattern('^https?://')]
    [string[]]$RedirectUri = @('http://localhost:5173'),

    [guid]$AppId,

    [string]$AdminGroupName = 'grp-app-idemflow-admin',

    [guid]$AdminGroupId,

    [string]$OperatorGroupName = 'grp-app-idemflow-operator',

    [guid]$OperatorGroupId,

    [guid]$SelfServiceAppId,

    [switch]$ConnectedTenant,

    [switch]$RequireAssignment
)

$ErrorActionPreference = 'Stop'

if ($ConnectedTenant -and $RequireAssignment) {
    throw "-RequireAssignment applies to the home tenant only: a connected tenant's IDemFlow registration keeps its 'Assignment required' setting."
}

# The redirect URIs as a list. Split on commas too: `pwsh -File` hands `-RedirectUri a,b`
# over as one string, and the parameter's pattern checks only how that whole string
# starts. Checked here, before the sign-in, so a list with a typo registers nothing.
$redirectUris = @($RedirectUri -split ',' | ForEach-Object { $_.Trim() } | Where-Object { $_ } | Select-Object -Unique)
foreach ($uri in $redirectUris) {
    if ($uri -notmatch '^https?://') { throw "-RedirectUri '$uri': not an address that starts with http:// or https://. Nothing was written." }
}

# ── What IDemFlow asks for ───────────────────────────────────────────────────
# Delegated permissions per resource. The scope NAMES are the contract; their
# GUIDs are resolved from the tenant at runtime, because a hardcoded id list is
# one Microsoft change away from being wrong and impossible to review by eye.
#
# This list is pinned against src/gui/src/config/authConfig.ts by
# src/gui/tests/setup-script-scopes.test.ts — a scope added to the app without
# being added here would ship a tenant that silently reports "nothing found" on
# whichever page needs it.

# Named separately because the guard after the resolve step needs it: a run that
# cannot resolve Microsoft Graph did not fail to find a permission, it failed to read
# the tenant — and writing the result anyway would strip the app registration bare.
$GRAPH_APP_ID = '00000003-0000-0000-c000-000000000000'

$RESOURCE_PERMISSIONS = @(
    @{
        Name  = 'Microsoft Graph'
        AppId = $GRAPH_APP_ID
        Scopes = @(
            'User.Read'
            'User.Read.All'
            'User.ReadWrite.All'
            'User.Invite.All'
            'UserAuthenticationMethod.Read.All'
            'UserAuthenticationMethod.ReadWrite.All'
            'AuditLog.Read.All'
            'Application.Read.All'
            'Application.ReadWrite.All'
            'AppRoleAssignment.ReadWrite.All'
            'DelegatedPermissionGrant.ReadWrite.All'
            'Synchronization.Read.All'
            'Device.Read.All'
            'Device.ReadWrite.All'
            'Directory.Read.All'
            'Reports.Read.All'
            'AccessReview.ReadWrite.All'
            'Mail.Send'
            'Group.Read.All'
            'Group.ReadWrite.All'
            'Sites.Read.All'
            'RoleManagement.Read.Directory'
            'RoleManagement.ReadWrite.Directory'
            'RoleManagement.Read.Defender'
            'RoleManagement.Read.Exchange'
            'RoleEligibilitySchedule.Read.Directory'
            'RoleAssignmentSchedule.Read.Directory'
            'PrivilegedEligibilitySchedule.Read.AzureADGroup'
            'Policy.Read.All'
            'Policy.Read.PermissionGrant'
            'Policy.Read.AuthenticationMethod'
            'Policy.ReadWrite.Authorization'
            'Policy.ReadWrite.AuthenticationMethod'
            'Policy.ReadWrite.CrossTenantAccess'
        )
    }
    @{
        Name  = 'Azure Service Management'
        AppId = '797f4846-ba00-4fd7-ba43-dac1f8f63013'
        Scopes = @('user_impersonation')
    }
    @{
        # Exchange.Manage, NOT Exchange.ManageV2 — the two are not interchangeable.
        # ManageV2 authorizes only the supported adminapi/v2.0 endpoints, which expose
        # no Exchange RBAC, and Exchange then answers 403 on a perfectly valid token.
        Name  = 'Office 365 Exchange Online'
        AppId = '00000002-0000-0ff1-ce00-000000000000'
        Scopes = @('Exchange.Manage')
    }
    @{
        Name  = 'Power BI Service'
        AppId = '00000009-0000-0000-c000-000000000000'
        Scopes = @('Tenant.Read.All')
    }
)

# The Self-Service registration's whole permission set: sign-in, and reading and
# deactivating the apps its user owns (App Owner Attestation). Every user of the tenant
# gets a token with these, so nothing is added here without a self-service feature that
# needs it. Pinned against SELF_SERVICE_SCOPES in authConfig.ts.
$SELF_SERVICE_SCOPES = @('User.Read', 'Application.ReadWrite.All')

# What the two registrations show about themselves (internal notes, marketing URL, logo).
$REPO_URL = 'https://github.com/junisconsulting/IDemFlow'
$LOGO_PATH = Join-Path $PSScriptRoot '../src/gui/public/favicon.png'
$LOCALHOST = '^https?://(localhost|127\.0\.0\.1)([:/]|$)'

# The app roles. The VALUES are the contract — compared verbatim and case-sensitively
# against the `roles` claim by the backend and the frontend.
$ADMIN_ROLE = @{
    value       = 'IDemFlow.Admin'
    displayName = 'IDemFlow Admin'
    description = 'Can change IDemFlow instance settings (backend auth mode, scheduler, mail templates, connected tenants). Includes everything IDemFlow Operator can do.'
}
$OPERATOR_ROLE = @{
    value       = 'IDemFlow.Operator'
    displayName = 'IDemFlow Operator'
    description = "Can read IDemFlow's instance data — scheduled jobs and their history, the desired state, the PIM activation history, the connected tenants — and switch the Groups page's data scope."
}

# ── Helpers ──────────────────────────────────────────────────────────────────

<#
 Colour-coded progress line. Every write path prints exactly one.

 Under -WhatIf the write did not happen, so the created/updated lines would be false
 — Invoke-GraphWrite has already printed what it WOULD do, which is the honest half.
#>
function Write-Step {
    param([string]$Text, [ValidateSet('created', 'updated', 'exists', 'info', 'warn')][string]$Kind = 'info')
    if ($WhatIfPreference -and $Kind -in @('created', 'updated')) { return }
    $colour = @{ created = 'Green'; updated = 'Yellow'; exists = 'DarkGray'; info = 'Cyan'; warn = 'Yellow' }[$Kind]
    $label  = @{ created = '  [created] '; updated = '  [updated] '; exists = '  [exists]  '; info = ''; warn = '  [warn]    ' }[$Kind]
    Write-Host "$label$Text" -ForegroundColor $colour
}

<#
 Send one write request to Graph, honouring -WhatIf.

 $WhatIfPreference is an inherited preference variable, so checking it here covers
 every call site without threading $PSCmdlet through each helper. The trade-off is
 that -Confirm does nothing — the script prompts for nothing and -WhatIf is the
 review step.

 A write that refers to an object created seconds ago — the application of a new
 enterprise app, a new app role or group in an assignment — can land on a replica that
 has not seen it yet. Graph then answers 404 or 400 "does not exist" / "does not
 reference a valid application" (seen live in the DEV tenant, 2026-10-19). Such a write
 was not processed, so it is sent again, for up to ~30 s; any other error is thrown at once.
#>
function Invoke-GraphWrite {
    param(
        [ValidateSet('POST', 'PATCH', 'PUT')][string]$Method,
        [string]$Uri,
        [hashtable]$Body,
        [string]$Description,
        # A PNG sent as the request body instead of $Body (the logo).
        [string]$InputFile
    )
    if ($WhatIfPreference) {
        Write-Host "  What if: $Description" -ForegroundColor Magenta
        return $null
    }
    for ($attempt = 1; ; $attempt++) {
        try {
            if ($InputFile) {
                return Invoke-MgGraphRequest -Method $Method -Uri $Uri -InputFilePath $InputFile -ContentType 'image/png'
            }
            return Invoke-MgGraphRequest -Method $Method -Uri $Uri -OutputType PSObject `
                -Body ($Body | ConvertTo-Json -Depth 10) -ContentType 'application/json'
        } catch {
            $notYet = "$($_.ErrorDetails.Message) $($_.Exception.Message)" -match 'do(es)? not exist|not found|does not reference a valid'
            if (-not $notYet -or $attempt -ge 6) { throw }
            Start-Sleep -Seconds 5
        }
    }
}

<#
 Make a string safe to embed in an OData $filter literal.

 Single quotes are doubled (OData's own escape), then the value is percent-encoded —
 a display name containing a space would otherwise put a raw space in the request
 line, and one containing an apostrophe would end the literal early.
#>
function Format-ODataValue {
    param([string]$Value)
    return [uri]::EscapeDataString($Value.Replace("'", "''"))
}

<#
 The one object a filtered collection read returns, or $null.

 Entra does not enforce unique display names, and members may register apps by
 default, so a second object under a name this script looks up can be a leftover or a
 squatter. Picking one would let the wrong object be adopted, so more than one throws
 with the message naming the parameter that picks the right one.
#>
function Get-GraphOne {
    param([string]$Uri, [string]$Duplicate = "More than one object matches $Uri.")
    $found = @((Invoke-MgGraphRequest -Method GET -Uri $Uri -OutputType PSObject).value)
    if ($found.Count -gt 1) { throw $Duplicate }
    if ($found.Count -eq 0) { return $null }
    return $found[0]
}

<# Every item of a collection read, following @odata.nextLink across pages. #>
function Get-GraphAll {
    param([string]$Uri)
    while ($Uri) {
        $page = Invoke-MgGraphRequest -Method GET -Uri $Uri -OutputType PSObject
        $page.value
        $Uri = $page.'@odata.nextLink'
    }
}

<#
 Names of the owners of a group, application or service principal ("groups/<id>").

 Read on /beta: v1.0 leaves service principals out of a group's owners, and a service
 principal owner manages the object just as a user owner does.
#>
function Get-OwnerName {
    # -Except: ids of owners to leave out (those named with -Owner).
    param([string]$ObjectPath, [string[]]$Except)
    Get-GraphAll "/beta/$ObjectPath/owners?`$select=id,displayName" |
        Where-Object { $_.id -notin $Except } |
        ForEach-Object { if ($_.displayName) { "$($_.displayName) ($($_.id))" } else { $_.id } }
}

<#
 Translate the scope NAMES of one resource into the requiredResourceAccess entry
 Graph expects (permission GUIDs, type "Scope" for delegated).

 A resource whose service principal does not exist in the tenant is skipped with a
 warning rather than failing the run: the Power BI service principal, for instance,
 only appears once Power BI has been used, and a tenant that never touches Fabric
 should still get a working IDemFlow.
#>
function Resolve-ResourceAccess {
    param([hashtable]$Resource)

    $resourceSp = Get-GraphOne "/v1.0/servicePrincipals?`$filter=appId eq '$($Resource.AppId)'&`$select=id,oauth2PermissionScopes"
    if (-not $resourceSp) {
        Write-Step "$($Resource.Name): no service principal in this tenant — permissions skipped." 'warn'
        return $null
    }

    $byValue = @{}
    foreach ($scope in $resourceSp.oauth2PermissionScopes) { $byValue[$scope.value] = $scope.id }

    $access = @()
    $missing = @()
    foreach ($name in $Resource.Scopes) {
        if ($byValue.ContainsKey($name)) {
            $access += @{ id = $byValue[$name]; type = 'Scope' }
        } else {
            $missing += $name
        }
    }
    # Graph does not offer delegated Device.ReadWrite.All, so it cannot be declared here, yet Entra
    # grants it when IDemFlow requests it at the first device action (backlog P34).
    $atFirstUse = @($missing | Where-Object { $_ -eq 'Device.ReadWrite.All' })
    $missing = @($missing | Where-Object { $_ -ne 'Device.ReadWrite.All' })
    if ($atFirstUse.Count -gt 0) {
        Write-Step "$($Resource.Name): $($atFirstUse -join ', ') is asked for at each admin's first device action, not declared here." 'info'
    }
    if ($missing.Count -gt 0) {
        Write-Step "$($Resource.Name): $($missing.Count) scope(s) not offered by this tenant's resource — $($missing -join ', ')" 'warn'
    }
    if ($access.Count -eq 0) { return $null }

    return @{ resourceAppId = $Resource.AppId; resourceAccess = $access }
}

<# The internal notes of a registration: what it is for, who set it up, where it comes from. #>
function New-AppNote {
    param([string]$Purpose, [string]$SetUpBy)
    $lines = @(
        $Purpose
        'Created and kept in shape by scripts/Initialize-IdemFlowApp.ps1: run it again instead of changing permissions here.'
        'Owners are a T0 path (they can add redirect URIs or secrets): dedicated admin accounts only, named with -Owner.'
        "Set up: $(Get-Date -Format 'yyyy-MM-dd')$(if ($SetUpBy) { " by $SetUpBy" })"
        "Source: $REPO_URL"
    )
    return $lines -join "`n"
}

<#
 Make the users named with -Owner owners of an app registration. Adds only: an owner
 who is not named stays and is reported, because removing one the script matched
 wrongly would take away someone's working access.
#>
function Add-AppOwner {
    # -Created: the registration was created in this run. It has no owner yet (a delegated
    # create adds none), and a read seconds after the create can miss it on a lagging replica.
    param($Registration, [string]$Name, $Users, [switch]$Created)
    if (-not $Users) { return }
    $current = @(if ($Registration.id -and -not $Created) { Get-GraphAll "/v1.0/applications/$($Registration.id)/owners?`$select=id" | ForEach-Object { $_.id } })
    foreach ($user in $Users) {
        if ($user.id -in $current) {
            Write-Step "Owner '$($user.userPrincipalName)' of '$Name'" 'exists'
            continue
        }
        Invoke-GraphWrite -Method POST -Uri "/v1.0/applications/$($Registration.id)/owners/`$ref" `
            -Body @{ '@odata.id' = "https://graph.microsoft.com/v1.0/directoryObjects/$($user.id)" } `
            -Description "add '$($user.userPrincipalName)' as owner of '$Name'" | Out-Null
        Write-Step "Owner '$($user.userPrincipalName)' of '$Name'" 'created'
    }
}

<#
 Add to a registration's PATCH/POST body the descriptive fields that are still empty:
 internal notes, home page URL, marketing URL. Admins may edit them in the portal, so a
 value already there is kept. web and info go out with their current values, because
 Microsoft does not document whether a PATCH merges or replaces a complex property, and
 a replaced web would drop the registration's web redirect URIs.
#>
function Add-AppDetail {
    param([hashtable]$Body, $Existing, [string]$Note, [string]$HomePage)
    if (-not $Existing.notes) { $Body.notes = $Note }
    if ($HomePage -and -not $Existing.web.homePageUrl) {
        $Body.web = @{ homePageUrl = $HomePage }
        foreach ($field in 'redirectUris', 'logoutUrl', 'implicitGrantSettings') {
            if ($Existing.web.$field) { $Body.web[$field] = $Existing.web.$field }
        }
    }
    if (-not $Existing.info.marketingUrl) {
        $Body.info = @{ marketingUrl = $REPO_URL }
        foreach ($field in 'termsOfServiceUrl', 'privacyStatementUrl', 'supportUrl') {
            if ($Existing.info.$field) { $Body.info[$field] = $Existing.info.$field }
        }
    }
}

<# Upload IDemFlow's logo to a registration that shows none yet; one an admin set stays. #>
function Set-AppLogo {
    param($Registration, [string]$Name)
    if ($Registration.info.logoUrl) { return }
    if (-not (Test-Path $LOGO_PATH)) {
        Write-Step "No logo for '$Name': $LOGO_PATH is missing (run the script from a full IDemFlow checkout)." 'warn'
        return
    }
    Invoke-GraphWrite -Method PUT -Uri "/v1.0/applications/$($Registration.id)/logo" -InputFile $LOGO_PATH `
        -Description "upload the IDemFlow logo to '$Name'" | Out-Null
    Write-Step "Logo of '$Name'" 'updated'
}

<#
 The app role to write: the given definition, keeping the id of the existing role with
 the same value. Re-generating the id would orphan every existing assignment, which is
 how an admin gets locked out of their own Settings.
#>
function New-AppRole {
    param([hashtable]$Definition, $ExistingRoles)
    $existing = $ExistingRoles | Where-Object { $_.value -eq $Definition.value } | Select-Object -First 1
    return @{
        id                 = if ($existing) { $existing.id } else { [guid]::NewGuid().ToString() }
        value              = $Definition.value
        displayName        = $Definition.displayName
        description        = $Definition.description
        allowedMemberTypes = @('User')
        isEnabled          = $true
    }
}

<#
 Why an existing Self-Service registration is not in the shape this script creates —
 empty when it is.

 Its name is public and members may register apps by default, so anyone could create a
 registration under it before the first run. One that carries an owner, a credential,
 another redirect platform or an API of its own could be used by whoever set that up:
 an owner can add redirect URIs or secrets, and the registration holds
 Application.ReadWrite.All for every user once consented.
#>
function Get-SelfServiceProblem {
    param($Registration, $Principal, [string[]]$NamedOwners)
    $owners = @(Get-OwnerName "applications/$($Registration.id)" -Except $NamedOwners)
    if ($owners) { "owners on the app registration ($($owners -join ', '))" }
    if ($Registration.passwordCredentials -or $Registration.keyCredentials) { 'a secret or certificate on the app registration' }
    if ((Invoke-MgGraphRequest -Method GET -OutputType PSObject -Uri "/v1.0/applications/$($Registration.id)/federatedIdentityCredentials").value) {
        'a federated credential'
    }
    if ($Registration.signInAudience -ne 'AzureADMyOrg') { "sign-in audience $($Registration.signInAudience), not this directory only" }
    if ($Registration.web.redirectUris -or $Registration.publicClient.redirectUris) { 'a web or public-client redirect URI' }
    if ($Registration.isFallbackPublicClient) { 'public client flows allowed (device code, password)' }
    if ($Registration.web.implicitGrantSettings.enableIdTokenIssuance -or $Registration.web.implicitGrantSettings.enableAccessTokenIssuance) {
        'implicit grant switched on'
    }
    if ($Registration.identifierUris -or $Registration.api.oauth2PermissionScopes) { 'an exposed API (Application ID URI or scopes)' }
    if ($Registration.appRoles) { 'app roles' }
    if ($Principal) {
        $owners = @(Get-OwnerName "servicePrincipals/$($Principal.id)" -Except $NamedOwners)
        if ($owners) { "owners on the enterprise app ($($owners -join ', '))" }
        if ($Principal.passwordCredentials -or $Principal.keyCredentials) { 'a secret or certificate on the enterprise app' }
    }
}

# ── 1. Sign in ───────────────────────────────────────────────────────────────

Write-Host ""
Write-Host "IDemFlow app registration setup$(if ($ConnectedTenant) { ' (connected tenant)' })" -ForegroundColor White
Write-Host "Tenant: $TenantId" -ForegroundColor DarkGray
Write-Host ""

# Application.ReadWrite.All already covers reading applications and service
# principals, so no separate directory read scope is requested. A connected tenant gets
# no group and no assignment, so it needs nothing else.
$signInScopes = @('Application.ReadWrite.All')
if (-not $ConnectedTenant) {
    # A role-assignable group takes RoleManagement.ReadWrite.Directory on top of
    # Group.ReadWrite.All: the latter alone answers 403 (verified live 2026-09-05).
    $signInScopes += 'AppRoleAssignment.ReadWrite.All', 'Group.ReadWrite.All', 'RoleManagement.ReadWrite.Directory'
}
# Adding an owner takes Directory.Read.All on top of Application.ReadWrite.All
# (Microsoft's least-privileged pair for owners/$ref); it also covers reading -Owner by UPN.
if ($Owner) { $signInScopes += 'Directory.Read.All' }
Connect-MgGraph -TenantId $TenantId -NoWelcome -Scopes $signInScopes

# An existing session can survive -TenantId, and creating these app registrations in
# the wrong tenant is the most expensive mistake this script could make.
$context = Get-MgContext
if ($context.TenantId -ne "$TenantId") {
    throw "Connected to tenant '$($context.TenantId)', not '$TenantId'. Run Disconnect-MgGraph and try again."
}
# A saved session can sign in silently as another account of this tenant: name it before the first write.
Write-Step "Signed in as $($context.Account) in tenant $($context.TenantId)"

# -Owner, resolved before the first write, so a typo stops the run before it changes
# anything. Split on commas too: `pwsh -File` hands `-Owner a,b` over as one string.
$ownerUsers = @(foreach ($upn in @($Owner -split ',' | ForEach-Object { $_.Trim() } | Where-Object { $_ })) {
    try {
        Invoke-MgGraphRequest -Method GET -OutputType PSObject -Uri "/v1.0/users/$([uri]::EscapeDataString($upn))?`$select=id,userPrincipalName"
    } catch {
        if ($_.Exception.Response.StatusCode -eq 404) { throw "-Owner '$upn': no such user in tenant $TenantId. Nothing was written." }
        throw "-Owner '$upn' could not be read in tenant $TenantId ($($_.Exception.Message)). Nothing was written."
    }
})
# By id: the same user given in two spellings would otherwise be added twice, and Graph
# refuses the second add.
$ownerUsers = @($ownerUsers | Sort-Object -Property id -Unique)
$ownerIds = @($ownerUsers | ForEach-Object { $_.id })
# Every re-run this script suggests needs the same -Owner, or it refuses the Self-Service
# registration over the owners this run added.
$ownerArgument = if ($ownerUsers) { " -Owner $(@($ownerUsers | ForEach-Object { $_.userPrincipalName }) -join ',')" }

# ── 2. Permissions ───────────────────────────────────────────────────────────

Write-Step "Resolving delegated permissions across $($RESOURCE_PERMISSIONS.Count) resources..."
$requiredResourceAccess = @()
foreach ($resource in $RESOURCE_PERMISSIONS) {
    $entry = Resolve-ResourceAccess $resource
    if ($entry) {
        $requiredResourceAccess += $entry
        Write-Step "$($resource.Name): $($entry.resourceAccess.Count) delegated permission(s)" 'exists'
    }
}

# Microsoft Graph is present in every tenant, so an empty result here means the read
# failed — not that the tenant lacks the permissions. Writing on would replace the
# app registration's permission list with a shorter one, or an empty one.
if (-not ($requiredResourceAccess | Where-Object { $_.resourceAppId -eq $GRAPH_APP_ID })) {
    throw "Could not resolve the Microsoft Graph permissions. Nothing was written — the app registration is unchanged."
}

$selfServiceAccess = $null
if (-not $ConnectedTenant) {
    $selfServiceAccess = Resolve-ResourceAccess @{ Name = 'Microsoft Graph (Self-Service)'; AppId = $GRAPH_APP_ID; Scopes = $SELF_SERVICE_SCOPES }
}

# ── 3. IDemFlow app registration ─────────────────────────────────────────────

$appSelect = 'id,appId,appRoles,spa,web,info,notes'
if ($AppId) {
    $app = Get-GraphOne "/v1.0/applications?`$filter=appId eq '$AppId'&`$select=$appSelect"
    if (-not $app) { throw "No app registration with client id $AppId in tenant $TenantId. Nothing was written." }
} else {
    $app = Get-GraphOne ("/v1.0/applications?`$filter=displayName eq '{0}'&`$select=$appSelect" -f (Format-ODataValue $DisplayName)) `
        -Duplicate "More than one app registration is called '$DisplayName'. Pass -AppId with the client id IDemFlow signs in with. Nothing was written."
}

$existingRoles = @(if ($app) { $app.appRoles })
$adminRole = New-AppRole $ADMIN_ROLE $existingRoles
$operatorRole = New-AppRole $OPERATOR_ROLE $existingRoles

# Roles the tenant added itself are preserved, projected down to the WRITABLE
# fields: a GET also returns `origin`, which is read-only and rejected when it comes
# straight back in the PATCH body.
$appRoles = @($adminRole, $operatorRole) + @($existingRoles |
    Where-Object { $_.value -notin @($ADMIN_ROLE.value, $OPERATOR_ROLE.value) } |
    ForEach-Object {
        @{
            id                 = $_.id
            value              = $_.value
            displayName        = $_.displayName
            description        = $_.description
            allowedMemberTypes = @($_.allowedMemberTypes)
            isEnabled          = $_.isEnabled
        }
    })

# Redirect URIs are merged, never replaced: a deployment that serves both a local
# dev origin and a container origin needs both, and losing one breaks sign-in. The
# localhost default applies to a new registration only — merged on every upgrade run,
# it would put a localhost URI on a production app and, through the copy below, on the
# Self-Service app every user signs in to.
$requestedUris = $redirectUris
if ($app -and $app.spa -and $app.spa.redirectUris) {
    $added = @(if ($PSBoundParameters.ContainsKey('RedirectUri')) { $redirectUris | Where-Object { $_ -notin $app.spa.redirectUris } })
    $redirectUris = @($app.spa.redirectUris) + $added
}

# requiredResourceAccess is REPLACED with the canonical set on every run — that is
# the point of running it again after an upgrade. Note that removing a permission
# here does not revoke consent already granted for it; that is a portal action.
$appBody = @{
    spa                    = @{ redirectUris = $redirectUris }
    requiredResourceAccess = $requiredResourceAccess
    appRoles               = $appRoles
    # DirectoryRole emits `wids`, the signed-in admin's ACTIVE directory roles — the
    # Global Administrator path into IDemFlow. ApplicationGroup emits `groups`, limited
    # to the groups assigned to this app that the user is a direct member of: the
    # backend accepts an IDemFlow role only together with its group, because several
    # admin roles below T0 can assign any app role directly (verified live 2026-10-19).
    groupMembershipClaims  = 'DirectoryRole, ApplicationGroup'
}
# This run's address first: on a registration that already holds another origin, the home
# page names the instance being set up, not the oldest one registered.
$instanceOrigin = @($requestedUris) + @($redirectUris) | Where-Object { $_ -notmatch $LOCALHOST } | Select-Object -First 1
if ($instanceOrigin) { $instanceOrigin = $instanceOrigin.TrimEnd('/') }
Add-AppDetail $appBody $app (New-AppNote 'IDemFlow: shows what in Entra ID is unused, has no owner or is Tier 0, and cleans it up with ready-made jobs. Its admins sign in with this app.' $context.Account) $instanceOrigin
$appCreated = -not $app

if ($app) {
    Invoke-GraphWrite -Method PATCH -Uri "/v1.0/applications/$($app.id)" -Body $appBody `
        -Description "update app registration '$DisplayName' ($($app.appId))" | Out-Null
    Write-Step "App registration '$DisplayName' ($($app.appId))" 'updated'
} else {
    # displayName only on create, so a registration found by -AppId keeps its name.
    # signInAudience only on create too: Graph rejects a change on an application other
    # tenants have already consented to.
    $appBody.displayName = $DisplayName
    $appBody.signInAudience = 'AzureADMyOrg'
    $created = Invoke-GraphWrite -Method POST -Uri '/v1.0/applications' -Body $appBody `
        -Description "create app registration '$DisplayName'"
    if ($created) { $app = $created }
    Write-Step "App registration '$DisplayName'$(if ($app.appId) { " ($($app.appId))" })" 'created'
}
Set-AppLogo $app $DisplayName
Add-AppOwner $app $DisplayName $ownerUsers -Created:$appCreated

# ── 4. IDemFlow enterprise application (service principal) ───────────────────

$sp = $null
if ($app.appId) {
    $sp = Get-GraphOne "/v1.0/servicePrincipals?`$filter=appId eq '$($app.appId)'&`$select=id,appRoleAssignmentRequired"
}
if ($sp) {
    Write-Step "Enterprise application ($($sp.id))" 'exists'
} else {
    $spBody = @{ appId = $app.appId }
    # A new home-tenant app requires assignment from the start: no token for anyone who
    # is not assigned (or an active Global Administrator). A connected tenant's is left
    # as Entra creates it — its tokens never unlock the instance.
    if (-not $ConnectedTenant) { $spBody.appRoleAssignmentRequired = $true }
    $sp = Invoke-GraphWrite -Method POST -Uri '/v1.0/servicePrincipals' -Body $spBody `
        -Description "create the enterprise application for '$DisplayName'"
    Write-Step "Enterprise application$(if (-not $ConnectedTenant) { ' (Assignment required: Yes)' })" 'created'
}

# On a -WhatIf run against a fresh tenant nothing was created, so there is no app id to
# print. Say so rather than printing an empty variable that looks like a bug.
$appIdOut = if ($app -and $app.appId) { $app.appId } else { '<app id — run again without -WhatIf>' }

if ($ConnectedTenant) {
    Write-Host ""
    Write-Host "Next steps" -ForegroundColor White
    Write-Host ""
    Write-Host "1. Grant admin consent in this tenant (a Global Administrator, once):" -ForegroundColor White
    Write-Host "   Entra portal -> App registrations -> $DisplayName -> API permissions -> Grant admin consent" -ForegroundColor Cyan
    Write-Host ""
    Write-Host "2. In IDemFlow: Tenants -> Add tenant, with" -ForegroundColor White
    Write-Host "   tenant id $TenantId and client id $appIdOut" -ForegroundColor Green
    Write-Host ""
    Write-Host "Full walkthrough: docs/setup/more-tenants.md" -ForegroundColor DarkGray
    Write-Host ""
    return
}

# ── 5. IDemFlow Self-Service app registration ─────────────────────────────────

$selfServiceName = $SelfServiceDisplayName
$selfServiceSelect = 'id,appId,signInAudience,web,publicClient,isFallbackPublicClient,identifierUris,api,appRoles,passwordCredentials,keyCredentials,info,notes'
if ($SelfServiceAppId) {
    $selfServiceApp = Get-GraphOne "/v1.0/applications?`$filter=appId eq '$SelfServiceAppId'&`$select=$selfServiceSelect"
    if (-not $selfServiceApp) { throw "No app registration with client id $SelfServiceAppId in tenant $TenantId. Nothing was written for '$selfServiceName'." }
} else {
    $selfServiceApp = Get-GraphOne ("/v1.0/applications?`$filter=displayName eq '{0}'&`$select=$selfServiceSelect" -f (Format-ODataValue $selfServiceName)) `
        -Duplicate "More than one app registration is called '$selfServiceName'. Pass -SelfServiceAppId with the client id of the one to use. Nothing was written for it."
}

$selfServiceSp = $null
if ($selfServiceApp) {
    $selfServiceSp = Get-GraphOne "/v1.0/servicePrincipals?`$filter=appId eq '$($selfServiceApp.appId)'&`$select=id,appRoleAssignmentRequired,passwordCredentials,keyCredentials"
    $problems = @(Get-SelfServiceProblem $selfServiceApp $selfServiceSp $ownerIds)
    if ($problems) {
        throw ("Refusing the app registration '$selfServiceName' ($($selfServiceApp.appId)): it is not in the shape this script creates — " +
            ($problems -join '; ') + ". Nothing was written for it. Remove what is listed, or delete the registration so the next run creates a new one. An owner you mean to keep (a dedicated admin account): pass them with -Owner.")
    }
}

# Replaced on every run, not merged: IDemFlow's list stays the one place an origin is
# added, so an upgrade run needs no -RedirectUri to keep the two in step.
$selfServiceRedirectUris = @($redirectUris | ForEach-Object { "$($_.TrimEnd('/'))/me" } | Select-Object -Unique)
if (-not $instanceOrigin) {
    Write-Step "Every redirect URI is on localhost. For a deployed instance run again with -RedirectUri <its origin>." 'warn'
}

$selfServiceBody = @{
    spa                    = @{ redirectUris = $selfServiceRedirectUris }
    requiredResourceAccess = @($selfServiceAccess)
}
Add-AppDetail $selfServiceBody $selfServiceApp (New-AppNote 'IDemFlow Self-Service: app owners sign in with this app to answer App Owner Attestation for the apps they own.' $context.Account) `
    $(if ($instanceOrigin) { "$instanceOrigin/me/apps" })
$selfServiceCreated = -not $selfServiceApp
if ($selfServiceApp) {
    Invoke-GraphWrite -Method PATCH -Uri "/v1.0/applications/$($selfServiceApp.id)" -Body $selfServiceBody `
        -Description "update app registration '$selfServiceName' ($($selfServiceApp.appId))" | Out-Null
    Write-Step "App registration '$selfServiceName' ($($selfServiceApp.appId))" 'updated'
} else {
    # A delegated create adds no owner (verified live 2026-10-20), so the new
    # registration has none.
    $selfServiceBody.displayName = $selfServiceName
    $selfServiceBody.signInAudience = 'AzureADMyOrg'
    $created = Invoke-GraphWrite -Method POST -Uri '/v1.0/applications' -Body $selfServiceBody `
        -Description "create app registration '$selfServiceName'"
    if ($created) { $selfServiceApp = $created }
    Write-Step "App registration '$selfServiceName'$(if ($selfServiceApp.appId) { " ($($selfServiceApp.appId))" })" 'created'
}
Set-AppLogo $selfServiceApp $selfServiceName
Add-AppOwner $selfServiceApp $selfServiceName $ownerUsers -Created:$selfServiceCreated

# ── 6. Self-Service enterprise application ───────────────────────────────────

if ($selfServiceSp) {
    if ($selfServiceSp.appRoleAssignmentRequired) {
        Invoke-GraphWrite -Method PATCH -Uri "/v1.0/servicePrincipals/$($selfServiceSp.id)" -Body @{ appRoleAssignmentRequired = $false } `
            -Description "set 'Assignment required' to No on '$selfServiceName'" | Out-Null
        Write-Step "Enterprise application '$selfServiceName': 'Assignment required' set back to No — app owners who cannot sign in cannot answer, and a campaign would then deactivate their apps" 'updated'
    } else {
        Write-Step "Enterprise application '$selfServiceName' ($($selfServiceSp.id))" 'exists'
    }
} else {
    $selfServiceSp = Invoke-GraphWrite -Method POST -Uri '/v1.0/servicePrincipals' -Body @{ appId = $selfServiceApp.appId } `
        -Description "create the enterprise application for '$selfServiceName'"
    Write-Step "Enterprise application '$selfServiceName'" 'created'
}

# ── 7./8. The two groups and their role assignments ──────────────────────────

# Per group: find it (by id, or by a name that matches once) and refuse it if it is not
# hardened, or create it; then assign its role. A refused group stops the run before
# anything is written for it or after it.
$today = Get-Date -Format 'yyyy-MM-dd'
$GROUPS = @(
    @{
        Label = 'admin'; Name = $AdminGroupName; Id = $AdminGroupId; IdParameter = '-AdminGroupId'; Role = $adminRole
        Description = "Tier: T0 | Created: $today | Membership: assigned | Nesting: detective only (role-assignable) | PIM: none | Protection: role-assignable, no owners | Purpose: assigned the IDemFlow.Admin app role of the $DisplayName enterprise app"
    }
    @{
        Label = 'operator'; Name = $OperatorGroupName; Id = $OperatorGroupId; IdParameter = '-OperatorGroupId'; Role = $operatorRole
        Description = "Tier: T1 | Created: $today | Membership: assigned | Nesting: detective only (role-assignable) | PIM: none | Mitigation: reads break-glass ids and CA snapshots — members T0/T1 admins only | Protection: role-assignable, no owners | Purpose: assigned the IDemFlow.Operator app role of the $DisplayName enterprise app"
    }
)
$groupIds = @{}

foreach ($spec in $GROUPS) {
    $groupSelect = 'id,displayName,isAssignableToRole,groupTypes,securityEnabled,mailEnabled'
    if ($spec.Id) {
        $group = Invoke-MgGraphRequest -Method GET -OutputType PSObject -Uri "/v1.0/groups/$($spec.Id)?`$select=$groupSelect"
    } else {
        $group = Get-GraphOne ("/v1.0/groups?`$filter=displayName eq '{0}'&`$select=$groupSelect" -f (Format-ODataValue $spec.Name)) `
            -Duplicate "More than one group is called '$($spec.Name)'. Pass $($spec.IdParameter) with the object id of the one to use. Nothing was written for the $($spec.Label) group."
    }

    if ($group) {
        # Role-assignable is what keeps Groups and User Administrators and group owners
        # from changing the membership, and it is immutable — a plain group cannot be
        # hardened later, only replaced.
        $problems = @()
        if (-not $group.isAssignableToRole) { $problems += 'it is not role-assignable (only settable at creation)' }
        if (@($group.groupTypes) -contains 'DynamicMembership') { $problems += 'it has dynamic membership' }
        if (-not $group.securityEnabled) { $problems += 'it is not a security group' }
        if ($group.mailEnabled) { $problems += 'it is mail-enabled' }
        $owners = @(Get-OwnerName "groups/$($group.id)")
        if ($owners) { $problems += "it has owners ($($owners -join ', '))" }
        if ($problems) {
            throw ("Refusing the $($spec.Label) group '$($group.displayName)' ($($group.id)): " + ($problems -join '; ') +
                ". Nothing was written for it. Rename it so the next run creates a new group, or pass $($spec.IdParameter) with a group that fits.")
        }
        Write-Step "$($spec.Label) group '$($group.displayName)' ($($group.id))" 'exists'
        $spec.Name = $group.displayName
    } else {
        $group = Invoke-GraphWrite -Method POST -Uri '/v1.0/groups' -Body @{
            displayName        = $spec.Name
            description        = $spec.Description
            # mailNickname rejects spaces and most punctuation, so it is derived from
            # the group name rather than being a second thing the admin has to get right.
            mailNickname       = ($spec.Name -replace '[^A-Za-z0-9._-]', '')
            mailEnabled        = $false
            securityEnabled    = $true
            isAssignableToRole = $true
        } -Description "create role-assignable $($spec.Label) group '$($spec.Name)'"
        Write-Step "$($spec.Label) group '$($spec.Name)' (role-assignable)" 'created'
    }
    if ($group -and $group.id -and $group.id -in $groupIds.Values) {
        throw "The admin and the operator group are the same group ($($group.id)): its members would all be IDemFlow admins. Pass two different groups."
    }
    if ($group) { $groupIds[$spec.Label] = $group.id }

    # Read from the GROUP's side: a service principal's appRoleAssignedTo collection
    # holds every user and group ever assigned and pages at 100, while a group holds a
    # handful of assignments. Skipped when it exists — Graph answers 409 on a duplicate.
    if ($sp -and $group -and $sp.id -and $group.id) {
        $already = @(Get-GraphAll "/v1.0/groups/$($group.id)/appRoleAssignments") | Where-Object { $_.appRoleId -eq $spec.Role.id }
        if ($already) {
            Write-Step "Role assignment $($spec.Role.value) -> '$($group.displayName)'" 'exists'
        } else {
            Invoke-GraphWrite -Method POST -Uri "/v1.0/servicePrincipals/$($sp.id)/appRoleAssignedTo" -Body @{
                principalId = $group.id
                resourceId  = $sp.id
                appRoleId   = $spec.Role.id
            } -Description "assign $($spec.Role.value) to '$($spec.Name)'" | Out-Null
            Write-Step "Role assignment $($spec.Role.value) -> '$($spec.Name)'" 'created'
        }
    } elseif ($WhatIfPreference) {
        # On a dry run against a fresh tenant the group and the enterprise app do not
        # exist yet, so this write cannot be previewed the way the others are. Say so
        # rather than leaving a step silently missing from the preview.
        Write-Host "  What if: assign $($spec.Role.value) to '$($spec.Name)' (needs the objects above to exist first)" -ForegroundColor Magenta
    }
}

# ── 9. Paths around the groups ───────────────────────────────────────────────

# Reported on every run, never removed: removing an assignment or an owner the script
# matched wrongly would cut a working admin path. Owners of the registration or its
# enterprise app can add redirect URIs or secrets and assign either role, so only those
# named with -Owner pass silently; a role assigned to anyone but its group is a way in
# that the group's protection does not cover.
$pathWarnings = 0
if ($sp -and $sp.id) {
    $roleNames = @{ $adminRole.id = $adminRole.value; $operatorRole.id = $operatorRole.value }
    Get-GraphAll "/v1.0/servicePrincipals/$($sp.id)/appRoleAssignedTo" |
        Where-Object { $roleNames.ContainsKey($_.appRoleId) -and $_.principalId -notin $groupIds.Values } |
        ForEach-Object {
            Write-Step "$($roleNames[$_.appRoleId]) is assigned to $($_.principalType) '$($_.principalDisplayName)' ($($_.principalId)), not through its group. Remove it under Enterprise applications -> $DisplayName -> Users and groups." 'warn'
            $pathWarnings++
        }
    $owners = @(Get-OwnerName "applications/$($app.id)" -Except $ownerIds) + @(Get-OwnerName "servicePrincipals/$($sp.id)" -Except $ownerIds)
    foreach ($unnamed in $owners) {
        Write-Step "Owner of the $DisplayName app registration or its enterprise app, not named with -Owner: $unnamed. Owners can add redirect URIs or secrets and so take the app over — remove them, or name them with -Owner if they are meant (dedicated admin accounts only)." 'warn'
        $pathWarnings++
    }
}

# ── 10. Assignment required ──────────────────────────────────────────────────

# A service principal created above already has it — and on a -WhatIf run against a
# fresh tenant ($sp unset) the real run would create it with it. An existing one is
# switched only on request: too early, it locks everyone but active Global
# Administrators out of an empty admin group.
$assignmentRequired = (-not $sp) -or $sp.appRoleAssignmentRequired
if ($sp -and $sp.id -and -not $assignmentRequired) {
    if ($RequireAssignment) {
        # Only a user can sign in, so only a user member counts.
        $adminMembers = @(if ($groupIds.admin) {
            Get-GraphAll "/v1.0/groups/$($groupIds.admin)/members?`$select=id" |
                Where-Object { $_.'@odata.type' -eq '#microsoft.graph.user' } | Select-Object -First 1
        })
        if (-not $adminMembers) {
            throw "Refusing -RequireAssignment: the admin group '$($GROUPS[0].Name)' has no user as direct member yet, so only active Global Administrators could sign in. Have a Privileged Role Administrator add your IDemFlow administrators first."
        }
        Invoke-GraphWrite -Method PATCH -Uri "/v1.0/servicePrincipals/$($sp.id)" -Body @{ appRoleAssignmentRequired = $true } `
            -Description "set 'Assignment required' to Yes on '$DisplayName'" | Out-Null
        Write-Step "Enterprise application '$DisplayName': 'Assignment required' = Yes" 'updated'
        $assignmentRequired = $true
    } else {
        Write-Step "'Assignment required' is No on the $DisplayName enterprise app: every user and guest of this tenant can sign in. Once the admin group has members, run again with -RequireAssignment$ownerArgument." 'warn'
    }
}

# ── 11. What the admin still has to do ───────────────────────────────────────

$selfServiceIdOut = if ($selfServiceApp -and $selfServiceApp.appId) { $selfServiceApp.appId } else { '<app id — run again without -WhatIf>' }
$adminGroupOut = if ($groupIds.admin) { $groupIds.admin } else { '<group id — run again without -WhatIf>' }
$operatorGroupOut = if ($groupIds.operator) { $groupIds.operator } else { '<group id — run again without -WhatIf>' }

Write-Host ""
Write-Host "Next steps" -ForegroundColor White
Write-Host ""
Write-Host "1. Grant admin consent to both registrations (a Global Administrator, once each):" -ForegroundColor White
Write-Host "   Entra portal -> App registrations -> $DisplayName -> API permissions -> Grant admin consent" -ForegroundColor Cyan
Write-Host "   Entra portal -> App registrations -> $selfServiceName -> API permissions -> Grant admin consent" -ForegroundColor Cyan
Write-Host "   $selfServiceName must list exactly User.Read and Application.ReadWrite.All: every user who signs" -ForegroundColor DarkGray
Write-Host "   in gets what it holds, so revoke anything under 'Other permissions granted'." -ForegroundColor DarkGray
Write-Host ""
Write-Host "2. Have a Privileged Role Administrator add members — direct members only, no nested groups:" -ForegroundColor White
Write-Host "   '$($GROUPS[0].Name)'    — whoever may change instance settings, jobs and the desired state" -ForegroundColor DarkGray
Write-Host "   '$($GROUPS[1].Name)' — the T0/T1 admins who use the domain pages" -ForegroundColor DarkGray
Write-Host "   App owners need neither: they answer through $selfServiceName." -ForegroundColor DarkGray
if (-not $assignmentRequired) {
    Write-Host "   Then run this script again with -RequireAssignment$ownerArgument." -ForegroundColor DarkGray
}
Write-Host ""
$step = 3
if ($pathWarnings) {
    Write-Host "$step. Remove what the [warn] lines above name: role assignments outside the two groups" -ForegroundColor White
    Write-Host "   and owners of the $DisplayName registration and its enterprise app not named with -Owner." -ForegroundColor DarkGray
    Write-Host ""
    $step++
}
Write-Host "$step. Configure the IDemFlow instance with these values" -ForegroundColor White
Write-Host "   (src/gui/.env locally, the container environment, or Deploy-IdemFlowWebApp.ps1's parameters):" -ForegroundColor DarkGray
Write-Host ""
Write-Host "   ENTRA_CLIENT_ID=$appIdOut" -ForegroundColor Green
Write-Host "   ENTRA_TENANT_ID=$TenantId" -ForegroundColor Green
Write-Host "   ENTRA_SELF_SERVICE_CLIENT_ID=$selfServiceIdOut" -ForegroundColor Green
Write-Host "   ENTRA_ADMIN_GROUP_ID=$adminGroupOut" -ForegroundColor Green
Write-Host "   ENTRA_OPERATOR_GROUP_ID=$operatorGroupOut" -ForegroundColor Green
Write-Host ""
Write-Host "   Without ENTRA_CLIENT_ID and ENTRA_TENANT_ID the backend refuses every /api route" -ForegroundColor DarkGray
Write-Host "   except /api/health, /api/branding, /api/branding/logo and /api/auth-config (503)." -ForegroundColor DarkGray
Write-Host ""
# docker-compose.yml fills ENTRA_* from them; Vite reads them at build time. An App Service web app gets the ids from ENTRA_*.
Write-Host "   For Docker Compose (root .env, which fills ENTRA_* from them) and a local src/gui/.env;" -ForegroundColor DarkGray
Write-Host "   not needed on Azure App Service:" -ForegroundColor DarkGray
Write-Host "   VITE_ENTRA_CLIENT_ID=$appIdOut" -ForegroundColor Green
Write-Host "   VITE_ENTRA_TENANT_ID=$TenantId" -ForegroundColor Green
Write-Host ""
$step++
Write-Host "$step. Everyone already signed in signs out and back in — roles and groups only reach" -ForegroundColor White
Write-Host "   IDemFlow with a new token." -ForegroundColor DarkGray
Write-Host ""
$step++
Write-Host "$step. Optional, for scheduled jobs and reports: set up the backend identity." -ForegroundColor White
Write-Host "   Prefer a managed identity: no secret to rotate or leak." -ForegroundColor DarkGray
# The identity exists only once the host does; on App Service the deploy script switches it on.
Write-Host "   On Azure App Service run scripts/Deploy-IdemFlowWebApp.ps1 first: it switches on the web app's" -ForegroundColor DarkGray
Write-Host "   managed identity and prints this call with its id (or -CreateNew, for a subscription in another tenant)." -ForegroundColor DarkGray
Write-Host "   Functions or Container Apps: switch on its identity (Identity -> System assigned), then:" -ForegroundColor DarkGray
Write-Host "   scripts/Initialize-IdemFlowBackendIdentity.ps1 -TenantId $TenantId -IdentityId <its object (principal) id>" -ForegroundColor Cyan
Write-Host "   Outside Azure (on-premises, another cloud), a new app registration:" -ForegroundColor DarkGray
Write-Host "   scripts/Initialize-IdemFlowBackendIdentity.ps1 -TenantId $TenantId -CreateNew" -ForegroundColor Cyan
Write-Host ""
Write-Host "Full walkthrough: docs/setup/README.md" -ForegroundColor DarkGray
Write-Host ""

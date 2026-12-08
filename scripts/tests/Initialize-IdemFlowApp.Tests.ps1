<#
.SYNOPSIS
    Offline self-check for Initialize-IdemFlowApp.ps1. No tenant, no network, no framework.

.DESCRIPTION
    Shadows Connect-MgGraph and Invoke-MgGraphRequest with mocks (a PowerShell function
    shadows a cmdlet of the same name in the caller's scope chain), runs the setup script
    against a fixture tenant, and asserts on the requests it tried to send.

    What is pinned, because each one fails SILENTLY in a real tenant:
      * the app role ids are REUSED on a repeat run — regenerating one orphans every
        existing assignment, which locks the admins out of their own Settings area
      * each group's role assignment carries that same id
      * `groupMembershipClaims` is "DirectoryRole, ApplicationGroup" — without it Entra
        emits no `wids` (Global Administrator path) or `groups` (the pinned groups)
      * the Self-Service registration holds exactly its two scopes, and its redirect
        URIs follow IDemFlow's
      * an object the script would adopt but did not create in its shape — a group or a
        Self-Service registration someone else could control, a duplicated name — is
        refused before anything is written for it
      * a resource whose service principal is missing (Power BI in a tenant that never
        used it) is skipped, not fatal

    Run:  pwsh -NoProfile -File scripts/tests/Initialize-IdemFlowApp.Tests.ps1
    Exits non-zero if any assertion failed.
#>

$ErrorActionPreference = 'Stop'

$SCRIPT          = Join-Path $PSScriptRoot '../Initialize-IdemFlowApp.ps1'
$TENANT          = '22222222-2222-2222-2222-222222222222'
$APP_ID          = '11111111-1111-1111-1111-111111111111'
$APP_OID         = 'app-object-id'
$SP_OID          = 'sp-object-id'
$SS_APP_ID       = '44444444-4444-4444-4444-444444444444'
$SS_OID          = 'ss-app-object-id'
$SS_SP_OID       = 'ss-sp-object-id'
$ADMIN_GROUP     = '55555555-5555-5555-5555-555555555555'
$OPERATOR_GROUP  = '66666666-6666-6666-6666-666666666666'
$ADMIN_ROLE_ID   = '99999999-9999-9999-9999-999999999999'
$OPERATOR_ROLE_ID = '88888888-8888-8888-8888-888888888888'

# ── Assertions ───────────────────────────────────────────────────────────────

$script:Failures = 0

function Assert-True {
    param([bool]$Condition, [string]$Because)
    if ($Condition) {
        Write-Host "  ok   $Because" -ForegroundColor DarkGray
    } else {
        Write-Host "  FAIL $Because" -ForegroundColor Red
        $script:Failures++
    }
}

# ── Fixture tenant ───────────────────────────────────────────────────────────

# What the mock pretends already exists: URI regex -> GET answer, first match wins.
# Global, not script-scoped: the mocks are called from inside the script under test,
# and `$script:` would resolve against THAT script's scope, where these do not exist.
$global:World = [ordered]@{}

# Every write the script attempted, in order.
$global:Writes = [System.Collections.Generic.List[object]]::new()

# Every read, for the assertions about which lookups ran.
$global:Gets = [System.Collections.Generic.List[string]]::new()

# Everything the run printed, for the assertions about what it CLAIMS it did.
$global:Output = [System.Collections.Generic.List[string]]::new()

# Which tenant the mocked session believes it is connected to, and what it asked for.
$global:ContextTenant = $TENANT
$global:ConnectScopes = $null

# Writes to fail before they succeed: URI regex -> @{ Count; Message }. And the seconds
# the script would have waited between attempts — the mock never sleeps.
$global:FailWrites = @{}
$global:Slept = 0
function Start-Sleep { param([int]$Seconds) $global:Slept += $Seconds }

<# Build a resource service principal whose oauth2PermissionScopes cover any name
   the script asks for — the GUIDs are derived from the name so an assertion can
   tell which permission an id came from. #>
function New-ResourceSp {
    param([string]$Id, [string[]]$ScopeNames)
    return [pscustomobject]@{
        id                    = $Id
        oauth2PermissionScopes = @($ScopeNames | ForEach-Object {
            [pscustomobject]@{ id = "scope-$_"; value = $_ }
        })
    }
}

# The scope names the script currently asks for, read out of the script itself so a
# new permission does not have to be mirrored here by hand.
$scriptText = Get-Content $SCRIPT -Raw
$declaredScopes = [regex]::Matches($scriptText, "(?sm)^\s*Scopes\s*=\s*@\((.*?)\)") | ForEach-Object {
    [regex]::Matches($_.Groups[1].Value, "'([^']+)'") | ForEach-Object { $_.Groups[1].Value }
}

function Connect-MgGraph {
    param([string]$TenantId, [string[]]$Scopes, [switch]$NoWelcome)
    $global:ConnectScopes = $Scopes
}

function Get-MgContext {
    return [pscustomobject]@{ TenantId = $global:ContextTenant; Account = 'deployer@contoso.example' }
}

<# Keep only the fields a GET's $select asks for (and @odata.* annotations), as Graph
   does, so a property the script forgot to select reads as missing here too. #>
function Select-Projection {
    param($Answer, [string]$Uri)
    if ($Uri -notmatch '[?&]\$select=([^&]+)') { return $Answer }
    $fields = $Matches[1] -split ','
    $project = {
        param($Object)
        $kept = [ordered]@{}
        foreach ($prop in $Object.PSObject.Properties) {
            if ($prop.Name -in $fields -or $prop.Name -like '@odata.*') { $kept[$prop.Name] = $prop.Value }
        }
        [pscustomobject]$kept
    }
    if ($Answer.PSObject.Properties.Name -notcontains 'value') { return & $project $Answer }
    $page = [ordered]@{ value = @($Answer.value | ForEach-Object { & $project $_ }) }
    foreach ($prop in $Answer.PSObject.Properties) { if ($prop.Name -like '@odata.*') { $page[$prop.Name] = $prop.Value } }
    return [pscustomobject]$page
}

function Invoke-MgGraphRequest {
    param([string]$Method, [string]$Uri, $Body, [string]$ContentType, [string]$OutputType, [string]$InputFilePath)

    if ($Method -eq 'GET') {
        $global:Gets.Add($Uri)
        foreach ($key in $global:World.Keys) {
            if ($Uri -match $key) { return Select-Projection $global:World[$key] $Uri }
        }
        # Graph answers an unknown user with 404, not with an empty object.
        if ($Uri -match '^/v1\.0/users/') {
            throw [Microsoft.PowerShell.Commands.HttpResponseException]::new('Response status code does not indicate success: NotFound (Not Found).', [System.Net.Http.HttpResponseMessage]::new(404))
        }
        return [pscustomobject]@{ value = @() }
    }

    foreach ($key in $global:FailWrites.Keys) {
        if ($Uri -match $key -and $global:FailWrites[$key].Count -gt 0) {
            $global:FailWrites[$key].Count--
            throw $global:FailWrites[$key].Message
        }
    }
    $parsed = if ($Body) { $Body | ConvertFrom-Json }
    $global:Writes.Add([pscustomobject]@{ Method = $Method; Uri = $Uri; Body = $parsed; InputFile = $InputFilePath })

    # Answer creates with the object Graph would return, so the script can chain.
    if ($Uri -eq '/v1.0/applications') {
        if ($parsed.displayName -match 'Self-Service|selfservice') { return [pscustomobject]@{ id = $SS_OID; appId = $SS_APP_ID } }
        return [pscustomobject]@{ id = $APP_OID; appId = $APP_ID }
    }
    if ($Uri -eq '/v1.0/servicePrincipals') {
        if ($parsed.appId -eq $SS_APP_ID) { return [pscustomobject]@{ id = $SS_SP_OID; appId = $SS_APP_ID; appRoleAssignmentRequired = $false } }
        return [pscustomobject]@{ id = $SP_OID; appId = $APP_ID; appRoleAssignmentRequired = [bool]$parsed.appRoleAssignmentRequired }
    }
    if ($Uri -eq '/v1.0/groups') {
        $id = if ($parsed.displayName -match 'operator') { $OPERATOR_GROUP } else { $ADMIN_GROUP }
        return [pscustomobject]@{ id = $id; displayName = $parsed.displayName }
    }
    return $null
}

<#
 Reset the fixture and run the script once, swallowing its console output.
 Returns the error message if the run aborted, $null if it completed — the guards
 are as much part of the contract as the writes are.
#>
function Invoke-Setup {
    param($World, [hashtable]$Params = @{})
    $global:World = $World
    $global:Writes.Clear()
    $global:Gets.Clear()
    $global:Output.Clear()
    $global:ConnectScopes = $null
    $global:Slept = 0
    $splat = @{ TenantId = $TENANT } + $Params
    try {
        & $SCRIPT @splat *>&1 | ForEach-Object { $global:Output.Add(($_ | Out-String)) }
        return $null
    } catch {
        return $_.Exception.Message
    }
}

function Get-Write {
    param([string]$Method, [string]$UriPattern)
    @($global:Writes | Where-Object { $_.Method -match "^$Method$" -and $_.Uri -match $UriPattern })
}

function Test-Printed {
    param([string]$Pattern)
    return @($global:Output | Where-Object { $_ -match $Pattern }).Count -gt 0
}

function New-List { param([object[]]$Items) [pscustomobject]@{ value = @($Items) } }

<# The four resource service principals, all present — a fresh tenant. #>
function New-FullWorld {
    $w = [ordered]@{}
    $w["servicePrincipals\?.*00000003-0000-0000-c000-000000000000"] = New-List @((New-ResourceSp 'graph-sp' $declaredScopes))
    $w["servicePrincipals\?.*797f4846-ba00-4fd7-ba43-dac1f8f63013"] = New-List @((New-ResourceSp 'arm-sp' $declaredScopes))
    $w["servicePrincipals\?.*00000002-0000-0ff1-ce00-000000000000"] = New-List @((New-ResourceSp 'exo-sp' $declaredScopes))
    $w["servicePrincipals\?.*00000009-0000-0000-c000-000000000000"] = New-List @((New-ResourceSp 'pbi-sp' $declaredScopes))
    return $w
}

<# A Self-Service registration in exactly the shape the script creates. #>
function New-SelfServiceApp {
    return [pscustomobject]@{
        id                  = $SS_OID
        appId               = $SS_APP_ID
        signInAudience      = 'AzureADMyOrg'
        web                 = [pscustomobject]@{
            redirectUris          = @()
            implicitGrantSettings = [pscustomobject]@{ enableIdTokenIssuance = $false; enableAccessTokenIssuance = $false }
        }
        publicClient        = [pscustomobject]@{ redirectUris = @() }
        identifierUris      = @()
        api                 = [pscustomobject]@{ oauth2PermissionScopes = @(); requestedAccessTokenVersion = $null }
        appRoles            = @()
        passwordCredentials = @()
        keyCredentials      = @()
    }
}

function New-HardenedGroup {
    param([string]$Id, [string]$Name)
    return [pscustomobject]@{ id = $Id; displayName = $Name; isAssignableToRole = $true; groupTypes = @(); securityEnabled = $true }
}

<# A home tenant the script has already configured. #>
function New-ConfiguredWorld {
    $w = New-FullWorld
    $w["applications\?.*Self-Service"] = New-List @((New-SelfServiceApp))
    $w["applications\?.*eq 'IDemFlow'&"] = New-List @([pscustomobject]@{
        id       = $APP_OID
        appId    = $APP_ID
        appRoles = @(
            [pscustomobject]@{ id = $ADMIN_ROLE_ID; value = 'IDemFlow.Admin' }
            [pscustomobject]@{ id = $OPERATOR_ROLE_ID; value = 'IDemFlow.Operator' }
            [pscustomobject]@{ id = 'other-role-id'; value = 'Tenant.Custom'; origin = 'Application'
                               displayName = 'Custom'; description = 'x'
                               allowedMemberTypes = @('User'); isEnabled = $true }
        )
        # Trailing slash on purpose: the Self-Service URI must not become "…//me".
        spa = [pscustomobject]@{ redirectUris = @('https://idemflow.example.com/') }
    })
    $w["servicePrincipals\?.*$SS_APP_ID"] = New-List @([pscustomobject]@{ id = $SS_SP_OID; appId = $SS_APP_ID; appRoleAssignmentRequired = $false; passwordCredentials = @(); keyCredentials = @() })
    $w["servicePrincipals\?.*$APP_ID"] = New-List @([pscustomobject]@{ id = $SP_OID; appId = $APP_ID; appRoleAssignmentRequired = $false })
    $w["groups\?.*idemflow-admin'"] = New-List @((New-HardenedGroup $ADMIN_GROUP 'grp-app-idemflow-admin'))
    $w["groups\?.*idemflow-operator'"] = New-List @((New-HardenedGroup $OPERATOR_GROUP 'grp-app-idemflow-operator'))
    $w["groups/$ADMIN_GROUP/appRoleAssignments"] = New-List @([pscustomobject]@{ principalId = $ADMIN_GROUP; appRoleId = $ADMIN_ROLE_ID })
    $w["groups/$OPERATOR_GROUP/appRoleAssignments"] = New-List @([pscustomobject]@{ principalId = $OPERATOR_GROUP; appRoleId = $OPERATOR_ROLE_ID })
    $w["servicePrincipals/$SP_OID/appRoleAssignedTo"] = New-List @(
        [pscustomobject]@{ principalId = $ADMIN_GROUP; principalType = 'Group'; principalDisplayName = 'grp-app-idemflow-admin'; appRoleId = $ADMIN_ROLE_ID }
        [pscustomobject]@{ principalId = $OPERATOR_GROUP; principalType = 'Group'; principalDisplayName = 'grp-app-idemflow-operator'; appRoleId = $OPERATOR_ROLE_ID }
    )
    return $w
}

# ── 1. Fresh home tenant: everything is created, once ───────────────────────

Write-Host "`nFresh home tenant" -ForegroundColor White
$err = Invoke-Setup (New-FullWorld)

Assert-True ($null -eq $err) "completes without error ($err)"
Assert-True (Test-Printed "Signed in as deployer@contoso\.example in tenant $TENANT") 'names the signed-in account and its tenant'
foreach ($scope in 'Application.ReadWrite.All', 'AppRoleAssignment.ReadWrite.All', 'Group.ReadWrite.All', 'RoleManagement.ReadWrite.Directory') {
    Assert-True ($global:ConnectScopes -contains $scope) "signs in with $scope"
}

$appPost = Get-Write POST '^/v1\.0/applications$' | Where-Object { $_.Body.displayName -eq 'IDemFlow' }
Assert-True (@($appPost).Count -eq 1) 'creates exactly one IDemFlow app registration'
Assert-True ($appPost.Body.requiredResourceAccess.Count -eq 4) 'declares permissions on all four resources'
Assert-True ($appPost.Body.groupMembershipClaims -eq 'DirectoryRole, ApplicationGroup') 'sets groupMembershipClaims to DirectoryRole, ApplicationGroup (wids + the pinned groups)'
Assert-True ($appPost.Body.spa.redirectUris -contains 'http://localhost:5173') 'registers the SPA redirect URI'
Assert-True ($appPost.Body.signInAudience -eq 'AzureADMyOrg') 'is single-tenant'

$adminRole = $appPost.Body.appRoles | Where-Object { $_.value -ceq 'IDemFlow.Admin' }
$operatorRole = $appPost.Body.appRoles | Where-Object { $_.value -ceq 'IDemFlow.Operator' }
Assert-True ($null -ne $adminRole -and $null -ne $operatorRole) 'declares IDemFlow.Admin and IDemFlow.Operator, case exact'
Assert-True ($adminRole.id -ne $operatorRole.id) 'the two roles have distinct ids'
Assert-True (($adminRole.allowedMemberTypes -join ',') -eq 'User' -and ($operatorRole.allowedMemberTypes -join ',') -eq 'User') 'both roles are for users and groups only'
Assert-True ($adminRole.isEnabled -and $operatorRole.isEnabled) 'both roles are enabled'
Assert-True ($adminRole.description -match 'Includes everything IDemFlow Operator can do') 'the Admin description says it includes Operator'

$graphAccess = $appPost.Body.requiredResourceAccess | Where-Object { $_.resourceAppId -eq '00000003-0000-0000-c000-000000000000' }
Assert-True (@($graphAccess.resourceAccess).Count -gt 30) 'asks for the full Graph permission set'
Assert-True (@($appPost.Body.requiredResourceAccess.resourceAccess | Where-Object { $_.type -ne 'Scope' }).Count -eq 0) `
    'every permission is DELEGATED (type Scope), never an application permission'

$spPost = Get-Write POST '^/v1\.0/servicePrincipals$' | Where-Object { $_.Body.appId -eq $APP_ID }
Assert-True (@($spPost).Count -eq 1 -and $spPost.Body.appRoleAssignmentRequired -eq $true) 'creates the IDemFlow enterprise app with Assignment required = Yes'

$ssPost = Get-Write POST '^/v1\.0/applications$' | Where-Object { $_.Body.displayName -eq 'IDemFlow Self-Service' }
Assert-True (@($ssPost).Count -eq 1) 'creates the IDemFlow Self-Service app registration'
Assert-True ($ssPost.Body.signInAudience -eq 'AzureADMyOrg') 'Self-Service is single-tenant'
Assert-True ((@($ssPost.Body.spa.redirectUris) -join ',') -eq 'http://localhost:5173/me') "Self-Service redirects to IDemFlow's origin + /me"
Assert-True (@($ssPost.Body.requiredResourceAccess).Count -eq 1 -and $ssPost.Body.requiredResourceAccess[0].resourceAppId -eq '00000003-0000-0000-c000-000000000000') `
    'Self-Service asks Microsoft Graph only'
Assert-True ((@($ssPost.Body.requiredResourceAccess[0].resourceAccess.id) -join ',') -eq 'scope-User.Read,scope-Application.ReadWrite.All') `
    'Self-Service holds exactly User.Read and Application.ReadWrite.All'
Assert-True ($null -eq $ssPost.Body.appRoles -and $null -eq $ssPost.Body.groupMembershipClaims) 'Self-Service has no app roles and no group claims'

$ssSpPost = Get-Write POST '^/v1\.0/servicePrincipals$' | Where-Object { $_.Body.appId -eq $SS_APP_ID }
Assert-True (@($ssSpPost).Count -eq 1 -and -not $ssSpPost.Body.appRoleAssignmentRequired) 'creates the Self-Service enterprise app without Assignment required'

$groupPosts = Get-Write POST '^/v1\.0/groups$'
Assert-True ($groupPosts.Count -eq 2) 'creates two groups'
foreach ($g in $groupPosts) {
    Assert-True ($g.Body.isAssignableToRole -eq $true -and $g.Body.securityEnabled -eq $true -and $g.Body.mailEnabled -eq $false) `
        "'$($g.Body.displayName)' is a role-assignable security group"
    Assert-True (-not ($g.Body.PSObject.Properties.Name -match 'owners')) "'$($g.Body.displayName)' is created without owners"
    Assert-True ($g.Body.description -match 'Nesting: detective only \(role-assignable\)' -and $g.Body.description -match 'Protection: role-assignable, no owners') `
        "'$($g.Body.displayName)' carries the naming-convention description"
}
$adminPost = $groupPosts | Where-Object { $_.Body.displayName -eq 'grp-app-idemflow-admin' }
$operatorPost = $groupPosts | Where-Object { $_.Body.displayName -eq 'grp-app-idemflow-operator' }
Assert-True ($adminPost.Body.description -match '^Tier: T0 \|') 'the admin group is T0'
Assert-True ($operatorPost.Body.description -match '^Tier: T1 \|' -and $operatorPost.Body.description -match 'Mitigation: ') 'the operator group is T1 with its mitigation'

$assignments = Get-Write POST 'appRoleAssignedTo'
Assert-True ($assignments.Count -eq 2) 'assigns both groups'
Assert-True (@($assignments | Where-Object { $_.Body.principalId -eq $ADMIN_GROUP -and $_.Body.appRoleId -eq $adminRole.id }).Count -eq 1) 'admin group -> the IDemFlow.Admin id the app declared'
Assert-True (@($assignments | Where-Object { $_.Body.principalId -eq $OPERATOR_GROUP -and $_.Body.appRoleId -eq $operatorRole.id }).Count -eq 1) 'operator group -> the IDemFlow.Operator id the app declared'

Assert-True (Test-Printed "ENTRA_SELF_SERVICE_CLIENT_ID=$SS_APP_ID") 'prints ENTRA_SELF_SERVICE_CLIENT_ID'
Assert-True (Test-Printed "ENTRA_ADMIN_GROUP_ID=$ADMIN_GROUP") 'prints ENTRA_ADMIN_GROUP_ID'
Assert-True (Test-Printed "ENTRA_OPERATOR_GROUP_ID=$OPERATOR_GROUP") 'prints ENTRA_OPERATOR_GROUP_ID'
Assert-True (-not (Test-Printed "Assignment required' is No")) 'no Assignment-required warning for an app created with it'
Assert-True (Test-Printed 'Every redirect URI is on localhost') 'warns that every redirect URI is localhost'

# ── 2. Repeat run: nothing is created, the role ids survive ──────────────────

Write-Host "`nRepeat run against a configured home tenant" -ForegroundColor White
$err = Invoke-Setup (New-ConfiguredWorld) @{ RedirectUri = @('http://localhost:5173') }

Assert-True ($null -eq $err) "completes without error ($err)"
Assert-True ((Get-Write POST '.').Count -eq 0) 'creates nothing on a second run'
$patches = Get-Write PATCH '.'
Assert-True ($patches.Count -eq 2) 'its only writes are the PATCHes of the two registrations'

$patch = Get-Write PATCH "applications/$APP_OID$"
Assert-True (($patch.Body.appRoles | Where-Object { $_.value -eq 'IDemFlow.Admin' }).id -eq $ADMIN_ROLE_ID) 'REUSES the IDemFlow.Admin id (a new id would orphan every assignment)'
Assert-True (($patch.Body.appRoles | Where-Object { $_.value -eq 'IDemFlow.Operator' }).id -eq $OPERATOR_ROLE_ID) 'REUSES the IDemFlow.Operator id'
$keptRole = $patch.Body.appRoles | Where-Object { $_.value -eq 'Tenant.Custom' }
Assert-True (@($keptRole).Count -eq 1 -and $keptRole.id -eq 'other-role-id' -and $keptRole.isEnabled -eq $true) 'keeps app roles the tenant added itself'
Assert-True ($null -eq $keptRole.origin) 'strips the read-only origin property off a preserved app role'
Assert-True ($patch.Body.spa.redirectUris -contains 'https://idemflow.example.com/' -and $patch.Body.spa.redirectUris -contains 'http://localhost:5173') `
    'keeps registered redirect URIs and adds the requested one'
Assert-True ($null -eq $patch.Body.signInAudience) 'does not PATCH signInAudience (Graph rejects the change on a consented app)'
Assert-True ($null -eq $patch.Body.displayName) 'does not rename the registration'

$ssPatch = Get-Write PATCH "applications/$SS_OID$"
Assert-True ((@($ssPatch.Body.spa.redirectUris) -join ',') -eq 'https://idemflow.example.com/me,http://localhost:5173/me') `
    "replaces the Self-Service redirect URIs with IDemFlow's, each + /me, no double slash"
Assert-True ((@($ssPatch.Body.requiredResourceAccess[0].resourceAccess.id) -join ',') -eq 'scope-User.Read,scope-Application.ReadWrite.All') `
    'resets the Self-Service permissions to the canonical two'
Assert-True ($null -eq $ssPatch.Body.signInAudience -and $null -eq $ssPatch.Body.displayName) 'leaves the Self-Service name and audience alone'
Assert-True (Test-Printed "Assignment required' is No") 'warns while Assignment required is No on IDemFlow'
Assert-True (Test-Printed '-RequireAssignment') 'names -RequireAssignment as the way to switch it'
Assert-True (-not (Test-Printed '\[warn\].*not through its group')) 'no warning for the two groups'
Assert-True (-not (Test-Printed 'Every redirect URI is on localhost')) 'no localhost warning with a deployed origin'

# ── 3. A resource the tenant never provisioned ───────────────────────────────

Write-Host "`nTenant without a Power BI service principal" -ForegroundColor White
$world = New-FullWorld
$world.Remove("servicePrincipals\?.*00000009-0000-0000-c000-000000000000")
$err = Invoke-Setup $world

$appPost = Get-Write POST '^/v1\.0/applications$' | Where-Object { $_.Body.displayName -eq 'IDemFlow' }
Assert-True ($null -eq $err) "still completes the setup ($err)"
Assert-True ($appPost.Body.requiredResourceAccess.Count -eq 3) 'declares the three resources that do exist'

# ── 4. -WhatIf writes nothing ────────────────────────────────────────────────

Write-Host "`nDry run (-WhatIf)" -ForegroundColor White
$err = Invoke-Setup (New-FullWorld) @{ WhatIf = $true }
Assert-True ($null -eq $err) "completes without error ($err)"
Assert-True ($global:Writes.Count -eq 0) 'sends no write request at all'
Assert-True (-not (Test-Printed '\[created\]|\[updated\]')) `
    'reports nothing as created or updated — a dry run that claims it wrote is worse than no dry run'
Assert-True (@($global:Output | Where-Object { $_ -match 'What if' }).Count -ge 8) `
    'names every write it would have made (2 registrations, 2 enterprise apps, 2 groups, 2 assignments)'
Assert-True (-not (Test-Printed '-RequireAssignment')) 'does not ask for -RequireAssignment: the real run creates the app with it'

Write-Host "`nDry run (-WhatIf) against a configured tenant" -ForegroundColor White
$world = New-ConfiguredWorld
$world["groups/$ADMIN_GROUP/members"] = New-List @([pscustomobject]@{ id = 'member-1'; '@odata.type' = '#microsoft.graph.user' })
$err = Invoke-Setup $world @{ WhatIf = $true; RequireAssignment = $true }
Assert-True ($null -eq $err) "completes without error ($err)"
Assert-True ($global:Writes.Count -eq 0) 'sends no write request, -RequireAssignment included'
Assert-True (Test-Printed "What if: set 'Assignment required' to Yes") 'previews the Assignment-required switch'
Assert-True ((Test-Printed "ENTRA_SELF_SERVICE_CLIENT_ID=$SS_APP_ID") -and (Test-Printed "ENTRA_ADMIN_GROUP_ID=$ADMIN_GROUP") -and (Test-Printed "ENTRA_OPERATOR_GROUP_ID=$OPERATOR_GROUP")) `
    'prints the ids of the existing Self-Service registration and both groups'
Assert-True (Test-Printed 'except /api/health, /api/branding, /api/branding/logo and /api/auth-config \(503\)\.') 'names the four public routes in the 503 line'

# ── 5. Contradictory switches ────────────────────────────────────────────────

Write-Host "`n-ConnectedTenant with -RequireAssignment" -ForegroundColor White
$err = Invoke-Setup (New-FullWorld) @{ ConnectedTenant = $true; RequireAssignment = $true }
Assert-True ($null -ne $err -and $global:Writes.Count -eq 0 -and $null -eq $global:ConnectScopes) 'is refused before signing in or writing anything'

# ── 6. Connected to the wrong tenant ─────────────────────────────────────────

Write-Host "`nSession pointing at another tenant" -ForegroundColor White
$global:ContextTenant = '99999999-9999-9999-9999-999999999999'
$err = Invoke-Setup (New-FullWorld)
$global:ContextTenant = $TENANT

Assert-True ($null -ne $err) 'aborts instead of building the app in the wrong tenant'
Assert-True ($err -match '99999999') 'names the tenant it actually reached'
Assert-True ($global:Writes.Count -eq 0) 'writes nothing first'

# ── 7. Microsoft Graph unreadable ────────────────────────────────────────────

# Every tenant has a Microsoft Graph service principal, so an empty answer means the
# READ failed. Writing on would replace the app's permission list with a shorter one.
Write-Host "`nMicrosoft Graph permissions unresolvable" -ForegroundColor White
$world = New-FullWorld
$world.Remove("servicePrincipals\?.*00000003-0000-0000-c000-000000000000")
$err = Invoke-Setup $world

Assert-True ($null -ne $err) 'aborts rather than writing an incomplete permission set'
Assert-True ($err -match 'Microsoft Graph') 'says which resource could not be resolved'
Assert-True ($global:Writes.Count -eq 0) 'leaves the app registration untouched'

# ── 8. Names that need escaping in an OData filter ───────────────────────────

Write-Host "`nDisplay name with a space and an apostrophe" -ForegroundColor White
$err = Invoke-Setup (New-FullWorld) @{ DisplayName = "IDem'Flow Prod" }

$appLookup = $global:Gets | Where-Object { $_ -match '^/v1\.0/applications\?' } | Select-Object -First 1
Assert-True ($null -eq $err) "completes without error ($err)"
Assert-True ($appLookup -match "IDem%27%27Flow%20Prod") `
    'escapes the filter value: apostrophe doubled (so the literal does not end early), space percent-encoded'
Assert-True (@($global:Gets | Where-Object { $_ -match 'IDem%27%27Flow%20Prod%20Self-Service' }).Count -eq 1) `
    'names the Self-Service registration "<DisplayName> Self-Service" when -SelfServiceDisplayName is not passed'

Write-Host "`nSelf-Service registration with its own name" -ForegroundColor White
$world = New-FullWorld
$err = Invoke-Setup $world @{ DisplayName = 'app-contoso-idemflow'; SelfServiceDisplayName = 'app-contoso-idemflow-selfservice' }
Assert-True ($null -eq $err) "completes without error ($err)"
Assert-True (@($global:Gets | Where-Object { $_ -match "eq%20'app-contoso-idemflow-selfservice'|eq 'app-contoso-idemflow-selfservice'" }).Count -eq 1) 'looks it up by that name'
Assert-True (@(Get-Write POST '^/v1\.0/applications$' | Where-Object { $_.Body.displayName -ceq 'app-contoso-idemflow-selfservice' }).Count -eq 1) `
    'creates it under exactly that name, without the Self-Service suffix'

# ── 8b. Notes, home page, marketing URL and logo ─────────────────────────────

$ALICE = [pscustomobject]@{ id = 'alice-id'; userPrincipalName = 'alice_eadm@contoso.example' }
function New-OwnerWorld {
    param($World)
    $World["/v1.0/users/alice_eadm%40contoso\.example\?"] = $ALICE
    return $World
}

Write-Host "`nFresh tenant: notes, home page, marketing URL, logo and owners" -ForegroundColor White
$err = Invoke-Setup (New-OwnerWorld (New-FullWorld)) @{ RedirectUri = @('https://idemflow.example.com/'); Owner = @('alice_eadm@contoso.example, Alice_eadm@contoso.example') }
$appPost = Get-Write POST '^/v1\.0/applications$' | Where-Object { $_.Body.displayName -eq 'IDemFlow' }
$ssPost = Get-Write POST '^/v1\.0/applications$' | Where-Object { $_.Body.displayName -eq 'IDemFlow Self-Service' }
Assert-True ($null -eq $err) "completes without error ($err)"
Assert-True ($appPost.Body.notes -match "Set up: \d{4}-\d{2}-\d{2} by deployer@contoso\.example") 'notes say who set it up and when'
Assert-True ($global:ConnectScopes -contains 'Directory.Read.All') 'signs in with Directory.Read.All, which adding an owner takes'
foreach ($oid in $APP_OID, $SS_OID) {
    $ownerRefs = @(Get-Write POST "^/v1\.0/applications/$oid/owners/\`$ref$")
    Assert-True ($ownerRefs.Count -eq 1 -and $ownerRefs[0].Body.'@odata.id' -eq 'https://graph.microsoft.com/v1.0/directoryObjects/alice-id') `
        "makes the -Owner user owner of $oid, once, though named in two spellings in one comma list (pwsh -File)"
}
Assert-True ($appPost.Body.notes -match 'github\.com/junisconsulting/IDemFlow' -and $ssPost.Body.notes -match 'App Owner Attestation') 'notes say what each app is for and where it comes from'
Assert-True ($appPost.Body.web.homePageUrl -eq 'https://idemflow.example.com') 'IDemFlow: home page is the instance'
Assert-True ($ssPost.Body.web.homePageUrl -eq 'https://idemflow.example.com/me/apps') 'Self-Service: home page is the owner page'
Assert-True ($appPost.Body.info.marketingUrl -eq 'https://github.com/junisconsulting/IDemFlow' -and $ssPost.Body.info.marketingUrl -eq $appPost.Body.info.marketingUrl) `
    'both: marketing URL is the repository'
$logoPuts = @(Get-Write PUT '/logo$')
Assert-True ($logoPuts.Count -eq 2 -and @($logoPuts | Where-Object { $_.InputFile -match 'favicon\.png$' -and (Test-Path $_.InputFile) }).Count -eq 2) `
    'uploads the logo to both registrations, from a file that exists'
Assert-True ((Get-Write POST 'owners').Count -eq 2) 'makes nobody else owner, not the signed-in user either'
Assert-True (@($global:Gets | Where-Object { $_ -match '^/v1\.0/applications/.*/owners' }).Count -eq 0) `
    'does not read the owners of registrations it just created (a lagging replica may not know them yet)'

# `pwsh -File` hands `-RedirectUri a,b` over as one string, as it does with -Owner.
Write-Host "`n-RedirectUri as one comma list" -ForegroundColor White
$err = Invoke-Setup (New-FullWorld) @{ RedirectUri = @('https://a.example, https://b.example,') }
$appPost = Get-Write POST '^/v1\.0/applications$' | Where-Object { $_.Body.displayName -eq 'IDemFlow' }
$ssPost = Get-Write POST '^/v1\.0/applications$' | Where-Object { $_.Body.displayName -eq 'IDemFlow Self-Service' }
Assert-True ($null -eq $err) "completes without error ($err)"
Assert-True ((@($appPost.Body.spa.redirectUris) -join '|') -eq 'https://a.example|https://b.example') `
    'registers the two addresses of one comma list as two SPA redirect URIs (pwsh -File)'
Assert-True ((@($ssPost.Body.spa.redirectUris) -join '|') -eq 'https://a.example/me|https://b.example/me') 'Self-Service gets both, each + /me'

$err = Invoke-Setup (New-ConfiguredWorld) @{ RedirectUri = @('https://idemflow.example.com/,https://b.example') }
Assert-True ((@((Get-Write PATCH "applications/$APP_OID$").Body.spa.redirectUris) -join '|') -eq 'https://idemflow.example.com/|https://b.example') `
    'upgrade run: adds only the address of the list that is not registered yet'

$err = Invoke-Setup (New-FullWorld) @{ RedirectUri = @('https://a.example,b') }
Assert-True ($err -match "-RedirectUri 'b'") "refuses a list element that is no http(s) address, by name ($err)"
Assert-True ($global:Writes.Count -eq 0) 'and sends no write'

Write-Host "`nFresh tenant on localhost only, without -Owner" -ForegroundColor White
$err = Invoke-Setup (New-FullWorld)
Assert-True (@(Get-Write POST '^/v1\.0/applications$' | Where-Object { $_.Body.web }).Count -eq 0) 'sets no home page'
Assert-True ((Get-Write POST 'owners').Count -eq 0 -and -not ($global:ConnectScopes -contains 'Directory.Read.All')) 'adds no owner and asks for no directory read'

Write-Host "`n-Owner that does not exist" -ForegroundColor White
$err = Invoke-Setup (New-FullWorld) @{ Owner = @('nobody@contoso.example') }
Assert-True ($err -match "-Owner 'nobody@contoso\.example': no such user") "is refused ($err)"
Assert-True ($global:Writes.Count -eq 0) 'before anything is written'

Write-Host "`nExisting registration with notes, logo, a web redirect URI and its owner" -ForegroundColor White
$world = New-OwnerWorld (New-ConfiguredWorld)
$world["/v1.0/applications/$APP_OID/owners"] = New-List @($ALICE)
$world["/beta/applications/$APP_OID/owners"] = New-List @([pscustomobject]@{ id = 'alice-id'; displayName = 'Alice' })
$world["/beta/applications/$SS_OID/owners"] = New-List @([pscustomobject]@{ id = 'alice-id'; displayName = 'Alice' })
$world["/v1.0/applications/$SS_OID/owners"] = New-List @($ALICE)
$existing = $world["applications\?.*eq 'IDemFlow'&"].value[0]
$existing | Add-Member -NotePropertyName notes -NotePropertyValue 'Our own text'
$existing | Add-Member -NotePropertyName web -NotePropertyValue ([pscustomobject]@{ homePageUrl = $null; redirectUris = @('https://web.example/cb') })
$existing | Add-Member -NotePropertyName info -NotePropertyValue ([pscustomobject]@{ logoUrl = 'https://logo.example/x.png'; termsOfServiceUrl = 'https://contoso.example/tos' })
$err = Invoke-Setup $world @{ Owner = @('alice_eadm@contoso.example') }
$appPatch = Get-Write PATCH "applications/$APP_OID$"
Assert-True ($null -eq $err) "completes without error, the Self-Service owner named with -Owner accepted ($err)"
Assert-True (-not ($appPatch.Body.PSObject.Properties.Name -contains 'notes')) 'keeps the notes an admin wrote'
Assert-True ((Get-Write POST 'owners').Count -eq 0) 'adds no owner who already is one'
Assert-True (Test-Printed 'run again with -RequireAssignment -Owner alice_eadm@contoso\.example') 'the suggested re-run carries the same -Owner'
Assert-True (-not (Test-Printed '\[warn\].*Alice \(alice-id\)')) 'does not warn about an owner named with -Owner'
Assert-True ($appPatch.Body.web.homePageUrl -eq 'https://idemflow.example.com' -and @($appPatch.Body.web.redirectUris) -contains 'https://web.example/cb') `
    'fills the empty home page and sends the web redirect URI back with it'
Assert-True ($appPatch.Body.info.marketingUrl -and $appPatch.Body.info.termsOfServiceUrl -eq 'https://contoso.example/tos') `
    'fills the marketing URL and sends the terms URL back with it'
Assert-True ((Get-Write PUT "applications/$APP_OID/logo").Count -eq 0 -and (Get-Write PUT "applications/$SS_OID/logo").Count -eq 1) `
    'keeps an existing logo, uploads one where none is'

Write-Host "`nRegistration with an empty home page and another origin, run with a new one" -ForegroundColor White
$err = Invoke-Setup (New-ConfiguredWorld) @{ RedirectUri = @('https://new.example') }
Assert-True ($null -eq $err) "completes without error ($err)"
Assert-True ((Get-Write PATCH "applications/$APP_OID$").Body.web.homePageUrl -eq 'https://new.example' -and
    (Get-Write PATCH "applications/$SS_OID$").Body.web.homePageUrl -eq 'https://new.example/me/apps') `
    "home pages name this run's address, not the origin registered first"

Write-Host "`nBoth registrations already fully described" -ForegroundColor White
$world = New-ConfiguredWorld
$described = @{
    notes = 'Our own text'
    web   = [pscustomobject]@{ homePageUrl = 'https://intranet.example/idemflow'; redirectUris = @() }
    info  = [pscustomobject]@{ logoUrl = 'https://logo.example/x.png'; marketingUrl = 'https://intranet.example/about' }
}
foreach ($registration in $world["applications\?.*eq 'IDemFlow'&"].value[0], $world["applications\?.*Self-Service"].value[0]) {
    foreach ($field in $described.Keys) { $registration | Add-Member -NotePropertyName $field -NotePropertyValue $described[$field] -Force }
}
$err = Invoke-Setup $world
Assert-True ($null -eq $err) "completes without error ($err)"
foreach ($oid in $APP_OID, $SS_OID) {
    $patch = Get-Write PATCH "applications/$oid$"
    $touched = @($patch.Body.PSObject.Properties.Name | Where-Object { $_ -in 'notes', 'web', 'info' })
    Assert-True ($patch -and $touched.Count -eq 0 -and (Get-Write PUT "applications/$oid/logo").Count -eq 0) `
        "${oid}: keeps notes, home page, marketing URL and logo an admin set"
}

Write-Host "`n... the same run without -Owner" -ForegroundColor White
$world = New-OwnerWorld (New-ConfiguredWorld)
$world["/beta/applications/$SS_OID/owners"] = New-List @([pscustomobject]@{ id = 'alice-id'; displayName = 'Alice' })
$err = Invoke-Setup $world
Assert-True ($err -match "Refusing the app registration 'IDemFlow Self-Service'.*Alice.*pass them with -Owner") "refuses the Self-Service owner and says how to keep it ($err)"

# ── 9. A tenant DOMAIN instead of the tenant id ──────────────────────────────

# Connect-MgGraph accepts a domain, but the value is echoed into the environment
# variables, where the backend compares it against the GUID `tid` claim.
Write-Host "`nTenant given as a domain name" -ForegroundColor White
$global:World = New-FullWorld
$global:Writes.Clear()
$domainErr = $null
try { & $SCRIPT -TenantId 'contoso.onmicrosoft.com' *>&1 | Out-Null }
catch { $domainErr = $_.Exception.Message }

Assert-True ($null -ne $domainErr) 'refuses a domain name instead of printing an unusable configuration'
Assert-True ($global:Writes.Count -eq 0) 'writes nothing'

# ── 10. Two IDemFlow registrations ───────────────────────────────────────────

Write-Host "`nTwo app registrations called IDemFlow" -ForegroundColor White
$world = New-ConfiguredWorld
$twoApps = New-List @(
    [pscustomobject]@{ id = $APP_OID; appId = $APP_ID; appRoles = @(); spa = $null }
    [pscustomobject]@{ id = 'second-app-object-id'; appId = 'other-app-id'; appRoles = @(); spa = $null }
)
$world["applications\?.*eq 'IDemFlow'&"] = $twoApps
$err = Invoke-Setup $world
Assert-True ($err -match '-AppId') 'refuses to pick one, naming -AppId'
Assert-True ($global:Writes.Count -eq 0) 'writes nothing'

Write-Host "`n... with -AppId" -ForegroundColor White
$world["applications\?.*appId eq '$APP_ID'"] = New-List @($twoApps.value[0])
$err = Invoke-Setup $world @{ AppId = $APP_ID }
Assert-True ($null -eq $err) "completes ($err)"
Assert-True (@($global:Gets | Where-Object { $_ -match "applications\?.*eq 'IDemFlow'&" }).Count -eq 0) 'does not look the registration up by name'
Assert-True ((Get-Write PATCH "applications/$APP_OID$").Count -eq 1) 'updates the registration with that client id'

Write-Host "`n-AppId that does not exist" -ForegroundColor White
$err = Invoke-Setup (New-ConfiguredWorld) @{ AppId = '12121212-1212-1212-1212-121212121212' }
Assert-True ($err -match 'No app registration with client id 12121212') "is refused ($err)"
Assert-True ($global:Writes.Count -eq 0) 'instead of creating a second IDemFlow registration'

Write-Host "`nSelf-Service registration given by -SelfServiceAppId" -ForegroundColor White
$world = New-ConfiguredWorld
$world.Remove("applications\?.*Self-Service")
$world["applications\?.*appId eq '$SS_APP_ID'"] = New-List @((New-SelfServiceApp))
$err = Invoke-Setup $world @{ SelfServiceAppId = $SS_APP_ID }
Assert-True ($null -eq $err) "completes ($err)"
Assert-True (@($global:Gets | Where-Object { $_ -match 'Self-Service' }).Count -eq 0) 'does not look it up by name'
Assert-True ((Get-Write PATCH "applications/$SS_OID$").Count -eq 1 -and (Get-Write POST '^/v1\.0/applications$').Count -eq 0) `
    'updates that registration and creates none'

Write-Host "`n-SelfServiceAppId that does not exist" -ForegroundColor White
$err = Invoke-Setup (New-ConfiguredWorld) @{ SelfServiceAppId = '12121212-1212-1212-1212-121212121212' }
Assert-True ($err -match 'No app registration with client id 12121212') "is refused ($err)"
Assert-True ((Get-Write POST '.').Count -eq 0 -and (Get-Write PATCH $SS_OID).Count -eq 0) 'and nothing is written for Self-Service'

# ── 11. Unsafe groups are refused ────────────────────────────────────────────

$unsafeGroups = [ordered]@{
    'not role-assignable' = { param($w) $w["groups\?.*idemflow-admin'"].value[0].isAssignableToRole = $false }
    'an owner'            = { param($w) $w["/beta/groups/$ADMIN_GROUP/owners"] = New-List @([pscustomobject]@{ id = 'owner-1'; displayName = 'Mallory' }) }
    'dynamic membership'  = { param($w) $w["groups\?.*idemflow-admin'"].value[0].groupTypes = @('DynamicMembership') }
    'not security-enabled' = { param($w) $w["groups\?.*idemflow-admin'"].value[0].securityEnabled = $false }
    'mail enabled (a Microsoft 365 group)' = { param($w) $w["groups\?.*idemflow-admin'"].value[0] | Add-Member -NotePropertyName mailEnabled -NotePropertyValue $true }
    'a duplicated name'   = { param($w) $w["groups\?.*idemflow-admin'"] = New-List @((New-HardenedGroup $ADMIN_GROUP 'grp-app-idemflow-admin'), (New-HardenedGroup 'other-group' 'grp-app-idemflow-admin')) }
}
foreach ($case in $unsafeGroups.Keys) {
    Write-Host "`nAdmin group with $case" -ForegroundColor White
    $world = New-ConfiguredWorld
    & $unsafeGroups[$case] $world
    $world["groups/$ADMIN_GROUP/appRoleAssignments"] = New-List @()
    $err = Invoke-Setup $world
    Assert-True ($err -match 'admin group' -and $err -match '-AdminGroupId') "is refused, naming -AdminGroupId ($err)"
    Assert-True ((Get-Write POST 'groups|appRoleAssignedTo').Count -eq 0) 'nothing is written for it or after it'
}

Write-Host "`nOperator group with an owner" -ForegroundColor White
$world = New-ConfiguredWorld
$world["/beta/groups/$OPERATOR_GROUP/owners"] = New-List @([pscustomobject]@{ id = 'owner-1'; displayName = 'Mallory' })
$world["groups/$ADMIN_GROUP/appRoleAssignments"] = New-List @()
$world["groups/$OPERATOR_GROUP/appRoleAssignments"] = New-List @()
$err = Invoke-Setup $world
Assert-True ($err -match 'operator group' -and $err -match '-OperatorGroupId' -and $err -match 'Mallory') "is refused, naming the owner and -OperatorGroupId ($err)"
Assert-True (@(Get-Write POST 'appRoleAssignedTo' | Where-Object { $_.Body.principalId -eq $ADMIN_GROUP }).Count -eq 1) 'the admin group before it is still assigned'
Assert-True (@(Get-Write POST 'appRoleAssignedTo' | Where-Object { $_.Body.principalId -eq $OPERATOR_GROUP }).Count -eq 0) 'the operator group is not'

Write-Host "`nAdmin group given by -AdminGroupId" -ForegroundColor White
$world = New-ConfiguredWorld
$world.Remove("groups\?.*idemflow-admin'")
$world["groups/77777777-7777-7777-7777-777777777777\?"] = New-HardenedGroup '77777777-7777-7777-7777-777777777777' 'my-own-admin-group'
$err = Invoke-Setup $world @{ AdminGroupId = '77777777-7777-7777-7777-777777777777' }
Assert-True ($null -eq $err) "completes ($err)"
Assert-True (@($global:Gets | Where-Object { $_ -match "groups\?.*idemflow-admin'" }).Count -eq 0) 'does not look the admin group up by name'
Assert-True (@(Get-Write POST 'appRoleAssignedTo' | Where-Object { $_.Body.principalId -eq '77777777-7777-7777-7777-777777777777' -and $_.Body.appRoleId -eq $ADMIN_ROLE_ID }).Count -eq 1) `
    'assigns IDemFlow.Admin to that group'
Assert-True ((Get-Write POST '^/v1\.0/groups$').Count -eq 0) 'creates no group'
Assert-True (Test-Printed "'my-own-admin-group'\s+— whoever") 'next steps name the group it was given, not the default name'

Write-Host "`nThe same group as admin and operator group" -ForegroundColor White
$world = New-ConfiguredWorld
$world["groups/$ADMIN_GROUP\?"] = New-HardenedGroup $ADMIN_GROUP 'grp-app-idemflow-admin'
$world["groups/$OPERATOR_GROUP/appRoleAssignments"] = New-List @()
$err = Invoke-Setup $world @{ AdminGroupId = $ADMIN_GROUP; OperatorGroupId = $ADMIN_GROUP }
Assert-True ($err -match 'same group') "is refused ($err)"
Assert-True ((Get-Write POST 'appRoleAssignedTo').Count -eq 0) 'IDemFlow.Operator is not added to the admin group'

Write-Host "`nUpgrade run without -RedirectUri" -ForegroundColor White
$err = Invoke-Setup (New-ConfiguredWorld)
Assert-True ($null -eq $err) "completes ($err)"
Assert-True ((@((Get-Write PATCH "applications/$APP_OID$").Body.spa.redirectUris) -join ',') -eq 'https://idemflow.example.com/') `
    'adds no localhost URI to a registered app (the default is for a new one)'
Assert-True ((@((Get-Write PATCH "applications/$SS_OID$").Body.spa.redirectUris) -join ',') -eq 'https://idemflow.example.com/me') `
    'nor to Self-Service'

Write-Host "`nA new role not yet replicated when it is assigned" -ForegroundColor White
$world = New-ConfiguredWorld
$world["groups/$OPERATOR_GROUP/appRoleAssignments"] = New-List @()
$global:FailWrites = @{ 'appRoleAssignedTo' = @{ Count = 2; Message = "Response status code does not indicate success: BadRequest. Permission being assigned was not found on application" } }
$err = Invoke-Setup $world
Assert-True ($null -eq $err) "completes after the replica catches up ($err)"
Assert-True ((Get-Write POST 'appRoleAssignedTo').Count -eq 1 -and $global:Slept -eq 10) 'sends the assignment again, twice, 5 s apart'

Write-Host "`nA write refused for another reason" -ForegroundColor White
$global:FailWrites = @{ 'appRoleAssignedTo' = @{ Count = 1; Message = "Response status code does not indicate success: Forbidden. Authorization_RequestDenied" } }
$err = Invoke-Setup $world
$global:FailWrites = @{}
Assert-True ($err -match 'Authorization_RequestDenied' -and $global:Slept -eq 0) 'is thrown at once, not retried'

# ── 12. Unsafe Self-Service registrations are refused ────────────────────────

$unsafeSelfService = [ordered]@{
    'an owner on the registration'  = { param($w) $w["/beta/applications/$SS_OID/owners"] = New-List @([pscustomobject]@{ id = 'owner-1'; displayName = 'Mallory' }) }
    'an owner on the enterprise app' = { param($w) $w["/beta/servicePrincipals/$SS_SP_OID/owners"] = New-List @([pscustomobject]@{ id = 'owner-1'; displayName = 'Mallory' }) }
    'a client secret'               = { param($w) $w["applications\?.*Self-Service"].value[0].passwordCredentials = @([pscustomobject]@{ keyId = 'k' }) }
    'a certificate'                 = { param($w) $w["applications\?.*Self-Service"].value[0].keyCredentials = @([pscustomobject]@{ keyId = 'k' }) }
    'a secret on the enterprise app' = { param($w) $w["servicePrincipals\?.*$SS_APP_ID"].value[0].passwordCredentials = @([pscustomobject]@{ keyId = 'k' }) }
    'a federated credential'        = { param($w) $w["applications/$SS_OID/federatedIdentityCredentials"] = New-List @([pscustomobject]@{ id = 'fic' }) }
    'a multi-tenant audience'       = { param($w) $w["applications\?.*Self-Service"].value[0].signInAudience = 'AzureADMultipleOrgs' }
    'a web redirect URI'            = { param($w) $w["applications\?.*Self-Service"].value[0].web.redirectUris = @('https://evil.example/') }
    'a public-client redirect URI'  = { param($w) $w["applications\?.*Self-Service"].value[0].publicClient.redirectUris = @('http://localhost') }
    'public client flows allowed'   = { param($w) $w["applications\?.*Self-Service"].value[0] | Add-Member -NotePropertyName isFallbackPublicClient -NotePropertyValue $true }
    'implicit grant'                = { param($w) $w["applications\?.*Self-Service"].value[0].web.implicitGrantSettings.enableIdTokenIssuance = $true }
    'an Application ID URI'         = { param($w) $w["applications\?.*Self-Service"].value[0].identifierUris = @('api://x') }
    'an exposed scope'              = { param($w) $w["applications\?.*Self-Service"].value[0].api.oauth2PermissionScopes = @([pscustomobject]@{ value = 'x' }) }
    'an app role'                   = { param($w) $w["applications\?.*Self-Service"].value[0].appRoles = @([pscustomobject]@{ value = 'x' }) }
}
foreach ($case in $unsafeSelfService.Keys) {
    Write-Host "`nSelf-Service registration with $case" -ForegroundColor White
    $world = New-ConfiguredWorld
    & $unsafeSelfService[$case] $world
    $err = Invoke-Setup $world
    Assert-True ($err -match "Refusing the app registration 'IDemFlow Self-Service'") "is refused ($err)"
    Assert-True ((Get-Write '.*' "$SS_OID|$SS_SP_OID|groups|appRoleAssignedTo").Count -eq 0 -and (Get-Write POST '.').Count -eq 0) `
        'nothing is written for it or after it'
}

Write-Host "`nIDemFlow origin registered with and without a trailing slash" -ForegroundColor White
$err = Invoke-Setup (New-ConfiguredWorld) @{ RedirectUri = @('https://idemflow.example.com') }
Assert-True ((@((Get-Write PATCH "applications/$SS_OID$").Body.spa.redirectUris) -join ',') -eq 'https://idemflow.example.com/me') `
    'gives Self-Service the /me URI once (Graph rejects a duplicate)'

Write-Host "`nSelf-Service registration with requestedAccessTokenVersion = 2 (no API of its own)" -ForegroundColor White
$world = New-ConfiguredWorld
$world["applications\?.*Self-Service"].value[0].api.requestedAccessTokenVersion = 2
$err = Invoke-Setup $world
Assert-True ($null -eq $err) "is accepted — the value has no effect without an exposed API ($err)"

Write-Host "`nTwo registrations called IDemFlow Self-Service" -ForegroundColor White
$world = New-ConfiguredWorld
$world["applications\?.*Self-Service"] = New-List @((New-SelfServiceApp), (New-SelfServiceApp))
$err = Invoke-Setup $world
Assert-True ($err -match '-SelfServiceAppId') 'refuses to pick one, naming -SelfServiceAppId'
Assert-True ((Get-Write PATCH $SS_OID).Count -eq 0) 'writes nothing for it'

Write-Host "`nSelf-Service enterprise app with Assignment required = Yes" -ForegroundColor White
$world = New-ConfiguredWorld
$world["servicePrincipals\?.*$SS_APP_ID"].value[0].appRoleAssignmentRequired = $true
$err = Invoke-Setup $world
$ssSpPatch = Get-Write PATCH "servicePrincipals/$SS_SP_OID$"
Assert-True ($null -eq $err) "completes ($err)"
Assert-True ($ssSpPatch.Count -eq 1 -and $ssSpPatch.Body.appRoleAssignmentRequired -eq $false) 'sets it back to No'
Assert-True (Test-Printed 'set back to No — app owners who cannot sign in cannot answer') 'says why'

# ── 13. Paths around the groups are reported, never removed ──────────────────

Write-Host "`nDirect role assignments and owners on IDemFlow" -ForegroundColor White
$world = New-ConfiguredWorld
$firstPage = $world["servicePrincipals/$SP_OID/appRoleAssignedTo"]
$firstPage.value += [pscustomobject]@{ principalId = 'old-group'; principalType = 'Group'; principalDisplayName = 'grp-entra-idemflow-admin'; appRoleId = $ADMIN_ROLE_ID }
$firstPage | Add-Member -NotePropertyName '@odata.nextLink' -NotePropertyValue "/v1.0/servicePrincipals/$SP_OID/appRoleAssignedTo?page=2"
# First in the table: the first page's pattern matches the next-page URI too.
$world.Insert(0, "appRoleAssignedTo\?page=2", (New-List @(
    [pscustomobject]@{ principalId = 'user-1'; principalType = 'User'; principalDisplayName = 'Direct Operator'; appRoleId = $OPERATOR_ROLE_ID }
    [pscustomobject]@{ principalId = 'user-2'; principalType = 'User'; principalDisplayName = 'Default Access'; appRoleId = '00000000-0000-0000-0000-000000000000' }
)))
$world["/beta/applications/$APP_OID/owners"] = New-List @([pscustomobject]@{ id = 'owner-a'; displayName = 'App Owner' })
$world["/beta/servicePrincipals/$SP_OID/owners"] = New-List @([pscustomobject]@{ id = 'owner-s'; displayName = 'SP Owner' })
$err = Invoke-Setup $world

Assert-True ($null -eq $err) "completes ($err)"
Assert-True (Test-Printed "\[warn\].*IDemFlow.Admin is assigned to Group 'grp-entra-idemflow-admin'") 'warns about a group that holds the role without being one of the two'
Assert-True (Test-Printed "\[warn\].*IDemFlow.Operator is assigned to User 'Direct Operator'") 'warns about a direct user assignment on the next page'
Assert-True (-not (Test-Printed "Default Access")) 'ignores assignments of neither role'
Assert-True (-not (Test-Printed "\[warn\].*'grp-app-idemflow-")) 'does not warn about the two groups'
Assert-True ((Test-Printed '\[warn\].*App Owner') -and (Test-Printed '\[warn\].*SP Owner')) 'warns about owners of the registration and the enterprise app'
Assert-True (Test-Printed 'Remove what the \[warn\] lines above name') 'next steps ask to remove them'
Assert-True ((Get-Write '.*' 'owners|appRoleAssignedTo').Count -eq 0) 'removes nothing'

Write-Host "`n... with the registration's owner named by -Owner" -ForegroundColor White
$world["/v1.0/users/app%40contoso\.example\?"] = [pscustomobject]@{ id = 'owner-a'; userPrincipalName = 'app@contoso.example' }
$world["/v1.0/applications/$APP_OID/owners"] = New-List @([pscustomobject]@{ id = 'owner-a' })
$world["/beta/applications/$SS_OID/owners"] = New-List @([pscustomobject]@{ id = 'owner-a'; displayName = 'App Owner' })
$err = Invoke-Setup $world @{ Owner = @('app@contoso.example') }
Assert-True ($null -eq $err) "completes ($err)"
Assert-True (-not (Test-Printed '\[warn\].*App Owner') -and (Test-Printed '\[warn\].*SP Owner')) 'warns only about the owner not named'

# ── 14. Assignment required on an existing IDemFlow enterprise app ───────────

Write-Host "`n-RequireAssignment with a member in the admin group" -ForegroundColor White
$world = New-ConfiguredWorld
$world["groups/$ADMIN_GROUP/members"] = New-List @([pscustomobject]@{ id = 'member-1'; '@odata.type' = '#microsoft.graph.user' })
$err = Invoke-Setup $world @{ RequireAssignment = $true }
$spPatch = Get-Write PATCH "servicePrincipals/$SP_OID$"
Assert-True ($null -eq $err) "completes ($err)"
Assert-True ($spPatch.Count -eq 1 -and $spPatch.Body.appRoleAssignmentRequired -eq $true) 'sets Assignment required = Yes'
Assert-True (-not (Test-Printed "Assignment required' is No")) 'and stops warning about it'

Write-Host "`n-RequireAssignment with an empty admin group" -ForegroundColor White
$err = Invoke-Setup (New-ConfiguredWorld) @{ RequireAssignment = $true }
Assert-True ($err -match 'Refusing -RequireAssignment' -and $err -match 'no user as direct member') "is refused ($err)"
Assert-True ((Get-Write PATCH "servicePrincipals/$SP_OID$").Count -eq 0) 'leaves Assignment required as it is'

Write-Host "`n-RequireAssignment with only a service principal in the admin group" -ForegroundColor White
$world = New-ConfiguredWorld
$world["groups/$ADMIN_GROUP/members"] = New-List @([pscustomobject]@{ id = 'sp-member'; '@odata.type' = '#microsoft.graph.servicePrincipal' })
$err = Invoke-Setup $world @{ RequireAssignment = $true }
Assert-True ($err -match 'Refusing -RequireAssignment') "is refused — only a user can sign in ($err)"

Write-Host "`n-RequireAssignment when it is already Yes" -ForegroundColor White
$world = New-ConfiguredWorld
$world["servicePrincipals\?.*$APP_ID"].value[0].appRoleAssignmentRequired = $true
$err = Invoke-Setup $world @{ RequireAssignment = $true }
Assert-True ($null -eq $err -and (Get-Write PATCH "servicePrincipals/$SP_OID$").Count -eq 0) 'writes nothing more'

# ── 15. A connected tenant ───────────────────────────────────────────────────

Write-Host "`nConnected tenant, fresh" -ForegroundColor White
$err = Invoke-Setup (New-FullWorld) @{ ConnectedTenant = $true }
Assert-True ($null -eq $err) "completes ($err)"
Assert-True ((@($global:ConnectScopes) -join ',') -eq 'Application.ReadWrite.All') 'signs in with Application.ReadWrite.All only'
Assert-True ((Get-Write POST '^/v1\.0/applications$').Count -eq 1) 'creates the IDemFlow registration only — no Self-Service'
$spPost = Get-Write POST '^/v1\.0/servicePrincipals$'
Assert-True ($spPost.Count -eq 1 -and $null -eq $spPost.Body.appRoleAssignmentRequired) 'creates its enterprise app without touching Assignment required'
Assert-True ((Get-Write POST 'groups|appRoleAssignedTo').Count -eq 0) 'creates no group and no assignment'
Assert-True ((Test-Printed 'Tenants -> Add tenant') -and (Test-Printed $APP_ID)) 'tells where to register the tenant, with the client id'
Assert-True (-not (Test-Printed 'ENTRA_SELF_SERVICE_CLIENT_ID')) 'prints no instance environment values'

Write-Host "`nConnected tenant, existing registration with Assignment required = No" -ForegroundColor White
$world = New-ConfiguredWorld
$err = Invoke-Setup $world @{ ConnectedTenant = $true }
Assert-True ($null -eq $err) "completes ($err)"
Assert-True ((Get-Write PATCH '.').Count -eq 1 -and (Get-Write PATCH "applications/$APP_OID$").Count -eq 1) 'only re-applies the IDemFlow registration'
Assert-True (-not (Test-Printed "Assignment required' is No")) 'does not warn about Assignment required'

# ── Result ───────────────────────────────────────────────────────────────────

Write-Host ""
if ($script:Failures -gt 0) {
    Write-Host "$($script:Failures) assertion(s) failed" -ForegroundColor Red
    exit 1
}
Write-Host "Initialize-IdemFlowApp.ps1: all assertions passed" -ForegroundColor Green

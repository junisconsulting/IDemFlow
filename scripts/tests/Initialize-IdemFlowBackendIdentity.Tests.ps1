<#
.SYNOPSIS
    Offline self-check for Initialize-IdemFlowBackendIdentity.ps1. No tenant, no network, no framework.

.DESCRIPTION
    Shadows the Graph and Exchange Online cmdlets with mocks (a PowerShell function
    shadows a cmdlet of the same name in the caller's scope chain), runs the script
    against fixture tenants, and asserts on the writes it tried to make.

    Pinned, because each fails silently or expensively in a real tenant:
      * a run without an identity explains the managed identity, then asks; cancelled,
        answered wrong or unable to answer, it changes NOTHING and does not sign in
      * a missing sender mailbox is asked for the same way
      * permissions are granted as app role assignments on Microsoft Graph, only the
        missing ones, and nothing is revoked; Graph Mail.Send is warned about
      * an existing app registration gets the missing permissions declared, keeping
        every entry it has (the PATCH replaces the whole list)
      * the secret is printed before anything that can still fail
      * Exchange's role is "Application Mail.Send" within a scope on the one sender
        mailbox: one regular scope per mailbox, reused whatever its name and never
        changed; a changed mailbox moves the role assignment
      * a policy that forbids client secrets warns and sets up everything else
      * a never-customized Exchange organization stops before any write, and a
        refused role assignment names the Organization Management role group
      * Exchange in another tenant than Graph's (any connection of the session), or no
        mailbox at the sender address, stops the run before any write; an alias is scoped by
        the mailbox's primary address; the signed-in accounts are shown
      * -WhatIf writes nothing, to Graph or to Exchange
      * App Owner Attestation's and Hard Deletion Protection's permissions only when
        -Automations names them; a re-run that does not name them lists them as not needed by that run

    Run:  pwsh -NoProfile -File scripts/tests/Initialize-IdemFlowBackendIdentity.Tests.ps1
    Exits non-zero when an assertion fails.
#>

$ErrorActionPreference = 'Stop'

$SCRIPT    = Join-Path $PSScriptRoot '../Initialize-IdemFlowBackendIdentity.ps1'
$TENANT    = '22222222-2222-2222-2222-222222222222'
$APP_ID    = '11111111-1111-1111-1111-111111111111'
$APP_OID   = '33333333-3333-3333-3333-333333333333'
$SP_OID    = '44444444-4444-4444-4444-444444444444'
$MI_ID     = '55555555-5555-5555-5555-555555555555'
$MI_OID    = '66666666-6666-6666-6666-666666666666'
$GRAPH_OID = 'graph-sp'
$SENDER    = 'idemflow@contoso.com'

# ── Assertions ───────────────────────────────────────────────────────────────

$script:Failures = 0

<# One named check; a failure is counted, not thrown, so every check of a run reports. #>
function Assert-True {
    param([bool]$Condition, [string]$Because)
    if ($Condition) { Write-Host "  ok   $Because" -ForegroundColor DarkGray }
    else { Write-Host "  FAIL $Because" -ForegroundColor Red; $script:Failures++ }
}

# ── Fixture tenant ───────────────────────────────────────────────────────────

# Global, not script-scoped: the mocks run inside the script under test.
$global:World      = @{}
$global:Writes     = [System.Collections.Generic.List[object]]::new()
$global:ExoWrites  = [System.Collections.Generic.List[object]]::new()
$global:ExoObjects = @{}
$global:Output     = [System.Collections.Generic.List[string]]::new()
$global:Connected  = $false
$global:ContextTenant = $TENANT

# The script's permission table — evaluated out of the script, so a new entry does not
# have to be mirrored here by hand. $declared is what a run without -Automations grants.
$table = & ([scriptblock]::Create([regex]::Match((Get-Content $SCRIPT -Raw), '(?ms)^\$AUTOMATION_PERMISSIONS = (@\(.*?^\))').Groups[1].Value))
$declared = @($table | Where-Object { -not $_.OptIn } | ForEach-Object { $_.Permissions } | Select-Object -Unique)
$all = @($table | ForEach-Object { $_.Permissions } | Select-Object -Unique)
$attestation = @(($table | Where-Object { $_.Name -eq 'AppOwnerAttestation' }).Permissions)
$hdp = @(($table | Where-Object { $_.Name -eq 'HardDeletionProtection' }).Permissions)
Assert-True (@($table).Count -ge 3 -and $declared.Count -ge 9 -and $attestation.Count -eq 2) 'parses the permission table (anchor — an unparsed table would prove nothing)'

<# Microsoft Graph's service principal: every permission of the table, plus two IDemFlow never asks for. #>
function New-GraphSp {
    param([string[]]$Except = @())
    $names = $all + 'Mail.Send' + 'Sites.Read.All' | Where-Object { $_ -notin $Except }
    return [pscustomobject]@{
        id       = $GRAPH_OID
        appRoles = @($names | ForEach-Object { [pscustomobject]@{ id = "role-$_"; value = $_; allowedMemberTypes = @('Application') } })
    }
}

<# Mocked sign-in and session. #>
function Connect-MgGraph { param([string]$TenantId, [string[]]$Scopes, [switch]$NoWelcome) $global:Connected = $true }
function Get-MgContext { return [pscustomobject]@{ TenantId = $global:ContextTenant; Account = 'admin@contoso.com' } }

<# Mocked Graph: a GET answers from $World by regex over the URI; a write is recorded and answered like Graph would. #>
function Invoke-MgGraphRequest {
    param([string]$Method, [string]$Uri, $Body, [string]$ContentType, [string]$OutputType)
    if ($Method -eq 'GET') {
        foreach ($key in $global:World.Keys) { if ($Uri -match $key) { return $global:World[$key] } }
        # As Graph: a filter on an id that does not exist answers 404 Request_ResourceNotFound, not an empty list (live 2026-12-02).
        if ($Uri -match "filter=id eq '") { throw [Microsoft.PowerShell.Commands.HttpResponseException]::new('Request_ResourceNotFound', [System.Net.Http.HttpResponseMessage]::new(404)) }
        return [pscustomobject]@{ value = @() }
    }
    if ($global:FailUri -and $Uri -match $global:FailUri) { $global:FailUri = $null; throw $global:FailText }
    $global:Writes.Add([pscustomobject]@{ Method = $Method; Uri = $Uri; Body = ($Body | ConvertFrom-Json) })
    if ($Uri -eq '/v1.0/applications')      { return [pscustomobject]@{ id = $APP_OID; appId = $APP_ID } }
    if ($Uri -eq '/v1.0/servicePrincipals') { return [pscustomobject]@{ id = $SP_OID; appId = $APP_ID; displayName = 'IDemFlow Backend' } }
    if ($Uri -match 'addPassword$')         { return [pscustomobject]@{ secretText = 'fake-secret'; endDateTime = '2027-03-30T00:00:00Z' } }
    return $null
}

# Exchange Online mocks: reads answer from $ExoObjects (absent = "not found"), writes are recorded.
function Connect-ExchangeOnline { param([switch]$ShowBanner) }
# One connection per entry of $ExoTenant: a reused session can hold several.
function Get-ConnectionInformation { return @($global:ExoTenant | ForEach-Object { [pscustomobject]@{ TenantID = $_; UserPrincipalName = 'admin@contoso.com' } }) }
# A mailbox answers to any of its addresses with its primary one; $ExoMailboxes maps an address to it, $null = no mailbox.
function Get-Mailbox { param([string]$Identity) if ($global:ExoMailboxes.ContainsKey($Identity)) { $p = $global:ExoMailboxes[$Identity] } else { $p = $Identity }; if (-not $p) { throw 'not found' }; return [pscustomobject]@{ PrimarySmtpAddress = $p } }
function Get-OrganizationConfig { return [pscustomobject]@{ IsDehydrated = [bool]$global:ExoDehydrated } }
function Get-ServicePrincipal { param([string]$Identity) if ($global:ExoObjects.sp) { return $global:ExoObjects.sp } throw 'not found' }
# Every scope of the organization; the script reads the whole list.
function Get-ManagementScope { [CmdletBinding()] param([Parameter(Position = 0)][string]$Identity) return @($global:ExoObjects.scopes) }
function Get-ManagementRoleAssignment { param([string]$Identity) if ($global:ExoObjects.assignment) { return $global:ExoObjects.assignment } throw 'not found' }
# $ExoSpLag = how many calls Exchange still answers AADServicePrincipalNotFound (Entra not replicated yet).
function New-ServicePrincipal { [CmdletBinding()] param([string]$AppId, [string]$ObjectId, [string]$DisplayName) if ($global:ExoSpLag -gt 0) { $global:ExoSpLag--; throw "||Error: AADServicePrincipalNotFound. No ServicePrincipal with Object Id '$ObjectId'" }; $global:ExoWrites.Add([pscustomobject]@{ Cmd = 'New-ServicePrincipal'; ObjectId = $ObjectId }) }
function Start-Sleep { param([int]$Seconds) $global:Slept += $Seconds }
function New-ManagementScope { [CmdletBinding()] param([string]$Name, [string]$RecipientRestrictionFilter) $global:ExoWrites.Add([pscustomobject]@{ Cmd = 'New-ManagementScope'; Name = $Name; Filter = $RecipientRestrictionFilter }) }
function Set-ManagementRoleAssignment { [CmdletBinding()] param([string]$Identity, [string]$CustomResourceScope) $global:ExoWrites.Add([pscustomobject]@{ Cmd = 'Set-ManagementRoleAssignment'; Scope = $CustomResourceScope }) }
function New-ManagementRoleAssignment { [CmdletBinding()] param([string]$Name, [string]$Role, [string]$App, [string]$CustomResourceScope) if ($global:AssignFail) { throw $global:AssignFail }; $global:ExoWrites.Add([pscustomobject]@{ Cmd = 'New-ManagementRoleAssignment'; Role = $Role; App = $App; Scope = $CustomResourceScope }) }

<# The prompts' answers, consumed in order; an exhausted queue answers Enter, and
   '<EOF>' is a stdin that has ended (Read-Host returns $null, verified). A
   non-interactive host cannot answer at all — Read-Host throws there. #>
$global:Answers = [System.Collections.Generic.Queue[string]]::new()
function Read-Host {
    param([string]$Prompt)
    if ($global:NonInteractive) { throw [System.Management.Automation.PSInvalidOperationException]::new('PowerShell is in NonInteractive mode. Read and Prompt functionality is not available.') }
    if ($global:Answers.Count -eq 0) { return '' }
    $answer = $global:Answers.Dequeue()
    if ($answer -eq '<EOF>') { return $null }
    return $answer
}

<# Reset the fixture and run the script once. Returns the error message, or $null. #>
function Invoke-Setup {
    param([hashtable]$World, [hashtable]$Params, [hashtable]$Exo = @{}, [string]$FailUri, [string]$FailText = 'Request_ResourceNotFound: the principal does not exist yet', [string[]]$Answers = @(), [switch]$NonInteractive, [switch]$Dehydrated, [string]$AssignFail, [string[]]$ExoTenant = @($TENANT), [hashtable]$Mailboxes = @{})
    $global:Answers.Clear(); foreach ($a in $Answers) { $global:Answers.Enqueue($a) }
    $global:NonInteractive = [bool]$NonInteractive
    $global:World = $World
    $global:FailUri = $FailUri
    $global:FailText = $FailText
    $global:ExoObjects = $Exo
    $global:ExoDehydrated = [bool]$Dehydrated
    $global:AssignFail = $AssignFail
    $global:ExoTenant = $ExoTenant
    $global:ExoMailboxes = $Mailboxes
    $global:Writes.Clear(); $global:ExoWrites.Clear(); $global:Output.Clear()
    $global:Connected = $false
    $splat = @{ TenantId = $TENANT } + $Params
    try {
        & $SCRIPT @splat *>&1 | ForEach-Object { $global:Output.Add(($_ | Out-String)) }
        return $null
    } catch {
        return $_.Exception.Message
    }
}

<# A tenant with Microsoft Graph's service principal only. Keys are anchored on the filter
   property, so an `appId eq` lookup never answers for an `id eq` one. #>
function New-World {
    return @{ "servicePrincipals\?\`$filter=appId eq '00000003-0000-0000-c000-000000000000'" = [pscustomobject]@{ value = @((New-GraphSp)) } }
}

<# A tenant with an existing managed identity holding the given Graph permissions. #>
function New-ManagedIdentityWorld {
    param([string[]]$Granted = @())
    $world = New-World
    $mi = [pscustomobject]@{ id = $MI_OID; appId = $MI_ID; displayName = 'idemflow-prod'; servicePrincipalType = 'ManagedIdentity' }
    $world["servicePrincipals\?\`$filter=id eq '$MI_OID'"] = [pscustomobject]@{ value = @($mi) }
    $world["servicePrincipals\?\`$filter=appId eq '$MI_ID'"] = [pscustomobject]@{ value = @($mi) }
    $world["servicePrincipals/$MI_OID/appRoleAssignments"] = [pscustomobject]@{ value = @($Granted | ForEach-Object {
        [pscustomobject]@{ resourceId = $GRAPH_OID; appRoleId = "role-$_" } }) }
    return $world
}

<# A tenant with an existing app registration declaring the given Graph permissions —
   beside a delegated Graph scope and another API's role — and holding all of them. #>
function New-AppRegistrationWorld {
    param([string[]]$Declares = @())   # not $Declared: PowerShell names ignore case, so it would shadow $declared
    $world = New-World
    $sp = [pscustomobject]@{ id = $SP_OID; appId = $APP_ID; displayName = 'IDemFlow Backend'; servicePrincipalType = 'Application' }
    $world["servicePrincipals\?\`$filter=appId eq '$APP_ID'"] = [pscustomobject]@{ value = @($sp) }
    $world["servicePrincipals/$SP_OID/appRoleAssignments"] = [pscustomobject]@{ value = @($declared | ForEach-Object {
        [pscustomobject]@{ resourceId = $GRAPH_OID; appRoleId = "role-$_" } }) }
    $graphAccess = @([pscustomobject]@{ id = 'scope-User.Read'; type = 'Scope' }) + @($Declares | ForEach-Object { [pscustomobject]@{ id = "role-$_"; type = 'Role' } })
    $world["applications\?\`$filter=appId eq '$APP_ID'"] = [pscustomobject]@{ value = @([pscustomobject]@{ id = $APP_OID }) }
    $world["applications/$APP_OID\?"] = [pscustomobject]@{ requiredResourceAccess = @(
        [pscustomobject]@{ resourceAppId = '00000003-0000-0000-c000-000000000000'; resourceAccess = $graphAccess }
        [pscustomobject]@{ resourceAppId = 'other-api'; resourceAccess = @([pscustomobject]@{ id = 'other-role'; type = 'Role' }) }
    ) }
    return $world
}

$grants = { @($global:Writes | Where-Object { $_.Uri -match 'appRoleAssignments$' }) }
$said = { param($pattern) @($global:Output | Where-Object { $_ -match $pattern }).Count -gt 0 }
$mi = @{ IdentityId = $MI_OID; SenderMailbox = $SENDER }

# ── 1. No identity: advice, then the question ────────────────────────────────

Write-Host "`nNo identity given" -ForegroundColor White
$err = Invoke-Setup (New-World) @{ SenderMailbox = $SENDER } -Answers @('')
Assert-True ($err -match 'Cancelled\. Nothing was changed') "asks, and Enter cancels as an error — nothing changed ($err)"
Assert-True (& $said 'Identity -> System assigned') 'explains how to switch a managed identity on'
Assert-True (& $said 'no client secret') 'and why it is the better choice'
Assert-True (-not $global:Connected -and $global:Writes.Count -eq 0) 'does not even sign in'
$err = Invoke-Setup (New-World) @{ SenderMailbox = $SENDER } -Answers @('not-an-id')
Assert-True ($err -match 'System\.Guid' -and -not $global:Connected) 'refuses an answer that is no ID, before signing in'
$err = Invoke-Setup (New-World) @{ SenderMailbox = $SENDER } -NonInteractive
Assert-True ($err -match 'No identity given: pass -IdentityId' -and $err -match 'Nothing was changed' -and -not $global:Connected) 'a run that cannot answer stops and names the parameters'
$err = Invoke-Setup (New-World) @{ SenderMailbox = $SENDER } -Answers @('<EOF>')
Assert-True ($err -match 'No identity given: pass -IdentityId' -and -not $global:Connected) 'so does a run whose stdin has ended'
$err = Invoke-Setup (New-World) @{ SenderMailbox = $SENDER } -Answers @('new')
Assert-True ($null -eq $err -and @($global:Writes | Where-Object { $_.Uri -eq '/v1.0/applications' }).Count -eq 1) "'new' creates the app registration, as -CreateNew does ($err)"
Assert-True (-not (& $said 'run without -CreateNew')) 'without telling to drop a -CreateNew that was never passed'
$err = Invoke-Setup (New-ManagedIdentityWorld) @{ SkipExchange = $true } -Answers @($MI_OID)
Assert-True ($null -eq $err -and (& $said "Managed identity 'idemflow-prod'")) "an ID is used as -IdentityId ($err)"
Assert-True (-not (& $said 'BackendClientId')) 'a managed identity gets no deploy parameters'
$err = Invoke-Setup (New-World) @{ WhatIf = $true } -Answers @('new', $SENDER)
Assert-True ($null -eq $err -and $global:Writes.Count -eq 0 -and $global:ExoWrites.Count -eq 0) "-WhatIf with answered prompts writes nothing either ($err)"

Write-Host "`nNo sender mailbox given" -ForegroundColor White
$err = Invoke-Setup (New-ManagedIdentityWorld) @{ IdentityId = $MI_OID } -Answers @('')
Assert-True ($err -match 'Cancelled\. Nothing was changed' -and -not $global:Connected) "asks, and Enter cancels as an error before signing in ($err)"
$err = Invoke-Setup (New-ManagedIdentityWorld) @{ IdentityId = $MI_OID } -Answers @('no-mailbox')
Assert-True ($err -match 'SenderMailbox variable' -and -not $global:Connected) 'refuses an answer that is no mail address, before signing in'
$err = Invoke-Setup (New-ManagedIdentityWorld) @{ IdentityId = $MI_OID } -Answers @($SENDER)
Assert-True ($null -eq $err -and @($global:ExoWrites | Where-Object { $_.Cmd -eq 'New-ManagementScope' -and $_.Filter -match [regex]::Escape($SENDER) }).Count -eq 1) "scopes Exchange to the answered mailbox ($err)"

# ── 2. New app registration: everything, once ────────────────────────────────

Write-Host "`nNew app registration" -ForegroundColor White
$err = Invoke-Setup (New-World) @{ CreateNew = $true; SenderMailbox = $SENDER }
Assert-True ($null -eq $err) "completes without error ($err)"
Assert-True (& $said 'managed identity needs none') 'points out the managed identity alternative'
Assert-True ((& $said 'Signed in to Microsoft Graph as admin@contoso\.com') -and (& $said 'Signed in to Exchange Online as admin@contoso\.com')) 'shows the account it signed in as, to Graph and to Exchange'
$appPost = $global:Writes | Where-Object { $_.Uri -eq '/v1.0/applications' }
Assert-True ($appPost.Body.signInAudience -eq 'AzureADMyOrg') 'creates a single-tenant app registration'
$declaredOnApp = @($appPost.Body.requiredResourceAccess.resourceAccess)
Assert-True ($declaredOnApp.Count -eq $declared.Count -and @($declaredOnApp | Where-Object { $_.type -ne 'Role' }).Count -eq 0) 'that declares exactly what it is granted, as application permissions'
Assert-True ((& $grants).Count -eq $declared.Count) "grants all $($declared.Count) declared permissions"
Assert-True (@(& $grants | Where-Object { $_.Body.resourceId -ne $GRAPH_OID -or $_.Body.principalId -ne $SP_OID }).Count -eq 0) 'as app role assignments of the new service principal on Microsoft Graph'
Assert-True (@(& $grants | Where-Object { $_.Body.appRoleId -eq 'role-Mail.Send' }).Count -eq 0) 'never grants Graph Mail.Send'
Assert-True (@(& $grants | Where-Object { $_.Body.appRoleId -eq 'role-Application.ReadWrite.All' }).Count -eq 0) 'nor, unasked, App Owner Attestation''s Application.ReadWrite.All'
$secretAt = [array]::FindIndex([string[]]$global:Output, [Predicate[string]] { param($l) $l -match 'BACKEND_CLIENT_SECRET=fake-secret' })
$grantAt = [array]::FindIndex([string[]]$global:Output, [Predicate[string]] { param($l) $l -match 'Permission ' })
Assert-True ($secretAt -ge 0 -and $secretAt -lt $grantAt) 'prints the secret BEFORE the permissions, so a later failure cannot lose it'
Assert-True (& $said "-BackendClientId $APP_ID -BackendClientSecret \(Read-Host -AsSecureString 'Client secret'\)") 'names the deploy parameters that hand both to an App Service web app'
Assert-True ((& $said '\./scripts/Deploy-IdemFlowWebApp\.ps1 in a PowerShell 7\.5 session') -and -not (& $said 'Leave out -BackendClientSecret')) 'and how to call it so the SecureString arrives'
$scope = $global:ExoWrites | Where-Object { $_.Cmd -eq 'New-ManagementScope' }
$role = $global:ExoWrites | Where-Object { $_.Cmd -eq 'New-ManagementRoleAssignment' }
Assert-True (@($global:ExoWrites | Where-Object { $_.Cmd -eq 'New-ServicePrincipal' -and $_.ObjectId -eq $SP_OID }).Count -eq 1) 'registers the service principal (object id) in Exchange'
Assert-True ($scope.Filter -eq "PrimarySmtpAddress -eq '$SENDER'") 'scopes Exchange to the sender mailbox'
$global:ExoSpLag = 2; $global:Slept = 0
$err = Invoke-Setup (New-World) @{ CreateNew = $true; SenderMailbox = $SENDER }
Assert-True ($null -eq $err -and $global:Slept -eq 20 -and @($global:ExoWrites | Where-Object { $_.Cmd -eq 'New-ServicePrincipal' }).Count -eq 1) "waits while Exchange does not see the new service principal yet ($err)"
$global:ExoSpLag = 99; $global:Slept = 0
$err = Invoke-Setup (New-World) @{ CreateNew = $true; SenderMailbox = $SENDER }
Assert-True ($err -match 'AADServicePrincipalNotFound' -and $global:Slept -eq 110) "and gives up after two minutes with Exchange's error ($err)"
$global:ExoSpLag = 0
Assert-True ($role.Role -eq 'Application Mail.Send' -and $role.Scope -eq $scope.Name -and $role.App -eq $APP_ID) "assigns 'Application Mail.Send' within that scope"
$err = Invoke-Setup (New-World) @{ CreateNew = $true; SenderMailbox = $SENDER } -FailUri 'addPassword$' -FailText "POST …/addPassword 400 {""error"":{""code"":""CredentialTypeNotAllowedAsPerAppPolicy"",""message"":""Credential type not allowed as per assigned policy 'x'.""}}"
Assert-True ($null -eq $err -and (& $said 'forbids a client secret.*-IdentityId 11111111-1111-1111-1111-111111111111 -NewSecret') -and (& $grants).Count -eq $declared.Count -and $global:ExoWrites.Count -eq 3) "a policy that forbids secrets warns with the re-run, and the rest is still set up ($err)"
$err = Invoke-Setup (New-AppRegistrationWorld) @{ IdentityId = $APP_ID; NewSecret = $true; SkipExchange = $true } -FailUri 'addPassword$' -FailText 'CredentialTypeNotAllowedAsPerAppPolicy'
Assert-True ($err -match 'forbids a client secret') "a -NewSecret run the policy refuses fails, so a rotation job notices ($err)"

Write-Host "`nFresh Exchange organization" -ForegroundColor White
$err = Invoke-Setup (New-ManagedIdentityWorld) $mi -Dehydrated
Assert-True ($err -match 'Enable-OrganizationCustomization' -and $global:Writes.Count -eq 0 -and $global:ExoWrites.Count -eq 0) "a never-customized organization stops before any write, Graph's included, and names the cmdlet ($err)"
$err = Invoke-Setup (New-ManagedIdentityWorld) ($mi + @{ WhatIf = $true }) -Dehydrated
Assert-True ($null -eq $err -and (& $said 'Enable-OrganizationCustomization') -and $global:ExoWrites.Count -eq 0) "-WhatIf only warns about it ($err)"
$err = Invoke-Setup (New-ManagedIdentityWorld) $mi -AssignFail "You must be assigned a delegating role assignment to the management role or its parent in the hierarchy without a scope restriction."
Assert-True ($err -match "Organization Management" -and $err -match 'Add-RoleGroupMember' -and $err -match 'delegating role assignment') "a refused role assignment names the role group and keeps Exchange's words ($err)"
$err = Invoke-Setup (New-ManagedIdentityWorld) $mi -AssignFail 'The operation could not be performed because the object was not found.'
Assert-True ($err -eq 'The operation could not be performed because the object was not found.') "any other refusal passes through unchanged ($err)"

Write-Host "`nExchange checked before any write" -ForegroundColor White
$err = Invoke-Setup (New-ManagedIdentityWorld) $mi -ExoTenant '99999999-9999-9999-9999-999999999999'
Assert-True ($err -match "connected to tenant '99999999" -and $err -match 'Nothing was changed' -and $global:Writes.Count -eq 0 -and $global:ExoWrites.Count -eq 0) "Exchange in another tenant stops the run before any write, Graph's included ($err)"
$err = Invoke-Setup (New-ManagedIdentityWorld) $mi -ExoTenant @('99999999-9999-9999-9999-999999999999', $TENANT)
Assert-True ($err -match "'99999999" -and $global:Writes.Count -eq 0 -and $global:ExoWrites.Count -eq 0) "so does an older connection to another tenant in a reused session, whichever is listed last ($err)"
$err = Invoke-Setup (New-ManagedIdentityWorld) $mi -Mailboxes @{ $SENDER = $null }
Assert-True ($err -match "no mailbox '$([regex]::Escape($SENDER))'" -and $err -match 'Exchange said: not found' -and $global:Writes.Count -eq 0 -and $global:ExoWrites.Count -eq 0) "an address without a mailbox stops the run before any write ($err)"
$err = Invoke-Setup (New-ManagedIdentityWorld) ($mi + @{ WhatIf = $true }) -Mailboxes @{ $SENDER = $null }
Assert-True ($err -match 'no mailbox') "-WhatIf reports it too ($err)"
$err = Invoke-Setup (New-ManagedIdentityWorld) $mi -Mailboxes @{ $SENDER = 'mail@contoso.com' }
Assert-True ($null -eq $err -and ($global:ExoWrites | Where-Object { $_.Cmd -eq 'New-ManagementScope' }).Filter -eq "PrimarySmtpAddress -eq 'mail@contoso.com'") "an alias is scoped by the mailbox's primary address ($err)"
Assert-True (& $said 'Sender mailbox:\s+mail@contoso\.com') 'and that address is the one IDemFlow is told to send as'
$err = Invoke-Setup (New-ManagedIdentityWorld) @{ IdentityId = $MI_OID; SkipExchange = $true } -ExoTenant 'other'
Assert-True ($null -eq $err -and $global:ExoWrites.Count -eq 0) "-SkipExchange does not even ask Exchange ($err)"

# ── 3. Existing managed identity: only what is missing, nothing revoked ──────

Write-Host "`nExisting managed identity with some grants and Graph Mail.Send" -ForegroundColor White
$err = Invoke-Setup (New-ManagedIdentityWorld -Granted @('Directory.Read.All', 'Mail.Send', 'Sites.Read.All')) $mi
Assert-True ($null -eq $err) "finds it by its object ID ($err)"
Assert-True ((& $grants).Count -eq $declared.Count - 1) 'grants only the permissions still missing'
Assert-True (@($global:Writes | Where-Object { $_.Uri -match 'addPassword|/applications' }).Count -eq 0) 'touches no app registration and adds no secret'
Assert-True (@($global:Writes | Where-Object { $_.Method -ne 'POST' }).Count -eq 0) 'revokes nothing'
Assert-True (& $said 'Graph Mail.Send.*ANY mailbox') 'warns loudly about Graph Mail.Send'
Assert-True (& $said 'Sites.Read.All') 'reports the other grant it does not need'
$err = Invoke-Setup (New-ManagedIdentityWorld -Granted $declared) @{ IdentityId = $MI_OID; Automations = @('DriftReport'); SkipExchange = $true }
Assert-True ($null -eq $err -and (& $said 'Also held.*RoleManagement\.Read\.Directory')) "and the other report's grants when -Automations leaves that report out ($err)"

$err = Invoke-Setup (New-ManagedIdentityWorld) @{ IdentityId = $MI_ID; SkipExchange = $true }
Assert-True ($null -eq $err) "finds it by its client ID ($err)"
$err = Invoke-Setup (New-ManagedIdentityWorld) @{ IdentityId = $MI_OID; SkipExchange = $true; NewSecret = $true }
Assert-True ($err -match 'no client secret' -and $global:Writes.Count -eq 0) 'refuses -NewSecret for a managed identity, writing nothing'

# ── 4. Configured already; sender mailbox changed or quoted ──────────────────

Write-Host "`nRepeat runs against Exchange" -ForegroundColor White
# An identity configured by an earlier run; the scope is found by its filter, whatever its name.
$exo = { param($filter) @{ sp = 'x'; assignment = [pscustomobject]@{ CustomResourceScope = "IDemFlow sender $MI_ID" }; scopes = @([pscustomobject]@{ Name = "IDemFlow sender $MI_ID"; RecipientFilter = $filter }) } }
$err = Invoke-Setup (New-ManagedIdentityWorld -Granted $declared) $mi (& $exo "PrimarySmtpAddress -eq '$SENDER'")
Assert-True ($null -eq $err -and $global:Writes.Count -eq 0 -and $global:ExoWrites.Count -eq 0) "a fully configured identity gets no write at all ($err)"
$err = Invoke-Setup (New-ManagedIdentityWorld -Granted $all) $mi (& $exo "PrimarySmtpAddress -eq '$SENDER'")
Assert-True ($null -eq $err -and $global:Writes.Count -eq 0 -and (& $said 'Also held, needed by none of PermissionWatch, T0RightsWatch, DriftReport, TenantDocumentation .*Application\.ReadWrite\.All')) "a re-run that leaves App Owner Attestation out lists its grants as not needed by that run ($err)"
$err = Invoke-Setup (New-ManagedIdentityWorld -Granted $all) ($mi + @{ Automations = @('PermissionWatch', 'T0RightsWatch', 'DriftReport', 'AppOwnerAttestation', 'HardDeletionProtection') }) (& $exo "PrimarySmtpAddress -eq '$SENDER'")
Assert-True ($null -eq $err -and $global:Writes.Count -eq 0 -and -not (& $said 'Also held')) "one that names it reports nothing ($err)"
Invoke-Setup (New-ManagedIdentityWorld -Granted $declared) $mi (& $exo "(PrimarySmtpAddress -eq '$SENDER')") | Out-Null
Assert-True ($global:ExoWrites.Count -eq 0) 'leaves a scope alone that Exchange stored in brackets'
Invoke-Setup (New-ManagedIdentityWorld -Granted $declared) $mi (& $exo "PrimarySmtpAddress -eq 'old-$SENDER'") | Out-Null
$new = $global:ExoWrites | Where-Object { $_.Cmd -eq 'New-ManagementScope' }
$move = $global:ExoWrites | Where-Object { $_.Cmd -eq 'Set-ManagementRoleAssignment' }
Assert-True ($new.Name -eq "IDemFlow sender $SENDER" -and $new.Filter -eq "PrimarySmtpAddress -eq '$SENDER'" -and $move.Scope -eq $new.Name -and $global:ExoWrites.Count -eq 2) 'a changed mailbox gets its own scope and the role moves there; no scope is changed'
Invoke-Setup (New-ManagedIdentityWorld -Granted $declared) @{ IdentityId = $MI_OID; SenderMailbox = "o'brien@contoso.com" } | Out-Null
Assert-True (($global:ExoWrites | Where-Object { $_.Cmd -eq 'New-ManagementScope' }).Filter -eq "PrimarySmtpAddress -eq 'o''brien@contoso.com'") 'escapes an apostrophe for OPATH'
$names = foreach ($long in 'idemflow-notifications-a@contoso-holding.onmicrosoft.com', 'idemflow-notifications-b@contoso-holding.onmicrosoft.com') {
    Invoke-Setup (New-ManagedIdentityWorld -Granted $declared) @{ IdentityId = $MI_OID; SenderMailbox = $long } | Out-Null
    $s = $global:ExoWrites | Where-Object { $_.Cmd -eq 'New-ManagementScope' }
    if ($s.Filter -ne "PrimarySmtpAddress -eq '$long'" -or $s.Name.Length -gt 64) { "bad: $($s.Name) / $($s.Filter)" } else { $s.Name }
}
Assert-True ($names.Count -eq 2 -and $names[0] -ne $names[1] -and $names[0] -like 'IDemFlow sender idemflow-notifications-*' -and $names[0].Length -eq 64) "a long address gets a scope name of 64 characters at most, unique per address ($($names -join ' | '))"
$leftover = [pscustomobject]@{ Name = 'IDemFlow sender deleted-app'; RecipientFilter = "PrimarySmtpAddress -eq '$SENDER'" }
Invoke-Setup (New-ManagedIdentityWorld -Granted $declared) $mi @{ sp = 'x'; scopes = @($leftover) } | Out-Null
$role = $global:ExoWrites | Where-Object { $_.Cmd -eq 'New-ManagementRoleAssignment' }
Assert-True (@($global:ExoWrites | Where-Object { $_.Cmd -match 'ManagementScope' }).Count -eq 0 -and $role.Scope -eq $leftover.Name) "reuses another scope with the sender's filter (Exchange refuses a twin) and assigns the role within it"
$exoMoved = & $exo "PrimarySmtpAddress -eq 'old-$SENDER'"; $exoMoved.scopes += $leftover
Invoke-Setup (New-ManagedIdentityWorld -Granted $declared) $mi $exoMoved | Out-Null
$move = $global:ExoWrites | Where-Object { $_.Cmd -eq 'Set-ManagementRoleAssignment' }
Assert-True ($global:ExoWrites.Count -eq 1 -and $move.Scope -eq $leftover.Name) 'a changed mailbox that another scope already covers moves the role there, and changes no scope'
$narrow = @(
    [pscustomobject]@{ Name = 'exclusive'; RecipientFilter = "PrimarySmtpAddress -eq '$SENDER'"; Exclusive = $true }
    [pscustomobject]@{ Name = 'one OU'; RecipientFilter = "PrimarySmtpAddress -eq '$SENDER'"; RecipientRoot = 'contoso.com/Users' }
)
Invoke-Setup (New-ManagedIdentityWorld -Granted $declared) $mi @{ sp = 'x'; scopes = $narrow } | Out-Null
Assert-True (($global:ExoWrites | Where-Object { $_.Cmd -eq 'New-ManagementRoleAssignment' }).Scope -eq "IDemFlow sender $SENDER") 'never reuses an exclusive scope or one narrowed to an OU'
$exoDn = & $exo "PrimarySmtpAddress -eq '$SENDER'"; $exoDn.assignment = [pscustomobject]@{ CustomResourceScope = "CN=IDemFlow sender $MI_ID,CN=Scopes,CN=RBAC" }
Invoke-Setup (New-ManagedIdentityWorld -Granted $declared) $mi $exoDn | Out-Null
Assert-True ($global:ExoWrites.Count -eq 0) 'takes the scope of an assignment written as a DN for its name'

# ── 5. -WhatIf writes nothing anywhere ───────────────────────────────────────

Write-Host "`nDry run (-WhatIf)" -ForegroundColor White
$err = Invoke-Setup (New-ManagedIdentityWorld) ($mi + @{ WhatIf = $true })
Assert-True ($null -eq $err -and $global:Writes.Count -eq 0 -and $global:ExoWrites.Count -eq 0) "an existing identity: no write to Graph or Exchange ($err)"
Assert-True (-not (& $said '\[created\]|\[updated\]')) 'claims nothing was created or updated'
Assert-True (@($global:Output | Where-Object { $_ -match 'What if' }).Count -ge $declared.Count + 3) 'names every write it would have made'
$err = Invoke-Setup (New-World) @{ CreateNew = $true; SenderMailbox = $SENDER; WhatIf = $true }
Assert-True ($null -eq $err -and $global:Writes.Count -eq 0 -and $global:ExoWrites.Count -eq 0) "a new app registration: writes nothing either ($err)"
Assert-True (@($global:Output | Where-Object { $_ -match 'What if: grant' }).Count -eq $declared.Count) 'and lists every permission it would grant'

# ── 6. Scope of the run ──────────────────────────────────────────────────────

Write-Host "`n-Automations and -SkipExchange" -ForegroundColor White
$err = Invoke-Setup (New-ManagedIdentityWorld) @{ IdentityId = $MI_OID; Automations = @('PermissionWatch'); SkipExchange = $true }
Assert-True ($null -eq $err -and (& $grants).Count -eq 5) "grants only the five Permission Watch permissions, without a sender mailbox ($err)"
Assert-True ($global:ExoWrites.Count -eq 0) 'and leaves Exchange alone'
$err = Invoke-Setup (New-ManagedIdentityWorld) @{ IdentityId = $MI_OID; Automations = @('AppOwnerAttestation'); SkipExchange = $true }
$granted = @(& $grants | ForEach-Object { $_.Body.appRoleId -replace '^role-' })
Assert-True ($null -eq $err -and $granted.Count -eq 2 -and @($attestation | Where-Object { $_ -notin $granted }).Count -eq 0) "-Automations AppOwnerAttestation grants its two permissions ($($granted -join ', '))"
$err = Invoke-Setup (New-ManagedIdentityWorld) @{ IdentityId = $MI_OID; Automations = @('HardDeletionProtection'); SkipExchange = $true }
$granted = @(& $grants | ForEach-Object { $_.Body.appRoleId -replace '^role-' })
Assert-True ($null -eq $err -and $granted.Count -eq 6 -and 'HardDeletionSetting.ReadWrite.Enable' -in $granted -and @($hdp | Where-Object { $_ -notin $granted }).Count -eq 0) "-Automations HardDeletionProtection grants its six permissions ($($granted -join ', '))"
Assert-True ('HardDeletionSetting.ReadWrite.Enable' -notin $declared) 'and a run without -Automations does not grant its write'
$err = Invoke-Setup (New-ManagedIdentityWorld) @{ IdentityId = $MI_OID } -NonInteractive
Assert-True ($err -match 'No -SenderMailbox given' -and -not $global:Connected) 'requires a sender mailbox unless -SkipExchange (asked; a run that cannot answer stops)'

# ── 7. A -CreateNew that stopped half-way, finished by running again ────────

Write-Host "`nResume after a half-finished -CreateNew" -ForegroundColor White
$err = Invoke-Setup (New-World) @{ CreateNew = $true; SkipExchange = $true } -FailUri 'appRoleAssignments$'
Assert-True ($null -ne $err) 'a grant that fails stops the run'
Assert-True (& $said "Run again with -IdentityId $APP_ID to finish — the secret printed above stays valid") 'and says how to finish it — the retry is the re-run'
$err = Invoke-Setup (New-World) @{ CreateNew = $true; SkipExchange = $true } -FailUri '^/v1\.0/servicePrincipals$'
Assert-True ($null -ne $err -and (& $said "Run again with -IdentityId $APP_ID -NewSecret to finish\.")) 'asks for -NewSecret when the run stopped before the secret existed'

# The app registration exists, its enterprise application does not; given by client
# ID and by object ID (the one the App registrations blade shows first).
$halfDone = New-World
$halfDone["applications\?\`$filter=appId eq '$APP_ID'"] = [pscustomobject]@{ value = @([pscustomobject]@{ id = $APP_OID; appId = $APP_ID }) }
$halfDone["applications\?\`$filter=id eq '$APP_OID'"] = [pscustomobject]@{ value = @([pscustomobject]@{ id = $APP_OID; appId = $APP_ID }) }
foreach ($id in @($APP_ID, $APP_OID)) {
    $err = Invoke-Setup $halfDone @{ IdentityId = $id; SkipExchange = $true }
    Assert-True ($null -eq $err) "finishes via the app registration's $(if ($id -eq $APP_ID) { 'client' } else { 'object' }) ID ($err)"
    Assert-True (@($global:Writes | Where-Object { $_.Uri -eq '/v1.0/servicePrincipals' }).Count -eq 1 -and (& $grants).Count -eq $declared.Count) 'creating the missing enterprise application, then every grant'
    # The fixture app declares nothing (a real -CreateNew declared them), so this is the
    # empty-list case: one new Graph entry, every permission in it, sent as an array.
    $rra = @($global:Writes | Where-Object { $_.Method -eq 'PATCH' } | ForEach-Object { $_.Body.requiredResourceAccess })
    Assert-True ($rra.Count -eq 1 -and $rra[0].resourceAppId -eq '00000003-0000-0000-c000-000000000000' -and @($rra[0].resourceAccess).Count -eq $declared.Count) 'and declares them on an app registration that declares nothing'
}

# ── 8. Guards: nothing written ───────────────────────────────────────────────

Write-Host "`nGuards" -ForegroundColor White
$global:ContextTenant = '99999999-9999-9999-9999-999999999999'
$err = Invoke-Setup (New-ManagedIdentityWorld) $mi
$global:ContextTenant = $TENANT
Assert-True ($err -match '99999999' -and $global:Writes.Count -eq 0) 'refuses a session in another tenant'

$world = New-ManagedIdentityWorld
$world["servicePrincipals\?\`$filter=appId eq '00000003-0000-0000-c000-000000000000'"] = [pscustomobject]@{ value = @((New-GraphSp -Except 'AuditLog.Read.All')) }
$err = Invoke-Setup $world $mi
Assert-True ($err -match 'AuditLog.Read.All' -and $global:Writes.Count -eq 0) 'refuses when Graph lacks a permission'

$err = Invoke-Setup (New-World) @{ IdentityId = $APP_OID; SenderMailbox = $SENDER }
Assert-True ($err -match 'No managed identity, enterprise application or app registration') 'says when the id matches nothing'

# A machine without the module, simulated by shadowing Get-Command. Removing the
# Connect-ExchangeOnline mock instead made the result depend on what is installed:
# with the real module present, the run went on to the REAL Connect-ExchangeOnline.
function Get-Command {
    [CmdletBinding()] param([string]$Name)
    if ($Name -ne 'Get-ConnectionInformation') { Microsoft.PowerShell.Core\Get-Command @PSBoundParameters }
}
$err = Invoke-Setup (New-World) @{ CreateNew = $true; SenderMailbox = $SENDER }
Remove-Item function:Get-Command
Assert-True ($err -match 'ExchangeOnlineManagement' -and $global:Writes.Count -eq 0) 'stops before creating anything when the Exchange module is missing'

# ── 9. An existing app registration: missing declarations added ──────────────

Write-Host "`nExisting app registration after an update" -ForegroundColor White
$app = @{ IdentityId = $APP_ID; SkipExchange = $true }
$err = Invoke-Setup (New-AppRegistrationWorld -Declares $declared[0..2]) $app
$patch = @($global:Writes | Where-Object { $_.Method -eq 'PATCH' })
Assert-True ($null -eq $err -and $global:Writes.Count -eq 1 -and $patch.Count -eq 1 -and $patch[0].Uri -eq "/v1.0/applications/$APP_OID") "declares the missing permissions with one PATCH and nothing else ($err)"
$rra = @($patch[0].Body.requiredResourceAccess)
$graphIds = @($rra | Where-Object { $_.resourceAppId -eq '00000003-0000-0000-c000-000000000000' } | ForEach-Object { $_.resourceAccess } | ForEach-Object { $_.id })
Assert-True (@($declared | Where-Object { "role-$_" -notin $graphIds }).Count -eq 0 -and $graphIds.Count -eq $declared.Count + 1) 'every permission it grants, none twice'
Assert-True ('scope-User.Read' -in $graphIds) 'keeping the delegated scope already declared'
Assert-True (@($rra | Where-Object { $_.resourceAppId -eq 'other-api' } | ForEach-Object { $_.resourceAccess } | Where-Object { $_.id -eq 'other-role' }).Count -eq 1) 'and the other API'
$err = Invoke-Setup (New-AppRegistrationWorld) @{ IdentityId = $APP_ID; SenderMailbox = $SENDER } -FailUri "applications/$APP_OID`$"
Assert-True ($null -eq $err -and (& $said 'Granted, but not declared') -and $global:ExoWrites.Count -eq 3) "a refused declaration warns and stops nothing after it ($err)"
$err = Invoke-Setup (New-AppRegistrationWorld -Declares $declared) $app
Assert-True ($null -eq $err -and $global:Writes.Count -eq 0) "a fully declared and granted app registration gets no write at all ($err)"
Assert-True ((& $said "-BackendClientId $APP_ID") -and (& $said 'Leave out -BackendClientSecret when the web app already holds')) 'without a new secret it says when to leave the secret out: a resumed run may still owe it to the web app'
$err = Invoke-Setup (New-AppRegistrationWorld) ($app + @{ WhatIf = $true })
Assert-True ($null -eq $err -and $global:Writes.Count -eq 0 -and (& $said 'What if: declare')) "-WhatIf names the PATCH and sends nothing ($err)"

# ── Result ───────────────────────────────────────────────────────────────────

Write-Host ""
if ($script:Failures -gt 0) {
    Write-Host "$($script:Failures) assertion(s) failed" -ForegroundColor Red
    exit 1
}
Write-Host "Initialize-IdemFlowBackendIdentity.ps1: all assertions passed" -ForegroundColor Green

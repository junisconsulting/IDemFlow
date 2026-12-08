<#
.SYNOPSIS
    Offline self-check for Deploy-IdemFlowWebApp.ps1. No Azure, no network, no framework.

.DESCRIPTION
    Shadows Get-AzContext, Set-AzContext, Connect-AzAccount, Invoke-AzRestMethod,
    Get-AzAccessToken, Invoke-WebRequest, Read-Host, Start-Sleep, docker and git with mocks
    (a function shadows a cmdlet or native command of the same name in the caller's scope chain). Invoke-AzRestMethod is a small ARM: a table of
    resources the reads answer from and the writes change, so a second run sees what the
    first one left.

    What is worth pinning, because a mistake here breaks a customer's IDemFlow or
    someone else's web app:
      * every stop condition writes nothing: a missing image, GHCR in trouble, a No to
        the question what to create, no region for a new group and plan, a -PlanSku the
        script would not apply, a web app name taken elsewhere, a plan in another
        subscription, a plan that is not Linux, several
        instances without per-app scaling, a web app that does not run IDemFlow, a web app
        on another plan, no sign-in ids on the first run
      * a foreign app setting that holds a date is sent back unchanged
      * a configuration change that starts no new process does not fail the health wait,
        and a wait that never got a 200 names the last answer and the network causes
      * a managed identity outside the IDemFlow tenant gets a warning
      * a missing resource group is created in the plan's region on a Yes, after every check
      * without -AppServicePlanId a plan asp-<name> is created (Linux, one instance,
        per-app scaling from Standard up, the group's region or -Location), reused on a
        re-run, cut to 60 characters; Microsoft.Web is registered first when it is not,
        and a refused read of its state skips the check; one question lists all of it;
        a failed write names what this run created
      * a new web app is created with its image, settings and configuration in one PUT;
        numberOfWorkers = 1 only with per-app scaling
      * a second run against what the first one left writes nothing
      * an update changes only the image; the ids and every foreign app setting stay
      * -WhatIf writes nothing and says what it would do
      * a user-assigned identity survives turning on the system-assigned one
      * a stopped web app is started; a web app that never answers ends in an error
      * sign-in: a context on another subscription is switched, none signs in
      * a failed write says the run can be repeated
      * with -AcrName: a new registry is created (Basic, admin user off, RBAC-only) inside
        the one question, the image is built for amd64 from the checkout and pushed before
        the web app is touched, Docker signs out after the push, also a failed one; the
        pull role is assigned (AcrPull, Repository Reader on ABAC) before an image change,
        and after a create with a restart; an inherited role counts, a conditional one
        does not; the tag is X.Y.Z on the release tag, else X.Y.Z-<12 of the commit>; a
        later run without -AcrName keeps the registry and builds only a new commit; every
        registry stop (dirty checkout, no git, a version the checkout cannot build, Docker
        down or on Windows, no read or push right, a throttled or failing registry token
        that is no missing right, no right to assign roles, a network-
        restricted registry, ARM tokens refused, a name taken, a commit build without a
        registry, another registry) writes and builds nothing

    Run:  pwsh -NoProfile -File scripts/tests/Deploy-IdemFlowWebApp.Tests.ps1
    Exits non-zero on any failing assertion.
#>

$ErrorActionPreference = 'Stop'

$SCRIPT = Join-Path $PSScriptRoot '../Deploy-IdemFlowWebApp.ps1'
$PACKAGE_VERSION = (Get-Content (Join-Path $PSScriptRoot '../../src/gui/package.json') -Raw | ConvertFrom-Json).version

$SUB      = '11111111-1111-1111-1111-111111111111'
$OTHERSUB = '99999999-9999-9999-9999-999999999999'
$CLIENT   = '22222222-2222-2222-2222-222222222222'
$TENANT   = '33333333-3333-3333-3333-333333333333'
$ADMINS   = '44444444-4444-4444-4444-444444444444'
$RG       = "/subscriptions/$SUB/resourceGroups/rg-idemflow"
$PLAN     = "/subscriptions/$SUB/resourceGroups/rg-web/providers/Microsoft.Web/serverfarms/asp-linux"
$SITE     = "$RG/providers/Microsoft.Web/sites/idemflow-test"
$OWNPLAN  = "$RG/providers/Microsoft.Web/serverfarms/asp-idemflow-test"
$PROVIDER = "/subscriptions/$SUB/providers/Microsoft.Web"
$ACRPROVIDER = "/subscriptions/$SUB/providers/Microsoft.ContainerRegistry"
$ACR      = "$RG/providers/Microsoft.ContainerRegistry/registries/contosoacr"
$NEWACR   = "$RG/providers/Microsoft.ContainerRegistry/registries/contosoidemflow"
$ACRPULL  = '7f951dda-4ed3-4680-a7ca-43fe172d538d'
$READER   = 'b93aa761-3e63-49ed-ac28-beffa264f7ac'
$COMMIT   = 'abcdef0123456789abcdef0123456789abcdef01'
$CTAG     = "$PACKAGE_VERSION-abcdef012345"
# The mocks read it from here: inside the script under test, $SITE would resolve to its $site.
$global:FixtureSitePath = $SITE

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

# ── Mocks ─────────────────────────────────────────────────────────────────────
# Fixture state lives in $global: with Fixture names: the mocks run inside the script
# under test, and dynamic scoping would let a script variable of the same name shadow it.

function Get-AzContext {
    [CmdletBinding()] param()
    return $global:FixtureContext
}

function Set-AzContext {
    [CmdletBinding(SupportsShouldProcess)]
    param([Parameter(Position = 0)][string]$Subscription, [string]$Scope)
    # As Az.Accounts 5.5.1 does without a session.
    if (-not $global:FixtureContext) { throw 'Run Connect-AzAccount to login.' }
    if ($Subscription -notin $global:FixtureReachable) { throw "Subscription $Subscription not found in this account's tenants." }
    $global:FixtureScope = $Scope
    $global:FixtureContext = New-Context $Subscription
    return $global:FixtureContext
}

function Connect-AzAccount {
    [CmdletBinding(SupportsShouldProcess)]
    param([string]$Subscription, [string]$Scope)
    $global:FixtureScope = $Scope
    $global:FixtureConnects++
    $global:FixtureContext = New-Context $Subscription
}

function New-Context {
    param([string]$Subscription)
    [pscustomobject]@{
        Account      = [pscustomobject]@{ Id = 'admin@contoso.com' }
        Subscription = [pscustomobject]@{ Id = $Subscription; Name = 'Contoso Production' }
        Tenant       = [pscustomobject]@{ Id = $global:FixtureContextTenant }
    }
}

# Hides docker or git as if not installed; everything else goes to the real cmdlet.
function Get-Command {
    [CmdletBinding()]
    param([Parameter(Position = 0)][string]$Name)
    if ($Name -in $global:FixtureMissingCommands) { return $null }
    Microsoft.PowerShell.Core\Get-Command @PSBoundParameters
}

# An Entra token for ACR, handed out as a SecureString like Az.Accounts 5.
function Get-AzAccessToken {
    [CmdletBinding()]
    param([string]$ResourceUrl)
    $global:FixtureTokenResources += $ResourceUrl
    [pscustomobject]@{ Token = (ConvertTo-SecureString 'entra-token' -AsPlainText -Force); TenantId = 'tenant-of-the-context' }
}

# The docker CLI, a native command: takes any arguments, reports through $LASTEXITCODE.
# build and push are recorded among the calls, as the writes they are.
function docker {
    $stdin = @($input)
    $global:FixtureDocker += ,(@($args) -join ' ')
    $global:LASTEXITCODE = 0
    switch ($args[0]) {
        'version' {
            if (-not $global:FixtureDockerUp) { $global:LASTEXITCODE = 1; return }
            return $global:FixtureDockerOs
        }
        'login'  { $global:FixtureDockerSecret = $stdin -join ''; return 'Login Succeeded' }
        'buildx' { $global:LASTEXITCODE = $(if ($global:FixtureBuildx) { 0 } else { 1 }); return }
        'build'  {
            $global:FixtureCalls.Add([pscustomobject]@{ Method = 'DOCKER'; Path = 'build'; Body = $null; Payload = (@($args) -join ' ') })
            $global:LASTEXITCODE = $global:FixtureBuildExit
            return 'built'
        }
        'push'   {
            $global:FixtureCalls.Add([pscustomobject]@{ Method = 'DOCKER'; Path = 'push'; Body = $null; Payload = $args[1] })
            $global:LASTEXITCODE = $global:FixturePushExit
            if ($global:FixturePushExit) { return 'denied' }
            $global:FixtureAcrTags += ($args[1] -split ':')[-1]
            return 'pushed'
        }
        'logout' { return 'Removing login credentials' }
    }
}

# git in a checkout at $global:FixtureCommit, its tags and its changes under LICENSE and src/gui.
function git {
    $global:LASTEXITCODE = 0
    if (-not $global:FixtureGitRepo) { $global:LASTEXITCODE = 128; return }
    $rest = @($args)[2..(@($args).Count - 1)]   # after -C <path>
    switch ($rest[0]) {
        'rev-parse' { if ($rest[1] -eq '--show-toplevel') { return '/checkout' } else { return $global:FixtureCommit } }
        'tag'       { return $global:FixtureGitTags }
        'status'    {
            # Hidden untracked files, or a .dockerignore left out, would let a tag name code no commit holds.
            if ('--untracked-files=normal' -notin $rest -or '.dockerignore' -notin $rest) { throw "git status must list untracked files and cover .dockerignore: $rest" }
            return $global:FixtureGitDirty
        }
    }
    throw "Unexpected git call: $args"
}

# Answers the resource group question from the fixture and counts the questions. No answer
# returns nothing, as Read-Host does at the end of stdin (a closed pipe, </dev/null).
function Read-Host {
    [CmdletBinding()]
    param([Parameter(Position = 0)][string]$Prompt)
    $global:FixturePrompts++
    if ($null -ne $global:FixtureAnswer) { return $global:FixtureAnswer }
}

function Start-Sleep {
    [CmdletBinding()] param([int]$Seconds)
    $global:FixtureSlept += $Seconds
}

# GHCR (token + manifest) and the web app's health endpoint.
function Invoke-WebRequest {
    [CmdletBinding()]
    param([Parameter(Position = 0)][string]$Uri, [string]$Method = 'GET', [hashtable]$Headers,
          [switch]$SkipHttpErrorCheck, [int]$TimeoutSec, [hashtable]$Body)
    # The registry: the token exchange, the access token with the granted actions, the manifest.
    if ($Uri -match '^https://[a-z0-9-]+\.azurecr\.io/oauth2/exchange$') {
        $global:FixtureExchanges += $Body.service
        if ($Body.access_token -ne 'entra-token') { throw 'The exchange got no Entra token.' }
        if ($global:FixtureAcrExchangeStatus) { return [pscustomobject]@{ StatusCode = $global:FixtureAcrExchangeStatus; Content = '{"errors":[{"code":"TOOMANYREQUESTS"}]}' } }
        if (-not $global:FixtureAcrGrants) { return [pscustomobject]@{ StatusCode = 401; Content = '{"errors":[{"code":"UNAUTHORIZED"}]}' } }
        return [pscustomobject]@{ StatusCode = 200; Content = '{"refresh_token":"acr-refresh"}' }
    }
    if ($Uri -match '^https://[a-z0-9-]+\.azurecr\.io/oauth2/token$') {
        if ($global:FixtureAcrTokenStatus) { return [pscustomobject]@{ StatusCode = $global:FixtureAcrTokenStatus; Content = '{"errors":[{"code":"UNAVAILABLE"}]}' } }
        $wanted = ($Body.scope -split ':')[2] -split ','
        $granted = @($wanted | Where-Object { $_ -in $global:FixtureAcrGrants })
        $claims = @{ access = @(@{ type = 'repository'; name = 'idemflow'; actions = $granted }) } | ConvertTo-Json -Depth 5 -Compress
        $payload = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($claims)).TrimEnd('=').Replace('+', '-').Replace('/', '_')
        return [pscustomobject]@{ StatusCode = 200; Content = (@{ access_token = "header.$payload.signature" } | ConvertTo-Json) }
    }
    if ($Uri -match '^https://[a-z0-9-]+\.azurecr\.io/v2/idemflow/manifests/(.+)$') {
        $tag = $Matches[1]
        $found = $Headers.Authorization -match '^Bearer header\.' -and $Method -eq 'Head' -and $tag -in $global:FixtureAcrTags
        return [pscustomobject]@{ StatusCode = $(if ($found) { 200 } else { 404 }); Content = '' }
    }
    if ($Uri -match '^https://ghcr\.io/token') {
        # GHCR's own refusal names DENIED; a proxy's block page does not.
        $content = if ($global:FixtureTokenBody) { $global:FixtureTokenBody }
                   elseif ($global:FixtureTokenStatus -eq 200) { '{"token":"anon"}' }
                   else { '{"errors":[{"code":"DENIED","message":"requested access to the resource is denied"}]}' }
        return [pscustomobject]@{ StatusCode = $global:FixtureTokenStatus; Content = $content }
    }
    if ($Uri -match '^https://ghcr\.io/v2/junisconsulting/idemflow/manifests/(.+)$') {
        $global:FixtureProbedTags += $Matches[1]
        $found = $Headers.Authorization -eq 'Bearer anon' -and $Method -eq 'Head' -and $Matches[1] -in $global:FixtureTags
        return [pscustomobject]@{ StatusCode = $(if ($found) { 200 } else { 404 }); Content = '' }
    }
    if ($Uri -match '/api/health$') {
        $global:FixtureHealthUrls += $Uri
        if ($global:FixtureHealthError) { throw $global:FixtureHealthError }
        # After a restarting write the old process answers FixtureOldProbes more times,
        # then a new one starts with the image the web app is set to.
        if ($global:FixtureRestartPending -and $global:FixtureOldProbes -gt 0 -and $global:FixtureProcess) {
            $global:FixtureOldProbes--
        } elseif ($global:FixtureRestartPending -or -not $global:FixtureProcess) {
            $global:FixtureStarts++
            $tag = (($global:FixtureArm["$global:FixtureSitePath/config/web"].properties.linuxFxVersion -split ':')[-1] -split '-')[0]
            $global:FixtureProcess = @{ version = $tag; startedAt = "start-$($global:FixtureStarts)" }
            $global:FixtureRestartPending = $false
        }
        $running = if ($global:FixtureRunningVersion) { $global:FixtureRunningVersion } else { $global:FixtureProcess.version }
        return [pscustomobject]@{ StatusCode = $global:FixtureHealthStatus
                                  Content = (@{ status = 'ok'; version = $running; startedAt = $global:FixtureProcess.startedAt; timestamp = 'now' } | ConvertTo-Json) }
    }
    throw "Unexpected web request: $Uri"
}

# A small ARM over $global:FixtureArm: path -> resource. Records every call.
function Invoke-AzRestMethod {
    [CmdletBinding(SupportsShouldProcess)]
    param([string]$Path, [string]$Method, [string]$Payload)
    $key = $Path -replace '\?.*$', ''
    # As the real cmdlet: -WhatIf holds back POST, PUT and PATCH, reads included, unless the call passes -WhatIf:$false.
    if ($Method -ne 'GET' -and -not $PSCmdlet.ShouldProcess($key, $Method)) { return }
    $body = if ($Payload) { $Payload | ConvertFrom-Json -AsHashtable -DateKind String } else { $null }
    $global:FixtureCalls.Add([pscustomobject]@{ Method = $Method; Path = $key; Body = $body; Payload = $Payload })
    function answer($Status, $Object) {
        [pscustomobject]@{ StatusCode = $Status; Content = $(if ($null -ne $Object) { $Object | ConvertTo-Json -Depth 20 } else { '' }) }
    }
    $failure = $global:FixtureFail["$Method $key"]
    if ($failure) {
        return answer $failure @{ error = @{ code = 'AuthorizationFailed'; message = 'The client does not have authorization.' } }
    }
    $arm = $global:FixtureArm
    # What restarts the web app on App Service: a create, an image change, the settings, a start.
    # Other configuration keys are taken NOT to restart it, the harder case for the health wait.
    if (($Method -eq 'PUT' -and $key -match '/sites/[^/]+$|/config/appsettings$') -or
        ($Method -eq 'PATCH' -and $key -match '/config/web$' -and $body.properties.Contains('linuxFxVersion')) -or
        ($Method -eq 'POST' -and $key -match '/(start|restart)$')) {
        $global:FixtureRestartPending = $true
    }

    if ($Method -eq 'POST' -and $key -match '/Microsoft\.Web/checknameavailability$') {
        return answer 200 @{ nameAvailable = -not $global:FixtureNameTaken; reason = 'AlreadyExists'
                             message = $(if ($global:FixtureNameTaken) { "Hostname '$($body.name)' already exists. Please select a different name." }) }
    }

    if ($Method -eq 'POST' -and $key -match '/config/appsettings/list$') {
        return answer 200 @{ properties = $arm[$key -replace '/list$', ''] }
    }
    if ($Method -eq 'POST' -and $key -match '/restart$') { return answer 200 $null }
    if ($Method -eq 'POST' -and $key -match '/Microsoft\.ContainerRegistry/checkNameAvailability$' -and $arm[($key -replace '/checkNameAvailability$', '')].registrationState -ne 'Registered') {
        return answer 409 @{ error = @{ code = 'MissingSubscriptionRegistration'; message = 'The subscription is not registered to use namespace Microsoft.ContainerRegistry.' } }
    }
    if ($Method -eq 'POST' -and $key -match '/Microsoft\.ContainerRegistry/checkNameAvailability$') {
        return answer 200 @{ nameAvailable = -not $global:FixtureAcrNameTaken
                             message = $(if ($global:FixtureAcrNameTaken) { "The registry $($body.name) is already in use." }) }
    }
    if ($Method -eq 'GET' -and $key -match '/providers/Microsoft\.ContainerRegistry/registries$') {
        return answer 200 @{ value = @($arm.Keys | Where-Object { $_ -match '/registries/[^/]+$' } | ForEach-Object { $arm[$_] }) }
    }
    if ($Method -eq 'PUT' -and $key -match '/registries/([^/]+)$') {
        $arm[$key] = @{ id = $key; name = $Matches[1]; location = $body.location; sku = $body.sku
                        properties = @{ loginServer = "$($Matches[1].ToLowerInvariant()).azurecr.io"; provisioningState = $global:FixtureAcrState
                                        adminUserEnabled = $body.properties.adminUserEnabled; roleAssignmentMode = $body.properties.roleAssignmentMode } }
        return answer 201 $arm[$key]
    }
    if ($Method -eq 'GET' -and $key -match '/providers/Microsoft\.Authorization/permissions$') {
        return answer 200 @{ value = @($global:FixturePermissions) }
    }
    if ($Method -eq 'GET' -and $key -match '^(.*)/providers/Microsoft\.Authorization/roleAssignments$') {
        $scope = $Matches[1]
        $principal = if ([uri]::UnescapeDataString($Path) -match "principalId eq '([^']+)'") { $Matches[1] }
        $own = @($arm.Keys | Where-Object { $_ -like "$scope/providers/Microsoft.Authorization/roleAssignments/*" } | ForEach-Object { $arm[$_] })
        return answer 200 @{ value = @(@($own) + @($global:FixtureInheritedAssignments) | Where-Object { $_ -and $_.properties.principalId -eq $principal }) }
    }
    if ($Method -eq 'PUT' -and $key -match '/roleAssignments/[^/]+$' -and $global:FixtureRoleExists) {
        return answer 409 @{ error = @{ code = 'RoleAssignmentExists'; message = 'The role assignment already exists.' } }
    }
    if ($Method -eq 'POST' -and $key -match '/providers/Microsoft\.ContainerRegistry/register$') {
        $arm[$key -replace '/register$', ''].registrationState = 'Registering'
        return answer 200 $null
    }
    if ($Method -eq 'GET' -and $key -match '/providers/Microsoft\.ContainerRegistry$' -and $arm[$key].registrationState -eq 'Registering') {
        $arm[$key].registrationState = 'Registered'
        return answer 200 $arm[$key]
    }
    if ($Method -eq 'POST' -and $key -match '/providers/Microsoft\.Web/register$') {
        # As ARM: Registering first, Registered after FixtureRegisterReads more reads.
        $arm[$key -replace '/register$', ''].registrationState = 'Registering'
        return answer 200 $null
    }
    if ($Method -eq 'GET' -and $key -match '/providers/Microsoft\.Web$' -and $arm[$key].registrationState -eq 'Registering') {
        if ($global:FixtureRegisterReads-- -le 0) { $arm[$key].registrationState = 'Registered' }
        return answer 200 $arm[$key]
    }
    if ($Method -eq 'GET' -and $key -match '/serverfarms/' -and $global:FixtureHiddenPlanReads -gt 0 -and $arm.ContainsKey($key)) {
        $global:FixtureHiddenPlanReads--
        return answer 404 @{ error = @{ code = 'ResourceNotFound'; message = 'not found' } }
    }
    if ($Method -eq 'PUT' -and $key -match '/serverfarms/([^/]+)$') {
        # ARM adds the name and keeps what the create sent.
        $arm[$key] = @{ name = $Matches[1]; location = $body.location; kind = $body.kind
                        sku = @{ name = $body.sku.name; capacity = $body.sku.capacity }
                        properties = @{ reserved = $body.properties.reserved; perSiteScaling = $body.properties.perSiteScaling } }
        return answer 200 $arm[$key]
    }
    if ($Method -eq 'POST' -and $key -match '/start$') {
        $arm[$key -replace '/start$', ''].properties.state = 'Running'
        return answer 200 $null
    }
    if ($Method -eq 'GET') {
        # A create that answered 202 reads back only after a while.
        if ($key -eq $global:FixtureSitePath -and $global:FixtureHiddenReads -gt 0) {
            $global:FixtureHiddenReads--
            return answer 404 @{ error = @{ code = 'ResourceNotFound'; message = 'not found' } }
        }
        if ($arm.ContainsKey($key)) {
            $item = $arm[$key]
            if ($key -match '/config/appsettings$') { $item = @{ properties = $item } }
            return answer 200 $item
        }
        return answer 404 @{ error = @{ code = 'ResourceNotFound'; message = 'not found' } }
    }
    if ($Method -eq 'PUT' -and $key -match '/sites/([^/]+)$') {
        # Create: what ARM derives from the PUT, with the defaults of a new web app.
        $config = [ordered]@{}
        foreach ($k in $body.properties.siteConfig.Keys) { if ($k -ne 'appSettings') { $config[$k] = $body.properties.siteConfig[$k] } }
        $settings = [ordered]@{}
        foreach ($pair in $body.properties.siteConfig.appSettings) { $settings[$pair.name] = $pair.value }
        $arm[$key] = @{
            kind       = $body.kind
            location   = $body.location
            identity   = @{ type = $body.identity.type; principalId = 'mi-principal-0001' }
            properties = @{ serverFarmId = $body.properties.serverFarmId; httpsOnly = $body.properties.httpsOnly
                            state = 'Running'; defaultHostName = $global:FixtureHostName }
        }
        $arm["$key/config/web"] = @{ properties = $config }
        $arm["$key/config/appsettings"] = $settings
        $arm["$key/basicPublishingCredentialsPolicies/ftp"] = @{ properties = @{ allow = $true } }
        $arm["$key/basicPublishingCredentialsPolicies/scm"] = @{ properties = @{ allow = $true } }
        $arm["$key/config/logs"] = @{ properties = @{
            applicationLogs = @{ fileSystem = @{ level = 'Off' } }
            httpLogs        = @{ fileSystem = @{ enabled = $false; retentionInDays = $null; retentionInMb = 35 } } } }
        if ($global:FixtureCreateAccepted) {
            $global:FixtureHiddenReads = 2
            return answer 202 $null
        }
        return answer 200 $arm[$key]
    }
    if ($Method -eq 'PATCH' -and $key -match '/sites/[^/]+$') {
        if ($body.identity) {
            $arm[$key].identity = @{ type = $body.identity.type; principalId = 'mi-principal-0002'
                                     userAssignedIdentities = $body.identity.userAssignedIdentities }
        }
        if ($body.properties) { foreach ($k in $body.properties.Keys) { $arm[$key].properties[$k] = $body.properties[$k] } }
        return answer 200 $arm[$key]
    }
    if ($Method -eq 'PATCH' -and $key -match '/config/web$') {
        foreach ($k in $body.properties.Keys) { $arm[$key].properties[$k] = $body.properties[$k] }
        return answer 200 $arm[$key]
    }
    if ($Method -eq 'PUT' -and $key -match '/config/appsettings$') {
        $arm[$key] = $body.properties
        return answer 200 @{ properties = $body.properties }
    }
    if ($Method -eq 'PUT') {
        $arm[$key] = $body
        return answer 200 $body
    }
    throw "Unexpected ARM call: $Method $Path"
}

# ── Fixture ───────────────────────────────────────────────────────────────────

# A subscription with the resource group and a one-instance Linux plan, no web app yet.
function Reset-Fixture {
    $global:FixtureContextTenant = $TENANT
    $global:FixtureContext = New-Context $SUB
    $global:FixtureReachable = @($SUB, $OTHERSUB)
    $global:FixtureConnects = 0
    $global:FixtureSlept = 0
    $global:FixtureTokenStatus = 200
    $global:FixtureTokenBody = $null
    $global:FixtureHealthError = $null
    $global:FixtureTags = @('1.2.3', '1.3.0', $PACKAGE_VERSION)
    $global:FixtureProbedTags = @()
    $global:FixtureHealthStatus = 200
    $global:FixtureHealthUrls = @()
    $global:FixtureRunningVersion = $null
    $global:FixtureOldProbes = 0
    $global:FixtureProcess = $null
    $global:FixtureStarts = 0
    $global:FixtureRestartPending = $false
    $global:FixtureCreateAccepted = $false
    $global:FixtureHiddenReads = 0
    $global:FixtureHostName = 'idemflow-test.azurewebsites.net'
    $global:FixtureNameTaken = $false
    $global:FixtureScope = $null
    $global:FixtureAnswer = $null
    $global:FixturePrompts = 0
    $global:FixtureRegisterReads = 2
    $global:FixtureHiddenPlanReads = 0
    $global:FixtureFail = @{}
    $global:FixtureCalls = [System.Collections.Generic.List[object]]::new()
    $global:FixtureTokenResources = @()
    $global:FixtureExchanges = @()
    $global:FixtureAcrTags = @('1.2.3')
    $global:FixtureAcrGrants = @('pull', 'push')
    $global:FixtureAcrNameTaken = $false
    $global:FixtureAcrExchangeStatus = $null
    $global:FixtureAcrTokenStatus = $null
    $global:FixturePermissions = @(@{ actions = @('*'); notActions = @() })
    $global:FixtureInheritedAssignments = @()
    $global:FixtureRoleExists = $false
    $global:FixtureDocker = @()
    $global:FixtureDockerUp = $true
    $global:FixtureDockerOs = 'linux'
    $global:FixtureDockerSecret = $null
    $global:FixtureBuildExit = 0
    $global:FixturePushExit = 0
    $global:FixtureBuildx = $true
    $global:FixtureAcrState = 'Succeeded'
    $global:FixtureGitRepo = $true
    $global:FixtureCommit = $COMMIT
    $global:FixtureGitTags = @()
    $global:FixtureGitDirty = @()
    $global:FixtureMissingCommands = @()
    $global:FixtureArm = @{
        $RG   = @{ name = 'rg-idemflow'; location = 'westeurope' }
        $PROVIDER = @{ namespace = 'Microsoft.Web'; registrationState = 'Registered' }
        $ACRPROVIDER = @{ namespace = 'Microsoft.ContainerRegistry'; registrationState = 'Registered' }
        $ACR  = @{ id = $ACR; name = 'contosoacr'; location = 'westeurope'; sku = @{ name = 'Basic' }
                   properties = @{ loginServer = 'contosoacr.azurecr.io'; provisioningState = 'Succeeded'; publicNetworkAccess = 'Enabled'
                                   roleAssignmentMode = 'LegacyRegistryPermissions'; networkRuleSet = @{ defaultAction = 'Allow' }
                                   policies = @{ azureADAuthenticationAsArmPolicy = @{ status = 'enabled' } } } }
        $PLAN = @{ name = 'asp-linux'; location = 'westeurope'; kind = 'linux'; sku = @{ name = 'P1v3'; capacity = 1 }
                   properties = @{ reserved = $true; perSiteScaling = $false } }
    }
}

# Runs the script and returns its output (and the exception message, if it threw).
function Invoke-Deploy {
    param([hashtable]$Extra, [switch]$WhatIf, [switch]$NoIds)
    $global:FixtureCalls.Clear()
    $splat = @{ SubscriptionId = $SUB; ResourceGroupName = 'rg-idemflow'; Name = 'idemflow-test'; Version = '1.2.3' }
    if (-not $NoIds) { $splat.ClientId = $CLIENT; $splat.TenantId = $TENANT }
    if ($Extra) { foreach ($k in $Extra.Keys) { if ($null -eq $Extra[$k]) { $splat.Remove($k) } else { $splat[$k] = $Extra[$k] } } }
    $lines = [System.Collections.Generic.List[string]]::new()
    try   { & $SCRIPT @splat -WhatIf:$WhatIf *>&1 | ForEach-Object { $lines.Add(($_ | Out-String)) } }
    catch { $lines.Add("THROWN: $($_.Exception.Message)") }
    return $lines -join ''
}

# The ARM writes of the last run (the settings list and the name check are POSTs that only read).
function Get-Writes {
    @($global:FixtureCalls | Where-Object { $_.Method -ne 'GET' -and $_.Path -notmatch '/config/appsettings/list$|/checknameavailability$' })
}

# ── Cases ─────────────────────────────────────────────────────────────────────

Write-Host '=== First run: create the web app ===' -ForegroundColor Magenta
Reset-Fixture
$out = Invoke-Deploy -Extra @{ AppServicePlanId = $PLAN; AdminGroupId = $ADMINS }
$create = @(Get-Writes | Where-Object { $_.Method -eq 'PUT' -and $_.Path -eq $SITE })
Assert-True ($out -notmatch 'THROWN') "the first run finishes ($(($out -split "`n" | Select-String THROWN) -join ''))"
Assert-True ($create.Count -eq 1) 'the web app is created with one PUT'
$body = $create[0].Body
Assert-True ($body.kind -eq 'app,linux,container' -and $body.properties.reserved -eq $true) 'as a Linux container app'
Assert-True ($body.location -eq 'westeurope' -and $body.properties.serverFarmId -eq $PLAN) "in the plan's region, on the plan"
Assert-True ($body.identity.type -eq 'SystemAssigned') 'with a system-assigned managed identity'
Assert-True ($body.properties.httpsOnly -eq $true) 'HTTPS only'
$sc = $body.properties.siteConfig
Assert-True ($sc.linuxFxVersion -eq 'DOCKER|ghcr.io/junisconsulting/idemflow:1.2.3') 'running the GHCR image of -Version'
Assert-True ($sc.alwaysOn -and $sc.minTlsVersion -eq '1.2' -and $sc.http20Enabled -and $sc.healthCheckPath -eq '/api/health') 'Always On, TLS 1.2, HTTP/2, health check'
Assert-True (-not $sc.Contains('ftpsState')) 'ftpsState is left alone: basic authentication off already keeps FTP out'
Assert-True (-not $sc.Contains('numberOfWorkers')) 'no numberOfWorkers without per-app scaling'
$set = @{}; foreach ($pair in $sc.appSettings) { $set[$pair.name] = $pair.value }
Assert-True ($set.WEBSITES_PORT -eq '3030' -and $set.WEBSITES_ENABLE_APP_SERVICE_STORAGE -eq 'true' -and $set.DATA_DIR -eq '/home/idemflow-data') 'port, persistent /home and DATA_DIR from the first start'
Assert-True ($set.ENTRA_CLIENT_ID -eq $CLIENT -and $set.ENTRA_TENANT_ID -eq $TENANT -and $set.ENTRA_ADMIN_GROUP_ID -eq $ADMINS) 'the ids that were passed'
Assert-True (-not $set.Contains('ENTRA_OPERATOR_GROUP_ID')) 'no setting for an id that was not passed'
Assert-True (@(Get-Writes | Where-Object { $_.Path -match 'basicPublishingCredentialsPolicies' -and $_.Body.properties.allow -eq $false }).Count -eq 2) 'FTP and SCM basic authentication turned off'
$logsWrite = @(Get-Writes | Where-Object { $_.Path -match '/config/logs$' })
Assert-True ($logsWrite.Count -eq 1 -and $logsWrite[0].Body.properties.httpLogs.fileSystem.enabled -and $logsWrite[0].Body.properties.httpLogs.fileSystem.retentionInDays -eq 3) 'container logs kept 3 days'
Assert-True ($logsWrite[0].Body.properties.applicationLogs.fileSystem.level -eq 'Off') 'the rest of the logs configuration is written back unchanged'
Assert-True ($out -match 'one instance and no per-app scaling') 'warns that a one-instance plan without per-app scaling must not be scaled out'
Assert-True ($out -match 'pauses its jobs and saving') 'the warning names the pause a second instance causes'
Assert-True ($global:FixtureHealthUrls -contains 'https://idemflow-test.azurewebsites.net/api/health') 'waits for the health endpoint'
Assert-True ($out -match '-IdentityId mi-principal-0001' -and $out -match "-TenantId $TENANT") 'prints the backend identity call with the principal id'
Assert-True ($out -notmatch '\[warn\].*register https') 'no redirect hint for the expected address'
Assert-True ($out -notmatch 'cannot serve that tenant') 'no tenant warning when the subscription is in the IDemFlow tenant'

Write-Host '=== Second run against the same state writes nothing ===' -ForegroundColor Magenta
$out = Invoke-Deploy
Assert-True ($out -notmatch 'THROWN') 'the second run finishes'
Assert-True ((Get-Writes).Count -eq 0) "no write ($(@(Get-Writes | ForEach-Object { "$($_.Method) $($_.Path)" }) -join '; '))"
Assert-True ($out -notmatch '\[(created|updated)\]') 'nothing reported as created or updated'

Write-Host '=== Update: a new version, ids left out ===' -ForegroundColor Magenta
$global:FixtureArm["$SITE/config/appsettings"]['APPLICATIONINSIGHTS_CONNECTION_STRING'] = 'InstrumentationKey=x'
$global:FixtureArm["$SITE/config/appsettings"]['BUILD_TIME'] = '2026-11-16T22:00:00+01:00'
$out = Invoke-Deploy -NoIds -Extra @{ Version = '1.3.0' }
$writes = Get-Writes
Assert-True ($out -notmatch 'THROWN') 'the update finishes'
Assert-True ($writes.Count -eq 1 -and $writes[0].Method -eq 'PATCH' -and $writes[0].Path -eq "$SITE/config/web") 'one write: the configuration'
Assert-True (@($writes[0].Body.properties.Keys) -join ',' -eq 'linuxFxVersion' -and $writes[0].Body.properties.linuxFxVersion -eq 'DOCKER|ghcr.io/junisconsulting/idemflow:1.3.0') 'only the image changes'
Assert-True (@([regex]::Matches($out, 'idemflow:1\.2\.3 -> ghcr\.io/junisconsulting/idemflow:1\.3\.0')).Count -eq 1) 'says once which version replaced which'
Assert-True ($global:FixtureArm["$SITE/config/appsettings"].ENTRA_CLIENT_ID -eq $CLIENT) 'the ids stay'

Write-Host '=== A changed id keeps every other setting ===' -ForegroundColor Magenta
$out = Invoke-Deploy -NoIds -Extra @{ Version = '1.3.0'; OperatorGroupId = '55555555-5555-5555-5555-555555555555' }
$put = @(Get-Writes | Where-Object { $_.Path -eq "$SITE/config/appsettings" })
Assert-True ($put.Count -eq 1) 'the settings are written once'
Assert-True ($put[0].Body.properties.APPLICATIONINSIGHTS_CONNECTION_STRING -eq 'InstrumentationKey=x') 'a foreign setting survives'
Assert-True ($put[0].Payload -match '"BUILD_TIME":"2026-11-16T22:00:00\+01:00"') 'a foreign setting holding a date is sent back byte for byte'
Assert-True ($put[0].Body.properties.ENTRA_CLIENT_ID -eq $CLIENT -and $put[0].Body.properties.ENTRA_ADMIN_GROUP_ID -eq $ADMINS) 'the ids left out keep their values'
Assert-True ($put[0].Body.properties.ENTRA_OPERATOR_GROUP_ID -eq '55555555-5555-5555-5555-555555555555') 'the new id is set'
Assert-True ($out -match '\[updated\] App settings: ENTRA_OPERATOR_GROUP_ID') 'names the setting that changed'

Write-Host '=== A DATA_DIR of its own stays ===' -ForegroundColor Magenta
$global:FixtureArm["$SITE/config/appsettings"]['DATA_DIR'] = '/home/data'
$out = Invoke-Deploy -NoIds -Extra @{ Version = '1.3.0' }
Assert-True ((Get-Writes).Count -eq 0 -and $out -notmatch 'outside /home') 'a DATA_DIR under /home is kept, without a warning'
$global:FixtureArm["$SITE/config/appsettings"]['DATA_DIR'] = '/app/data'
$out = Invoke-Deploy -NoIds -Extra @{ Version = '1.3.0' }
Assert-True ((Get-Writes).Count -eq 0 -and $out -match '\[warn\].*DATA_DIR is /app/data, outside /home') 'one outside /home is kept too, with a warning'
$global:FixtureArm["$SITE/config/appsettings"]['DATA_DIR'] = '/home/idemflow-data'

Write-Host '=== Rollback: an older version is set like any other ===' -ForegroundColor Magenta
$out = Invoke-Deploy -NoIds
Assert-True ($global:FixtureArm["$SITE/config/web"].properties.linuxFxVersion -eq 'DOCKER|ghcr.io/junisconsulting/idemflow:1.2.3') 'back on 1.2.3'

Write-Host '=== -WhatIf writes nothing ===' -ForegroundColor Magenta
$probesBefore = $global:FixtureHealthUrls.Count
$out = Invoke-Deploy -WhatIf -NoIds -Extra @{ Version = '1.3.0'; OperatorGroupId = '88888888-8888-8888-8888-888888888888' }
Assert-True ((Get-Writes).Count -eq 0) 'no write on an existing web app'
Assert-True ($out -match 'What if: set image ghcr\.io/junisconsulting/idemflow:1\.2\.3 -> ghcr\.io/junisconsulting/idemflow:1\.3\.0') 'says it would change the image, and from which version'
Assert-True ($out -match 'What if: set ENTRA_OPERATOR_GROUP_ID=88888888-8888-8888-8888-888888888888') 'and shows the new value of a changed setting'
Assert-True ($global:FixtureHealthUrls.Count -eq $probesBefore) 'and does not wait for the health endpoint'
Reset-Fixture
$out = Invoke-Deploy -WhatIf -Extra @{ AppServicePlanId = $PLAN }
Assert-True ((Get-Writes).Count -eq 0 -and -not $global:FixtureArm.ContainsKey($SITE)) 'no write for a new web app'
Assert-True ($out -match "What if: create web app 'idemflow-test' on plan 'asp-linux'" -and $out -match "What if: set ENTRA_CLIENT_ID=$CLIENT") 'says what it would create'
Assert-True ($out -match 'What if: set alwaysOn = True' -and $out -match 'What if: set DATA_DIR=/home/idemflow-data' -and
             $out -match 'What if: set WEBSITES_PORT=3030' -and $out -match 'managed identity') 'and every setting the create would carry'
Assert-True ($out -notmatch 'THROWN') 'and ends without an error'

Write-Host '=== Stop conditions write nothing ===' -ForegroundColor Magenta
$stops = @(
    @{ Name = 'image missing'; Setup = { $global:FixtureTags = @() }; Extra = @{ AppServicePlanId = $PLAN }; Expect = 'does not exist, or is not public' }
    @{ Name = 'image private'; Setup = { $global:FixtureTokenStatus = 403 }; Extra = @{ AppServicePlanId = $PLAN }; Expect = 'does not exist, or is not public' }
    @{ Name = 'GHCR in trouble'; Setup = { $global:FixtureTokenStatus = 503 }; Extra = @{ AppServicePlanId = $PLAN }; Expect = 'Could not reach ghcr\.io to check the image: it answered 503' }
    @{ Name = "a proxy's 403 page"; Setup = { $global:FixtureTokenStatus = 403; $global:FixtureTokenBody = '<html>Blocked by policy</html>' }
        Extra = @{ AppServicePlanId = $PLAN }; Expect = 'Could not reach ghcr\.io to check the image: it answered 403' }
    @{ Name = 'name taken elsewhere'; Setup = { $global:FixtureNameTaken = $true }; Extra = @{ AppServicePlanId = $PLAN }; Expect = "Azure refuses the name: Hostname 'idemflow-test' already exists.*remove https://idemflow-test\.azurewebsites\.net" }
    @{ Name = 'resource group missing, answered No'; Setup = { $global:FixtureArm.Remove($RG); $global:FixtureAnswer = 'n' }; Extra = @{ AppServicePlanId = $PLAN }; Expect = 'Nothing was created' }
    @{ Name = 'new plan, answered No'; Setup = { $global:FixtureAnswer = '' }; Extra = @{ }; Expect = 'Nothing was created' }
    @{ Name = 'new plan, stdin at its end'; Setup = { $global:FixtureAnswer = $null }; Extra = @{ }; Expect = 'Nothing was created' }
    @{ Name = 'resource group and plan missing, no -Location'; Setup = { $global:FixtureArm.Remove($RG) }; Extra = @{ }; Expect = "Neither resource group 'rg-idemflow' nor a plan exists yet.*Pass -Location" }
    @{ Name = '-PlanSku with -AppServicePlanId'; Setup = { }; Extra = @{ AppServicePlanId = $PLAN; PlanSku = 'S1' }; Expect = '-PlanSku sizes a plan the script creates' }
    @{ Name = 'own plan exists in another size'; Setup = { $global:FixtureArm[$OWNPLAN] = @{ name = 'asp-idemflow-test'; location = 'westeurope'; sku = @{ name = 'B1'; capacity = 1 }; properties = @{ reserved = $true } } }
        Extra = @{ PlanSku = 'S1' }; Expect = "Plan 'asp-idemflow-test' exists with size B1, not S1" }
    @{ Name = '-PlanSku on an existing web app'; Setup = {
            $global:FixtureArm[$SITE] = @{ identity = $null; properties = @{ serverFarmId = $PLAN; httpsOnly = $true; state = 'Running'; defaultHostName = 'x' } }
            $global:FixtureArm["$SITE/config/web"] = @{ properties = @{ linuxFxVersion = 'DOCKER|ghcr.io/junisconsulting/idemflow:1.0.0' } }
            $global:FixtureArm["$SITE/config/appsettings"] = @{ } }
        Extra = @{ PlanSku = 'B2' }; Expect = '-PlanSku does not apply' }
    @{ Name = 'resource group missing, Windows plan'; Setup = { $global:FixtureArm.Remove($RG); $global:FixtureArm[$PLAN].properties.reserved = $false }; Extra = @{ AppServicePlanId = $PLAN }; Expect = 'is not a Linux plan' }
    @{ Name = 'plan missing'; Setup = { $global:FixtureArm.Remove($PLAN) }; Extra = @{ AppServicePlanId = $PLAN }; Expect = 'does not exist, or this account cannot read it' }
    @{ Name = 'plan in another subscription'; Setup = { $global:FixtureArm[($PLAN -replace $SUB, $OTHERSUB)] = $global:FixtureArm[$PLAN] }
        Extra = @{ AppServicePlanId = ($PLAN -replace $SUB, $OTHERSUB) }; Expect = '-AppServicePlanId names a plan in another subscription' }
    @{ Name = 'Windows plan'; Setup = { $global:FixtureArm[$PLAN].properties.reserved = $false }; Extra = @{ AppServicePlanId = $PLAN }; Expect = 'is not a Linux plan' }
    @{ Name = 'three instances, no per-app scaling'; Setup = { $global:FixtureArm[$PLAN].sku.capacity = 3 }; Extra = @{ AppServicePlanId = $PLAN }; Expect = 'runs 3 instances and has no per-app scaling' }
    @{ Name = 'automatic scaling'; Setup = { $global:FixtureArm[$PLAN].properties.perSiteScaling = $true; $global:FixtureArm[$PLAN].properties.elasticScaleEnabled = $true }
        Extra = @{ AppServicePlanId = $PLAN }; Expect = 'scales automatically' }
    @{ Name = 'no ids on the first run'; Setup = { }; Extra = @{ AppServicePlanId = $PLAN; ClientId = $null; TenantId = $null }; Expect = 'has no ENTRA_CLIENT_ID and ENTRA_TENANT_ID yet' }
    @{ Name = 'foreign web app'; Setup = {
            $global:FixtureArm[$SITE] = @{ identity = $null; properties = @{ serverFarmId = $PLAN; httpsOnly = $true; state = 'Running'; defaultHostName = 'x' } }
            $global:FixtureArm["$SITE/config/web"] = @{ properties = @{ linuxFxVersion = 'NODE|22-lts' } }
            $global:FixtureArm["$SITE/config/appsettings"] = @{ } }
        Extra = @{ AppServicePlanId = $PLAN }; Expect = "already exists and runs neither ghcr\.io/junisconsulting/idemflow nor idemflow from an Azure Container Registry \(image: 'NODE\|22-lts'\)" }
    @{ Name = 'mirrored image'; Setup = {
            $global:FixtureArm[$SITE] = @{ identity = $null; properties = @{ serverFarmId = $PLAN; httpsOnly = $true; state = 'Running'; defaultHostName = 'x' } }
            $global:FixtureArm["$SITE/config/web"] = @{ properties = @{ linuxFxVersion = 'DOCKER|elsewhere.azurecr.io/idemflow:1.2.3' } }
            $global:FixtureArm["$SITE/config/appsettings"] = @{ } }
        Extra = @{ }; Expect = "runs idemflow from elsewhere\.azurecr\.io, which is not a registry of subscription .*set the image yourself" }
    @{ Name = 'sidecar app'; Setup = {
            $global:FixtureArm[$SITE] = @{ identity = $null; properties = @{ serverFarmId = $PLAN; httpsOnly = $true; state = 'Running'; defaultHostName = 'x' } }
            $global:FixtureArm["$SITE/config/web"] = @{ properties = @{ linuxFxVersion = 'sitecontainers' } }
            $global:FixtureArm["$SITE/config/appsettings"] = @{ } }
        Extra = @{ }; Expect = "image: 'sitecontainers'" }
    @{ Name = 'web app on another plan'; Setup = {
            $global:FixtureArm[$SITE] = @{ identity = $null; properties = @{ serverFarmId = "$PLAN-old"; httpsOnly = $true; state = 'Running'; defaultHostName = 'x' } }
            $global:FixtureArm["$SITE/config/web"] = @{ properties = @{ linuxFxVersion = 'DOCKER|ghcr.io/junisconsulting/idemflow:1.0.0' } }
            $global:FixtureArm["$SITE/config/appsettings"] = @{ } }
        Extra = @{ AppServicePlanId = $PLAN }; Expect = 'runs on plan .*-old, not on' }
)
foreach ($case in $stops) {
    Reset-Fixture
    & $case.Setup
    $out = Invoke-Deploy -Extra $case.Extra
    Assert-True ($out -match "THROWN: .*$($case.Expect)" -and $out -match 'Nothing was changed') "$($case.Name): stops with the reason"
    Assert-True ((Get-Writes).Count -eq 0) "$($case.Name): writes nothing"
    Assert-True ($global:FixturePrompts -le $(if ($case.Name -match 'answered No|stdin at its end') { 1 } else { 0 })) "$($case.Name): asks only when the checks passed"
}
Reset-Fixture
$out = Invoke-Deploy -NoIds
Assert-True ($out -match 'has no ENTRA_CLIENT_ID' -and $global:FixturePrompts -eq 0 -and (Get-Writes).Count -eq 0) 'missing sign-in ids stop a new plan before the question'
Reset-Fixture
$global:FixtureArm[$OWNPLAN] = @{ name = 'asp-idemflow-test'; location = 'westeurope'; sku = @{ name = 'B1'; capacity = 1 }; properties = @{ reserved = $false } }
$out = Invoke-Deploy
Assert-True ($out -match 'is not a Linux plan' -and (Get-Writes).Count -eq 0) 'a reused asp-<name> that is not Linux stops, like any plan'
$global:FixtureArm[$OWNPLAN] = @{ name = 'asp-idemflow-test'; location = 'westeurope'; sku = @{ name = 'B1'; capacity = 3 }; properties = @{ reserved = $true; perSiteScaling = $false } }
$out = Invoke-Deploy
Assert-True ($out -match 'runs 3 instances' -and (Get-Writes).Count -eq 0) 'and one with three instances and no per-app scaling'
$out = Invoke-Deploy -Extra @{ PlanSku = 'F1' }
Assert-True ($out -match "THROWN: .*PlanSku.*F1" -and $global:FixtureCalls.Count -eq 0) 'a plan size without Always On is refused before Azure is read'
Reset-Fixture
$global:FixtureTags = @()
$null = Invoke-Deploy -Extra @{ AppServicePlanId = $PLAN }
Assert-True ((Get-Writes).Count -eq 0 -and $global:FixturePrompts -eq 0) 'a missing image stops before the question and any write'
Reset-Fixture
$global:FixtureFail["POST /subscriptions/$SUB/providers/Microsoft.Web/checknameavailability"] = 403
$out = Invoke-Deploy -Extra @{ AppServicePlanId = $PLAN }
Assert-True ($out -notmatch 'THROWN' -and $global:FixtureArm.ContainsKey($SITE)) 'a name check the role may not run is skipped, and the create goes on'
$out = Invoke-Deploy -Extra @{ Version = 'v1.3.0' }
Assert-True ($out -match 'THROWN: .*Pass the release as X\.Y\.Z, e\.g\. 1\.3\.0: the GitHub tag without its v') 'a version copied with its v says how to write it'

Assert-True ($global:FixturePrompts -eq 0) 'a resource group that exists is not asked about'

Write-Host '=== A missing resource group ===' -ForegroundColor Magenta
Reset-Fixture
$global:FixtureArm.Remove($RG)
$global:FixtureArm[$PLAN].properties.reserved = $false
$null = Invoke-Deploy -Extra @{ AppServicePlanId = $PLAN }
Assert-True ($global:FixturePrompts -eq 0) 'a failed check stops before the question'
Reset-Fixture
$global:FixtureArm.Remove($RG)
$out = Invoke-Deploy -WhatIf -Extra @{ AppServicePlanId = $PLAN }
Assert-True ((Get-Writes).Count -eq 0 -and $global:FixturePrompts -eq 0) '-WhatIf neither asks nor writes'
Assert-True ($out -match "What if: create resource group 'rg-idemflow' in westeurope" -and $out -match "What if: create web app 'idemflow-test'") 'and says it would create the group, then the web app'
$global:FixtureAnswer = 'y'
$out = Invoke-Deploy -Extra @{ AppServicePlanId = $PLAN }
$writes = Get-Writes
Assert-True ($out -notmatch 'THROWN' -and $global:FixturePrompts -eq 1) 'a Yes runs through, asked once'
Assert-True ($writes[0].Method -eq 'PUT' -and $writes[0].Path -eq $RG -and $writes[0].Body.location -eq 'westeurope') "the group is the first write, in the plan's region"
Assert-True ($global:FixtureArm.ContainsKey($SITE)) 'and the web app is created in it'
$out = Invoke-Deploy
Assert-True ($global:FixturePrompts -eq 1 -and (Get-Writes).Count -eq 0) 'the next run finds the group and neither asks nor writes'

Write-Host '=== A plan of its own ===' -ForegroundColor Magenta
Reset-Fixture
$global:FixtureAnswer = 'y'
$global:FixtureArm[$RG].location = 'swedencentral'
$out = Invoke-Deploy
$writes = @(Get-Writes)
$planPut = @($writes | Where-Object { $_.Path -eq $OWNPLAN })
Assert-True ($out -notmatch 'THROWN' -and $global:FixturePrompts -eq 1) "without -AppServicePlanId the run finishes, asked once ($(($out -split "`n" | Select-String THROWN) -join ''))"
Assert-True ($out -match "App Service plan 'asp-idemflow-test' \(Linux, B1, one instance, billed monthly\) in swedencentral") 'the question names the plan, its size and region'
Assert-True ($planPut.Count -eq 1 -and $writes[0].Path -eq $OWNPLAN) 'the plan is created first'
$pb = $planPut[0].Body
Assert-True ($pb.kind -eq 'linux' -and $pb.properties.reserved -eq $true -and $pb.sku.name -eq 'B1' -and $pb.sku.capacity -eq 1) 'as a Linux B1 plan with one instance'
Assert-True ($pb.location -eq 'swedencentral' -and $pb.properties.perSiteScaling -eq $false) "in the group's region, without per-app scaling on Basic"
Assert-True ($out -match 'one instance and no per-app scaling') 'with the warning for a plan without per-app scaling'
Assert-True (@($writes | Where-Object { $_.Path -eq $SITE -and $_.Body.properties.serverFarmId -eq $OWNPLAN }).Count -eq 1) 'the web app is created on it'
Assert-True (-not ($global:FixtureCalls | Where-Object { $_.Method -eq 'POST' -and $_.Path -match '/register$' })) 'a registered Microsoft.Web is not registered again'
$out = Invoke-Deploy
Assert-True ($out -notmatch 'THROWN' -and $global:FixturePrompts -eq 1 -and (Get-Writes).Count -eq 0) 'a re-run neither asks nor writes'
$out = Invoke-Deploy -Extra @{ PlanSku = 'B1' }
Assert-True ($out -match 'THROWN: .*-PlanSku does not apply') 'a -PlanSku on the re-run stops, the web app exists'

Reset-Fixture
$global:FixtureAnswer = 'y'
$global:FixtureArm[$OWNPLAN] = @{ name = 'asp-idemflow-test'; location = 'westeurope'; sku = @{ name = 'B2'; capacity = 1 }; properties = @{ reserved = $true; perSiteScaling = $false } }
$global:FixtureFail["PUT $SITE"] = 500
$out = Invoke-Deploy -Extra @{ PlanSku = 'B2' }
Assert-True ($out -match 'THROWN: .*PUT' -and $global:FixturePrompts -eq 0 -and -not ((Get-Writes) | Where-Object { $_.Path -eq $OWNPLAN -and $_.Method -ne 'GET' })) 'a plan an earlier run left is reused without a question, a matching -PlanSku included'
$global:FixtureFail.Clear()
$out = Invoke-Deploy
Assert-True ($out -notmatch 'THROWN' -and $global:FixtureArm[$OWNPLAN].sku.name -eq 'B2') 'and without -PlanSku its other size does not stop the run: the default B1 never does'
Assert-True (-not ($global:FixtureCalls | Where-Object { $_.Path -eq $PROVIDER })) 'and Microsoft.Web is not read when no plan is created'

Reset-Fixture
$global:FixtureAnswer = 'yes'
$out = Invoke-Deploy -Extra @{ PlanSku = 'S1'; Location = 'northeurope' }
$pb = @(Get-Writes | Where-Object { $_.Path -eq $OWNPLAN })[0].Body
Assert-True ($pb.sku.name -eq 'S1' -and $pb.properties.perSiteScaling -eq $true) 'an S1 plan gets per-app scaling'
Assert-True ($pb.location -eq 'northeurope') '-Location wins over the region of an existing group'
Assert-True ($global:FixtureArm["$SITE/config/web"].properties.numberOfWorkers -eq 1) 'and IDemFlow is limited to one instance on it'
Reset-Fixture
$global:FixtureAnswer = 'y'
$null = Invoke-Deploy -Extra @{ PlanSku = 'P1v3' }
Assert-True ($global:FixtureArm[$OWNPLAN].properties.perSiteScaling -eq $true) 'so does a P1v3 plan'
Reset-Fixture
$global:FixtureAnswer = 'y'
$global:FixtureHiddenPlanReads = 2
$out = Invoke-Deploy
Assert-True ($out -notmatch 'THROWN' -and $global:FixtureSlept -eq 10) 'a plan that reads back only after a while is waited for before the web app'
Reset-Fixture
$global:FixtureAnswer = 'y'
$global:FixtureArm.Remove($RG)
$global:FixtureHiddenPlanReads = 99
$out = Invoke-Deploy -Extra @{ Location = 'westeurope' }
Assert-True ($out -match "THROWN: Plan 'asp-idemflow-test' was accepted but does not read back.*Created by this run, and reused by the next: resource group 'rg-idemflow'\." -and -not $global:FixtureArm.ContainsKey($SITE)) 'a plan that never reads back stops before the web app, naming the group this run created'
Reset-Fixture
$global:FixtureAnswer = 'y'
$global:FixtureArm.Remove($RG)
$out = Invoke-Deploy -Extra @{ AppServicePlanId = $PLAN; Location = 'northeurope' }
Assert-True (@(Get-Writes)[0].Path -eq $RG -and @(Get-Writes)[0].Body.location -eq 'northeurope') 'with a plan of yours, -Location still places a missing group'

Reset-Fixture
$global:FixtureAnswer = 'y'
$global:FixtureArm.Remove($RG)
$out = Invoke-Deploy -Extra @{ Location = 'northeurope' }
$writes = @(Get-Writes)
Assert-True ($out -notmatch 'THROWN' -and $global:FixturePrompts -eq 1) 'group and plan missing: one question'
Assert-True ($out -match "resource group 'rg-idemflow' in northeurope" -and $out -match "'asp-idemflow-test' .* in northeurope") 'which lists both'
Assert-True ($writes[0].Path -eq $RG -and $writes[0].Body.location -eq 'northeurope' -and $writes[1].Path -eq $OWNPLAN -and $writes[1].Body.location -eq 'northeurope') 'the group first, then the plan, both in -Location'

Write-Host '=== Microsoft.Web not registered ===' -ForegroundColor Magenta
Reset-Fixture
$global:FixtureArm.Remove($RG)
$global:FixtureArm[$PROVIDER].registrationState = 'NotRegistered'
$out = Invoke-Deploy -WhatIf -Extra @{ Location = 'westeurope' }
Assert-True ((Get-Writes).Count -eq 0 -and $global:FixturePrompts -eq 0) '-WhatIf neither asks nor writes'
Assert-True ($out -match 'What if: register Microsoft\.Web' -and $out -match "What if: create resource group 'rg-idemflow' in westeurope" -and
             $out -match "What if: create App Service plan 'asp-idemflow-test' \(Linux, B1, one instance\) in westeurope" -and $out -match "What if: create web app 'idemflow-test'") 'and says each creation on its own line'
$global:FixtureAnswer = 'y'
$out = Invoke-Deploy -Extra @{ Location = 'westeurope' }
$writes = @(Get-Writes)
Assert-True ($out -notmatch 'THROWN' -and $out -match 'registration of Microsoft\.Web') 'the question names the registration'
Assert-True ($writes[0].Method -eq 'POST' -and $writes[0].Path -eq "$PROVIDER/register" -and $writes[1].Path -eq $RG) 'which comes before every create'
Assert-True ($global:FixtureSlept -eq 10 -and $out -match '\[created\] Microsoft\.Web registered') 'and is waited for until it reads Registered'
Reset-Fixture
$global:FixtureAnswer = 'y'
$global:FixtureArm[$PROVIDER].registrationState = 'NotRegistered'
$global:FixtureRegisterReads = 999
$out = Invoke-Deploy
Assert-True ($global:FixtureSlept -eq 120 -and $out -match '\[warn\].*Microsoft\.Web is still Registering after 2 minutes' -and $out -notmatch '\[created\] Microsoft\.Web') 'after 2 minutes it says the registration is not done'
Assert-True ($out -notmatch 'THROWN' -and $global:FixtureArm.ContainsKey($OWNPLAN)) 'and goes on regardless'
Reset-Fixture
$global:FixtureAnswer = 'y'
$global:FixtureFail["GET $PROVIDER"] = 403
$out = Invoke-Deploy
Assert-True ($out -notmatch 'THROWN' -and $global:FixtureArm.ContainsKey($OWNPLAN) -and -not ((Get-Writes) | Where-Object { $_.Path -match '/register$' })) 'a state the account may not read skips the check, and the create goes on'

Write-Host '=== A long name, and a failed create ===' -ForegroundColor Magenta
Reset-Fixture
$long = ('a' * 55) + '-bb'
$out = Invoke-Deploy -WhatIf -Extra @{ Name = $long }
Assert-True ($out -match "What if: create App Service plan 'asp-$('a' * 55)' ") 'a plan name over 60 characters is cut, without a trailing hyphen'
$out = Invoke-Deploy -WhatIf -Extra @{ Name = ('b' * 60) }
Assert-True ($out -match "What if: create App Service plan 'asp-$('b' * 56)' ") 'and cut at exactly 60 characters'
Reset-Fixture
$global:FixtureAnswer = 'y'
$global:FixtureArm.Remove($RG)
$global:FixtureFail["PUT $OWNPLAN"] = 409
$out = Invoke-Deploy -Extra @{ Location = 'westeurope' }
Assert-True ($out -match "THROWN: Azure answered 409 to PUT .*Created by this run, and reused by the next: resource group 'rg-idemflow'\.") 'a failed plan create names the group this run created'
Reset-Fixture
$global:FixtureAnswer = 'y'
$global:FixtureFail["GET $SITE/basicPublishingCredentialsPolicies/ftp"] = 503
$out = Invoke-Deploy
Assert-True ($out -match "THROWN: Azure answered 503 to GET .*Created by this run, and reused by the next: plan 'asp-idemflow-test', web app 'idemflow-test'\.") 'a failed read after the creates names the plan and the web app'
Reset-Fixture
$global:FixtureFail["GET $PLAN"] = 503
$out = Invoke-Deploy -Extra @{ AppServicePlanId = $PLAN }
Assert-True ($out -match 'THROWN: Azure answered 503' -and $out -notmatch 'Created by this run') 'a stop before any create names nothing'

Write-Host '=== Per-app scaling: limited to one instance ===' -ForegroundColor Magenta
Reset-Fixture
$global:FixtureArm[$PLAN].sku.capacity = 3
$global:FixtureArm[$PLAN].properties.perSiteScaling = $true
$out = Invoke-Deploy -Extra @{ AppServicePlanId = $PLAN }
$create = @(Get-Writes | Where-Object { $_.Method -eq 'PUT' -and $_.Path -eq $SITE })
Assert-True ($create[0].Body.properties.siteConfig.numberOfWorkers -eq 1) 'numberOfWorkers = 1 on a plan with per-app scaling'
Assert-True ($out -notmatch 'one instance and no per-app scaling') 'no warning there'
Assert-True (@(Get-Writes | Where-Object { $_.Path -match 'serverfarms' }).Count -eq 0) 'the plan is never written'
$global:FixtureArm["$SITE/config/web"].properties.numberOfWorkers = 2
$out = Invoke-Deploy
$writes = Get-Writes
Assert-True ($writes.Count -eq 1 -and $writes[0].Body.properties.numberOfWorkers -eq 1) 'a raised numberOfWorkers is set back to 1'
Assert-True ($out -notmatch 'THROWN') 'and the run finishes although no new process starts'

Write-Host '=== An existing web app is brought back in line ===' -ForegroundColor Magenta
Reset-Fixture
$null = Invoke-Deploy -Extra @{ AppServicePlanId = $PLAN }
$global:FixtureArm[$SITE].identity = @{ type = 'UserAssigned'; userAssignedIdentities = @{ '/subscriptions/x/uai-1' = @{ principalId = 'u1' } } }
$global:FixtureArm[$SITE].properties.httpsOnly = $false
$global:FixtureArm[$SITE].properties.state = 'Stopped'
$global:FixtureArm["$SITE/basicPublishingCredentialsPolicies/scm"].properties.allow = $true
$global:FixtureArm["$SITE/config/web"].properties.minTlsVersion = '1.3'
$global:FixtureArm["$SITE/config/logs"].properties.httpLogs.fileSystem.retentionInDays = 30
$out = Invoke-Deploy
Assert-True (@(Get-Writes | Where-Object { $_.Path -match '/config/logs$' }).Count -eq 0) 'a log retention longer than 3 days is kept'
Assert-True (@(Get-Writes | Where-Object { $_.Path -match '/config/web$' }).Count -eq 0) 'a minimum TLS of 1.3 is kept, not lowered to 1.2'
$identityWrite = @(Get-Writes | Where-Object { $_.Method -eq 'PATCH' -and $_.Path -eq $SITE -and $_.Body.identity })
Assert-True ($identityWrite.Count -eq 1 -and $identityWrite[0].Body.identity.type -eq 'SystemAssigned, UserAssigned') 'the system-assigned identity is added'
Assert-True ($identityWrite[0].Body.identity.userAssignedIdentities.Contains('/subscriptions/x/uai-1')) 'and the user-assigned one is kept'
Assert-True ($out -match '-IdentityId mi-principal-0002') 'the printed call names the new principal id'
Assert-True (@(Get-Writes | Where-Object { $_.Body.properties.httpsOnly -eq $true }).Count -eq 1) 'HTTPS only is turned back on'
Assert-True (@(Get-Writes | Where-Object { $_.Path -match 'basicPublishingCredentialsPolicies/scm$' }).Count -eq 1 -and
             @(Get-Writes | Where-Object { $_.Path -match 'basicPublishingCredentialsPolicies/ftp$' }).Count -eq 0) 'only the policy that drifted is written'
Assert-True (@(Get-Writes | Where-Object { $_.Path -match '/start$' }).Count -eq 1 -and $out -match '\[updated\] Web app started') 'a stopped web app is started'
$global:FixtureArm["$SITE/config/logs"].properties.httpLogs.fileSystem.retentionInDays = 0
$null = Invoke-Deploy
Assert-True (@(Get-Writes | Where-Object { $_.Path -match '/config/logs$' }).Count -eq 0) 'a log retention of 0 (no age limit) is kept'
$global:FixtureArm["$SITE/config/logs"].properties.httpLogs.fileSystem.retentionInDays = 1
$global:FixtureArm["$SITE/config/logs"].properties.httpLogs.fileSystem.retentionInMb = 100
$null = Invoke-Deploy
$logsWrite = @(Get-Writes | Where-Object { $_.Path -match '/config/logs$' })
Assert-True ($logsWrite.Count -eq 1 -and $logsWrite[0].Body.properties.httpLogs.fileSystem.retentionInDays -eq 3 -and
             $logsWrite[0].Body.properties.httpLogs.fileSystem.retentionInMb -eq 100) 'a shorter retention is raised to 3 days, its size limit kept'

Write-Host '=== It never answers, or only the old version does ===' -ForegroundColor Magenta
Reset-Fixture
$global:FixtureHealthStatus = 503
$out = Invoke-Deploy -Extra @{ AppServicePlanId = $PLAN }
Assert-True ($out -match 'THROWN: .*gave no IDemFlow answer \(last: HTTP 503\) after 10 minutes' -and $out -match 'Log stream' -and $out -match 'with its -Version') 'ends with an error naming the last answer, the log stream and the rollback'
Assert-True ($out -match 'access restrictions, App Service authentication') 'and that a refusal comes from the network, not from the container'
Assert-True ($global:FixtureHealthUrls.Count -eq 60 -and $global:FixtureSlept -eq 600) 'after 60 probes 10 seconds apart'
Reset-Fixture
$global:FixtureHealthError = 'No such host is known.'
$out = Invoke-Deploy -Extra @{ AppServicePlanId = $PLAN }
Assert-True ($out -match 'THROWN: .*gave no IDemFlow answer \(last: No such host is known\.\)' -and $out -match 'access restrictions') 'a probe that never connects names the error and the network causes'
$global:FixtureHealthError = $null
$global:FixtureHealthStatus = 200
$global:FixtureRunningVersion = '1.2.3'
$global:FixtureSlept = 0
$out = Invoke-Deploy -NoIds -Extra @{ Version = '1.3.0' }
Assert-True ($out -match 'THROWN: .*still answers with version 1\.2\.3 after 10 minutes' -and $out -notmatch 'access restrictions') 'a 200 from the old container is not success, and not blamed on the network'

Write-Host '=== It waits for a new process ===' -ForegroundColor Magenta
Reset-Fixture
$null = Invoke-Deploy -Extra @{ AppServicePlanId = $PLAN }
$global:FixtureOldProbes = 3
$probesBefore = $global:FixtureHealthUrls.Count
$out = Invoke-Deploy -NoIds -Extra @{ Version = '1.3.0' }
Assert-True ($out -notmatch 'THROWN' -and $out -match 'answers with version 1\.3\.0') 'keeps waiting while the old version answers, succeeds once the new one does'
Assert-True ($global:FixtureHealthUrls.Count - $probesBefore -eq 5) 'one probe before the change, three answers from the old container, one from the new'
$global:FixtureOldProbes = 2
$probesBefore = $global:FixtureHealthUrls.Count
$out = Invoke-Deploy -NoIds -Extra @{ Version = '1.3.0'; AdminGroupId = '66666666-6666-6666-6666-666666666666' }
Assert-True ($out -notmatch 'THROWN') 'a settings change at the same version finishes'
Assert-True ($global:FixtureHealthUrls.Count - $probesBefore -eq 4) 'only once a process started after the change answers, not the old one with the same version'
$global:FixtureOldProbes = 999
$out = Invoke-Deploy -NoIds -Extra @{ Version = '1.3.0'; AdminGroupId = '77777777-7777-7777-7777-777777777777' }
Assert-True ($out -match 'THROWN: .*still answers from the process that ran before the change') 'a web app that never restarts ends in an error'
$global:FixtureOldProbes = 0
$probesBefore = $global:FixtureHealthUrls.Count
$out = Invoke-Deploy -NoIds -Extra @{ Version = '1.3.0' }
Assert-True ($out -notmatch 'THROWN' -and $global:FixtureHealthUrls.Count - $probesBefore -eq 2) 'a run that restarts nothing does not wait for a restart'

Write-Host '=== A create that finishes in the background ===' -ForegroundColor Magenta
Reset-Fixture
$global:FixtureCreateAccepted = $true
$out = Invoke-Deploy -Extra @{ AppServicePlanId = $PLAN }
Assert-True ($out -notmatch 'THROWN' -and $global:FixtureSlept -eq 10) 'a 202 is followed by reading the web app until it exists'

Write-Host '=== Another default host name ===' -ForegroundColor Magenta
Reset-Fixture
$global:FixtureHostName = 'idemflow-test-abc123.westeurope-01.azurewebsites.net'
$out = Invoke-Deploy -Extra @{ AppServicePlanId = $PLAN }
Assert-True ($out -match '\[warn\].*register https://idemflow-test-abc123\.westeurope-01\.azurewebsites\.net as redirect URI') 'names the redirect URI to register'
Assert-True ($global:FixtureHealthUrls -contains 'https://idemflow-test-abc123.westeurope-01.azurewebsites.net/api/health') 'and probes that address'

Write-Host '=== Sign-in ===' -ForegroundColor Magenta
Reset-Fixture
$global:FixtureContext = New-Context $OTHERSUB
$out = Invoke-Deploy -Extra @{ AppServicePlanId = $PLAN }
Assert-True ($out -notmatch 'THROWN' -and $global:FixtureConnects -eq 0 -and $global:FixtureContext.Subscription.Id -eq $SUB) 'a context on another subscription is switched, without a new sign-in'
Assert-True ($global:FixtureScope -eq 'Process') "for this process only: the admin's saved default stays"
Reset-Fixture
$global:FixtureContext = $null
$out = Invoke-Deploy -Extra @{ AppServicePlanId = $PLAN }
Assert-True ($out -notmatch 'THROWN' -and $global:FixtureConnects -eq 1 -and $global:FixtureScope -eq 'Process') "no context: signs in, for this process only"
Reset-Fixture
$global:FixtureContext = New-Context $OTHERSUB
$global:FixtureReachable = @($OTHERSUB)
$null = Invoke-Deploy -Extra @{ AppServicePlanId = $PLAN }
Assert-True ($global:FixtureConnects -eq 1) 'a subscription the context cannot switch to: signs in'

Write-Host '=== Default version and a failed write ===' -ForegroundColor Magenta
Reset-Fixture
$null = Invoke-Deploy -Extra @{ AppServicePlanId = $PLAN; Version = $null }
Assert-True ($global:FixtureProbedTags -contains $PACKAGE_VERSION) "without -Version it deploys package.json's $PACKAGE_VERSION"
Reset-Fixture
$global:FixtureFail["PUT $SITE/basicPublishingCredentialsPolicies/ftp"] = 403
$out = Invoke-Deploy -Extra @{ AppServicePlanId = $PLAN }
Assert-True ($out -match 'THROWN: Azure answered 403 to PUT .*AuthorizationFailed.*Fix what Azure names, then run the script again') 'a refused write names the refusal and the retry'

Write-Host '=== A subscription in another tenant ===' -ForegroundColor Magenta
Reset-Fixture
$global:FixtureContextTenant = '99999999-0000-0000-0000-000000000000'
$global:FixtureContext = New-Context $SUB
$out = Invoke-Deploy -WhatIf -Extra @{ AppServicePlanId = $PLAN }
Assert-True ($out -match '\[warn\].*is in tenant 99999999-0000-0000-0000-000000000000.*cannot serve that tenant') 'says before any write that the managed identity cannot serve IDemFlow'
$out = Invoke-Deploy -Extra @{ AppServicePlanId = $PLAN }
Assert-True ($out -match 'Initialize-IdemFlowBackendIdentity\.ps1 .*\s+-CreateNew -SenderMailbox' -and $out -notmatch '-IdentityId') 'and the printed backend identity call creates an app registration'
$out = Invoke-Deploy -NoIds -Extra @{ BackendClientId = '12121212-1212-1212-1212-121212121212'; BackendClientSecret = (ConvertTo-SecureString 'x-secret' -AsPlainText -Force) }
Assert-True ($out -match 'Initialize-IdemFlowBackendIdentity\.ps1 .*\s+-IdentityId 12121212-1212-1212-1212-121212121212 -SenderMailbox' -and $out -notmatch '-CreateNew') 'once the web app holds that app registration, the call sets it up instead of creating another'

Write-Host '=== The backend app registration: set, kept, rotated, never printed ===' -ForegroundColor Magenta
Reset-Fixture
$BACKEND = '12121212-1212-1212-1212-121212121212'
$secretOf = { param($Text) ConvertTo-SecureString $Text -AsPlainText -Force }
$out = Invoke-Deploy -WhatIf -Extra @{ AppServicePlanId = $PLAN; BackendClientId = $BACKEND; BackendClientSecret = (& $secretOf 's3cr3t-first') }
Assert-True ($out -notmatch 's3cr3t' -and $out -match 'What if: set BACKEND_CLIENT_SECRET=<hidden>' -and $out -match "What if: set BACKEND_CLIENT_ID=$BACKEND") 'the create preview shows the id and hides the secret'
$out = Invoke-Deploy -Extra @{ AppServicePlanId = $PLAN; BackendClientId = $BACKEND; BackendClientSecret = (& $secretOf 's3cr3t-first') }
$set = @{}; foreach ($pair in @(Get-Writes | Where-Object { $_.Method -eq 'PUT' -and $_.Path -eq $SITE })[0].Body.properties.siteConfig.appSettings) { $set[$pair.name] = $pair.value }
Assert-True ($out -notmatch 'THROWN' -and $set.BACKEND_CLIENT_ID -eq $BACKEND -and $set.BACKEND_CLIENT_SECRET -eq 's3cr3t-first') 'a new web app gets both'
Assert-True ($out -notmatch 's3cr3t') 'and no output carries the secret'
Assert-True ($out -match "Initialize-IdemFlowBackendIdentity\.ps1 .*\s+-IdentityId $BACKEND -SenderMailbox" -and $out -match 'pick App Registration: the web app holds its id and secret') 'the next step sets up that app registration, in App Registration mode'
$out = Invoke-Deploy -NoIds
Assert-True ($out -notmatch 'THROWN' -and (Get-Writes).Count -eq 0 -and $global:FixtureArm["$SITE/config/appsettings"].BACKEND_CLIENT_SECRET -eq 's3cr3t-first') 'a run without them keeps both and writes nothing'
$out = Invoke-Deploy -NoIds -WhatIf -Extra @{ BackendClientSecret = (& $secretOf 's3cr3t-second') }
Assert-True ($out -match 'What if: set BACKEND_CLIENT_SECRET=<hidden>' -and $out -notmatch 's3cr3t') 'a rotation preview hides the new secret'
$out = Invoke-Deploy -NoIds -Extra @{ BackendClientSecret = (& $secretOf 's3cr3t-second') }
$put = @(Get-Writes | Where-Object { $_.Path -eq "$SITE/config/appsettings" })
Assert-True ($out -notmatch 'THROWN' -and $put.Count -eq 1 -and $put[0].Body.properties.BACKEND_CLIENT_SECRET -eq 's3cr3t-second' -and $put[0].Body.properties.BACKEND_CLIENT_ID -eq $BACKEND) 'a rotation passes only the secret, the id stays'
Assert-True ($out -match '\[updated\] App settings: BACKEND_CLIENT_SECRET' -and $out -notmatch 's3cr3t') 'and names the setting, not its value'
$out = Invoke-Deploy -NoIds -Extra @{ BackendClientId = '34343434-3434-3434-3434-343434343434' }
Assert-True ($out -match "THROWN: -BackendClientId changes the app registration from $BACKEND to 34343434.*pass -BackendClientSecret.*Nothing was changed" -and (Get-Writes).Count -eq 0) 'another app registration without its secret stops: the old secret could not sign it in'
$out = Invoke-Deploy -NoIds -Extra @{ BackendClientId = $BACKEND }
Assert-True ($out -notmatch 'THROWN' -and (Get-Writes).Count -eq 0) 'the same id again is no change'
$global:FixtureArm["$SITE/config/appsettings"].BACKEND_CLIENT_ID = $BACKEND.ToUpperInvariant()
$out = Invoke-Deploy -NoIds -Extra @{ BackendClientId = $BACKEND }
Assert-True ($out -notmatch 'THROWN' -and (Get-Writes).Count -eq 0) 'nor in another letter case: no write, no restart'
$global:FixtureArm["$SITE/config/appsettings"].Remove('BACKEND_CLIENT_ID')
$out = Invoke-Deploy -NoIds -Extra @{ BackendClientId = $BACKEND }
Assert-True ($out -notmatch 'THROWN' -and $global:FixtureArm["$SITE/config/appsettings"].BACKEND_CLIENT_ID -eq $BACKEND) 'a secret set by hand without an id takes the id: no old id to tell it apart from'
Reset-Fixture
$out = Invoke-Deploy -Extra @{ AppServicePlanId = $PLAN; BackendClientSecret = (& $secretOf 'lonely') }
Assert-True ($out -match 'THROWN: -BackendClientSecret needs the app registration.*Nothing was changed' -and (Get-Writes).Count -eq 0 -and $out -notmatch 'lonely') 'a secret without any client id stops and writes nothing'
$out = Invoke-Deploy -Extra @{ AppServicePlanId = $PLAN; BackendClientId = '12121212-1212-1212-1212-121212121212'; BackendClientSecret = [securestring]::new() }
Assert-True ($out -match 'THROWN: -BackendClientSecret is empty.*Nothing was changed' -and (Get-Writes).Count -eq 0) 'an empty secret stops and writes nothing'
Reset-Fixture
$out = Invoke-Deploy -Extra @{ AppServicePlanId = $PLAN }
Assert-True ($out -match '-IdentityId mi-principal-0001' -and $out -notmatch 'App Registration') 'without an app registration the next step stays the managed identity'

Write-Host '=== Registry: a new web app, a new registry, built from the checkout ===' -ForegroundColor Magenta
Reset-Fixture
$global:FixtureAnswer = 'y'
$out = Invoke-Deploy -Extra @{ AppServicePlanId = $PLAN; AcrName = 'contosoidemflow'; Version = $null }
$calls = @($global:FixtureCalls)
$at = { param($Method, $Pattern) for ($i = 0; $i -lt $calls.Count; $i++) { if ($calls[$i].Method -eq $Method -and $calls[$i].Path -match $Pattern) { return $i } }; return -1 }
Assert-True ($out -notmatch 'THROWN') "the run finishes ($(($out -split "`n" | Select-String THROWN) -join ''))"
Assert-True ($global:FixturePrompts -eq 1 -and $out -match "container registry 'contosoidemflow' \(Basic" -and $out -match "the image contosoidemflow\.azurecr\.io/idemflow:$CTAG, built from /checkout") 'one question names the registry and the build'
$acrPut = @($calls | Where-Object { $_.Method -eq 'PUT' -and $_.Path -eq $NEWACR })
Assert-True ($acrPut.Count -eq 1 -and $acrPut[0].Body.sku.name -eq 'Basic' -and $acrPut[0].Body.location -eq 'westeurope') "the registry is created as Basic in the plan's region"
Assert-True ($acrPut[0].Body.properties.adminUserEnabled -eq $false -and $acrPut[0].Body.properties.roleAssignmentMode -eq 'LegacyRegistryPermissions') 'admin user off, RBAC-only permissions set explicitly'
$buildCall = $global:FixtureDocker | Where-Object { $_ -match '^build ' }
Assert-True ($buildCall -match '--platform linux/amd64' -and $buildCall -match '--provenance=false' -and $buildCall -match '--sbom=false') 'built for amd64, one manifest without attestations'
Assert-True ($buildCall -match '--load') 'loaded into the local store, whatever the buildx driver, so the push finds it'
Assert-True ($buildCall -match "-t contosoidemflow\.azurecr\.io/idemflow:$CTAG /checkout$" -and $buildCall -match '-f /checkout[/\\]src/gui/Dockerfile') "from the checkout's root, tagged with the version and 12 characters of the commit"
Assert-True ($buildCall -match "org\.opencontainers\.image\.version=$CTAG" -and $buildCall -match 'org\.opencontainers\.image\.licenses=AGPL-3\.0-only') 'with the release labels'
Assert-True ($global:FixtureDockerSecret -eq 'acr-refresh' -and ($global:FixtureDocker -match '^login contosoidemflow\.azurecr\.io --username 00000000-0000-0000-0000-000000000000 --password-stdin$')) 'Docker signs in with the registry token on stdin'
Assert-True ($global:FixtureDocker[-1] -eq 'logout contosoidemflow.azurecr.io') 'and signs out after the push'
Assert-True ($global:FixtureTokenResources -contains 'https://containerregistry.azure.net') 'the registry token comes from an Entra token for ACR'
$siteCreate = @($calls | Where-Object { $_.Method -eq 'PUT' -and $_.Path -eq $SITE })[0].Body.properties.siteConfig
Assert-True ($siteCreate.linuxFxVersion -eq "DOCKER|contosoidemflow.azurecr.io/idemflow:$CTAG" -and $siteCreate.acrUseManagedIdentityCreds -eq $true) 'the web app pulls the image with its managed identity'
$rolePut = @($calls | Where-Object { $_.Method -eq 'PUT' -and $_.Path -like "$NEWACR/providers/Microsoft.Authorization/roleAssignments/*" })
Assert-True ($rolePut.Count -eq 1 -and $rolePut[0].Body.properties.roleDefinitionId -like "*/roleDefinitions/$ACRPULL" -and
             $rolePut[0].Body.properties.principalId -eq 'mi-principal-0001' -and $rolePut[0].Body.properties.principalType -eq 'ServicePrincipal') 'its identity gets AcrPull on the registry, as a service principal'
Assert-True ((& $at 'PUT' "^$([regex]::Escape($NEWACR))$") -lt (& $at 'DOCKER' '^build$') -and (& $at 'DOCKER' '^build$') -lt (& $at 'DOCKER' '^push$') -and
             (& $at 'DOCKER' '^push$') -lt (& $at 'PUT' "^$([regex]::Escape($SITE))$")) 'registry, build and push come before the web app'
Assert-True ((& $at 'PUT' '/roleAssignments/') -gt (& $at 'PUT' "^$([regex]::Escape($SITE))$") -and (& $at 'POST' '/restart$') -gt (& $at 'PUT' '/roleAssignments/')) 'the role follows the create, and a restart follows the role'
Assert-True ($global:FixtureHealthUrls.Count -gt 0 -and $out -match "answers with version $([regex]::Escape($PACKAGE_VERSION))") 'the health wait compares the release without the commit'

Write-Host '=== Registry: a second run without -AcrName keeps the registry and writes nothing ===' -ForegroundColor Magenta
$global:FixturePrompts = 0
$global:FixtureDocker = @()
$out = Invoke-Deploy -NoIds -Extra @{ Version = $null }
Assert-True ($out -notmatch 'THROWN' -and (Get-Writes).Count -eq 0 -and $global:FixturePrompts -eq 0) "no write, no question ($(@(Get-Writes | ForEach-Object { "$($_.Method) $($_.Path)" }) -join '; '))"
Assert-True (-not ($global:FixtureDocker -match '^(build|push)')) 'an existing tag is not built again'

Write-Host '=== Registry: a new commit is built, the role stays ===' -ForegroundColor Magenta
$global:FixtureCommit = '9999999999990000000000000000000000000000'
$global:FixtureAnswer = 'y'
$out = Invoke-Deploy -NoIds -Extra @{ Version = $null }
$writes = Get-Writes
Assert-True ($out -notmatch 'THROWN' -and @($writes | Where-Object { $_.Path -eq 'push' -and $_.Payload -eq "contosoidemflow.azurecr.io/idemflow:$PACKAGE_VERSION-999999999999" }).Count -eq 1) 'the new commit is built and pushed'
Assert-True (@($writes | Where-Object { $_.Path -match '/roleAssignments/|/restart$' }).Count -eq 0) 'no new role, no extra restart'
Assert-True ($global:FixtureArm["$SITE/config/web"].properties.linuxFxVersion -eq "DOCKER|contosoidemflow.azurecr.io/idemflow:$PACKAGE_VERSION-999999999999") 'the web app runs the new commit'
$out = Invoke-Deploy -NoIds -Extra @{ Version = $CTAG }
Assert-True ($out -notmatch 'THROWN' -and $global:FixtureArm["$SITE/config/web"].properties.linuxFxVersion -eq "DOCKER|contosoidemflow.azurecr.io/idemflow:$CTAG" -and
             -not (@(Get-Writes) | Where-Object { $_.Method -eq 'DOCKER' })) 'a commit build in the registry is rolled back to with -Version, without a build'

Write-Host '=== Registry: the release tag names the image X.Y.Z ===' -ForegroundColor Magenta
Reset-Fixture
$global:FixtureGitTags = @("v$PACKAGE_VERSION", 'something-else')
$global:FixtureAnswer = 'y'
$out = Invoke-Deploy -Extra @{ AppServicePlanId = $PLAN; AcrName = 'contosoacr'; Version = $null }
Assert-True ($out -notmatch 'THROWN' -and $global:FixtureArm["$SITE/config/web"].properties.linuxFxVersion -eq "DOCKER|contosoacr.azurecr.io/idemflow:$PACKAGE_VERSION") 'on vX.Y.Z the tag is X.Y.Z'
Assert-True (-not (@($global:FixtureCalls) | Where-Object { $_.Method -eq 'PUT' -and $_.Path -match '/registries/[^/]+$' })) 'an existing registry is used as it is'

Write-Host '=== Registry: a GHCR web app moves to the registry ===' -ForegroundColor Magenta
Reset-Fixture
$null = Invoke-Deploy -Extra @{ AppServicePlanId = $PLAN }
$out = Invoke-Deploy -NoIds -Extra @{ AcrName = 'contosoacr' }
$writes = @(Get-Writes)
$roleAt = [array]::FindIndex([object[]]$writes, [Predicate[object]] { param($w) $w.Path -match '/roleAssignments/' })
$configAt = [array]::FindIndex([object[]]$writes, [Predicate[object]] { param($w) $w.Path -match '/config/web$' })
Assert-True ($out -notmatch 'THROWN' -and $roleAt -ge 0 -and $roleAt -lt $configAt) 'the pull role is in place before the image changes'
Assert-True ($writes[$configAt].Body.properties.linuxFxVersion -eq 'DOCKER|contosoacr.azurecr.io/idemflow:1.2.3' -and $writes[$configAt].Body.properties.acrUseManagedIdentityCreds -eq $true) 'the image and the managed-identity pull change together'
Assert-True (-not ($writes | Where-Object { $_.Path -match '/restart$' })) 'no extra restart: the image change restarts it'
Reset-Fixture
$null = Invoke-Deploy -Extra @{ AppServicePlanId = $PLAN }
$global:FixtureInheritedAssignments = @(@{ properties = @{ principalId = 'mi-principal-0001'; roleDefinitionId = "/subscriptions/$SUB/providers/Microsoft.Authorization/roleDefinitions/$ACRPULL" } })
$out = Invoke-Deploy -NoIds -Extra @{ AcrName = 'contosoacr' }
Assert-True ($out -notmatch 'THROWN' -and -not (Get-Writes | Where-Object { $_.Path -match '/roleAssignments/' })) 'an inherited AcrPull is kept, nothing is assigned'
$global:FixtureInheritedAssignments[0].properties.condition = "@Resource[...] StringEquals 'other'"
$global:FixtureRoleExists = $true
$out = Invoke-Deploy -NoIds -Extra @{ AcrName = 'contosoacr' }
Assert-True ($out -notmatch 'THROWN' -and @(Get-Writes | Where-Object { $_.Path -match '/roleAssignments/' }).Count -eq 1) 'a conditional one does not count; RoleAssignmentExists counts as assigned'

Reset-Fixture
$null = Invoke-Deploy -Extra @{ AppServicePlanId = $PLAN }
$global:FixtureInheritedAssignments = @(@{ properties = @{ principalId = 'mi-principal-0001'; scope = $ACR; condition = "@Resource[...] StringEquals 'idemflow'"
                                                          roleDefinitionId = "/subscriptions/$SUB/providers/Microsoft.Authorization/roleDefinitions/$ACRPULL" } })
$global:FixtureArm["$SITE/config/web"].properties.acrUserManagedIdentityID = 'client-id-of-a-user-assigned-identity'
$out = Invoke-Deploy -NoIds -Extra @{ AcrName = 'contosoacr'; Version = '1.2.3' }
$config = @(Get-Writes | Where-Object { $_.Path -match '/config/web$' })
Assert-True ($out -notmatch 'THROWN' -and -not (Get-Writes | Where-Object { $_.Path -match '/roleAssignments/' }) -and
             $out -match "\[warn\].*holds AcrPull on registry 'contosoacr' with a condition") 'a conditional pull role on the registry stays, with a warning: Azure allows no second one'
Assert-True ($config[0].Body.properties.Contains('acrUserManagedIdentityID') -and $config[0].Body.properties.acrUserManagedIdentityID -eq '') 'a user-assigned pull identity is cleared: the system-assigned one holds the role'

Reset-Fixture
$null = Invoke-Deploy -Extra @{ AppServicePlanId = $PLAN }
$global:FixtureArm["$SITE/config/web"].properties.acrUseManagedIdentityCreds = $true
$out = Invoke-Deploy -NoIds
$config = @(Get-Writes | Where-Object { $_.Path -match '/config/web$' })
Assert-True ($config.Count -eq 1 -and $config[0].Body.properties.acrUseManagedIdentityCreds -eq $false) 'a web app back on GHCR pulls anonymously again'

Write-Host '=== Registry: ABAC permissions ===' -ForegroundColor Magenta
Reset-Fixture
$global:FixtureArm[$ACR].properties.roleAssignmentMode = 'AbacRepositoryPermissions'
$out = Invoke-Deploy -Extra @{ AppServicePlanId = $PLAN; AcrName = 'contosoacr'; Version = '1.2.3' }
$rolePut = @(Get-Writes | Where-Object { $_.Path -match '/roleAssignments/' })
Assert-True ($out -notmatch 'THROWN' -and $rolePut[0].Body.properties.roleDefinitionId -like "*/$READER") 'the identity gets Container Registry Repository Reader'
Assert-True ($out -match '\[warn\].*ABAC repository permissions.*documents only AcrPull') 'with a warning'

Write-Host '=== Registry: rights to assign roles ===' -ForegroundColor Magenta
$rights = @(
    @{ Name = 'Contributor'; Entries = @(@{ actions = @('*'); notActions = @('Microsoft.Authorization/*/Delete', 'Microsoft.Authorization/*/Write') }); May = $false }
    @{ Name = 'Contributor and RBAC Administrator'; Entries = @(@{ actions = @('*'); notActions = @('Microsoft.Authorization/*/Write') }, @{ actions = @('Microsoft.Authorization/roleAssignments/write', '*/read'); notActions = @() }); May = $true }
    @{ Name = 'User Access Administrator'; Entries = @(@{ actions = @('*/read', 'Microsoft.Authorization/*'); notActions = @() }); May = $true }
    @{ Name = 'Reader'; Entries = @(@{ actions = @('*/read'); notActions = @() }); May = $false }
)
foreach ($case in $rights) {
    Reset-Fixture
    $global:FixturePermissions = $case.Entries
    $out = Invoke-Deploy -Extra @{ AppServicePlanId = $PLAN; AcrName = 'contosoacr'; Version = '1.2.3' }
    Assert-True (($out -notmatch 'THROWN') -eq $case.May) "$($case.Name): $(if ($case.May) { 'may' } else { 'may not' }) assign the pull role"
}

Write-Host '=== Registry: stops write nothing and build nothing ===' -ForegroundColor Magenta
$ghcrSite = {
    $global:FixtureArm[$SITE] = @{ identity = @{ type = 'SystemAssigned'; principalId = 'mi-principal-0009' }; properties = @{ serverFarmId = $PLAN; httpsOnly = $true; state = 'Running'; defaultHostName = 'x' } }
    $global:FixtureArm["$SITE/config/web"] = @{ properties = @{ linuxFxVersion = 'DOCKER|ghcr.io/junisconsulting/idemflow:1.2.3' } }
    $global:FixtureArm["$SITE/config/appsettings"] = @{ ENTRA_CLIENT_ID = $CLIENT; ENTRA_TENANT_ID = $TENANT } }
$acrStops = @(
    @{ Name = 'uncommitted changes'; Setup = { $global:FixtureGitDirty = @(' M src/gui/server.cjs', '?? src/gui/new.cjs') }; Extra = @{ AcrName = 'contosoacr' }; Expect = 'uncommitted or untracked changes under LICENSE, \.dockerignore or src/gui, so its tag would not name the code it holds:  M src/gui/server\.cjs; \?\? src/gui/new\.cjs' }
    @{ Name = 'not a git checkout'; Setup = { $global:FixtureGitRepo = $false }; Extra = @{ AcrName = 'contosoacr' }; Expect = "does not exist, and nothing here can build it: .* is not in a git checkout" }
    @{ Name = '-Version the checkout cannot build'; Setup = { }; Extra = @{ AcrName = 'contosoacr'; Version = '1.3.0' }; Expect = "would build $([regex]::Escape($CTAG)), not 1\.3\.0" }
    @{ Name = 'Docker not installed'; Setup = { $global:FixtureMissingCommands = @('docker') }; Extra = @{ AcrName = 'contosoacr' }; Expect = 'needs Docker, which is not installed here' }
    @{ Name = 'git not installed'; Setup = { $global:FixtureMissingCommands = @('git') }; Extra = @{ AcrName = 'contosoacr' }; Expect = 'nothing here can build it: git is not installed' }
    @{ Name = 'Docker without buildx'; Setup = { $global:FixtureBuildx = $false }; Extra = @{ AcrName = 'contosoidemflow' }; Expect = "needs Docker's buildx plugin" }
    @{ Name = 'new resource group, no right to assign at the subscription'; Setup = { $global:FixtureArm.Remove($RG); $global:FixturePermissions = @(@{ actions = @('*'); notActions = @('Microsoft.Authorization/*/Write') }) }
        Extra = @{ AcrName = 'contosoidemflow'; AppServicePlanId = $null; Location = 'westeurope' }; Expect = "may not assign roles on /subscriptions/$SUB\." }
    @{ Name = 'Docker engine down'; Setup = { $global:FixtureDockerUp = $false }; Extra = @{ AcrName = 'contosoacr' }; Expect = 'Docker, whose engine does not answer' }
    @{ Name = 'Docker on Windows containers'; Setup = { $global:FixtureDockerOs = 'windows' }; Extra = @{ AcrName = 'contosoacr' }; Expect = 'runs windows containers\. Switch it to Linux containers' }
    @{ Name = 'no push right'; Setup = { $global:FixtureAcrGrants = @('pull') }; Extra = @{ AcrName = 'contosoacr' }; Expect = 'may not push to contosoacr\.azurecr\.io' }
    @{ Name = 'no read right'; Setup = { $global:FixtureAcrGrants = @() }; Extra = @{ AcrName = 'contosoacr'; Version = '1.2.3' }; Expect = 'may not read contosoacr\.azurecr\.io' }
    @{ Name = 'token exchange throttled'; Setup = { $global:FixtureAcrExchangeStatus = 429 }; Extra = @{ AcrName = 'contosoacr'; Version = '1.2.3' }; Expect = 'Could not reach contosoacr\.azurecr\.io: it answered 429 to the token exchange' }
    @{ Name = 'token request failing'; Setup = { $global:FixtureAcrTokenStatus = 503 }; Extra = @{ AcrName = 'contosoacr'; Version = '1.2.3' }; Expect = 'Could not reach contosoacr\.azurecr\.io: it answered 503 to the token request' }
    @{ Name = 'no public network access'; Setup = { $global:FixtureArm[$ACR].properties.publicNetworkAccess = 'Disabled' }; Extra = @{ AcrName = 'contosoacr'; Version = '1.2.3' }; Expect = 'does not allow public network access' }
    @{ Name = 'network rule Deny'; Setup = { $global:FixtureArm[$ACR].properties.networkRuleSet.defaultAction = 'Deny' }; Extra = @{ AcrName = 'contosoacr'; Version = '1.2.3' }; Expect = 'does not allow public network access' }
    @{ Name = 'no ARM-audience tokens'; Setup = { $global:FixtureArm[$ACR].properties.policies.azureADAuthenticationAsArmPolicy.status = 'disabled' }; Extra = @{ AcrName = 'contosoacr'; Version = '1.2.3' }; Expect = 'refuses Entra tokens issued for Azure Resource Manager' }
    @{ Name = 'registry name taken elsewhere'; Setup = { $global:FixtureAcrNameTaken = $true }; Extra = @{ AcrName = 'takenname' }; Expect = "no registry 'takenname'.*Azure refuses the name: The registry takenname is already in use" }
    @{ Name = 'new registry, answered No'; Setup = { $global:FixtureAnswer = 'n' }; Extra = @{ AcrName = 'contosoidemflow' }; Expect = 'Nothing was created' }
    @{ Name = 'commit build without a registry'; Setup = { }; Extra = @{ Version = $CTAG }; Expect = 'names a commit build, which exists only in a container registry: pass -AcrName' }
    @{ Name = 'existing web app, no right to assign'; Setup = { & $ghcrSite; $global:FixturePermissions = @(@{ actions = @('*'); notActions = @('Microsoft.Authorization/*/Write') }) }
        Extra = @{ AcrName = 'contosoacr'; Version = '1.2.3' }; Expect = "may not pull from registry 'contosoacr' yet.*New-AzRoleAssignment -ObjectId mi-principal-0009 -RoleDefinitionName 'AcrPull' -Scope $([regex]::Escape($ACR))" }
    @{ Name = 'new web app, no right to assign'; Setup = { $global:FixturePermissions = @(@{ actions = @('*/read'); notActions = @() }) }
        Extra = @{ AcrName = 'contosoidemflow' }; Expect = "will need AcrPull on registry 'contosoidemflow', and this account may not assign roles on $([regex]::Escape($RG))" }
    @{ Name = 'web app on another registry'; Setup = {
            & $ghcrSite
            $global:FixtureArm["$SITE/config/web"].properties.linuxFxVersion = 'DOCKER|contosoacr.azurecr.io/idemflow:1.2.3' }
        Extra = @{ AcrName = 'contosoidemflow' }; Expect = "runs idemflow from contosoacr\.azurecr\.io, not from registry 'contosoidemflow'" }
)
foreach ($case in $acrStops) {
    Reset-Fixture
    & $case.Setup
    $extra = @{ AppServicePlanId = $PLAN; Version = $null }
    foreach ($k in $case.Extra.Keys) { $extra[$k] = $case.Extra[$k] }
    if ($global:FixtureArm.ContainsKey($SITE)) { $extra.Remove('AppServicePlanId') }
    $out = Invoke-Deploy -Extra $extra
    Assert-True ($out -match "(?s)THROWN: .*$($case.Expect)" -and $out -match 'Nothing was changed') "$($case.Name): stops with the reason ($(($out -split "`n" | Select-String THROWN) -join ''))"
    Assert-True ((Get-Writes).Count -eq 0) "$($case.Name): writes and builds nothing"
}

Write-Host '=== Registry: a subscription without Microsoft.ContainerRegistry ===' -ForegroundColor Magenta
Reset-Fixture
$global:FixtureArm.Remove($ACR)
$global:FixtureArm[$ACRPROVIDER].registrationState = 'NotRegistered'
$global:FixtureAnswer = 'y'
$out = Invoke-Deploy -Extra @{ AppServicePlanId = $PLAN; AcrName = 'contosoidemflow'; Version = $null }
Assert-True ($out -notmatch 'THROWN' -and $out -match 'the registration of Microsoft\.ContainerRegistry' -and $global:FixturePrompts -eq 1) "the registration joins the one question ($(($out -split "`n" | Select-String THROWN) -join ''))"
$registerAt = [array]::FindIndex([object[]]@($global:FixtureCalls), [Predicate[object]] { param($c) $c.Path -match 'ContainerRegistry/register$' })
$createAt = [array]::FindIndex([object[]]@($global:FixtureCalls), [Predicate[object]] { param($c) $c.Method -eq 'PUT' -and $c.Path -match '/registries/[^/]+$' })
Assert-True ($registerAt -ge 0 -and $registerAt -lt $createAt) 'and runs before the registry is created'

Write-Host '=== Registry: the health wait needs a new process, also at the same version ===' -ForegroundColor Magenta
Reset-Fixture
$null = Invoke-Deploy -Extra @{ AppServicePlanId = $PLAN }
$global:FixtureOldProbes = 3
$probesBefore = $global:FixtureHealthUrls.Count
$out = Invoke-Deploy -NoIds -Extra @{ AcrName = 'contosoacr'; Version = '1.2.3' }
Assert-True ($out -notmatch 'THROWN' -and $global:FixtureHealthUrls.Count - $probesBefore -eq 5) 'GHCR 1.2.3 to the registry 1.2.3: the old container answering 1.2.3 is not success'

Write-Host '=== Registry: a failed push, a failed registry ===' -ForegroundColor Magenta
Reset-Fixture
$global:FixtureAnswer = 'y'
$global:FixturePushExit = 1
$out = Invoke-Deploy -Extra @{ AppServicePlanId = $PLAN; AcrName = 'contosoacr'; Version = $null }
Assert-True ($out -match 'THROWN: docker push of contosoacr\.azurecr\.io/idemflow:.* failed \(exit code 1\)' -and -not $global:FixtureArm.ContainsKey($SITE)) 'a refused push stops before the web app'
Assert-True ($global:FixtureDocker[-1] -eq 'logout contosoacr.azurecr.io') 'and signs out'
Reset-Fixture
$global:FixtureAnswer = 'y'
$global:FixtureAcrState = 'Failed'
$out = Invoke-Deploy -Extra @{ AppServicePlanId = $PLAN; AcrName = 'contosoidemflow'; Version = $null }
Assert-True ($out -match "THROWN: Registry 'contosoidemflow' was accepted but is not ready.*state: 'Failed'" -and -not ($global:FixtureDocker -match '^(login|build |push)')) 'a registry that ends in Failed stops before Docker'

Write-Host '=== Registry: -WhatIf builds nothing ===' -ForegroundColor Magenta
Reset-Fixture
$out = Invoke-Deploy -WhatIf -Extra @{ AppServicePlanId = $PLAN; AcrName = 'contosoidemflow'; Version = $null }
Assert-True ($out -notmatch 'THROWN' -and (Get-Writes).Count -eq 0 -and -not ($global:FixtureDocker -match '^(login|build |push)')) 'no write, no build'
Assert-True ($out -match "What if: build contosoidemflow\.azurecr\.io/idemflow:$CTAG from /checkout with Docker and push it" -and
             $out -match "What if: give the web app's identity AcrPull on the registry") 'says what it would build and assign'
& $ghcrSite
$out = Invoke-Deploy -WhatIf -Extra @{ AcrName = 'contosoidemflow'; Version = $null }
Assert-True ($out -match "What if: give the web app's identity AcrPull on registry 'contosoidemflow'") 'an existing web app moving to a new registry: the preview names it'

Write-Host '=== Registry: a failed build ===' -ForegroundColor Magenta
Reset-Fixture
$global:FixtureAnswer = 'y'
$global:FixtureBuildExit = 1
$out = Invoke-Deploy -Extra @{ AppServicePlanId = $PLAN; AcrName = 'contosoidemflow'; Version = $null }
Assert-True ($out -match "THROWN: docker build failed \(exit code 1\).*Created by this run, and reused by the next: registry 'contosoidemflow'") 'names the failure and the registry a re-run reuses'
Assert-True ($global:FixtureDocker[-1] -eq 'logout contosoidemflow.azurecr.io' -and -not $global:FixtureArm.ContainsKey($SITE)) 'signs out, and the web app is not touched'

Write-Host ''
if ($script:Failures) {
    Write-Host "$script:Failures check(s) failed." -ForegroundColor Red
    exit 1
}
Write-Host 'All checks passed.' -ForegroundColor Green

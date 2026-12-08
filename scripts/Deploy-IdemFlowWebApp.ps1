<#
.SYNOPSIS
    Deploys IDemFlow onto a Linux web app on an Azure App Service plan, or brings that
    web app back in line. Idempotent: a re-run with a new -Version is
    the update.

.DESCRIPTION
    Every IDemFlow release publishes one public container image,
    ghcr.io/junisconsulting/idemflow:X.Y.Z (docs/adr/0007). This script points a
    Linux web app at it and sets what IDemFlow needs to run correctly on App Service:

      * the resource group  — created when it does not exist, after the script asks
      * the plan            — without -AppServicePlanId, a Linux plan of its own,
                              asp-<name>, created after the script asks (-PlanSku)
      * the web app         — created on the plan when it does not exist, in the
                              plan's region
      * the image           — the release -Version names, pulled anonymously from GHCR,
                              or with -AcrName from your Azure Container Registry (below)
      * one instance        — IDemFlow's scheduler runs inside its process and its
                              state is JSON files: on two instances every job would
                              run twice and both would write the same files
      * persistent storage  — DATA_DIR=/home/idemflow-data survives restarts and
                              updates; a web app with a DATA_DIR of its own keeps it
      * the sign-in ids     — the ENTRA_* app settings, and BACKEND_CLIENT_* when passed;
                              every other app setting stays
      * Always On, HTTP/2, the health check /api/health, container logs kept at least 3 days
      * HTTPS only, TLS 1.2 or later for the app (the SCM site keeps its own setting),
        FTP and SCM basic authentication off
      * a system-assigned managed identity — the backend identity for scheduled jobs

    With -AcrName the web app pulls <registry>/idemflow:<tag> from an Azure Container
    Registry in its subscription, with its managed identity: no secret anywhere, and no
    public image needed (docs/adr/0011). The script creates a missing registry (Basic,
    admin user off, RBAC-only permissions), gives the web app's identity the pull role,
    and, when the tag is not in the registry yet, builds it from the checkout it sits in
    with local Docker and pushes it. Without -Version the tag is the checkout's: X.Y.Z on
    the release tag vX.Y.Z, else X.Y.Z-<first 12 characters of the commit id>. It never
    builds from uncommitted changes under LICENSE, .dockerignore or src/gui, and never overwrites a tag.
    A later run without -AcrName keeps the registry the web app pulls from.

    It never changes an App Service plan or a registry that exists, and never touches a
    web app that runs neither the public IDemFlow image nor IDemFlow from the registry.
    Before the first write it checks that the image exists, that the plan is a Linux
    plan, and that IDemFlow will run on one instance only; any of them failing stops
    the run with nothing changed. Whatever it has to create (the resource provider
    registrations, the resource group, the registry, the image, the plan) it lists in one
    question before the first write; -WhatIf lists it without asking. At the end it waits until /api/health reports the
    new version: App Service serves the old container while the new one starts.

    Idempotent: a re-run writes only what differs from the target state, which also
    makes it the retry for a run that stopped half-way. Leave out an id parameter
    and the web app keeps the value it has. A re-run with an older -Version is the
    rollback; export the settings first (Settings -> Export): an older release drops
    the settings it does not know the next time Settings is saved.

    Run it in this order (docs/setup/azure-app-service.md):
      1. Initialize-IdemFlowApp.ps1 -TenantId <tenant id> -RedirectUri https://<name>.azurewebsites.net
      2. this script, with the ids step 1 printed
      3. Initialize-IdemFlowBackendIdentity.ps1, as this script prints it at the end

.PARAMETER SubscriptionId
    Subscription of the web app.

.PARAMETER ResourceGroupName
    Resource group of the web app. When it does not exist, the script asks before the
    first write and creates it in -Location, else in the plan's region; -WhatIf only
    says it would.

.PARAMETER Name
    Name of the web app; its address becomes https://<name>.azurewebsites.net.

.PARAMETER AppServicePlanId
    Resource ID of an existing Linux App Service plan (portal: the plan -> JSON View),
    so the plan may sit in another resource group of the same subscription. Basic tier
    or higher: Free has no Always On, so scheduled jobs would not run. Used only while
    the web app does not exist; on a later run it must name the plan the web app is
    on, or be left out. Left out for a new web app, the script uses a plan of its own,
    asp-<name> in the resource group, and creates it if it does not exist.

.PARAMETER PlanSku
    Size of the plan the script creates: B1 (default) to B3, S1 to S3, P0v3 to P3v3,
    P1mv3 to P5mv3. Free and Shared have no Always On; elastic and function plans scale
    on their own. Standard and Premium plans get per-app scaling, so IDemFlow stays on
    one instance even when the plan is scaled out. Applies only when the plan is
    created: an existing plan is never changed, and a -PlanSku it does not match stops
    the run.

.PARAMETER Location
    Region of what the script creates, e.g. westeurope. Without it, a new plan takes
    the resource group's region and a new resource group the plan's. Required when
    both the resource group and the plan have to be created.

.PARAMETER AcrName
    Name of an Azure Container Registry in the web app's subscription to pull the image
    from instead of GHCR. Created in -ResourceGroupName, in the plan's region, when it
    does not exist. A registry that allows no public network access, or refuses Entra
    tokens issued for Azure Resource Manager, stops the run: App Service could not pull.

.PARAMETER Version
    The IDemFlow release to run, e.g. 1.2.0. Default: the version in
    src/gui/package.json of the checkout this script runs from, and with a registry the
    checkout's tag (see the description). With a registry it may also name a commit
    build, e.g. 1.2.0-0123456789ab, for a redeploy or rollback.

.PARAMETER ClientId
    Application (client) ID of the IDemFlow app registration (ENTRA_CLIENT_ID).
    Required on the first run.

.PARAMETER TenantId
    Directory (tenant) ID of the IDemFlow app registration (ENTRA_TENANT_ID).
    Required on the first run.

.PARAMETER AdminGroupId
    Object ID of the admin group (ENTRA_ADMIN_GROUP_ID).

.PARAMETER OperatorGroupId
    Object ID of the operator group (ENTRA_OPERATOR_GROUP_ID).

.PARAMETER SelfServiceClientId
    Application (client) ID of IDemFlow Self-Service (ENTRA_SELF_SERVICE_CLIENT_ID),
    for App Owner Attestation.

.PARAMETER BackendClientId
    Application (client) ID of the backend identity's app registration
    (BACKEND_CLIENT_ID), when the scheduled jobs sign in with an app registration
    instead of the web app's managed identity: always when the subscription is in
    another tenant than IDemFlow. Initialize-IdemFlowBackendIdentity.ps1 prints it.

.PARAMETER BackendClientSecret
    Its client secret (BACKEND_CLIENT_SECRET), as a SecureString so it stays out of
    the shell history: -BackendClientSecret (Read-Host -AsSecureString). A SecureString
    reaches the script only within one PowerShell session, so call the script directly
    (./scripts/Deploy-IdemFlowWebApp.ps1 …), not through pwsh -File, which hands it on as
    text. Set on the web app, both lock their fields in IDemFlow's Settings; the script
    never prints the secret. A run with only this parameter is the rotation after
    -NewSecret; a new -BackendClientId needs its secret in the same run.

.EXAMPLE
    pwsh -File scripts/Deploy-IdemFlowWebApp.ps1 -SubscriptionId <subscription id> `
         -ResourceGroupName rg-idemflow -Name idemflow-contoso `
         -AppServicePlanId /subscriptions/<id>/resourceGroups/rg-web/providers/Microsoft.Web/serverfarms/asp-linux-p1v3 `
         -ClientId <app id> -TenantId <tenant id> -AdminGroupId <id> -OperatorGroupId <id> `
         -SelfServiceClientId <id> -WhatIf

    First run on a plan you have: shows what it would create and set, writing nothing.
    Drop -WhatIf to deploy.

.EXAMPLE
    pwsh -File scripts/Deploy-IdemFlowWebApp.ps1 -SubscriptionId <subscription id> `
         -ResourceGroupName rg-idemflow -Name idemflow-contoso -Location westeurope `
         -ClientId <app id> -TenantId <tenant id> -WhatIf

    First run without a plan: shows that it would create the resource group if needed
    and the plan asp-idemflow-contoso (B1) in West Europe. Without -WhatIf it asks
    before it creates them.

.EXAMPLE
    pwsh -File scripts/Deploy-IdemFlowWebApp.ps1 -SubscriptionId <subscription id> `
         -ResourceGroupName rg-idemflow -Name idemflow-contoso -Version 1.3.0

    Update to 1.3.0; every setting keeps its value.

.EXAMPLE
    ./scripts/Deploy-IdemFlowWebApp.ps1 -SubscriptionId <subscription id> `
         -ResourceGroupName rg-idemflow -Name idemflow-contoso `
         -BackendClientId <app id> -BackendClientSecret (Read-Host -AsSecureString 'Client secret')

    In a PowerShell 7.5 session: hands the backend identity's app registration to the web
    app, as Initialize-IdemFlowBackendIdentity.ps1 printed it; every other setting stays.

.EXAMPLE
    pwsh -File scripts/Deploy-IdemFlowWebApp.ps1 -SubscriptionId <subscription id> `
         -ResourceGroupName rg-idemflow -Name idemflow-contoso -Location westeurope `
         -AcrName contosoidemflow -ClientId <app id> -TenantId <tenant id>

    From a checkout, with Docker running: creates the registry contosoidemflow if
    needed, builds and pushes this commit's image when it is not there yet, and deploys
    it. Run it again after a git pull to deploy the new commit.

.NOTES
    Requires PowerShell 7.5 or later and Az.Accounts (Install-Module Az.Accounts -Scope
    CurrentUser). The account needs Contributor on the resource group (on the
    subscription, to create a missing one or to register a resource provider). On a plan of
    yours in another resource group, Learn (Website Contributor) asks for write access to
    that plan too; read access on its group was enough when tested (2026-12-04).
    With -AcrName, the account also needs to assign roles on the registry (Owner, User
    Access Administrator or Role Based Access Control Administrator) unless the web app's
    identity already holds the pull role, and to push to it when the script builds:
    Contributor does that on a registry with RBAC-only permissions, an ABAC registry
    needs Container Registry Repository Writer. Building needs git and Docker running
    Linux containers; Docker Desktop needs a paid subscription in larger companies.
    -Confirm does not prompt: -WhatIf is the review step.
#>

#Requires -Version 7.5
#Requires -Modules Az.Accounts

[CmdletBinding(SupportsShouldProcess)]
param(
    [Parameter(Mandatory = $true)]
    [guid]$SubscriptionId,

    [Parameter(Mandatory = $true)]
    [ValidatePattern('^[-\w.()]{1,90}$')]
    [string]$ResourceGroupName,

    # App Service's rule: 2 to 60 letters, digits and hyphens, no hyphen at either end.
    [Parameter(Mandatory = $true)]
    [ValidatePattern('^[A-Za-z0-9][A-Za-z0-9-]{0,58}[A-Za-z0-9]$')]
    [string]$Name,

    [ValidatePattern('^/subscriptions/[^/]+/resourceGroups/[^/]+/providers/Microsoft\.Web/serverfarms/[^/]+$')]
    [string]$AppServicePlanId,

    # Also checks the default read from package.json: validation attributes apply to later assignments.
    [ValidatePattern('^[0-9]+\.[0-9]+\.[0-9]+(-[0-9a-f]{12})?$', ErrorMessage = 'Pass the release as X.Y.Z, e.g. 1.3.0: the GitHub tag without its v; with -AcrName also a commit build, X.Y.Z-<12 characters of the commit id>.')]
    [string]$Version,

    # Azure's rule for registry names: 5 to 50 letters and digits.
    [ValidatePattern('^[A-Za-z0-9]{5,50}$', ErrorMessage = 'A registry name has 5 to 50 letters and digits, no hyphen.')]
    [string]$AcrName,

    # Basic and up only: Free and Shared have no Always On, elastic and function plans scale on their own.
    [ValidateSet('B1', 'B2', 'B3', 'S1', 'S2', 'S3', 'P0v3', 'P1v3', 'P2v3', 'P3v3', 'P1mv3', 'P2mv3', 'P3mv3', 'P4mv3', 'P5mv3')]
    [string]$PlanSku = 'B1',

    [string]$Location,

    [guid]$ClientId,
    [guid]$TenantId,
    [guid]$AdminGroupId,
    [guid]$OperatorGroupId,
    [guid]$SelfServiceClientId,

    [guid]$BackendClientId,
    [securestring]$BackendClientSecret
)

$ErrorActionPreference = 'Stop'

$REGISTRY   = 'ghcr.io'
$REPOSITORY = 'junisconsulting/idemflow'
$WEB_API    = 'api-version=2024-11-01'
$ACR_API    = 'api-version=2025-11-01'
$ROLE_API   = 'api-version=2022-04-01'
$ACR_REPOSITORY = 'idemflow'
# Roles that let the web app's identity pull, by the registry's permissions mode; the first
# is the one the script assigns. AcrPull and its kin do nothing on an ABAC registry (Learn).
$PULL_ROLES = @{
    # AcrPull, AcrPush, Contributor, Owner
    Legacy = @('7f951dda-4ed3-4680-a7ca-43fe172d538d', '8311e382-0749-4cb8-b61a-304f252e45ec', 'b24988ac-6180-42a0-ab88-20f7382dd24c', '8e3af657-a8ff-443c-a75c-2fe8c4bcb635')
    # Container Registry Repository Reader, Writer, Contributor
    Abac   = @('b93aa761-3e63-49ed-ac28-beffa264f7ac', '2a1e307c-b015-4ebd-883e-5b7698a07328', '2efddaa5-3f1f-4df3-97df-af3f13818f4c')
}
$DATA_DIR   = '/home/idemflow-data'
# 60 probes 10 seconds apart: a first start pulls the image, which takes minutes.
$HEALTH_PROBES       = 60
$HEALTH_PROBE_SECONDS = 10

# ── Helpers ──────────────────────────────────────────────────────────────────

<# Colour-coded progress line, as in the other setup scripts. Under -WhatIf nothing was created or updated, so those lines are withheld. #>
function Write-Step {
    param([string]$Text, [ValidateSet('created', 'updated', 'exists', 'info', 'warn')][string]$Kind = 'info')
    if ($WhatIfPreference -and $Kind -in @('created', 'updated')) { return }
    $colour = @{ created = 'Green'; updated = 'Yellow'; exists = 'DarkGray'; info = 'Cyan'; warn = 'Yellow' }[$Kind]
    $label  = @{ created = '  [created] '; updated = '  [updated] '; exists = '  [exists]  '; info = ''; warn = '  [warn]    ' }[$Kind]
    Write-Host "$label$Text" -ForegroundColor $colour
}

<# An app setting's value for output: the backend's client secret never shows. #>
function Format-Setting {
    param([string]$Key)
    if ($Key -eq 'BACKEND_CLIENT_SECRET') { return '<hidden>' }
    return $targetSettings[$Key]
}

<#
 One ARM request; returns the parsed body. Invoke-AzRestMethod does not throw on an
 error status, so the status is checked here. -AllowNotFound answers $null for a 404.
 WhatIf off: Invoke-AzRestMethod honours it, and the reads must run under -WhatIf too;
 the writes go through Invoke-ArmWrite, which holds them back itself.
#>
function Invoke-Arm {
    param([string]$Method, [string]$Path, $Body, [switch]$AllowNotFound)
    $call = @{ Method = $Method; Path = $Path; WhatIf = $false; Confirm = $false }
    if ($null -ne $Body) { $call.Payload = $Body | ConvertTo-Json -Depth 20 -Compress }
    $response = Invoke-AzRestMethod @call
    if ($response.StatusCode -eq 404 -and $AllowNotFound) { return $null }
    if ($response.StatusCode -ge 400) {
        # ARM wraps its errors in "error"; Microsoft.Web often sends {Code, Message} bare.
        $armError = $null
        try { $armError = $response.Content | ConvertFrom-Json; if ($armError.error) { $armError = $armError.error } } catch { }
        $reason = if ($armError.code) { "$($armError.code): $($armError.message)" } else { "$($response.Content)" }
        throw "Azure answered $($response.StatusCode) to $Method $($Path -replace '\?.*$', ''). $reason"
    }
    # Strings stay strings: by default an ISO date in a foreign app setting would come back reformatted.
    if ($response.Content) { return $response.Content | ConvertFrom-Json -DateKind String }
    return $null
}

<#
 One ARM write, honouring -WhatIf: under it, say what would happen and send nothing.
 -Restarts marks a write that always restarts the web app (settings, image, start), so
 the health wait at the end waits for a new process: two images can report the same
 version (commit builds of one release, GHCR and a registry).
#>
function Invoke-ArmWrite {
    param([string]$Method, [string]$Path, $Body, [string]$Description, [switch]$Restarts)
    if ($WhatIfPreference) {
        Write-Host "  What if: $Description" -ForegroundColor Magenta
        return
    }
    try { $null = Invoke-Arm -Method $Method -Path $Path -Body $Body }
    catch { throw "$($_.Exception.Message) Fix what Azure names, then run the script again: what is already set stays." }
    if ($Restarts) { $script:restartPending = $true }
}

<#
 Whether the release's image exists on GHCR, read the way App Service pulls it:
 anonymously. A missing tag answers 404; a package that is private or missing
 refuses the anonymous token with 403 DENIED (a refusal at the manifest counts the
 same). Any other answer, a proxy's 403 page included, is trouble on the way to GHCR,
 not a missing image, and says so.
#>
function Test-ImageTag {
    param([string]$Tag)
    try {
        $tokenResponse = Invoke-WebRequest -Uri "https://$REGISTRY/token?scope=repository:${REPOSITORY}:pull" -SkipHttpErrorCheck
        if ($tokenResponse.StatusCode -eq 403 -and $tokenResponse.Content -match '"DENIED"') { return $false }
        if ($tokenResponse.StatusCode -ne 200) { throw "it answered $($tokenResponse.StatusCode)." }
        $token = ($tokenResponse.Content | ConvertFrom-Json).token
        $manifest = Invoke-WebRequest -Method Head -Uri "https://$REGISTRY/v2/$REPOSITORY/manifests/$Tag" -SkipHttpErrorCheck -Headers @{
            Authorization = "Bearer $token"
            Accept        = 'application/vnd.oci.image.index.v1+json, application/vnd.oci.image.manifest.v1+json, application/vnd.docker.distribution.manifest.list.v2+json, application/vnd.docker.distribution.manifest.v2+json'
        }
        if ($manifest.StatusCode -notin 200, 401, 403, 404) { throw "it answered $($manifest.StatusCode)." }
        return $manifest.StatusCode -eq 200
    } catch {
        throw "Could not reach $REGISTRY to check the image: $($_.Exception.Message) Nothing was changed."
    }
}

<# Every item of an ARM list, following nextLink: a page may hold only part of it. #>
function Get-ArmList {
    param([string]$Path)
    $items = @()
    while ($Path) {
        $page = Invoke-Arm GET $Path
        $items += @($page.value)
        $Path = if ($page.nextLink) { "$($page.nextLink)" -replace '^https://[^/]+', '' }
    }
    return $items
}

<#
 A registry token for the idemflow repository, from the admin's Azure sign-in: an Entra
 token for ACR is exchanged for the registry's refresh token, and that for an access
 token. The actions the registry granted are read from the access token, because a
 registry may answer a partial grant with a smaller token instead of an error. A refused
 exchange or token request (401, 403) grants nothing; any other answer, and a registry
 that cannot be reached, throws: a throttled or failing registry is no missing right.
#>
function Get-RegistryAccess {
    param([string]$LoginServer, [string]$Actions)
    $entra = Get-AzAccessToken -ResourceUrl 'https://containerregistry.azure.net'
    # Az.Accounts 5 hands the token out as a SecureString only; older versions as text.
    $entraToken = if ($entra.Token -is [securestring]) { ConvertFrom-SecureString -SecureString $entra.Token -AsPlainText } else { "$($entra.Token)" }
    try {
        $exchange = Invoke-WebRequest -Method Post -Uri "https://$LoginServer/oauth2/exchange" -SkipHttpErrorCheck -Body @{
            grant_type = 'access_token'; service = $LoginServer; tenant = "$($entra.TenantId)"; access_token = $entraToken
        }
        if ($exchange.StatusCode -in 401, 403) { return @{ Refresh = $null; Granted = @() } }
        if ($exchange.StatusCode -ne 200) { throw "it answered $($exchange.StatusCode) to the token exchange." }
        $refresh = ($exchange.Content | ConvertFrom-Json).refresh_token
        $token = Invoke-WebRequest -Method Post -Uri "https://$LoginServer/oauth2/token" -SkipHttpErrorCheck -Body @{
            grant_type = 'refresh_token'; service = $LoginServer; scope = "repository:${ACR_REPOSITORY}:$Actions"; refresh_token = $refresh
        }
        if ($token.StatusCode -notin 200, 401, 403) { throw "it answered $($token.StatusCode) to the token request." }
    } catch {
        throw "Could not reach $LoginServer`: $($_.Exception.Message)"
    }
    if ($token.StatusCode -ne 200) { return @{ Refresh = $refresh; Granted = @() } }
    $access = ($token.Content | ConvertFrom-Json).access_token
    $payload = $access.Split('.')[1].Replace('-', '+').Replace('_', '/')
    $payload += '=' * ((4 - $payload.Length % 4) % 4)
    $claims = [System.Text.Encoding]::UTF8.GetString([System.Convert]::FromBase64String($payload)) | ConvertFrom-Json
    $granted = @($claims.access | Where-Object { $_.type -eq 'repository' -and $_.name -eq $ACR_REPOSITORY } | ForEach-Object { $_.actions })
    return @{ Refresh = $refresh; Token = $access; Granted = $granted }
}

<# Whether the tag exists in the registry, read with the admin's own pull right. #>
function Test-RegistryTag {
    param([string]$LoginServer, [string]$Tag)
    try { $access = Get-RegistryAccess $LoginServer 'pull' } catch { throw "$($_.Exception.Message) Nothing was changed." }
    if ('pull' -notin $access.Granted) {
        throw ("This account may not read $LoginServer, so the script cannot check the image. It needs AcrPull, AcrPush, " +
            "Contributor or Owner on the registry, or Container Registry Repository Reader on an ABAC registry. Nothing was changed.")
    }
    try {
        $manifest = Invoke-WebRequest -Method Head -Uri "https://$LoginServer/v2/$ACR_REPOSITORY/manifests/$Tag" -SkipHttpErrorCheck -Headers @{
            Authorization = "Bearer $($access.Token)"
            Accept        = 'application/vnd.oci.image.index.v1+json, application/vnd.oci.image.manifest.v1+json, application/vnd.docker.distribution.manifest.list.v2+json, application/vnd.docker.distribution.manifest.v2+json'
        }
    } catch {
        throw "Could not reach $LoginServer to check the image: $($_.Exception.Message) Nothing was changed."
    }
    if ($manifest.StatusCode -notin 200, 404) { throw "Could not check the image on $LoginServer`: it answered $($manifest.StatusCode). Nothing was changed." }
    return $manifest.StatusCode -eq 200
}

<#
 Whether the admin may create role assignments at a scope. The permissions API lists
 one entry per role the admin holds; '*' in an action matches any characters, as -like
 does. It shows no conditions: a constrained delegate can still be refused at the
 assignment itself.
#>
function Test-MayAssignRoles {
    param([string]$Scope)
    $action = 'Microsoft.Authorization/roleAssignments/write'
    foreach ($entry in @(Get-ArmList "$Scope/providers/Microsoft.Authorization/permissions?$ROLE_API")) {
        $allowed = @($entry.actions | Where-Object { $action -like $_ }).Count
        $denied  = @($entry.notActions | Where-Object { $action -like $_ }).Count
        if ($allowed -and -not $denied) { return $true }
    }
    return $false
}

<#
 What the checkout beside the script would build: its tag, the repository root, and any
 uncommitted or untracked change under LICENSE, .dockerignore or src/gui, also where the admin's git
 config hides untracked files. Files git ignores are not listed; only .dockerignore
 keeps a file out of the image. Why says why it cannot build at all.
#>
function Get-CheckoutBuild {
    param([string]$PackageVersion)
    if (-not $PackageVersion) { return @{ Tag = $null; Why = 'there is no src/gui/package.json beside the script' } }
    if (-not (Get-Command git -ErrorAction SilentlyContinue)) { return @{ Tag = $PackageVersion; Why = 'git is not installed' } }
    $root = git -C $PSScriptRoot rev-parse --show-toplevel 2>$null
    if ($LASTEXITCODE -ne 0) { return @{ Tag = $PackageVersion; Why = "$PSScriptRoot is not in a git checkout" } }
    $commit = "$(git -C $root rev-parse HEAD)".Trim()
    $release = @(git -C $root tag --points-at HEAD) -contains "v$PackageVersion"
    # Fixed length, unlike --short, so every machine names a commit the same way.
    $tag = if ($release) { $PackageVersion } else { "$PackageVersion-$($commit.Substring(0, 12))" }
    return @{ Tag = $tag; Root = "$root".Trim(); Dirty = @(git -C $root status --porcelain --untracked-files=normal -- LICENSE .dockerignore src/gui) }
}

<#
 Registers a resource provider and waits up to 2 minutes for it. Learn: do not wait for
 every region, so after that the run goes on regardless.
#>
function Register-Provider {
    param([string]$ProviderPath)
    $namespace = $ProviderPath -replace '^.*/providers/', ''
    Invoke-ArmWrite POST "$ProviderPath/register?api-version=2021-04-01" -Description "register $namespace in subscription $SubscriptionId"
    if ($WhatIfPreference) { return }
    $state = $null
    for ($attempt = 1; $attempt -le 24; $attempt++) {
        $state = "$((Invoke-Arm GET "${ProviderPath}?api-version=2021-04-01").registrationState)"
        if ($state -eq 'Registered') { break }
        Start-Sleep -Seconds 5
    }
    if ($state -eq 'Registered') { Write-Step "$namespace registered in the subscription" 'created' }
    else { Write-Step "$namespace is still $state after 2 minutes; going on, the region may already be done" 'warn' }
    $script:created += "the $namespace registration"
}

<#
 Builds the image from the checkout and pushes it, as the release workflow builds: amd64
 (App Service runs no ARM64), one plain manifest without attestations. Docker signs in
 with a registry token from the admin's Azure sign-in and signs out afterwards, also
 after a failure, so no registry credential stays on this machine.
#>
function Invoke-ImageBuild {
    param([string]$Root, [string]$LoginServer, [string]$Image)
    try { $access = Get-RegistryAccess $LoginServer 'pull,push' } catch { throw "$($_.Exception.Message) Nothing was built." }
    if ('push' -notin $access.Granted) { throw "This account may not push to $LoginServer. Nothing was built." }
    $access.Refresh | docker login $LoginServer --username 00000000-0000-0000-0000-000000000000 --password-stdin | Out-Host
    if ($LASTEXITCODE -ne 0) { throw "Docker could not sign in to $LoginServer (exit code $LASTEXITCODE). Nothing was built." }
    try {
        # --load: a buildx builder with another driver than docker keeps the image in its cache, and the push would find none.
        docker build -f (Join-Path $Root 'src/gui/Dockerfile') --platform linux/amd64 --provenance=false --sbom=false --load `
            --label 'org.opencontainers.image.source=https://github.com/junisconsulting/IDemFlow' `
            --label "org.opencontainers.image.version=$(($Image -split ':')[-1])" `
            --label 'org.opencontainers.image.licenses=AGPL-3.0-only' `
            -t $Image $Root | Out-Host
        if ($LASTEXITCODE -ne 0) { throw "docker build failed (exit code $LASTEXITCODE); its output above says why. Nothing was pushed." }
        docker push $Image | Out-Host
        if ($LASTEXITCODE -ne 0) { throw "docker push of $Image failed (exit code $LASTEXITCODE); its output above says why." }
    } finally {
        docker logout $LoginServer | Out-Null
    }
}

# ── 0. Check the input before touching anything ──────────────────────────────

$packageJson = Join-Path $PSScriptRoot '../src/gui/package.json'
$packageVersion = if (Test-Path $packageJson) { (Get-Content $packageJson -Raw | ConvertFrom-Json).version }
# With a registry, a -Version left out becomes the checkout's tag once the source is known (section 3b).
$versionPassed = [bool]$Version
if (-not $Version) {
    if (-not $packageVersion) {
        throw "No -Version given, and no src/gui/package.json beside this script to take it from. Pass -Version X.Y.Z. Nothing was changed."
    }
    $Version = $packageVersion
}
# A web app runs only on a plan of its own subscription: refused here, before anything is created.
if ($AppServicePlanId -and $AppServicePlanId -notmatch "^/subscriptions/$SubscriptionId/") {
    throw "-AppServicePlanId names a plan in another subscription; the web app can only run on a plan of subscription $SubscriptionId. Nothing was changed."
}

Write-Host ""
Write-Host "IDemFlow on Azure App Service — $Name" -ForegroundColor White
Write-Host ""

# ── 1. Sign in ───────────────────────────────────────────────────────────────

# WhatIf off throughout: both cmdlets honour it, and a -WhatIf preview must still
# sign in to read. Signing in writes nothing. Set-AzContext throws without a session,
# and -Scope Process on both leaves the admin's saved default context alone.
$context = Get-AzContext
if ("$($context.Subscription.Id)" -ne "$SubscriptionId") {
    try { $context = Set-AzContext -Subscription "$SubscriptionId" -Scope Process -WhatIf:$false -Confirm:$false }
    catch {
        Connect-AzAccount -Subscription "$SubscriptionId" -Scope Process -WhatIf:$false -Confirm:$false | Out-Null
        $context = Get-AzContext
    }
}
if ("$($context.Subscription.Id)" -ne "$SubscriptionId") {
    throw "Not signed in to subscription $SubscriptionId. Run Connect-AzAccount -Tenant <its tenant id> -Subscription $SubscriptionId and try again. Nothing was changed."
}
Write-Step "Signed in as $($context.Account.Id), subscription $($context.Subscription.Name)" 'info'

# ── 2. Read the current state ────────────────────────────────────────────────

$groupPath = "/subscriptions/$SubscriptionId/resourceGroups/$ResourceGroupName"
$sitePath  = "$groupPath/providers/Microsoft.Web/sites/$Name"

# A missing resource group is created just before the first write (section 5): it holds no web app yet.
$group = Invoke-Arm GET "${groupPath}?api-version=2021-04-01" -AllowNotFound
$groupExists = [bool]$group
$site = if ($groupExists) { Invoke-Arm GET "${sitePath}?$WEB_API" -AllowNotFound }
# Only an explicit -PlanSku can contradict a plan; the default never stops a run.
$skuPassed = $PSBoundParameters.ContainsKey('PlanSku')
$ownPlan = $false
$webConfig = $null
$runningRegistry = $null
$currentSettings = [ordered]@{}
if ($site) {
    $webConfig = (Invoke-Arm GET "$sitePath/config/web?$WEB_API").properties
    # Adopt only a web app that already runs IDemFlow, from GHCR or from an Azure Container
    # Registry: a typo in -Name must not turn someone else's app into IDemFlow, and a
    # sidecar app is the customer's choice, not ours to undo. Which registry is checked in 3b.
    $runningRegistry = if ("$($webConfig.linuxFxVersion)" -match "^DOCKER\|([a-z0-9-]+\.azurecr\.io)/$ACR_REPOSITORY`:[^/:]+$") { $Matches[1].ToLowerInvariant() }
    if (-not $runningRegistry -and "$($webConfig.linuxFxVersion)" -notmatch "^DOCKER\|$([regex]::Escape("$REGISTRY/$REPOSITORY")):[^/:]+$") {
        throw ("A web app named '$Name' already exists and runs neither $REGISTRY/$REPOSITORY nor $ACR_REPOSITORY from an Azure Container Registry (image: '$($webConfig.linuxFxVersion)'). " +
            "Pick another -Name. Nothing was changed.")
    }
    if ($AppServicePlanId -and $site.properties.serverFarmId -ne $AppServicePlanId) {
        throw "Web app '$Name' runs on plan $($site.properties.serverFarmId), not on $AppServicePlanId. Leave out -AppServicePlanId, or move the web app in the portal first. Nothing was changed."
    }
    if ($skuPassed) {
        throw "Web app '$Name' exists, and the script never changes its plan, so -PlanSku does not apply. Leave it out; change the plan's size in the portal. Nothing was changed."
    }
    $planId = $site.properties.serverFarmId
    $listed = Invoke-Arm POST "$sitePath/config/appsettings/list?$WEB_API"
    foreach ($setting in @($listed.properties.PSObject.Properties)) { $currentSettings[$setting.Name] = "$($setting.Value)" }
} else {
    # Web app names are global. Only a hint: when the check fails (a throttled or failed call),
    # it is skipped and the create says it. A role on a resource group alone was enough to ask (2026-12-04).
    $nameCheck = $null
    try { $nameCheck = Invoke-Arm POST "/subscriptions/$SubscriptionId/providers/Microsoft.Web/checknameavailability?$WEB_API" -Body @{ name = $Name; type = 'Microsoft.Web/sites' } } catch { }
    if ($nameCheck -and -not $nameCheck.nameAvailable) {
        throw ("There is no web app '$Name' in resource group '$ResourceGroupName' of subscription $SubscriptionId, and Azure refuses the name: $($nameCheck.message) " +
            "Updating? Check -SubscriptionId and -ResourceGroupName. Creating? Pick another -Name, and remove https://$Name.azurewebsites.net " +
            "(and its /me) from the IDemFlow app registrations if Initialize-IdemFlowApp.ps1 added it. Nothing was changed.")
    }
    if ($AppServicePlanId) {
        if ($skuPassed) {
            throw "-PlanSku sizes a plan the script creates; with -AppServicePlanId it uses yours as it is. Leave out one of them. Nothing was changed."
        }
        $planId = $AppServicePlanId
    } else {
        # A plan of its own, named after the web app, so a re-run finds the one an earlier run created.
        $ownPlan = $true
        $planName = "asp-$Name"
        if ($planName.Length -gt 60) { $planName = $planName.Substring(0, 60).TrimEnd('-') }
        $planId = "$groupPath/providers/Microsoft.Web/serverfarms/$planName"
    }
}

$plan = if ($groupExists -or -not $ownPlan) { Invoke-Arm GET "${planId}?$WEB_API" -AllowNotFound }
$createPlan = $ownPlan -and -not $plan
if ($plan -and $ownPlan -and $skuPassed -and "$($plan.sku.name)" -ne $PlanSku) {
    throw "Plan '$($plan.name)' exists with size $($plan.sku.name), not $PlanSku, and the script never changes a plan. Leave out -PlanSku, or change the plan's size in the portal. Nothing was changed."
}
if ($createPlan) {
    $planLocation = if ($Location) { $Location } elseif ($groupExists) { $group.location } else {
        throw ("Neither resource group '$ResourceGroupName' nor a plan exists yet, so there is no region to create them in. " +
            "Pass -Location, e.g. westeurope, or -AppServicePlanId with an existing Linux plan. Nothing was changed.")
    }
    # What the create below sends, so the checks of section 3 read it like any plan.
    # Per-app scaling needs Standard or higher.
    $plan = [pscustomobject]@{
        name       = $planName
        location   = $planLocation
        sku        = [pscustomobject]@{ name = $PlanSku; capacity = 1 }
        properties = [pscustomobject]@{ reserved = $true; perSiteScaling = $PlanSku -match '^[SP]'; elasticScaleEnabled = $false }
    }
}
if (-not $plan) { throw "App Service plan $planId does not exist, or this account cannot read it. Nothing was changed." }

# ── 3. Is the plan fit to run IDemFlow? ──────────────────────────────────────

if (-not $plan.properties.reserved) {
    throw "Plan '$($plan.name)' is not a Linux plan. IDemFlow runs as a Linux container; use a Linux plan. Nothing was changed."
}
# The plan is never changed: it is the customer's and may carry other apps.
if ($plan.properties.elasticScaleEnabled) {
    throw ("Plan '$($plan.name)' scales automatically. Automatic scaling scales the web app itself and can keep a prewarmed " +
        "instance, so IDemFlow could run twice and every scheduled job with it. Use a plan without automatic scaling. Nothing was changed.")
}
$perSiteScaling = [bool]$plan.properties.perSiteScaling
$capacity = [int]$plan.sku.capacity
if (-not $perSiteScaling -and $capacity -gt 1) {
    throw ("Plan '$($plan.name)' runs $capacity instances and has no per-app scaling, so IDemFlow would run on all of them: " +
        "every scheduled job would run $capacity times and the instances would write the same files. " +
        "Turn on per-app scaling on the plan (Standard tier or higher; the portal has no switch for it, docs/setup/azure-app-service.md shows the call), " +
        "then this script limits IDemFlow to one instance. Or use a plan with one instance. Nothing was changed.")
}
if ($perSiteScaling) {
    Write-Step "Plan '$($plan.name)': per-app scaling on — IDemFlow is limited to one instance" 'info'
} else {
    Write-Step "Plan '$($plan.name)' has one instance and no per-app scaling. Scaling it out later, by hand or by an autoscale rule, runs IDemFlow on every instance, and IDemFlow then pauses its jobs and saving until it runs on one again; turn on per-app scaling first (Standard tier or higher, docs/setup/azure-app-service.md)." 'warn'
}

# ── 3b. Where the image comes from ───────────────────────────────────────────

# A registry from -AcrName, or the one the web app already pulls from (a parameter left
# out keeps the value the web app has). Only registries of this subscription.
$acr = $null
$createRegistry = $false
$registerRegistryProvider = $false
$registryProviderPath = "/subscriptions/$SubscriptionId/providers/Microsoft.ContainerRegistry"
if ($AcrName -or $runningRegistry) {
    # In a subscription that never had a registry the provider may be unregistered, and then holds none.
    $registryProvider = $null
    try { $registryProvider = Invoke-Arm GET "${registryProviderPath}?api-version=2021-04-01" } catch { }
    $registries = if ($registryProvider -and "$($registryProvider.registrationState)" -ne 'Registered') { @() }
                  else { @(Get-ArmList "$registryProviderPath/registries?$ACR_API") }
    if ($AcrName) {
        $acr = $registries | Where-Object { $_.name -eq $AcrName } | Select-Object -First 1
        if ($runningRegistry -and (-not $acr -or "$($acr.properties.loginServer)".ToLowerInvariant() -ne $runningRegistry)) {
            throw "Web app '$Name' runs $ACR_REPOSITORY from $runningRegistry, not from registry '$AcrName'. Leave out -AcrName to keep its registry. Nothing was changed."
        }
    } else {
        $acr = $registries | Where-Object { "$($_.properties.loginServer)".ToLowerInvariant() -eq $runningRegistry } | Select-Object -First 1
        if (-not $acr) {
            throw ("Web app '$Name' runs $ACR_REPOSITORY from $runningRegistry, which is not a registry of subscription $SubscriptionId " +
                "this account can read. The script deploys only from a registry in the web app's subscription; set the image yourself. Nothing was changed.")
        }
    }
    if ($acr) {
        # The list may leave out policies: read the registry itself.
        $acr = Invoke-Arm GET "$($acr.id)?$ACR_API"
        # Neither rule can be bypassed by App Service: it is not a trusted service of a registry (Learn).
        if ("$($acr.properties.publicNetworkAccess)" -eq 'Disabled' -or "$($acr.properties.networkRuleSet.defaultAction)" -eq 'Deny') {
            throw ("Registry '$($acr.name)' does not allow public network access, so neither App Service nor this machine can reach it without a " +
                "network path the script does not set up. Use a registry with public access. Nothing was changed.")
        }
        if ("$($acr.properties.policies.azureADAuthenticationAsArmPolicy.status)" -eq 'disabled') {
            throw ("Registry '$($acr.name)' refuses Entra tokens issued for Azure Resource Manager, and App Service pulls with exactly those: " +
                "every pull would fail. Turn authentication-as-ARM back on (az acr config authentication-as-arm update), or use another registry. Nothing was changed.")
        }
    } else {
        # Only a hint: when the check fails (an unregistered provider, a role that may not ask, a throttled or failed call), it is skipped and the create says it.
        $nameCheck = $null
        try { $nameCheck = Invoke-Arm POST "/subscriptions/$SubscriptionId/providers/Microsoft.ContainerRegistry/checkNameAvailability?$ACR_API" -Body @{ name = $AcrName; type = 'Microsoft.ContainerRegistry/registries' } } catch { }
        if ($nameCheck -and -not $nameCheck.nameAvailable) {
            throw ("There is no registry '$AcrName' in subscription $SubscriptionId that this account can read, and Azure refuses the name: $($nameCheck.message) " +
                "Pick another -AcrName, or check -SubscriptionId. Nothing was changed.")
        }
        $createRegistry = $true
        $registerRegistryProvider = $registryProvider -and "$($registryProvider.registrationState)" -ne 'Registered'
    }
}
$useRegistry = [bool]($acr -or $createRegistry)
if ($Version -match '-' -and -not $useRegistry) {
    throw "-Version $Version names a commit build, which exists only in a container registry: pass -AcrName. Nothing was changed."
}

$build = $false
$checkout = $null
if ($useRegistry) {
    $checkout = Get-CheckoutBuild $packageVersion
    if (-not $versionPassed -and $checkout.Tag) { $Version = $checkout.Tag }
    # A new registry gets <name>.azurecr.io; it is read back after the create (section 5).
    $loginServer = if ($acr) { "$($acr.properties.loginServer)".ToLowerInvariant() } else { "$($AcrName.ToLowerInvariant()).azurecr.io" }
    $image = "$loginServer/${ACR_REPOSITORY}:$Version"
    $build = $createRegistry -or -not (Test-RegistryTag $loginServer $Version)
    if ($build) {
        if ($checkout.Why) {
            throw "The image $image does not exist, and nothing here can build it: $($checkout.Why). Nothing was changed."
        }
        if ($checkout.Tag -ne $Version) {
            throw "The image $image does not exist, and this checkout would build $($checkout.Tag), not $Version. Check out that commit, or leave out -Version. Nothing was changed."
        }
        if ($checkout.Dirty) {
            throw ("The image $image does not exist, and this checkout has uncommitted or untracked changes under LICENSE, .dockerignore or src/gui, so its tag would not name " +
                "the code it holds: $(($checkout.Dirty | Select-Object -First 5) -join '; '). Commit or stash them, then run the script again. Nothing was changed.")
        }
        if (-not (Get-Command docker -ErrorAction SilentlyContinue)) {
            throw "The image $image does not exist, and building it needs Docker, which is not installed here. Nothing was changed."
        }
        $dockerOs = docker version --format '{{.Server.Os}}' 2>$null
        if ($LASTEXITCODE -ne 0) { throw "The image $image does not exist, and building it needs Docker, whose engine does not answer. Start Docker, then run the script again. Nothing was changed." }
        if ("$dockerOs".Trim() -ne 'linux') { throw "The image $image does not exist, and Docker here runs $("$dockerOs".Trim()) containers. Switch it to Linux containers, then run the script again. Nothing was changed." }
        # --provenance and --sbom exist only with buildx; the legacy builder refuses them after the registry was created.
        docker buildx version *> $null
        if ($LASTEXITCODE -ne 0) { throw "The image $image does not exist, and building it needs Docker's buildx plugin, which is missing here. Install it, then run the script again. Nothing was changed." }
        # A registry this run creates is pushed to with the Contributor right that creates it.
        $pushAccess = if (-not $createRegistry) { try { Get-RegistryAccess $loginServer 'pull,push' } catch { throw "$($_.Exception.Message) Nothing was changed." } }
        if (-not $createRegistry -and 'push' -notin $pushAccess.Granted) {
            throw ("The image $image does not exist, and this account may not push to $loginServer. It needs AcrPush, Contributor or Owner on the registry, " +
                "or Container Registry Repository Writer on an ABAC registry. Nothing was changed.")
        }
        Write-Step "Image $image is not in the registry yet: built from $($checkout.Root)" 'info'
    } else {
        Write-Step "Image $image" 'exists'
    }
} else {
    $image = "$REGISTRY/${REPOSITORY}:$Version"
    if (-not (Test-ImageTag $Version)) {
        throw "The image $image does not exist, or is not public. Check the version against the releases on GitHub. Nothing was changed."
    }
    Write-Step "Image $image" 'exists'
}
# /api/health reports the release, without the commit of a commit build.
$releaseVersion = ($Version -split '-')[0]

# The pull role of the web app's identity on the registry. Without the right to assign
# it, a missing role stops the run here: the pull would fail after every write.
$pullRoleId = $null
$hasPullRole = $true
if ($useRegistry) {
    $abac = "$($acr.properties.roleAssignmentMode)" -eq 'AbacRepositoryPermissions'
    $pullRoles = if ($abac) { $PULL_ROLES.Abac } else { $PULL_ROLES.Legacy }
    $pullRoleId = $pullRoles[0]
    $pullRoleName = if ($abac) { 'Container Registry Repository Reader' } else { 'AcrPull' }
    $registryName = if ($acr) { $acr.name } else { $AcrName }
    if ($abac) {
        Write-Step ("Registry '$registryName' uses ABAC repository permissions: the web app's identity gets $pullRoleName there, while App Service documents " +
            "only AcrPull for managed-identity pulls. The health wait at the end shows whether the pull works.") 'warn'
    }
    $principalId = if ("$($site.identity.type)" -match 'SystemAssigned') { "$($site.identity.principalId)" }
    $hasPullRole = $false
    if ($principalId -and $acr) {
        $filter = [uri]::EscapeDataString("principalId eq '$principalId'")
        # At the registry this lists the identity's assignments there and above it; a conditional one may not cover idemflow.
        $assignments = @(Get-ArmList "$($acr.id)/providers/Microsoft.Authorization/roleAssignments?`$filter=$filter&$ROLE_API")
        $hasPullRole = [bool]($assignments | Where-Object { -not $_.properties.condition -and ("$($_.properties.roleDefinitionId)" -split '/')[-1] -in $pullRoles })
        # Azure keeps one assignment per role, identity and scope, so a conditional one there (on ABAC usually
        # limited to repositories) cannot get an unconditional twin: keep it, and let the health wait tell.
        if (-not $hasPullRole -and ($assignments | Where-Object { $_.properties.condition -and "$($_.properties.scope)" -eq $acr.id -and ("$($_.properties.roleDefinitionId)" -split '/')[-1] -eq $pullRoleId })) {
            Write-Step "The web app's identity holds $pullRoleName on registry '$registryName' with a condition; it must allow $ACR_REPOSITORY. The health wait at the end shows whether it does." 'warn'
            $hasPullRole = $true
        }
    }
    if ($hasPullRole) {
        Write-Step "The web app's identity may pull from registry '$registryName'" 'exists'
    } else {
        # A resource group not created yet holds only what the subscription passes down.
        $rightsScope = if ($acr) { $acr.id } elseif ($groupExists) { $groupPath } else { "/subscriptions/$SubscriptionId" }
        # A permissions read that fails (the subscription scope is not documented) cannot tell; the assignment then says it.
        $mayAssign = try { Test-MayAssignRoles $rightsScope } catch { $true }
        if (-not $mayAssign) {
            $who = 'Owner, User Access Administrator or Role Based Access Control Administrator'
            if ($principalId -and $acr) {
                throw ("Web app '$Name' may not pull from registry '$($acr.name)' yet, and this account may not assign roles there. Someone with $who on it runs:`n" +
                    "    New-AzRoleAssignment -ObjectId $principalId -RoleDefinitionName '$pullRoleName' -Scope $($acr.id)`n" +
                    "Then run this script again. Nothing was changed.")
            }
            throw ("The web app's identity will need $pullRoleName on registry '$registryName', and this account may not assign roles on $rightsScope. " +
                "Run the script as someone with $who there. Nothing was changed.")
        }
    }
}

# ── 4. The target state ──────────────────────────────────────────────────────

$targetSettings = [ordered]@{}
foreach ($key in $currentSettings.Keys) { $targetSettings[$key] = $currentSettings[$key] }
$targetSettings['WEBSITES_PORT'] = '3030'
$targetSettings['WEBSITES_ENABLE_APP_SERVICE_STORAGE'] = 'true'
# An existing DATA_DIR stays: moving it would start IDemFlow on an empty directory.
if (-not $targetSettings['DATA_DIR']) { $targetSettings['DATA_DIR'] = $DATA_DIR }
if ($targetSettings['DATA_DIR'] -notmatch '^/home/') {
    Write-Step ("DATA_DIR is $($targetSettings['DATA_DIR']), outside /home: unless that is a mounted Azure Storage path, IDemFlow's data there is lost at every restart, " +
        "the one this run causes included (-WhatIf shows this before anything restarts). To move it: Settings -> Export, set DATA_DIR=$DATA_DIR in the portal, then Settings -> Import.") 'warn'
}
# A parameter left out keeps the value the web app already has.
$idSettings = [ordered]@{
    ClientId            = 'ENTRA_CLIENT_ID'
    TenantId            = 'ENTRA_TENANT_ID'
    AdminGroupId        = 'ENTRA_ADMIN_GROUP_ID'
    OperatorGroupId     = 'ENTRA_OPERATOR_GROUP_ID'
    SelfServiceClientId = 'ENTRA_SELF_SERVICE_CLIENT_ID'
}
foreach ($parameter in $idSettings.Keys) {
    if ($PSBoundParameters.ContainsKey($parameter)) { $targetSettings[$idSettings[$parameter]] = "$($PSBoundParameters[$parameter])" }
}
# The backend's app registration, when it is the backend identity. Its secret never reaches any output.
# The same id in another letter case is no change, so it does not restart the web app.
if ($PSBoundParameters.ContainsKey('BackendClientId') -and "$($targetSettings['BACKEND_CLIENT_ID'])" -ne "$BackendClientId") { $targetSettings['BACKEND_CLIENT_ID'] = "$BackendClientId" }
if ($PSBoundParameters.ContainsKey('BackendClientSecret')) {
    # ConvertFrom-SecureString refuses an empty SecureString, so its length is checked first.
    $plainSecret = if ($BackendClientSecret.Length) { ConvertFrom-SecureString -SecureString $BackendClientSecret -AsPlainText }
    if (-not $plainSecret) { throw "-BackendClientSecret is empty: an empty secret would blank the one the web app has. Pass the secret, or leave the parameter out. Nothing was changed." }
    if (-not $targetSettings['BACKEND_CLIENT_ID']) {
        throw "-BackendClientSecret needs the app registration it belongs to: pass -BackendClientId as well (Initialize-IdemFlowBackendIdentity.ps1 printed both). Nothing was changed."
    }
    $targetSettings['BACKEND_CLIENT_SECRET'] = $plainSecret
}
# Another app registration with the old one's secret could never sign in. Only the web app's
# own settings are known here: a secret in IDemFlow's Settings field (in /home) is not.
if ($PSBoundParameters.ContainsKey('BackendClientId') -and -not $PSBoundParameters.ContainsKey('BackendClientSecret') -and
    $currentSettings['BACKEND_CLIENT_SECRET'] -and $currentSettings['BACKEND_CLIENT_ID'] -and "$($currentSettings['BACKEND_CLIENT_ID'])" -ne "$BackendClientId") {
    throw ("-BackendClientId changes the app registration from $($currentSettings['BACKEND_CLIENT_ID']) to $BackendClientId, and the web app still holds the " +
        "old one's secret: pass -BackendClientSecret with the new one's secret as well. Nothing was changed.")
}
$missing = @('ENTRA_CLIENT_ID', 'ENTRA_TENANT_ID' | Where-Object { -not $targetSettings[$_] })
if ($missing) {
    throw "The web app has no $($missing -join ' and ') yet: pass -ClientId and -TenantId (Initialize-IdemFlowApp.ps1 printed them). Without them every sign-in is refused. Nothing was changed."
}
# A managed identity lives in the subscription's tenant and works only there.
$crossTenant = $context.Tenant.Id -and "$($context.Tenant.Id)" -ne "$($targetSettings['ENTRA_TENANT_ID'])".Trim()
if ($crossTenant) {
    Write-Step ("Subscription $SubscriptionId is in tenant $($context.Tenant.Id), IDemFlow signs in to $($targetSettings['ENTRA_TENANT_ID']): " +
        "the web app's managed identity cannot serve that tenant, so the backend identity becomes an app registration with a secret (the last step names it).") 'warn'
}

$targetConfig = [ordered]@{
    linuxFxVersion  = "DOCKER|$image"
    alwaysOn        = $true
    minTlsVersion   = '1.2'
    http20Enabled   = $true
    healthCheckPath = '/api/health'
}
# The registry is pulled with the system-assigned identity, the only one given the role; GHCR anonymously.
$targetConfig['acrUseManagedIdentityCreds'] = $useRegistry
if ($useRegistry) { $targetConfig['acrUserManagedIdentityID'] = '' }
if ($perSiteScaling) { $targetConfig['numberOfWorkers'] = 1 }
# TLS 1.2 is a floor: a web app already at 1.3 keeps it.
if ("$($webConfig.minTlsVersion)" -eq '1.3') { $targetConfig['minTlsVersion'] = '1.3' }

# ── 5. The web app ───────────────────────────────────────────────────────────

# Which process answers now, so the health wait can tell a restart from it.
# Unknown (stopped, or a release before /api/health had startedAt) leaves only the version check.
$script:restartPending = $false
$script:created = @()
# From here on, any stop, a failed read included, names what this run created and a re-run reuses.
trap {
    if ($script:created) { throw "$($_.Exception.Message) Created by this run, and reused by the next: $($script:created -join ', ')." }
    break
}
$startedBefore = $null
if ($site -and -not $WhatIfPreference) {
    try {
        $before = Invoke-WebRequest -Uri "https://$($site.properties.defaultHostName)/api/health" -SkipHttpErrorCheck -TimeoutSec 15
        if ($before.StatusCode -eq 200) { $startedBefore = "$(($before.Content | ConvertFrom-Json).startedAt)" }
    } catch { }
}

# A fresh subscription may not have Microsoft.Web registered, and a plain ARM PUT does
# not register it. An account that may not read the state skips this; the create says it.
$providerPath = "/subscriptions/$SubscriptionId/providers/Microsoft.Web"
$registerProvider = $false
if ($createPlan) {
    $provider = $null
    try { $provider = Invoke-Arm GET "${providerPath}?api-version=2021-04-01" } catch { }
    $registerProvider = $provider -and "$($provider.registrationState)" -ne 'Registered'
}
$groupLocation = if ($Location) { $Location } else { $plan.location }

# Everything new in one question, asked after every check passed: a No leaves the
# subscription as it was.
$newItems = @()
if ($registerProvider) { $newItems += "the registration of Microsoft.Web in subscription $SubscriptionId" }
if (-not $groupExists) { $newItems += "resource group '$ResourceGroupName' in $groupLocation" }
if ($registerRegistryProvider) { $newItems += "the registration of Microsoft.ContainerRegistry in subscription $SubscriptionId" }
if ($createRegistry) { $newItems += "container registry '$AcrName' (Basic, billed daily) in $($plan.location)" }
if ($build) { $newItems += "the image $image, built from $($checkout.Root) with Docker and pushed to the registry" }
if ($createPlan) { $newItems += "App Service plan '$($plan.name)' (Linux, $PlanSku, one instance, billed monthly) in $($plan.location)" }
if ($newItems -and -not $WhatIfPreference) {
    Write-Host "To be created:" -ForegroundColor Cyan
    foreach ($item in $newItems) { Write-Host "  * $item" -ForegroundColor Cyan }
    $answer = Read-Host "Create them? [y/N]"
    # As text: at the end of stdin Read-Host returns nothing, and -notmatch on nothing is false.
    if ("$answer" -notmatch '^\s*y(es)?\s*$') { throw "Nothing was created. Nothing was changed." }
}

if ($registerProvider) { Register-Provider $providerPath }
if ($registerRegistryProvider) { Register-Provider $registryProviderPath }
if (-not $groupExists) {
    Invoke-ArmWrite PUT "${groupPath}?api-version=2021-04-01" -Body @{ location = $groupLocation } -Description "create resource group '$ResourceGroupName' in $groupLocation"
    Write-Step "Resource group '$ResourceGroupName' in $groupLocation" 'created'
    $script:created += "resource group '$ResourceGroupName'"
}
if ($createRegistry) {
    # RBAC-only set explicitly: Microsoft plans to make ABAC the default, where Contributor cannot push.
    $registryPath = "$groupPath/providers/Microsoft.ContainerRegistry/registries/$AcrName"
    Invoke-ArmWrite PUT "${registryPath}?$ACR_API" -Description "create container registry '$AcrName' (Basic, admin user off, RBAC-only permissions) in $($plan.location)" -Body @{
        location   = $plan.location
        sku        = @{ name = 'Basic' }
        properties = @{ adminUserEnabled = $false; roleAssignmentMode = 'LegacyRegistryPermissions' }
    }
    if (-not $WhatIfPreference) {
        # The create runs in the background: wait until it reads back as done.
        $acr = $null
        for ($attempt = 1; $attempt -le 30; $attempt++) {
            $acr = Invoke-Arm GET "${registryPath}?$ACR_API" -AllowNotFound
            if ("$($acr.properties.provisioningState)" -in 'Succeeded', 'Failed', 'Canceled') { break }
            Start-Sleep -Seconds 5
        }
        if ("$($acr.properties.provisioningState)" -ne 'Succeeded') {
            throw "Registry '$AcrName' was accepted but is not ready after 2.5 minutes (state: '$($acr.properties.provisioningState)'). Wait until the portal shows it, then run the script again: it reuses the registry."
        }
        Write-Step "Container registry '$AcrName' in $($plan.location)" 'created'
        $script:created += "registry '$AcrName'"
        # Its address as Azure gave it, in case it differs from the name.
        $loginServer = "$($acr.properties.loginServer)".ToLowerInvariant()
        $image = "$loginServer/${ACR_REPOSITORY}:$Version"
        $targetConfig['linuxFxVersion'] = "DOCKER|$image"
    }
}
if ($build) {
    if ($WhatIfPreference) {
        Write-Host "  What if: build $image from $($checkout.Root) with Docker and push it" -ForegroundColor Magenta
    } else {
        Invoke-ImageBuild -Root $checkout.Root -LoginServer $loginServer -Image $image
        Write-Step "Image $image, built from $($checkout.Root)" 'created'
        $script:created += "image $image"
    }
}
if ($createPlan) {
    Invoke-ArmWrite PUT "${planId}?$WEB_API" -Description "create App Service plan '$($plan.name)' (Linux, $PlanSku, one instance$(if ($plan.properties.perSiteScaling) { ', per-app scaling' })) in $($plan.location)" -Body @{
        location   = $plan.location
        kind       = 'linux'
        sku        = @{ name = $PlanSku; capacity = 1 }
        properties = @{ reserved = $true; perSiteScaling = $plan.properties.perSiteScaling }
    }
    if (-not $WhatIfPreference) {
        # The web app's create needs the plan: wait until it reads back.
        $planRead = $null
        for ($attempt = 1; $attempt -le 30; $attempt++) {
            $planRead = Invoke-Arm GET "${planId}?$WEB_API" -AllowNotFound
            if ($planRead) { break }
            Start-Sleep -Seconds 5
        }
        if (-not $planRead) { throw "Plan '$($plan.name)' was accepted but does not read back after 2.5 minutes. Wait until it shows in the portal, then run the script again: it reuses the plan." }
        Write-Step "App Service plan '$($plan.name)' ($PlanSku) in $($plan.location)" 'created'
        $script:created += "plan '$($plan.name)'"
    }
}

if (-not $site) {
    # Created with its image, settings and configuration in one request, so its first
    # start already listens on the right port and writes to /home.
    $siteConfig = [ordered]@{}
    foreach ($key in $targetConfig.Keys) { $siteConfig[$key] = $targetConfig[$key] }
    $siteConfig['appSettings'] = @($targetSettings.Keys | ForEach-Object { @{ name = $_; value = $targetSettings[$_] } })
    Invoke-ArmWrite PUT "${sitePath}?$WEB_API" -Restarts -Description "create web app '$Name' on plan '$($plan.name)' ($($plan.location)) running $image" -Body @{
        location   = $plan.location
        kind       = 'app,linux,container'
        identity   = @{ type = 'SystemAssigned' }
        properties = @{ serverFarmId = $planId; reserved = $true; httpsOnly = $true; siteConfig = $siteConfig }
    }
    if ($WhatIfPreference) {
        # Everything the create would carry, so the preview hides nothing.
        foreach ($key in $targetConfig.Keys) { Write-Host "  What if: set $key = $($targetConfig[$key])" -ForegroundColor Magenta }
        foreach ($key in $targetSettings.Keys) { Write-Host "  What if: set $key=$(Format-Setting $key)" -ForegroundColor Magenta }
        Write-Host "  What if: HTTPS only, a system-assigned managed identity, FTP and SCM basic authentication off, container logs kept 3 days" -ForegroundColor Magenta
        if ($useRegistry) { Write-Host "  What if: give the web app's identity $pullRoleName on the registry, then restart the web app" -ForegroundColor Magenta }
        return
    }
    Write-Step "Web app '$Name' running $image" 'created'
    $script:created += "web app '$Name'"
    # The create may answer 202 and finish in the background: wait until it reads back.
    for ($attempt = 1; $attempt -le 30; $attempt++) {
        $site = Invoke-Arm GET "${sitePath}?$WEB_API" -AllowNotFound
        if ($site) { break }
        Start-Sleep -Seconds 5
    }
    if (-not $site) { throw "Web app '$Name' was accepted but does not read back after 2.5 minutes. Wait until it shows in the portal, then run the script again to finish." }
    $webConfig = (Invoke-Arm GET "$sitePath/config/web?$WEB_API").properties
    $listed = Invoke-Arm POST "$sitePath/config/appsettings/list?$WEB_API"
    foreach ($setting in @($listed.properties.PSObject.Properties)) { $currentSettings[$setting.Name] = "$($setting.Value)" }
} else {
    Write-Step "Web app '$Name'" 'exists'
}

# The managed identity. A user-assigned identity someone added stays.
if ("$($site.identity.type)" -notmatch 'SystemAssigned') {
    $identity = @{ type = 'SystemAssigned' }
    if ("$($site.identity.type)" -match 'UserAssigned') {
        $identity.type = 'SystemAssigned, UserAssigned'
        $identity.userAssignedIdentities = @{}
        foreach ($id in @($site.identity.userAssignedIdentities.PSObject.Properties.Name)) { $identity.userAssignedIdentities[$id] = @{} }
    }
    Invoke-ArmWrite PATCH "${sitePath}?$WEB_API" -Body @{ identity = $identity } -Description 'turn on the system-assigned managed identity'
    Write-Step 'System-assigned managed identity' 'created'
    # Its principal id exists only now; the closing instructions print it.
    if (-not $WhatIfPreference) { $site = Invoke-Arm GET "${sitePath}?$WEB_API" }
} else {
    Write-Step 'System-assigned managed identity' 'exists'
}

if (-not $site.properties.httpsOnly) {
    Invoke-ArmWrite PATCH "${sitePath}?$WEB_API" -Body @{ properties = @{ httpsOnly = $true } } -Description 'redirect HTTP to HTTPS'
    Write-Step 'HTTPS only' 'updated'
} else {
    Write-Step 'HTTPS only' 'exists'
}

# The pull role, before the image changes: a pull without it fails.
$roleAssigned = $false
if ($useRegistry -and -not $hasPullRole) {
    # Named from scope, identity and role, so a repeated run writes the same assignment.
    # SHA256, not MD5: a FIPS host refuses MD5.
    $assignmentName = [guid]::new([byte[]][System.Security.Cryptography.SHA256]::HashData(
        [System.Text.Encoding]::UTF8.GetBytes("$($acr.id)|$($site.identity.principalId)|$pullRoleId".ToLowerInvariant()))[0..15])
    $roleDescription = "give the web app's identity $pullRoleName on registry '$registryName'"
    try {
        # principalType: a new identity may not have reached every region yet (Learn, PrincipalNotFound).
        Invoke-ArmWrite PUT "$($acr.id)/providers/Microsoft.Authorization/roleAssignments/${assignmentName}?$ROLE_API" -Description $roleDescription -Body @{
            properties = @{
                roleDefinitionId = "/subscriptions/$SubscriptionId/providers/Microsoft.Authorization/roleDefinitions/$pullRoleId"
                principalId      = "$($site.identity.principalId)"
                principalType    = 'ServicePrincipal'
            }
        }
    } catch {
        if ($_.Exception.Message -notmatch 'RoleAssignmentExists') { throw }
    }
    Write-Step "Pull role $pullRoleName on registry '$registryName'" 'created'
    $roleAssigned = $true
}

# Configuration: only what differs is sent. A changed image restarts the web app
# with the new version.
$configChanges = [ordered]@{}
foreach ($key in $targetConfig.Keys) {
    if ("$($webConfig.$key)" -ne "$($targetConfig[$key])") { $configChanges[$key] = $targetConfig[$key] }
}
if ($configChanges.Count) {
    $described = @($configChanges.Keys | ForEach-Object {
        if ($_ -eq 'linuxFxVersion') { "image $($webConfig.linuxFxVersion -replace '^DOCKER\|', '') -> $image" } else { "$_ = $($configChanges[$_])" }
    }) -join ', '
    Invoke-ArmWrite PATCH "$sitePath/config/web?$WEB_API" -Restarts:($configChanges.Contains('linuxFxVersion')) -Body @{ properties = $configChanges } -Description "set $described"
    Write-Step "Configuration: $described" 'updated'
} else {
    Write-Step 'Image, Always On, minimum TLS, HTTP/2, health check' 'exists'
}
# A web app that already runs the registry's image tried its pull without the role: start it again.
if ($roleAssigned -and -not $configChanges.Contains('linuxFxVersion')) {
    Invoke-ArmWrite POST -Restarts "$sitePath/restart?$WEB_API" -Description 'restart the web app, so it pulls with the new role'
    Write-Step 'Web app restarted, to pull with the new role' 'updated'
}

# App settings: the whole set is written back, so it is the current set with the
# script's own keys changed — every other setting survives.
$settingChanges = @($targetSettings.Keys | Where-Object { $currentSettings[$_] -cne $targetSettings[$_] })
if ($settingChanges) {
    # Only the script's own keys can differ, so the preview may show their values, the secret excepted.
    $described = @($settingChanges | ForEach-Object { "$_=$(Format-Setting $_)" }) -join ', '
    Invoke-ArmWrite PUT -Restarts "$sitePath/config/appsettings?$WEB_API" -Body @{ properties = $targetSettings } -Description "set $described"
    Write-Step "App settings: $($settingChanges -join ', ')" 'updated'
} else {
    Write-Step 'App settings' 'exists'
}

# Basic authentication: deployments go through Entra, never through a shared password.
foreach ($kind in 'ftp', 'scm') {
    $policyPath = "$sitePath/basicPublishingCredentialsPolicies/${kind}?$WEB_API"
    if ((Invoke-Arm GET $policyPath).properties.allow) {
        Invoke-ArmWrite PUT $policyPath -Body @{ properties = @{ allow = $false } } -Description "turn off $($kind.ToUpperInvariant()) basic authentication"
        Write-Step "$($kind.ToUpperInvariant()) basic authentication off" 'updated'
    } else {
        Write-Step "$($kind.ToUpperInvariant()) basic authentication off" 'exists'
    }
}

# Container logs to the file system, so the log stream shows why a start failed.
# 3 days is a floor: a longer retention, or 0 (no age limit), stays.
$logs = (Invoke-Arm GET "$sitePath/config/logs?$WEB_API").properties
$fileSystem = $logs.httpLogs.fileSystem
if (-not $fileSystem.enabled -or ($fileSystem.retentionInDays -gt 0 -and $fileSystem.retentionInDays -lt 3)) {
    # The PUT replaces the whole logs configuration: the rest is sent back as read.
    $logs = $logs | ConvertTo-Json -Depth 20 | ConvertFrom-Json -AsHashtable
    if (-not $logs) { $logs = @{} }
    if (-not $logs.httpLogs) { $logs.httpLogs = @{} }
    $logs.httpLogs.fileSystem = @{ enabled = $true; retentionInDays = 3; retentionInMb = $(if ($fileSystem.retentionInMb) { $fileSystem.retentionInMb } else { 35 }) }
    Invoke-ArmWrite PUT "$sitePath/config/logs?$WEB_API" -Body @{ properties = $logs } -Description 'keep container logs 3 days'
    Write-Step 'Container logs, kept 3 days' 'updated'
} else {
    Write-Step 'Container logs, kept at least 3 days' 'exists'
}

if ($site.properties.state -eq 'Stopped') {
    Invoke-ArmWrite POST -Restarts "$sitePath/start?$WEB_API" -Description 'start the web app'
    Write-Step 'Web app started' 'updated'
}

if ($WhatIfPreference) { return }

# ── 6. Does it answer? ───────────────────────────────────────────────────────

$hostName = $site.properties.defaultHostName
$healthUrl = "https://$hostName/api/health"
$minutes = $HEALTH_PROBES * $HEALTH_PROBE_SECONDS / 60
Write-Host "Waiting for $healthUrl to report version $releaseVersion (up to $minutes minutes)…" -ForegroundColor Cyan
# App Service keeps serving the old container while the new one starts, so a 200
# counts only when it names the new version and, after a restarting write, comes
# from a process other than the one that answered before.
$answered = $null
$last = $null
$done = $false
# Bounded by the clock too: a probe that hangs until its timeout must not stretch the wait.
$clock = [System.Diagnostics.Stopwatch]::StartNew()
for ($probe = 1; $probe -le $HEALTH_PROBES -and $clock.Elapsed.TotalMinutes -lt $minutes; $probe++) {
    try {
        $response = Invoke-WebRequest -Uri $healthUrl -SkipHttpErrorCheck -TimeoutSec 15
        if ($response.StatusCode -eq 200) {
            $health = $response.Content | ConvertFrom-Json
            $answered = "$($health.version)"
            $restarted = -not $script:restartPending -or -not $startedBefore -or "$($health.startedAt)" -ne $startedBefore
            if ($answered -eq $releaseVersion -and $restarted) { $done = $true; break }
        } else { $last = "HTTP $($response.StatusCode)" }
    } catch { $last = $_.Exception.Message }   # not listening yet, or not JSON: the next probe asks again
    Start-Sleep -Seconds $HEALTH_PROBE_SECONDS
}
if (-not $done) {
    $seen = if ($answered -eq $releaseVersion) { 'still answers from the process that ran before the change' }
            elseif ($answered) { "still answers with version $answered" }
            else { "gave no IDemFlow answer (last: $last)" }
    # A refused or unreachable probe is not a failed container: say so before the rollback hint.
    $network = if (-not $answered) {
        "A 401, a 403, a sign-in page or a network error comes from access restrictions, App Service authentication, " +
        "a private endpoint or this machine's network, not from the container: check those first. "
    }
    throw ("$healthUrl $seen after $minutes minutes. Every setting is in place. $network" +
        "The log stream shows why the new container does not start (portal: the web app -> Log stream). " +
        "To go back to an earlier release, run this script again with its -Version.")
}
Write-Step "$healthUrl answers with version $releaseVersion" 'exists'

# ── 7. What the admin still has to do ────────────────────────────────────────

if ($hostName -ne "$Name.azurewebsites.net") {
    Write-Step ("The web app's address is $hostName, not $Name.azurewebsites.net: register https://$hostName as redirect URI (step 1 below), " +
        "and remove https://$Name.azurewebsites.net (and its /me) from the app registrations if you registered it: this web app does not own that address.") 'warn'
}
# An app registration handed to the web app is the backend identity; the identity script sets up that one.
$backendAppId = "$($targetSettings['BACKEND_CLIENT_ID'])"
$backendIdentity = if ($backendAppId) { "-IdentityId $backendAppId" } elseif ($crossTenant) { '-CreateNew' } else { "-IdentityId $($site.identity.principalId)" }
$authMode = if ($backendAppId) { "`n    In Settings -> Notifications & Communication -> Sending pick App Registration: the web app holds its id$(if ($targetSettings['BACKEND_CLIENT_SECRET']) { ' and secret' })." }
Write-Host @"

IDemFlow $Version runs at https://$hostName

Next steps
 1. Sign-in: https://$hostName must be a redirect URI of the IDemFlow app. If you
    passed another one to Initialize-IdemFlowApp.ps1, run it again with
    -TenantId $($targetSettings['ENTRA_TENANT_ID']) -RedirectUri https://$hostName (existing URIs stay;
    add the -Owner you passed it, if any).
 2. Backend identity for scheduled jobs; it prints what to set in IDemFlow's Settings
    afterwards:
    pwsh -File scripts/Initialize-IdemFlowBackendIdentity.ps1 -TenantId $($targetSettings['ENTRA_TENANT_ID']) ``
         $backendIdentity -SenderMailbox <mailbox IDemFlow sends as>$authMode
Full walkthrough: docs/setup/azure-app-service.md

"@

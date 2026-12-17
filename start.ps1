# Run from Windows PowerShell 5.1 or PowerShell 7. No host Node installation needed.
[CmdletBinding()]
param(
    [ValidateSet('Auto','ADC','Key','Local')] [string]$Auth = 'Auto',
    [string]$Project,
    [string]$AdcFile,
    [ValidateRange(1,65535)] [int]$Port,
    [switch]$Check,
    [switch]$Stop,
    [switch]$NoOpen
)
$ErrorActionPreference = 'Stop'
$previousEnv = @{}
function Set-LaunchVariable([string]$Name, [string]$Value) {
    if (!$previousEnv.ContainsKey($Name)) {
        $previousEnv[$Name] = [Environment]::GetEnvironmentVariable($Name)
    }
    [Environment]::SetEnvironmentVariable($Name, $Value)
}
function Invoke-NuShopDocker {
    & docker @args
    if ($LASTEXITCODE -ne 0) { throw 'Docker command failed. Check Docker Engine, Compose v2 and the output above.' }
}
Push-Location $PSScriptRoot
try {
    if (!(Get-Command docker -ErrorAction SilentlyContinue)) { throw 'Install Docker Desktop or Docker Engine with Compose v2 first.' }
    $compose = @('compose','-f','compose.yaml')
    Invoke-NuShopDocker compose version
    if ($Stop) { Invoke-NuShopDocker @compose down; return }
    if (!(Test-Path -LiteralPath '.env') -and !$Check) {
        [IO.File]::Copy((Join-Path $PSScriptRoot '.env.example'), (Join-Path $PSScriptRoot '.env'))
    }
    if ($Port) { Set-LaunchVariable PORT "$Port" }
    if ($Project) { Set-LaunchVariable GOOGLE_CLOUD_PROJECT $Project }
    # Let Compose handle quoting and precedence. Never print the resolved configuration.
    $model = (Invoke-NuShopDocker @compose config --format json | Out-String) | ConvertFrom-Json
    $vars = $model.services.nushop.environment
    $portNumber = [int]$model.services.nushop.ports[0].published
    if ($Auth -eq 'Auto') {
        if ($vars.GEMINI_API_KEY) { $Auth = 'Key' }
        elseif ($vars.GOOGLE_CLOUD_PROJECT) { $Auth = 'ADC' }
        else { $Auth = 'Local' }
    }
    if ($Auth -eq 'ADC') {
        if (!$vars.GOOGLE_CLOUD_PROJECT) { throw 'Supply -Project YOUR_PROJECT_ID or set GOOGLE_CLOUD_PROJECT in .env.' }
        if (!$AdcFile) { $AdcFile = $env:NUSHOP_ADC_FILE }
        if (!$AdcFile) {
            $base = if ($env:CLOUDSDK_CONFIG) { $env:CLOUDSDK_CONFIG }
                    elseif ($env:APPDATA) { Join-Path $env:APPDATA 'gcloud' }
                    else { Join-Path $HOME '.config/gcloud' }
            $AdcFile = Join-Path $base 'application_default_credentials.json'
        }
        if (!(Test-Path -LiteralPath $AdcFile -PathType Leaf)) {
            throw 'ADC file missing. Run gcloud auth application-default login or specify -AdcFile.'
        }
        Set-LaunchVariable NUSHOP_ADC_FILE (Resolve-Path -LiteralPath $AdcFile).Path
        $compose += @('-f','compose.adc.yaml')
    } elseif ($Auth -eq 'Key' -and !$vars.GEMINI_API_KEY) {
        throw 'Set GEMINI_API_KEY in .env before running -Auth Key.'
    } elseif ($Auth -eq 'Local') {
        # Whitespace survives Windows PowerShell environment handling and auth() trims it.
        Set-LaunchVariable GOOGLE_CLOUD_PROJECT ' '
        Set-LaunchVariable GEMINI_API_KEY ' '
        Set-LaunchVariable HELP_RETRIEVAL_MODE 'full'
        Write-Host 'Local demo only. Try the exact title: Loom & Co Sequin Maxi Dress'
    }
    Invoke-NuShopDocker @compose config --quiet
    Write-Host "Compose validated. Mode $Auth. Host port $portNumber."
    if ($Check) { return }
    Invoke-NuShopDocker info --format '{{.OSType}}'
    Invoke-NuShopDocker @compose up --build --detach --wait --wait-timeout 120
    $url = "http://127.0.0.1:$portNumber"
    if ((Invoke-RestMethod "$url/health" -TimeoutSec 10).status -ne 'ok') { throw 'Health check failed.' }
    $html = Invoke-WebRequest $url -UseBasicParsing -TimeoutSec 10
    if ($html.Content -notmatch '/assets/app.js') { throw 'React entry page missing.' }
    foreach ($asset in 'app.js','app.css') {
        $null = Invoke-WebRequest "$url/assets/$asset" -UseBasicParsing -TimeoutSec 10
    }
    Write-Host "NuShop is ready at $url. Stop with ./start.ps1 -Stop"
    if (!$NoOpen) {
        try {
            if ($env:OS -eq 'Windows_NT') { Start-Process $url }
            elseif ($IsMacOS) { & open $url }
            elseif (Get-Command xdg-open -ErrorAction SilentlyContinue) { & xdg-open $url }
        } catch { Write-Warning "Open $url in a browser." }
    }
} finally {
    foreach ($name in $previousEnv.Keys) { [Environment]::SetEnvironmentVariable($name, $previousEnv[$name]) }
    Pop-Location
}

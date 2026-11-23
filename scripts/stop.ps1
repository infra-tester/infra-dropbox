# Gracefully stop Infra Dropbox using its token-authenticated loopback endpoint.
# Never force-terminates a process.

$ErrorActionPreference = 'Stop'

function Test-PortListening {
    param([int]$Port)

    $connections = @(Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue)
    return $connections.Count -gt 0
}

function Write-Header {
    param([string]$Action)

    Write-Host ''
    Write-Host "Infra Dropbox - $Action" -ForegroundColor Cyan
}

function Write-Status {
    param(
        [ValidateSet('INFO', 'SUCCESS', 'WARNING', 'ERROR')]
        [string]$Level,
        [string]$Message
    )

    $color = switch ($Level) {
        'INFO' { 'Cyan' }
        'SUCCESS' { 'Green' }
        'WARNING' { 'Yellow' }
        'ERROR' { 'Red' }
    }

    Write-Host ('  {0,-10}' -f "[$Level]") -NoNewline -ForegroundColor $color
    Write-Host $Message
}

function Write-Label {
    param(
        [string]$Label,
        [string]$Value,
        [string]$Color = 'Gray'
    )

    Write-Host ('  {0,-22}' -f "${Label}:") -NoNewline -ForegroundColor DarkGray
    Write-Host $Value -ForegroundColor $Color
}

$projectRoot = Split-Path -Parent $PSScriptRoot
$port = 5000
$shutdownUri = "http://127.0.0.1:$port/__idb_shutdown"

Write-Header 'Stop'
Write-Label 'Project' $projectRoot
Write-Label 'Port' $port

if ([string]::IsNullOrEmpty($env:LOCALAPPDATA)) {
    Write-Status ERROR 'LOCALAPPDATA is not set; cannot locate the Infra Dropbox shutdown token.'
    Write-Host ''
    exit 1
}

$stateDir = Join-Path $env:LOCALAPPDATA 'InfraDropbox'
$tokenPath = Join-Path $stateDir 'shutdown.token'
$lockPath = Join-Path $stateDir 'server.lock'
$stderrPath = Join-Path $stateDir 'server-error.log'

Write-Label 'State dir' $stateDir

if (-not (Test-PortListening -Port $port)) {
    if ((Test-Path -LiteralPath $tokenPath) -or (Test-Path -LiteralPath $lockPath)) {
        $staleFiles = @()
        if (Test-Path -LiteralPath $lockPath) { $staleFiles += 'server.lock' }
        if (Test-Path -LiteralPath $tokenPath) { $staleFiles += 'shutdown.token' }
        Write-Status WARNING "Port $port is not listening; found stale control files. Nothing was stopped."
        Write-Label 'Stale files' ($staleFiles -join ', ')
    } else {
        Write-Status WARNING "Service is not running; port $port is not listening. Nothing was stopped."
    }
    Write-Host ''
    exit 0
}

if (-not (Test-Path -LiteralPath $tokenPath -PathType Leaf)) {
    Write-Status ERROR 'Port is in use but no shutdown token exists. Refusing to contact an unknown service.'
    Write-Label 'Expected token' $tokenPath 'Red'
    Write-Host ''
    exit 1
}

$token = (Get-Content -LiteralPath $tokenPath -Raw).Trim()
if ([string]::IsNullOrEmpty($token)) {
    Write-Status ERROR 'Shutdown token is empty. Refusing to contact the service.'
    Write-Label 'Token file' $tokenPath
    Write-Host ''
    exit 1
}

# Prefer the process that actually owns the listening socket; server.pid can be stale.
$listeners = @(Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue)
$serverProcessId = 0
if ($listeners.Count -gt 0 -and $listeners[0].OwningProcess -gt 0) {
    $serverProcessId = [int]$listeners[0].OwningProcess
}

if ($serverProcessId -gt 0) {
    Write-Label 'Process ID' $serverProcessId
}
Write-Status INFO 'Sending a graceful shutdown request; waiting up to 30 seconds for exit.'

$requested = $false
try {
    $response = Invoke-WebRequest -Uri $shutdownUri -Method Post `
        -Headers @{ 'X-IDB-Shutdown-Token' = $token } `
        -TimeoutSec 5 -UseBasicParsing
    $statusCode = [int]$response.StatusCode
    if ($statusCode -eq 202) {
        $requested = $true
        Write-Status SUCCESS "Shutdown accepted (HTTP $statusCode). Waiting for the service to exit."
    } else {
        Write-Status WARNING "Unexpected shutdown response: HTTP $statusCode."
    }
} catch [System.Net.WebException] {
    $webResponse = $_.Exception.Response
    if ($null -ne $webResponse) {
        $statusCode = [int]$webResponse.StatusCode
        switch ($statusCode) {
            403 {
                Write-Status ERROR 'Shutdown token rejected (stale token or wrong service). Nothing was stopped.'
                Write-Host ''
                exit 1
            }
            405 {
                Write-Status WARNING "Method rejected (HTTP $statusCode); the service may already be stopping."
                $requested = $true
            }
            503 {
                Write-Status WARNING "Service reports it is already stopping (HTTP $statusCode)."
                $requested = $true
            }
            default {
                Write-Status ERROR "Shutdown request failed with HTTP $statusCode."
                Write-Host ''
                exit 1
            }
        }
    } else {
        Write-Status WARNING 'Server closed before acknowledging. Checking whether it exited.'
        $requested = $true
    }
} catch {
    Write-Status ERROR "Shutdown request failed: $($_.Exception.Message)"
    Write-Host ''
    exit 1
}

if (-not $requested) {
    Write-Host ''
    exit 1
}

$deadline = (Get-Date).AddSeconds(30)
$stopped = $false
while ((Get-Date) -lt $deadline) {
    $processAlive = $false
    if ($serverProcessId -gt 0) {
        $processAlive = $null -ne (Get-Process -Id $serverProcessId -ErrorAction SilentlyContinue)
    }
    if (-not $processAlive -and -not (Test-PortListening -Port $port)) {
        $stopped = $true
        break
    }
    Start-Sleep -Milliseconds 250
}

if (-not $stopped) {
    Write-Status ERROR 'Service is still running after 30 seconds. No force-kill was attempted.'
    Write-Label 'stderr log' $stderrPath 'Red'
    Write-Host ''
    exit 1
}

$tokenState = if (Test-Path -LiteralPath $tokenPath) { 'still present' } else { 'removed' }
$lockState = if (Test-Path -LiteralPath $lockPath) { 'released (file remains)' } else { 'removed' }
Write-Status SUCCESS 'Service stopped.'
Write-Label 'Token' $tokenState
Write-Label 'Lock' $lockState
Write-Host ''

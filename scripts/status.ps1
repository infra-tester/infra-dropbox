# Report Infra Dropbox service state. Read-only: no process or file changes.
# Shared with start.ps1/stop.ps1: port 5000 and these state/log paths.

$ErrorActionPreference = 'Stop'

function Test-LockHeld {
    param([string]$Path)

    if (-not (Test-Path -LiteralPath $Path -PathType Leaf)) {
        return $false
    }

    # The server keeps server.lock open (and byte-range locked) for its lifetime.
    # Requesting no sharing at all fails while that handle is open.
    try {
        $stream = [System.IO.File]::Open(
            $Path,
            [System.IO.FileMode]::Open,
            [System.IO.FileAccess]::ReadWrite,
            [System.IO.FileShare]::None
        )
        $stream.Dispose()
        return $false
    } catch [System.IO.IOException] {
        return $true
    }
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

if ([string]::IsNullOrEmpty($env:LOCALAPPDATA)) {
    Write-Header 'Status'
    Write-Status ERROR 'LOCALAPPDATA is not set; cannot locate the Infra Dropbox state directory.'
    Write-Host ''
    exit 1
}

Write-Header 'Status'
Write-Label 'Project' $projectRoot

$stateDir = Join-Path $env:LOCALAPPDATA 'InfraDropbox'
$lockPath = Join-Path $stateDir 'server.lock'
$tokenPath = Join-Path $stateDir 'shutdown.token'
$stdoutPath = Join-Path $stateDir 'server.log'
$stderrPath = Join-Path $stateDir 'server-error.log'

$listeners = @(Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue)
$listening = $listeners.Count -gt 0
$lockHeld = Test-LockHeld -Path $lockPath
$tokenPresent = Test-Path -LiteralPath $tokenPath -PathType Leaf

if ($listening) {
    $serviceText = "RUNNING (port $port listening)"
    $serviceColor = 'Green'
} elseif ((Test-Path -LiteralPath $lockPath) -or $tokenPresent) {
    $serviceText = "STOPPED (stale control files)"
    $serviceColor = 'Yellow'
} else {
    $serviceText = "STOPPED (port $port closed)"
    $serviceColor = 'Yellow'
}

$urlText = 'not available (service stopped)'
$urlColor = 'DarkGray'
if ($listening) {
    try {
        $network = Invoke-RestMethod -Uri "http://127.0.0.1:$port/api/network" -TimeoutSec 3
        $urls = @($network.urls)
        if ($urls.Count -gt 0) {
            $urlText = $urls -join ' | '
            $urlColor = 'Cyan'
        } else {
            $urlText = 'none detected'
            $urlColor = 'Yellow'
        }
    } catch {
        $urlText = "unavailable: $($_.Exception.Message)"
        $urlColor = 'Yellow'
    }
}

$adminSet = -not [string]::IsNullOrEmpty($env:ADMIN_PASSWORD)
$webhookSet = -not [string]::IsNullOrEmpty($env:SMS_WEBHOOK_SECRET)
$tokenColor = if ($tokenPresent) { 'Green' } elseif ($listening) { 'Yellow' } else { 'DarkGray' }

Write-Label 'Service' $serviceText $serviceColor
Write-Label 'Port' $(if ($listening) { "$port (listening)" } else { "$port (not listening)" }) $(if ($listening) { 'Green' } else { 'Yellow' })
if ($listening) {
    $listenerProcessIds = @($listeners | Select-Object -ExpandProperty OwningProcess -Unique)
    if ($listenerProcessIds.Count -gt 0) {
        Write-Label 'Process IDs' ($listenerProcessIds -join ', ')
    }
}
Write-Label 'Lock' $(if ($lockHeld) { 'held' } else { 'not held' }) $(if ($lockHeld) { 'Green' } else { 'DarkGray' })
Write-Label 'Token' $(if ($tokenPresent) { 'present' } else { 'absent' }) $tokenColor
Write-Label 'URLs' $urlText $urlColor
Write-Label 'State dir' $stateDir
Write-Label 'stdout log' $stdoutPath
Write-Label 'stderr log' $stderrPath
Write-Label 'ADMIN_PASSWORD' $(if ($adminSet) { 'set' } else { 'not set' }) $(if ($adminSet) { 'Green' } else { 'Yellow' })
Write-Label 'SMS_WEBHOOK_SECRET' $(if ($webhookSet) { 'set' } else { 'not set' }) $(if ($webhookSet) { 'Green' } else { 'Yellow' })
Write-Host ''

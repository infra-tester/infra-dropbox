# Start Infra Dropbox detached. Reuses the server's lock, token and state dir.

$ErrorActionPreference = 'Stop'

function Test-PortListening {
    param([int]$Port)

    $connections = @(Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue)
    return $connections.Count -gt 0
}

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

Write-Header 'Start'
Write-Label 'Project' $projectRoot

if ([string]::IsNullOrEmpty($env:LOCALAPPDATA)) {
    Write-Status ERROR 'LOCALAPPDATA is not set; cannot locate the Infra Dropbox state directory.'
    Write-Host ''
    exit 1
}

$stateDir = Join-Path $env:LOCALAPPDATA 'InfraDropbox'
$lockPath = Join-Path $stateDir 'server.lock'
$stdoutPath = Join-Path $stateDir 'server.log'
$stderrPath = Join-Path $stateDir 'server-error.log'

Write-Label 'Port' $port
Write-Label 'State dir' $stateDir

$portListening = Test-PortListening -Port $port
$lockHeld = Test-LockHeld -Path $lockPath
if ($portListening -or $lockHeld) {
    Write-Status ERROR 'Already running; no second instance started.'
    if ($portListening) {
        Write-Label 'Port' "$port is listening"
    }
    if ($lockHeld) {
        Write-Label 'Lock' 'held'
    }
    Write-Label 'Next step' 'idb stop'
    Write-Host ''
    exit 1
}

# setx stores user variables in HKCU\Environment; a stale terminal may not have
# them in its process environment, so copy the persisted values into this child.
foreach ($name in @('ADMIN_PASSWORD', 'SMS_WEBHOOK_SECRET')) {
    $userValue = [Environment]::GetEnvironmentVariable($name, 'User')
    if ($null -ne $userValue) {
        [Environment]::SetEnvironmentVariable($name, $userValue, 'Process')
    }
}

try {
    New-Item -ItemType Directory -Force -Path $stateDir | Out-Null
} catch {
    Write-Status ERROR "Could not create the state directory: $($_.Exception.Message)"
    Write-Label 'State dir' $stateDir
    Write-Host ''
    exit 1
}

$python = Join-Path $projectRoot '.venv\Scripts\python.exe'
if (-not (Test-Path -LiteralPath $python -PathType Leaf)) {
    $python = 'python'
}

Write-Status INFO 'Launching the service.'
Write-Label 'Command' "$python run.py"
Write-Label 'Working dir' $projectRoot
Write-Label 'stdout log' $stdoutPath
Write-Label 'stderr log' $stderrPath
try {
    $process = Start-Process -FilePath $python -ArgumentList 'run.py' `
        -WorkingDirectory $projectRoot `
        -RedirectStandardOutput $stdoutPath -RedirectStandardError $stderrPath `
        -WindowStyle Hidden -PassThru -ErrorAction Stop
} catch {
    Write-Status ERROR "Failed to launch the service: $($_.Exception.Message)"
    Write-Label 'Executable' $python
    Write-Host ''
    exit 1
}

$deadline = (Get-Date).AddSeconds(15)
$listening = $false
while ((Get-Date) -lt $deadline) {
    if (Test-PortListening -Port $port) {
        $listening = $true
        break
    }
    $process.Refresh()
    if ($process.HasExited) {
        break
    }
    Start-Sleep -Milliseconds 250
}

if ($listening) {
    Write-Status SUCCESS 'Service started and is accepting connections.'
    Write-Label 'Process ID' $process.Id
    Write-Label 'Port' "$port (listening)"
    Write-Label 'Next step' 'idb status'
    Write-Host ''
    exit 0
}

$process.Refresh()
if ($process.HasExited) {
    Write-Status ERROR "Launcher exited with code $($process.ExitCode) before the service became ready."
} else {
    Write-Status ERROR "Service did not become ready within 15 seconds; port $port is not listening."
    Write-Label 'Process ID' $process.Id
}
Write-Label 'stderr log' $stderrPath 'Red'
Write-Host ''
exit 1

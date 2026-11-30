param(
    [string]$AppPath,
    [switch]$Repair
)

# ASCII-only for Windows PowerShell 5.1. Default mode only inspects the bundled
# sandbox; -Repair is explicit and refuses to run while Cyrene is still open.
$ErrorActionPreference = 'Stop'

function Write-Result($Value) {
    $Value | ConvertTo-Json -Compress -Depth 5
}

function Invoke-SandboxBinary([string]$Executable, [string]$Action, [int]$TimeoutMs) {
    $info = New-Object System.Diagnostics.ProcessStartInfo
    $info.FileName = $Executable
    $info.Arguments = '--srt-win ' + $Action
    $info.UseShellExecute = $false
    $info.CreateNoWindow = $true
    $info.WindowStyle = [System.Diagnostics.ProcessWindowStyle]::Hidden
    $info.RedirectStandardOutput = $true
    $info.RedirectStandardError = $true
    $process = New-Object System.Diagnostics.Process
    $process.StartInfo = $info
    try {
        if (-not $process.Start()) { throw 'sandbox_process_start_failed' }
        $stdoutTask = $process.StandardOutput.ReadToEndAsync()
        $stderrTask = $process.StandardError.ReadToEndAsync()
        if (-not $process.WaitForExit($TimeoutMs)) {
            $process.Kill()
            throw 'sandbox_process_timeout'
        }
        $output = $stdoutTask.GetAwaiter().GetResult()
        $diagnostic = $stderrTask.GetAwaiter().GetResult()
        # Do not print arbitrary native output, account SIDs, paths or credentials.
        $code = $null
        if ($diagnostic -match '\b(?:code|error)[=: ]+([a-z][a-z0-9_]{2,60})\b') { $code = $Matches[1] }
        return @{ exitCode = $process.ExitCode; output = $output; code = $code }
    } finally {
        $process.Dispose()
    }
}

try {
    $running = @(Get-Process -Name 'Cyrene' -ErrorAction SilentlyContinue)
    if (-not $AppPath) {
        foreach ($item in $running) {
            if ($item.Path) { $AppPath = $item.Path; break }
        }
    }
    if (-not $AppPath) {
        Write-Result @{ stage = 'locate'; result = 'app_path_required'; hint = 'Run while Cyrene is open, or pass -AppPath with the installed Cyrene.exe path.' }
        exit 2
    }
    $appItem = Get-Item -LiteralPath $AppPath
    $appDirectory = if ($appItem.PSIsContainer) { $appItem.FullName } else { $appItem.DirectoryName }
    $appExe = Join-Path $appDirectory 'Cyrene.exe'
    $binary = Join-Path $appDirectory 'resources\app.asar.unpacked\node_modules\@anthropic-ai\sandbox-runtime\vendor\srt-win\x64\srt-win.exe'
    if (-not (Test-Path -LiteralPath $binary -PathType Leaf)) {
        Write-Result @{ stage = 'locate'; result = 'sandbox_binary_missing' }
        exit 2
    }
    $version = if (Test-Path -LiteralPath $appExe -PathType Leaf) { (Get-Item -LiteralPath $appExe).VersionInfo.ProductVersion } else { $null }
    Write-Result @{ stage = 'runtime'; fileVersion = $version; binaryPresent = $true; environmentDisabled = ($env:CYRENE_SRT -eq '0' -or $env:CYRENE_SRT -eq 'false'); repairRequested = [bool]$Repair }
    if ($Repair) {
        if ($running.Count -gt 0) {
            Write-Result @{ stage = 'install'; result = 'app_running'; hint = 'Exit Cyrene from the system tray first, then retry with -AppPath and -Repair.' }
            exit 2
        }
        $install = Invoke-SandboxBinary $binary 'install' 600000
        if ($install.exitCode -ne 0) {
            $result = if ($install.exitCode -eq 10) { 'cancelled' } else { 'install_failed' }
            Write-Result @{ stage = 'install'; result = $result; exitCode = $install.exitCode; code = $install.code }
            exit 1
        }
        Write-Result @{ stage = 'install'; result = 'completed' }
    }
    $status = Invoke-SandboxBinary $binary 'status' 20000
    if ($status.exitCode -ne 0) {
        Write-Result @{ stage = 'status'; result = 'probe_failed'; exitCode = $status.exitCode; code = $status.code }
        exit 1
    }
    $state = $status.output | ConvertFrom-Json
    Write-Result @{
        stage = 'status'
        userProvisioned = [bool]$state.user.user.exists
        credentialsPresent = [bool]$state.user.cred_present
        groupExists = [bool]$state.user.user.group_exists
        inSandboxGroup = [bool]$state.user.user.in_sandbox_group
        networkFilter = [string]$state.wfp.state
        note = 'cannot-read is normal without elevation; workspace initialization still verifies the network fence and directory permissions.'
    }
} catch {
    Write-Result @{ stage = 'diagnostic'; result = 'failed'; exceptionType = $_.Exception.GetType().Name }
    exit 1
}

param([string]$AppPath)

# Repair only the bundled helper file's RX permission for the existing sandbox
# account. No recursive grants, service changes or account installation.
$ErrorActionPreference = 'Stop'
function Report($Value) { $Value | ConvertTo-Json -Compress -Depth 5 }
try {
    if (-not $AppPath) {
        foreach ($item in @(Get-Process -Name 'Cyrene' -ErrorAction SilentlyContinue)) {
            if ($item.Path) { $AppPath = $item.Path; break }
        }
    }
    if (-not $AppPath) { Report @{ stage = 'locate'; result = 'app_path_required' }; exit 2 }
    $appItem = Get-Item -LiteralPath $AppPath
    $directory = if ($appItem.PSIsContainer) { $appItem.FullName } else { $appItem.DirectoryName }
    $binary = Join-Path $directory 'resources\app.asar.unpacked\node_modules\@anthropic-ai\sandbox-runtime\vendor\srt-win\x64\srt-win.exe'
    if (-not (Test-Path -LiteralPath $binary -PathType Leaf)) { Report @{ stage = 'locate'; result = 'binary_missing' }; exit 2 }
    $nativeOutput = & $binary --srt-win status 2>$null
    if ($LASTEXITCODE -ne 0) { Report @{ stage = 'status'; result = 'probe_failed' }; exit 1 }
    $state = ($nativeOutput | Out-String) | ConvertFrom-Json
    $sidText = [string]$state.user.user.sid
    if (-not $state.user.user.exists -or -not $state.user.cred_present -or $sidText -notmatch '^S-1-5-21-\d+-\d+-\d+-\d+$') {
        Report @{ stage = 'status'; result = 'sandbox_account_not_ready' }; exit 1
    }
    $acl = Get-Acl -LiteralPath $binary
    $backup = Join-Path $PSScriptRoot ('sandbox-executable-acl-' + [Guid]::NewGuid().ToString('N') + '.json')
    @{ path = $binary; sddl = $acl.Sddl } | ConvertTo-Json -Depth 3 | Set-Content -LiteralPath $backup -Encoding UTF8
    $identity = New-Object System.Security.Principal.SecurityIdentifier($sidText)
    $rule = New-Object System.Security.AccessControl.FileSystemAccessRule($identity, [System.Security.AccessControl.FileSystemRights]::ReadAndExecute, [System.Security.AccessControl.AccessControlType]::Allow)
    $acl.AddAccessRule($rule)
    Set-Acl -LiteralPath $binary -AclObject $acl
    Report @{ stage = 'helper-permission'; result = 'granted'; scope = 'one-executable-file'; rights = 'ReadAndExecute'; backup = [System.IO.Path]::GetFileName($backup) }
    & (Join-Path $PSScriptRoot 'windows-sandbox-access.ps1') -AppPath $AppPath
} catch {
    Report @{ stage = 'helper-permission'; result = 'failed'; exceptionType = $_.Exception.GetType().Name }
    exit 1
}

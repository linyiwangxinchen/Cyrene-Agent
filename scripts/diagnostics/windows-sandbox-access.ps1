param([string]$AppPath)

# No installation, service changes or file/directory ACL changes. Runs the
# helper's local egress probe (which may initialize its Windows logon session)
# and reports executable ACL entries, never credentials.
$ErrorActionPreference = 'Stop'
function Report($Value) { $Value | ConvertTo-Json -Compress -Depth 6 }
function Run-Helper([string]$Executable, [string]$Arguments, [string]$Directory) {
    $info = New-Object System.Diagnostics.ProcessStartInfo
    $info.FileName = $Executable
    $info.Arguments = '--srt-win ' + $Arguments
    $info.WorkingDirectory = $Directory
    $info.UseShellExecute = $false
    $info.CreateNoWindow = $true
    $info.WindowStyle = [System.Diagnostics.ProcessWindowStyle]::Hidden
    $info.RedirectStandardOutput = $true
    $info.RedirectStandardError = $true
    $process = New-Object System.Diagnostics.Process
    $process.StartInfo = $info
    try {
        if (-not $process.Start()) { throw 'helper_start_failed' }
        $stdoutTask = $process.StandardOutput.ReadToEndAsync()
        $stderrTask = $process.StandardError.ReadToEndAsync()
        if (-not $process.WaitForExit(35000)) {
            $process.Kill()
            return @{ exitCode = -1; timedOut = $true; output = ''; accessDenied = $false; logonFailure = $false }
        }
        $output = $stdoutTask.GetAwaiter().GetResult()
        $errorText = $stderrTask.GetAwaiter().GetResult()
        return @{ exitCode = $process.ExitCode; output = $output; timedOut = $false
            accessDenied = ($errorText -match '0x80070005')
            logonFailure = ($errorText -match 'CreateProcessWithLogonW') }
    } finally { $process.Dispose() }
}
function Report-Acl([string]$Target, [string]$Label, [hashtable]$Principals) {
    try {
        $acl = Get-Acl -LiteralPath $Target
        $rules = @()
        foreach ($rule in $acl.GetAccessRules($true, $true, [System.Security.Principal.SecurityIdentifier])) {
            $sid = $rule.IdentityReference.Value
            if ($Principals.ContainsKey($sid)) {
                $rules += @{ principal = $Principals[$sid]; type = [string]$rule.AccessControlType
                    rights = [string]$rule.FileSystemRights; inherited = [bool]$rule.IsInherited }
            }
        }
        Report @{ stage = 'acl'; target = $Label; protected = [bool]$acl.AreAccessRulesProtected; rules = @($rules) }
    } catch { Report @{ stage = 'acl'; target = $Label; result = 'unreadable' } }
}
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
    $systemDirectory = [Environment]::GetFolderPath('System')
    $service = Get-Service -Name seclogon
    Report @{ stage = 'runtime'; applicationDirectory = $directory; secondaryLogon = [string]$service.Status; serviceStartup = [string]$service.StartType }
    $status = Run-Helper $binary 'status' $systemDirectory
    if ($status.exitCode -ne 0) { Report @{ stage = 'status'; result = 'failed'; exitCode = $status.exitCode }; exit 1 }
    $raw = $status.output | ConvertFrom-Json
    $principals = @{ 'S-1-1-0' = 'Everyone'; 'S-1-5-11' = 'Authenticated Users' }
    if ($raw.user.user.in_builtin_users) { $principals['S-1-5-32-545'] = 'Builtin Users' }
    if ($raw.user.user.sid) { $principals[[string]$raw.user.user.sid] = 'Sandbox User' }
    if ($raw.user.user.group_sid -and $raw.user.user.in_sandbox_group) { $principals[[string]$raw.user.user.group_sid] = 'Sandbox Group' }
    Report-Acl $binary 'sandbox-executable' $principals
    Report-Acl $directory 'application-directory' $principals
    Report-Acl (Split-Path -Parent $binary) 'sandbox-binary-directory' $principals
    if (-not $raw.user.user.exists -or -not $raw.user.cred_present) {
        Report @{ stage = 'probe'; result = 'skipped_missing_account_or_credentials' }
        exit 0
    }
    foreach ($probe in @(@{ name = 'system-directory'; path = $systemDirectory }, @{ name = 'application-directory'; path = $directory })) {
        $listener = $null
        try {
            for ($attempt = 0; $attempt -lt 6; $attempt++) {
                $listener = [System.Net.Sockets.TcpListener]::new([System.Net.IPAddress]::Loopback, 0)
                $listener.Start()
                $port = $listener.LocalEndpoint.Port
                if ($port -lt 60080 -or $port -gt 60089) { break }
                $listener.Stop(); $listener = $null
            }
            if (-not $listener) { throw 'probe_listener_unavailable' }
            $result = Run-Helper $binary ('wfp verify --target 127.0.0.1:' + $port) $probe.path
            $egress = $null
            try { $egress = ($result.output | ConvertFrom-Json).egress_probe } catch { }
            Report @{ stage = 'egress-probe'; cwd = $probe.name; exitCode = $result.exitCode
                accessDenied = $result.accessDenied; logonFailure = $result.logonFailure
                timedOut = $result.timedOut; outcome = $egress }
        } finally { if ($listener) { $listener.Stop() } }
    }
} catch {
    Report @{ stage = 'diagnostic'; result = 'failed'; exceptionType = $_.Exception.GetType().Name }
    exit 1
}

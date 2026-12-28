import { execFile } from "node:child_process";
import { win32 as path } from "node:path";
import { promisify } from "node:util";

// The query is fixed. Neither shortcut contents nor model text are executable
// PowerShell. Read only machine registrations, never UninstallString, commands,
// protocol handlers, network volumes or arbitrary directories.
const probe = String.raw`
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
$query = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($env:CYRENE_NAME_QUERY)) | ConvertFrom-Json
$names = @($query.names)
$candidates = @{}
$fixed = @([IO.DriveInfo]::GetDrives() | Where-Object { $_.DriveType -eq 'Fixed' } | ForEach-Object { $_.Name })
function Test-LocalEntry([string]$file) {
  if ($file -notmatch '^[a-z]:\\[^:*?"<>|/]+$' -or $file -match '\\\.{1,2}(\\|$)' -or
      $fixed -notcontains $file.Substring(0,3) -or $file.StartsWith($env:SystemRoot + '\',[StringComparison]::OrdinalIgnoreCase)) { return $false }
  try {
    $p = $file.Substring(0,3)
    foreach ($part in $file.Substring(3).Split('\')) {
      if (!$part -or $part -match '[ .]$') { return $false }
      $p = [IO.Path]::Combine($p, $part)
      if ([IO.File]::GetAttributes($p) -band [IO.FileAttributes]::ReparsePoint) { return $false }
    }
    return $true
  } catch { return $false }
}
function Add-ProgramCandidate([string]$file, [bool]$registered) {
  if ($file -notmatch '\.exe$' -or $candidates.Count -ge 64 -or !(Test-LocalEntry $file)) { return }
  $candidates[$file] = $registered -or $candidates[$file]
}
foreach ($file in $query.links) { Add-ProgramCandidate $file $false }
foreach ($root in @('SOFTWARE\Microsoft\Windows\CurrentVersion','SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion')) {
  foreach ($name in $names) {
    $file = [Microsoft.Win32.Registry]::GetValue("HKEY_LOCAL_MACHINE\$root\App Paths\$name.exe",'',$null)
    if ($file) { Add-ProgramCandidate $file.Trim('"') $true }
  }
  $base = [Microsoft.Win32.Registry]::LocalMachine.OpenSubKey("$root\Uninstall")
  if (!$base) { continue }
  foreach ($id in $base.GetSubKeyNames()) {
    $entry = $base.OpenSubKey($id)
    if (!$entry) { continue }
    try {
      if ($names -notcontains $entry.GetValue('DisplayName')) { continue }
      $icon = [string]$entry.GetValue('DisplayIcon')
      if ($icon -match '^"?([^"]+\.exe)"?(?:,\s*-?\d+)?$') { Add-ProgramCandidate $Matches[1] $true }
      $folder = ([string]$entry.GetValue('InstallLocation')).TrimEnd('\')
      if ($folder.Length -gt 3 -and (Test-LocalEntry $folder) -and [IO.Directory]::Exists($folder)) {
        foreach ($name in $names) {
          Add-ProgramCandidate ([IO.Path]::Combine($folder, $name + '.exe')) $true
        }
      }
    } catch { continue } finally { $entry.Close() }
  }
  $base.Close()
}
foreach ($file in $candidates.Keys) {
  try {
    $info = [Diagnostics.FileVersionInfo]::GetVersionInfo($file)
    $product = $names -contains $info.ProductName -or $names -contains $info.FileDescription
    if (!$product -and $names -notcontains [IO.Path]::GetFileNameWithoutExtension($file) -and !$candidates[$file] -and !$info.ProductName) { continue }
    $sig = Get-AuthenticodeSignature -LiteralPath $file
    if ($sig.Status -ne 'Valid' -or !$sig.SignerCertificate) { continue }
    $publisher = $sig.SignerCertificate.GetNameInfo([Security.Cryptography.X509Certificates.X509NameType]::SimpleName,$false)
    [pscustomobject]@{file=$file; product=$product; registered=[bool]$candidates[$file]; signer=$sig.SignerCertificate.Thumbprint; publisher=$publisher; productName=$info.ProductName; description=$info.FileDescription; originalName=$info.OriginalFilename} | ConvertTo-Json -Compress
  } catch { continue }
}
`;

export interface InstalledProgram {
  file: string;
  product: boolean;
  registered: boolean;
  signer: string;
  publisher?: string;
  productName?: string;
  description?: string;
  originalName?: string;
}

export async function installedPrograms(names: string[], links: string[], signal: AbortSignal) {
  const { SystemRoot, TEMP, TMP, ProgramFiles } = process.env;
  if (process.platform !== "win32" || !SystemRoot) return [];
  const system = path.join(SystemRoot, "System32");
  const powershell = path.join(system, "WindowsPowerShell", "v1.0");
  try {
    const { stdout } = await promisify(execFile)(
      path.join(powershell, "powershell.exe"),
      ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", probe],
      {
        signal,
        cwd: system,
        windowsHide: true,
        timeout: 8500,
        maxBuffer: 128 * 1024,
        env: {
          SystemRoot,
          TEMP,
          TMP,
          ProgramFiles,
          windir: SystemRoot,
          Path: system,
          PSModulePath: path.join(powershell, "Modules"),
          CYRENE_NAME_QUERY: Buffer.from(JSON.stringify({ names, links })).toString("base64"),
        },
      },
    );
    signal.throwIfAborted();
    return stdout
      .split(/\r?\n/)
      .filter(Boolean)
      .map((line): InstalledProgram => JSON.parse(line))
      .filter((item) => typeof item.file === "string" && /^[a-f0-9]{40,64}$/i.test(item.signer));
  } catch {
    signal.throwIfAborted();
    return [];
  }
}

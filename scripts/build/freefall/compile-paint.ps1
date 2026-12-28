$ErrorActionPreference = 'Stop'
$v=& "${env:ProgramFiles(x86)}\Microsoft Visual Studio\Installer\vswhere.exe" -latest -products * -property installationPath
Import-Module (Join-Path $v 'Common7/Tools/Microsoft.VisualStudio.DevShell.dll'); $null=Enter-VsDevShell -VsInstallPath $v -SkipAutomaticLocation -DevCmdArguments '-arch=x64 -host_arch=x64'

$atl=Join-Path $env:VCToolsInstallDir 'atlmfc'
if (!(Test-Path "$atl/include/atlbase.h") -and $env:CYRENE_ATL_DIR) { $atl=$env:CYRENE_ATL_DIR }
if (!(Test-Path "$atl/include/atlbase.h")) {throw 'Install the matching MSVC x64 ATL component or set CYRENE_ATL_DIR'}
$defs=@('/D_AMD64_','/D__RPAINT__','/DUNICODE','/D_UNICODE','/D_CRT_SECURE_NO_WARNINGS','/DUNREACHABLE=','/DLANGUAGE_EN_US','/DLANGUAGE_ZH_CN','/DLANGUAGE_JA_JP','/DNDEBUG')
$cpp=(Get-ChildItem -File -Filter '*.cpp').Name
rc.exe /nologo @defs /I. /Ireactos /fo paint.res rsrc.rc
if($LASTEXITCODE){throw 'RC failed'}
cl.exe /nologo /MP /std:c++17 /EHsc /O2 /MT /utf-8 /I. /Ireactos "/I$atl\include" @defs @cpp paint.res /Fe:cyrene-paint.exe /link /subsystem:windows /entry:wWinMainCRTStartup /manifest:no "/LIBPATH:$atl\lib\x64" user32.lib gdi32.lib comctl32.lib comdlg32.lib advapi32.lib shell32.lib uuid.lib rpcrt4.lib ole32.lib shlwapi.lib oleaut32.lib msimg32.lib gdiplus.lib
if($LASTEXITCODE){throw 'RPaint compile failed'}

param(
  [string]$StudioDir = (Split-Path -Parent $PSScriptRoot)
)

$ErrorActionPreference = 'Stop'
$StudioDir = (Resolve-Path -LiteralPath $StudioDir).Path
$node = (Get-Command node -ErrorAction Stop).Source
$icon = Join-Path $StudioDir 'src-tauri\icons\icon.ico'
$releaseExe = Join-Path $StudioDir 'src-tauri\target\release\eclipse-component-studio.exe'
$debugExe = Join-Path $StudioDir 'src-tauri\target\debug\eclipse-component-studio.exe'
$launcher = Join-Path $StudioDir 'scripts\launch-window.mjs'

if (-not (Test-Path -LiteralPath $icon)) { throw "Missing app icon: $icon" }
if (-not (Test-Path -LiteralPath $launcher)) { throw "Missing launcher: $launcher" }

$useRelease = Test-Path -LiteralPath $releaseExe
if (-not $useRelease -and -not (Test-Path -LiteralPath $debugExe)) {
  throw "No Studio desktop executable found. Build it once with 'pnpm run desktop:dev' (or build the release), then rerun this installer."
}
# Hidden VBS launcher: starts missing loopback services, waits for health, opens the Tauri window.
# It works for both builds so the shortcut never races the engine/preview startup.
$vbs = Join-Path $StudioDir 'scripts\launch-eclipse-studio.vbs'
$nodeEsc = $node.Replace('"', '""')
$launcherEsc = $launcher.Replace('"', '""')
$vbsBody = @"
Set sh = CreateObject("WScript.Shell")
sh.Run """$nodeEsc"" ""$launcherEsc""", 0, False
"@
Set-Content -LiteralPath $vbs -Value $vbsBody -Encoding ASCII
$target = Join-Path $env:WINDIR 'System32\wscript.exe'
$arguments = '"' + $vbs + '"'
$workDir = $StudioDir
$mode = if ($useRelease) { 'hidden launcher -> release Tauri window' } else { 'hidden launcher -> debug Tauri window' }

$desktop = [Environment]::GetFolderPath('Desktop')
$programs = [Environment]::GetFolderPath('Programs')
$created = @()

foreach ($folder in @($desktop, $programs)) {
  if (-not $folder -or -not (Test-Path -LiteralPath $folder)) { continue }
  $lnk = Join-Path $folder 'Eclipse Component Studio.lnk'
  $shell = New-Object -ComObject WScript.Shell
  $shortcut = $shell.CreateShortcut($lnk)
  $shortcut.TargetPath = $target
  $shortcut.Arguments = $arguments
  $shortcut.WorkingDirectory = $workDir
  $shortcut.IconLocation = "$icon,0"
  $shortcut.Description = 'Eclipse Component Studio — visual UI editor for Black Eclipse'
  $shortcut.WindowStyle = 1
  $shortcut.Save()
  $created += $lnk
}

Write-Output "Mode: $mode"
Write-Output "Target: $target $arguments"
Write-Output "Icon: $icon"
foreach ($path in $created) { Write-Output "Shortcut: $path" }

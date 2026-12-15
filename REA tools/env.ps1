# Activate the portable REA toolchain in the current PowerShell session.
$root = Split-Path -Parent $MyInvocation.MyCommand.Path

$env:JAVA_HOME = Join-Path $root 'jdk-21'
$env:GHIDRA_INSTALL_DIR = Join-Path $root 'ghidra-12.1.4'

$paths = @(
  (Join-Path $root 'jdk-21\bin'),
  (Join-Path $root 'ghidra-12.1.4\support'),
  (Join-Path $root 'rizin\bin'),
  (Join-Path $root 'cutter'),
  (Join-Path $root 'node-tools\node_modules\.bin'),
  (Join-Path $root 'python-venv\Scripts'),
  (Join-Path $root '7zip')
)
foreach ($p in $paths) {
  if (($env:Path -split ';') -notcontains $p) { $env:Path = "$p;$env:Path" }
}

Write-Host "JAVA_HOME=$env:JAVA_HOME"
Write-Host "GHIDRA_INSTALL_DIR=$env:GHIDRA_INSTALL_DIR"
Write-Host "REA tools activated (java, analyzeHeadless, rizin, cutter, asar, prettier, esbuild, ast-grep, frida, mitmproxy, 7z)."

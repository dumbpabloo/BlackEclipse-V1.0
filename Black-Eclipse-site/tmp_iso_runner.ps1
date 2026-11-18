# Isolated demo soak: dedicated data dir + port, so the shared app cannot disturb it.
$root = "C:\Users\demo\Documents\Default Project\black eclipse\Black-Eclipse-site"
$py = Join-Path $root "scripts\vendor\python\python.exe"
$iso = Join-Path $root ".black-eclipse\soak-iso"
$env:BE_DATA_DIR = $iso
$env:HARNESS_CODE_INTEL = "0"
$log = Join-Path $root ".black-eclipse\soak-iso.log"
$out = Join-Path $root ".black-eclipse\soak-iso-harness.out.log"
$err = Join-Path $root ".black-eclipse\soak-iso-harness.err.log"

for ($i = 0; $i -lt 1500; $i++) {
    $up = Test-NetConnection -ComputerName 127.0.0.1 -Port 8799 -InformationLevel Quiet -WarningAction SilentlyContinue
    if (-not $up) {
        Add-Content $log "$(Get-Date -Format o) iso harness down - restarting"
        Start-Process -FilePath $py `
            -ArgumentList @("-m","uvicorn","harness.main:app","--host","127.0.0.1","--port","8799","--app-dir=`"$(Join-Path $root 'python')`"") `
            -WorkingDirectory $root -WindowStyle Hidden `
            -RedirectStandardOutput $out -RedirectStandardError $err
        Start-Sleep -Seconds 20
    }
    $line = & $py (Join-Path $root "tmp_iso_stats.py") 2>&1 | Select-Object -Last 1
    Add-Content $log "$(Get-Date -Format o) $line"
    Start-Sleep -Seconds 60
}

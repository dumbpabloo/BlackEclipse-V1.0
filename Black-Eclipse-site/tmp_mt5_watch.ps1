# Keep the demo terminal alive for the soak (it exits on its own every so often).
$log = "C:\Users\demo\Documents\Default Project\black eclipse\Black-Eclipse-site\.black-eclipse\mt5-watch.log"
$exe = "C:\Program Files\MetaTrader 5\terminal64.exe"

for ($i = 0; $i -lt 2000; $i++) {
    $proc = Get-Process terminal64 -ErrorAction SilentlyContinue
    if (-not $proc) {
        Add-Content $log "$(Get-Date -Format o) terminal64 down - restarting"
        Start-Process -FilePath $exe
        Start-Sleep -Seconds 25
        Add-Content $log "$(Get-Date -Format o) terminal64 started pid=$((Get-Process terminal64 -ErrorAction SilentlyContinue | Select-Object -First 1).Id)"
    }
    Start-Sleep -Seconds 30
}

# REA tools

Portable reverse-engineering toolchain installed for the Skydive REA work.
Nothing here is committed to the repository (see `.gitignore`).

## Activate in PowerShell

```powershell
. ".\REA tools\env.ps1"
```

`JAVA_HOME` and `GHIDRA_INSTALL_DIR` are also set as **User** environment variables, so new shells/REA CLI runs find them automatically.

## Installed

| Tool | Path | Version / check |
|---|---|---|
| OpenJDK 21 (Temurin) | `jdk-21\` | `openjdk 21.0.13.1` |
| Ghidra | `ghidra-12.1.4\` | 12.1.4; REA doctor reports `ghidra` provider **healthy** (headless, native decompiler, Java 21) |
| Rizin | `rizin\` | 0.9.1 (`rizin\bin\rizin.exe`) |
| Cutter | `cutter\` | 2.5.0 (`cutter\cutter.exe`) |
| 7-Zip | `7zip\` | 25.01 |
| Node analysis toolkit | `node-tools\` | `@babel/parser`, `@babel/traverse`, `@babel/generator`, `@electron/asar` v4.3.4, `prettier` 3.10.3, `esbuild` 0.28.2, `source-map`, `source-map-explorer`, `ast-grep` 0.51.4 |
| Python venv | `python-venv\` | `frida-tools` 14.13.2 (frida 17.32.0), `mitmproxy` 12.3.1 |

## REA integration

With `env.ps1` active (or in a new shell using the User env vars):

```powershell
node C:\Users\demo\AppData\Local\Temp\opencode\rea-tool\node_modules\rea-agents\scripts\rea.mjs doctor --json
# ghidra provider: configured=true, available=true, version=12.1.4
```

REA CLI is currently the local working install at
`C:\Users\demo\AppData\Local\Temp\opencode\rea-tool` because the OpenCode MCP `npx` cache was missing ESM entrypoints. For native analysis, use `open_binary` / CLI `inspect`/`analyze` with `GHIDRA_INSTALL_DIR` set.

## Typical commands

```powershell
# Ghidra headless (via REA recommended)
rea inspect "path\to\Skydive" --provider ghidra --format json

# Rizin triage
rizin -A -qc "iI; izz~skydive; afl~Skydive" "path\to\Skydive"

# Electron/JS toolkit
asar list app.asar
prettier --parser babel app.js
ast-grep --pattern 'openNativeApp($$$)' --lang js app.js

# Frida / mitmproxy (Windows targets here; macOS targets need frida-server on the Mac)
frida --version
mitmproxy --version
```

## Not installed / not applicable on Windows

- **Hopper Disassembler** and **LLDB/Xcode Instruments** are macOS-only.
- **IDA Pro** requires a commercial install/registration (`REA_IDA_MCP_CONFIG`).
- **Wireshark/Npcap** and **Sysinternals Procmon/Process Explorer/API Monitor** are separate system installs; not added here.
- Frida/mitmproxy in `python-venv` can target Windows processes locally and can connect to a remote Mac if `frida-server` is started there.

## Source downloads

`download_tools.py` records the exact URLs and can re-download the archives (they were deleted after extraction to save space):

- Ghidra `ghidra_12.1.4_PUBLIC_20260921.zip` — SHA-256 `DDAC49F903DA9D5BAC833E5CC79395098B9C33CFD3279BE5F31BD00387D2D4DB`
- Temurin JDK 21 `OpenJDK21U-jdk_x64_windows_hotspot_21.0.13.1_2.zip` — `BBEBEA1469996B276683C9299C227B294F85C847039C82633218186A4AD4FBF2`
- Cutter `Cutter-v2.5.0-Windows-x86_64.zip` — `A04154A03A392DBF5886A629938582F7D23A93636FA0611C3E1C34905B197E69`
- Rizin `rizin-windows-static-v0.9.1.zip` — `2D14E0A6ECBA1196DCD742D63DE83BBAFFED2A7A78EF5A0A9B4E92A0F73D1D28`

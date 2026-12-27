# Code Signing Policy

Free code signing provided by [SignPath.io](https://signpath.io/), certificate by [SignPath Foundation](https://signpath.org/).

## Team roles

All participants with code-signing roles use multi-factor authentication (MFA) on both GitHub and SignPath.

- **Authors / Committers:** Contributors who submit pull requests to `dumbpabloo/BlackEclipseAgent-V2`.
- **Reviewers & Maintainers:** Repository maintainers with write access (`@dumbpabloo`).
- **Approvers:** Repository maintainers authorized in SignPath to approve release signing requests (`@dumbpabloo`).

## What is signed

Windows release binaries built directly from this public repository by GitHub Actions (`.github/workflows/desktop-release.yml`):

- `Black Eclipse.exe` — the native Tauri desktop shell
- `be-server.exe` — the local Rust loopback server and runtime supervisor
- `BlackEclipse-Setup-<version>.exe` (and `BlackEclipse-Setup.exe` / `-full.exe` when built) — the NSIS Windows installer

### What is not signed by SignPath

- Bundled third-party runtimes and dependencies (such as the embedded Python runtime, Python packages, and third-party DLLs), which retain their upstream provenance.
- The Microsoft Edge WebView2 Evergreen bootstrapper, which is signed by Microsoft.
- Local developer builds compiled outside GitHub Actions.

## Build provenance

Signed releases are built exclusively by automated GitHub Actions workflows from tagged/tracked commits in `dumbpabloo/BlackEclipseAgent-V2`. Local developer machines never hold signing keys.

## Verifying a download

On Windows (PowerShell):

```powershell
# Verify the Authenticode signature
Get-AuthenticodeSignature .\BlackEclipse-Setup.exe | Format-List Status, SignerCertificate

# Verify the SHA-256 checksum against SHA256SUMS.txt on the GitHub Release
Get-FileHash .\BlackEclipse-Setup.exe -Algorithm SHA256
```

For signed releases, `Status` is `Valid` and the signer certificate is issued through **SignPath Foundation**.

## Privacy

Black Eclipse is a local-first desktop application:

- No user account or sign-in is required.
- No telemetry or analytics are collected or transmitted by the application.
- User data (databases, journals, settings) is stored locally under `%LOCALAPPDATA%\BlackEclipse\data`.
- Network calls occur only when the user explicitly configures external AI providers, market data sources, brokers, MCP servers, or optional feature pack / update downloads.

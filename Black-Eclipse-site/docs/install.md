---
title: Install
status: Current
last-verified: 2026-11-17
---

# Install

**Who this is for:** someone who wants the app running, and anyone changing how
it is delivered. For running a checkout see [`QUICKSTART.md`](./QUICKSTART.md).

There are two install lanes and they produce the same app:

| Lane | Command | Requires |
|---|---|---|
| **Installer / one command** | the download button, or the scripts below | nothing |
| **Source (contributor)** | `npm install` then `npm run desktop:refresh` | Node 20+, the installed shell or Rust |

The reverse ordering matters: a source checkout does **not** replace the
installer. The window is a compiled Rust shell, and `desktop:refresh` makes the
installed shell run your checkout (`scripts/desktop-dev-bridge.js`). Only
`desktop:dev` builds a shell from scratch, and that needs `cargo`.

## One-command install

These scripts download the **published release artifact** - the same bytes the
README buttons serve - verify it, and install it. They never compile anything
and never read the git tree, so they are not a source install.

```powershell
# Windows
irm https://raw.githubusercontent.com/dumbpabloo/BlackEclipse-V1.0/main/Black-Eclipse-site/scripts/install-release.ps1 -OutFile install-release.ps1
./install-release.ps1
```

```bash
# Linux (amd64) and macOS (Apple silicon)
curl -fsSLO https://raw.githubusercontent.com/dumbpabloo/BlackEclipse-V1.0/main/Black-Eclipse-site/scripts/install-release.sh
bash install-release.sh
```

Files: [`scripts/install-release.ps1`](../scripts/install-release.ps1),
[`scripts/install-release.sh`](../scripts/install-release.sh).

| Flag (`.ps1` / `.sh`) | Effect |
|---|---|
| `-Version <tag>` / `--version <tag>` | Install a specific release instead of the latest |
| `-Sha256 <hex>` / `--sha256 <hex>` | Pin the exact digest; a mismatch aborts |
| `-Full` | Windows only: the offline edition with the Python feature packs |
| `-NoLaunch` / `--no-launch` | Install without starting the app |
| `-DryRun` / `--dry-run` | Print the resolved release and target, download nothing |
| `-Repo <owner/name>` / `--repo <owner/name>` | Override the release repository |

Windows installs per-user to `%LOCALAPPDATA%\Programs\BlackEclipse` (no
administrator prompt). Linux installs the `.deb` through `apt-get`/`dpkg`.
macOS copies `Black Eclipse.app` to `/Applications`.

## What the scripts verify - and what they do not

A signed build carries an OS-level signature that the installer checks; an
unsigned build (see [Signing](#signing-maintainers)) does not. What the scripts
do in either case:

- refuse anything but `https://github.com/<repo>/releases/...`;
- download the package and compare its SHA-256 with `SHA256SUMS.txt` from the
  same release, aborting on a mismatch;
- print the computed digest unconditionally, so it can be compared with the
  release page by hand;
- honour `--sha256` as an out-of-band pin that wins over everything else.

What they do **not** do: prove the release was published by the maintainers. A
checksum served from the same host protects against a corrupted or truncated
download, not against that host being compromised. Authenticity is a separate,
stronger chain: the Ed25519-signed update manifest that the app itself verifies
(see [`UPDATES.md`](./UPDATES.md)). That manifest is published and attached to
each release by CI (`release/stable.json`), so the updater — not the installer —
is where signature verification is claimed.

Windows is the only platform that currently publishes `SHA256SUMS.txt`; the
scripts say so and continue with the printed digest when it is absent.

## After install

The app opens offline, seeds its local vault and provisions the agent runtime on
first boot. Add a hosted model key in **Settings > AI**, or point it at Ollama.
Data lives in the platform data directory and survives uninstall.

### Optional components (feature packs)

The slim installer ships the **core** only. Five Python capabilities — browser
automation, local ML, document reading, desktop control and advanced charting —
are separate archives that are downloaded from the same release as the app.

Open **Settings → Data & Storage → Feature packs** and press **Download** on
anything marked not installed. The panel shows real received/total bytes, and
nothing is written until the archive matches the SHA-256 recorded when the app
was built. A pack becomes usable as soon as its files land — no restart. Use
**Remove** to reclaim the space; it only disables that capability.

If the panel says this build has no feature-pack manifest, you are running from
a source checkout (packs are installed only by the packaged app), or the build
was produced before `config/packs.json` existed — use the offline **`-full`**
installer, which already contains every pack.

## Uninstall

- Windows: **Settings > Apps > Black Eclipse**, or `Uninstall.exe` in the
  install directory.
- Linux: `sudo apt remove blackeclipse`
- macOS: drag `/Applications/Black Eclipse.app` to the Trash.

Removing the app does not delete your data directory; delete it yourself if you
want a truly clean slate.

## Signing (maintainers)

The builds are ready to be signed; adding the credentials is the only step left.
Nothing in the tree changes when they are absent — the build log says
`signing: not configured — unsigned build, Windows SmartScreen will warn` and the
release notes keep the "unsigned" wording.

| Platform | Credentials | What gets signed |
|---|---|---|
| Windows | `WINDOWS_CERT_PFX_BASE64` + `WINDOWS_CERT_PASSWORD`, or `WINDOWS_CERT_THUMBPRINT` for a certificate already in the store | the window binary (`scripts/desktop-package.js`) and the finished installers (`scripts/desktop-installer.js`) |
| macOS | `APPLE_ID`, `APPLE_TEAM_ID`, `APPLE_APP_PASSWORD` | the `.app` bundle during `desktop:bundle` (notarisation is skipped without them) |

`npm run sign:windows -- --check` reports whether the current shell can sign and
which `signtool` it would use. Signing happens **before** hashing, so
`SHA256SUMS.txt` and the winget manifest always describe the signed bytes.

Once configured, a signing failure **fails the build** (`exit 6` for the
installer, a hard failure during packaging) rather than quietly shipping an
unsigned binary — an unsigned release is what SmartScreen punishes.

## Changing the delivery path

Probe the buttons before announcing a release:

```bash
cd Black-Eclipse-site
npm run check:downloads                          # latest
npm run check:downloads -- --version 0.4.0       # a specific tag
npm run check:downloads -- --repo owner/name     # a fork or a rename
```

A bare 404 hides three different faults, and the probe separates them: the
repository is not publicly readable (a private repo 404s anonymously and serves
no release files), no published release is visible (the workflow creates
**drafts**, and `/releases/latest` ignores both drafts and prereleases, so green
CI does not mean a working button), or the asset name changed. It needs the
network, so it is deliberately not part of `npm run check:all`.

The artifact names are a contract: the README buttons and these scripts resolve
`BlackEclipse-Setup.exe`, `BlackEclipse-linux-amd64.deb` and
`BlackEclipse-mac-arm64.dmg` through `releases/latest/download/`. Rename one and
both the buttons and the scripts 404. The build side is
[`../.github/workflows/desktop-release.yml`](../../.github/workflows/desktop-release.yml);
`scripts/desktop-installer.js` (NSIS), `scripts/desktop-bundle.js` (`dpkg-deb`,
`hdiutil`) and `scripts/desktop-payload.js` produce the payload.


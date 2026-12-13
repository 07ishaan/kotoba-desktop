# macOS setup (Intel and Apple Silicon)

Kotoba builds as one universal macOS app bundle containing both `x86_64` (Intel) and
`aarch64` (Apple Silicon) code. The configured minimum macOS version is 11.0. Existing
Windows and Linux configurations remain platform-specific.

## Build a universal DMG

Build on macOS; Apple does not support producing the signed macOS app bundle from this
Windows development environment. Install Node.js 20+, Rust stable, and Xcode Command Line
Tools, then from the repository root run:

```bash
xcode-select --install
bash scripts/build-macos.sh
```

The script installs both Rust architecture targets, builds the universal app and DMG, and
prints the output directory under
`src-tauri/target/universal-apple-darwin/release/bundle/dmg/`. Copy the app from the DMG to
Applications to install it. The macOS build uses the Keychain for the Groq API key and
includes the system microphone permission description.

## Code signing and public downloads

The default build is ad-hoc signed for local testing. macOS may still require the user to
approve an app downloaded from the internet. For downloads that open without the Gatekeeper
warning, sign with an Apple Developer ID Application certificate and notarize through Apple.
Tauri reads `APPLE_SIGNING_IDENTITY` plus either `APPLE_ID`, `APPLE_PASSWORD`, and
`APPLE_TEAM_ID`, or App Store Connect API credentials from the environment. Keep these
secrets in the macOS Keychain or secure CI secrets; do not add them to the repository.

## Local voice workers

The app can provision a Python 3.11 runtime in its user data directory using a pinned,
SHA-256-verified Astral `uv` release for either Intel or Apple Silicon. Chatterbox and Qwen
still install into separate Python environments, and the user selects and downloads model
weights in Voice Studio. The current workers choose CPU inference on macOS; Apple Silicon
MPS acceleration is not enabled. Model downloads and inference may take time and several
GB of disk space.

## Verification status

The universal configuration, macOS icon, microphone usage description, Keychain backend,
and architecture-specific Python bootstrap are in the repository. A Mac host is required to
build the universal DMG and verify microphone permission, Keychain access, Intel execution,
Apple Silicon execution, worker installation, and model inference. Those checks have not
been run from the Windows development machine.

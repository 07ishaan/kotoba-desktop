# Build and release

## Windows

Install the prerequisites in [Windows setup](WINDOWS_SETUP.md), then run:

```powershell
npm install
npm run tauri build
```

Build on Windows to produce Windows packages. Install the NSIS `.exe` generated in
`src-tauri/target/release/bundle/nsis/` to create a **Kotoba** Start Menu folder and launch
the app without opening PowerShell or Command Prompt. Confirm the WebView2 runtime
strategy, installer icon, signing, API-key protection, data migration, and clean-machine
startup before publishing.

## macOS (Intel and Apple Silicon)

On a Mac with Xcode Command Line Tools, Node.js, and Rust stable installed, run:

```bash
bash scripts/build-macos.sh
```

This builds one universal DMG containing Intel and Apple Silicon application code. Output
is under `src-tauri/target/universal-apple-darwin/release/bundle/dmg/`. The app bundle has a
macOS Keychain backend and a microphone usage description. See [macOS setup](MACOS_SETUP.md)
for first-run Python provisioning and public-release signing/notarization. Public downloads
should be signed and notarized with Apple; the default local build is ad-hoc signed.

## Linux

The repository's **Build Linux and macOS installers** GitHub Actions workflow builds Linux
RPM, DEB, and AppImage packages on Ubuntu and a universal Intel + Apple Silicon macOS DMG
on a Mac runner. It runs on relevant pushes to `main` and can also be started manually from
the repository's Actions tab. Download the `kotoba-linux-x86_64` and
`kotoba-macos-universal` artifacts from a completed run; GitHub retains them for 30 days.

### Flatpak (cross-distribution desktop build)

On a Linux development host with Flatpak, Flatpak Builder, and a Flathub remote:

```bash
flatpak remote-add --user --if-not-exists flathub https://flathub.org/repo/flathub.flatpakrepo
bash scripts/build-flatpak.sh
```

This builds the Tauri app's DEB payload inside the GNOME 51 SDK, packages its executable,
resources, icon, and desktop launcher as `com.ishaan.voicelanguagetutor`, and installs it
for the current user. Launch it with:

```bash
flatpak run com.ishaan.voicelanguagetutor
```

The recipe supports local builds. Flathub publishing requires vendored npm and Cargo sources,
AppStream review, and Flathub submission; that release work is not complete. Flatpak cannot
guarantee compatibility with every Linux distribution. CUDA requires working host NVIDIA
Flatpak driver integration and needs validation on target GPUs.

### Native packages

Install WebKitGTK 4.1 and native development prerequisites as in
[Bazzite setup](LINUX_BAZZITE_SETUP.md), then build on a native Fedora/Linux host or in a
Fedora Distrobox:

```bash
bash scripts/build-linux.sh
```

The Linux-specific Tauri config supports RPM, DEB, and AppImage bundles. The build script
defaults to RPM; pass `deb`, `appimage`, or a comma-separated list for other formats. For
Bazzite KDE, the RPM is the native package and adds a Kotoba entry to the Education
application menu. Bazzite installs a local RPM through `rpm-ostree`, which creates a
deployment that must be rebooted into. AppImage can be launched from the file manager after
marking it executable; it does not register an application-menu entry by itself. Test
WebKitGTK, XDG portals, Secret Service, microphone access, worker provisioning, and CUDA
on clean target systems.

## Release gate

The Windows NSIS installer builds in this checkout. The Linux packages have not been
generated here because this development host is Windows without WSL. The universal macOS
DMG also needs a Mac host. Before release,
verify startup, Groq configuration, saved and restored conversations, microphone
permissions, worker installation/start/stop, Chatterbox and Qwen inference, WAV playback,
model downloads, data backup, upgrade migration, and clean uninstall/reinstall behavior
on Windows, macOS, and Linux. Keep multi-gigabyte model weights outside installer bundles.


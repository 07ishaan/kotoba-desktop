# Linux and Bazzite setup

Kotoba's Linux build uses Tauri 2 and the host's WebKitGTK 4.1. The Linux build has
dedicated Tauri settings for RPM, DEB, and AppImage output; the Windows installer
configuration remains separate. This checkout has not been built or run on Linux yet.

## Flatpak for common Linux distributions

Flatpak is the recommended package format when you want one build for different Linux
desktop distributions. It is suitable for Bazzite KDE, Fedora, Ubuntu, Debian, and other
Flatpak desktops. Bazzite users will be able to install Kotoba through Discover after a
Flathub release is published; this repository currently provides a local build recipe, not
a published Flathub listing.

On Linux, install Flatpak and `flatpak-builder`, add Flathub if needed, then build and
install the current checkout for your user:

```bash
flatpak remote-add --user --if-not-exists flathub https://flathub.org/repo/flathub.flatpakrepo
bash scripts/build-flatpak.sh
```

The script builds the Tauri app inside the GNOME 51 SDK, installs it for the current user,
and prints the launch command. The first build downloads the SDK and npm/Rust dependencies.
The Flatpak permissions include online Groq/model access, Wayland/X11, audio, portals,
Secret Service, and GPU devices. Python worker environments and TTS model files still
download separately in Voice Studio. CUDA depends on the host's NVIDIA Flatpak driver
integration; CPU inference remains available when CUDA is unavailable.

Flatpak support gives Kotoba a consistent runtime on common desktop Linux distributions,
not a guarantee for every Linux distribution or window manager. Systems without Flatpak or
the needed desktop audio/portal services should use native packages below. Flatpak startup,
microphone access, worker setup, and CUDA still need testing on actual Linux systems.

## Native RPM option for Bazzite

For Bazzite KDE, Flatpak is the easiest general installation route once a Flathub release
is available. Use the native RPM built on Fedora when you need direct host integration or
are troubleshooting NVIDIA/CUDA access. It keeps Python, PyTorch, CUDA wheels, and voice
models in the user's app-data directory instead of adding ML dependencies to the immutable
host.

1. Build the RPM using the Fedora Distrobox instructions below.
2. In Bazzite, install the generated `kotoba-0.1.0-2.x86_64.rpm` through the system's
   supported local-package workflow. If using a terminal, run:

   ```bash
   sudo rpm-ostree install ./kotoba-0.1.0-2.x86_64.rpm
   systemctl reboot
   ```

3. After reboot, launch **Kotoba** from KDE's application launcher under **Education**.
   The RPM installs the application menu entry and icon; no terminal is needed to launch
   the app.

Run the command from the extracted `rpm` folder. RPM layering creates a new bootable
deployment and needs a reboot. For RPM lifecycle details, see the
[Bazzite software guide](https://docs.bazzite.gg/Installing_and_Managing_Software/).

## Building on Fedora or in Bazzite Distrobox

On immutable Bazzite, use a Fedora Distrobox for development so build dependencies do not
need to be layered onto the host. Create and enter one:

```bash
distrobox create --name kotoba-build --image fedora:latest
distrobox enter kotoba-build
```

Inside the container, install Tauri's native build libraries and tools:

```bash
sudo dnf group install "c-development"
sudo dnf install webkit2gtk4.1-devel gtk3-devel openssl-devel curl wget file \
  libappindicator-gtk3-devel librsvg2-devel libxdo-devel nodejs npm pkgconf-pkg-config
```

Install Rust stable with rustup in the container. Keep the repository in a home directory
shared with Distrobox. From the repository root, build the frontend and Linux bundles:

```bash
bash scripts/build-linux.sh
```

The script builds an RPM by default. Pass a comma-separated format list to build other
bundles, for example `bash scripts/build-linux.sh deb` or
`bash scripts/build-linux.sh deb,appimage`. The RPM is the intended Bazzite package. Build
the AppImage on the oldest supported Ubuntu base; Tauri's GStreamer media bundling is only
fully supported on Ubuntu. Kotoba's Linux override enables it. See
[Tauri's AppImage guide](https://v2.tauri.app/distribute/appimage/).

## Voice workers and models

Open Voice Studio and select **Install worker**. On Linux, Kotoba:

- Uses Python 3.11 already on `PATH`, when present.
- Otherwise downloads the pinned Astral `uv` binary, verifies its SHA-256, and uses it to
  provision Python 3.11 under Kotoba's user data directory.
- Installs the selected Chatterbox or Qwen worker into its own virtual environment.

This process does not install packages into Bazzite's immutable host Python. It needs
internet access and several GB of free storage for a worker environment. Voice model
weights are a separate download in Voice Studio. With NVIDIA hardware, the worker manager
uses `nvidia-smi` to choose CUDA-enabled PyTorch wheels; without a supported NVIDIA GPU it
uses CPU mode.

Linux data is stored under `$XDG_DATA_HOME/VoiceLanguageTutor`, or
`~/.local/share/VoiceLanguageTutor` when `XDG_DATA_HOME` is unset. Model weights and
worker environments are not included in the RPM or AppImage.

## KDE, Wayland, X11, and microphone

Tauri uses WebKitGTK on Linux. KDE Wayland and X11 use the same app build. Microphone
recording relies on WebKitGTK `getUserMedia`, PipeWire/PulseAudio, and desktop portal
permissions. Kotoba explicitly grants microphone requests to its app WebView; it does
not grant camera access. The OS and desktop session still control hardware access. In
KDE, check **System Settings → Privacy & Security → Permissions** and **System Settings
→ Sound** for microphone permission and input-device selection. Ensure PipeWire and
WirePlumber are running, then fully quit and reopen Kotoba after changing permissions.
This still needs manual verification on Bazzite in both Wayland and X11 sessions.

The RPM uses the desktop launcher with `Terminal=false`. If testing an AppImage, mark the
downloaded file executable in its file Properties before launching; KDE's Gear Lever can
also integrate AppImages into the application launcher.

## Linux runtime requirements

- Flatpak builds target the architecture used to build them; the local Python bootstrap
  supports x86_64 and aarch64. Native RPM/DEB/AppImage bundles remain architecture- and
  distribution-dependent.
- Native RPM/DEB/AppImage builds require WebKitGTK 4.1 and GTK 3 runtime libraries;
  Flatpak includes its WebKitGTK runtime.
- Secret Service must be available to save the Groq key. On KDE, unlock the desktop
  keyring/wallet session if Kotoba reports secure-store errors.
- Groq chat and Whisper transcription need internet and the user's own API key.
- TTS model weights need a separate download; NVIDIA acceleration depends on the host
  driver's CUDA compatibility.

No Bazzite filesystem is available to this build, so startup, RPM installation, KDE
launcher behavior, microphone portals, CUDA inference, and worker shutdown need testing
on an actual Bazzite machine before calling Linux support verified.

# Voice Language Tutor — Rust Desktop Edition

A cross-platform Tauri 2 desktop app for Windows 10/11, macOS Intel/Apple Silicon, and Linux
(including Bazzite).
The desktop shell, application state, Groq API integration, persistence, model catalog,
downloads, and engine orchestration are Rust. Neural TTS runtimes remain isolated Python
workers because Chatterbox and Qwen3-TTS are PyTorch projects; the app does not pretend
those model implementations are Rust libraries.

## Current project status

This is a runnable **development scaffold** with:
- Tauri 2 + React/TypeScript desktop UI.
- Groq chat with JSON response parsing, configurable preferred model, and fallbacks.
- Groq Whisper transcription for recorded microphone audio.
- SQLite chat persistence.
- Local TTS worker HTTP integration.
- In-app TTS catalog, Hugging Face downloads, install state, and model selection.
- Character/profile editor and JLPT N5–N1 / CEFR A1–C2 levels.
- Persisted tutor practice modes and configurable correction intensity.
- Auto-play, response length, translations/learning notes, and replay controls.

## Screenshots

### Conversation

![Kotoba conversation screen](screenshots/conversation.png)

### JLPT dictionary

![Kotoba JLPT dictionary](screenshots/jlpt-dictionary.png)

The TTS worker contract is documented in `workers/README.md`. Chatterbox and Qwen3-TTS
install environments are deliberately isolated. This prevents incompatible PyTorch,
Transformers, and CUDA dependency sets from contaminating each other.

## Requirements

- Rust stable, Node.js 20+, npm.
- Tauri prerequisites: https://v2.tauri.app/start/prerequisites/
- Groq API key (for AI chat and hosted Whisper transcription).
- Python 3.11 for local TTS workers.
- NVIDIA driver/CUDA-compatible PyTorch for GPU inference (optional; CPU fallback is slow).

## Run in development

```bash
npm install
npm run tauri dev
```

The Groq API key is stored in the operating-system credential store. Existing keys in
legacy settings JSON are migrated on first launch. Exported Kotoba backups exclude the
key; enter it again after restoring on another device. Never commit `.env`, settings,
database backups, model files, reference audio, or voice recordings.

## Build

```bash
npm run tauri build
```

Windows builds should be produced on Windows. Linux builds should be produced on Linux.
For Bazzite setup and a container-friendly development path, see
[`docs/LINUX_BAZZITE_SETUP.md`](docs/LINUX_BAZZITE_SETUP.md). Worker environments live
under the user's app data directory and are separate per engine.

For one Linux package format across common desktop distributions, Kotoba also has a
Flatpak recipe at [`flatpak/com.ishaan.voicelanguagetutor.yml`](flatpak/com.ishaan.voicelanguagetutor.yml).
Build and install it for the current user with `bash scripts/build-flatpak.sh` on Linux.
It supports Wayland and X11; GPU and driver combinations still need native validation.
On macOS, `bash scripts/build-macos.sh` creates a universal Intel + Apple Silicon DMG; see
[`docs/MACOS_SETUP.md`](docs/MACOS_SETUP.md) for signing and microphone details.

## Download and install

Open the [Kotoba releases page](https://github.com/07ishaan/kotoba-desktop/releases/latest)
and download the package for your operating system. The desktop installer does not include
Python worker environments or multi-gigabyte TTS model weights. On first launch, open
**Voice Studio** to install a worker and download a voice model. **Qwen3-TTS 1.7B Base** is
the default and recommended model; **Chatterbox Multilingual** is an alternative.

> **Release status:** The repository currently has no published binary release assets. These
> are the install steps for when packages are attached to a release. To run Kotoba now, build
> it from source using the platform guides linked below.

### Windows 10/11

1. From the latest release, download the Windows **NSIS `.exe` installer**.
2. Open the downloaded installer and follow the per-user setup. No administrator account is
   normally needed.
3. Launch **Kotoba** from the Start menu. WebView2 is required and is normally already
   available on Windows 10/11.
4. In **Settings**, enter your Groq API key for chat and hosted Whisper transcription.
5. In **Voice Studio**, install the TTS worker, then download **Qwen3-TTS 1.7B Base** (or
   choose another model). Model weights are a separate download.

For development prerequisites or a local build, see [Windows setup](docs/WINDOWS_SETUP.md).

### Linux (including Bazzite)

1. From the latest release, choose the package matching your system: **Flatpak** when
   available, otherwise **AppImage**, **RPM** (Fedora/Bazzite), or **DEB** (Debian/Ubuntu).
2. Install or open the downloaded package using your desktop's software installer. For an
   AppImage, mark the file as executable before launching it.
3. On Bazzite, prefer the Flatpak package when published; an RPM installation uses
   `rpm-ostree` and requires a reboot.
4. Launch **Kotoba** from the application menu, configure the Groq API key in **Settings**,
   then install the worker and download **Qwen3-TTS 1.7B Base** in **Voice Studio**.

Linux packages require WebKitGTK and desktop portal/audio support. Flatpak, RPM, and
AppImage availability depends on the release assets. See [Linux and Bazzite setup](docs/LINUX_BAZZITE_SETUP.md)
for package-specific details and known validation limits.

### macOS (Intel and Apple Silicon)

1. From the latest release, download the universal **`.dmg`** for Intel Macs or Apple silicon
   Macs.
2. Open the DMG and drag **Kotoba** into **Applications**.
3. Launch Kotoba from Applications. If macOS blocks an unsigned build, use the documented
   Gatekeeper approval steps in [macOS setup](docs/MACOS_SETUP.md); public release builds
   should be signed and notarized.
4. Enter your Groq API key in **Settings**, then install the worker and download
   **Qwen3-TTS 1.7B Base** from **Voice Studio**.

The universal DMG is built on macOS and contains both Intel and Apple silicon code. See
[macOS setup](docs/MACOS_SETUP.md) for signing and first-run details.

## TTS model manager

The initial catalog includes:
- Qwen3-TTS 12Hz 1.7B Base (default and recommended; voice cloning)
- Chatterbox Multilingual (alternative; 0.5B family)
- Qwen3-TTS 12Hz 0.6B CustomVoice
- Qwen3-TTS 12Hz 1.7B CustomVoice
- Qwen3-TTS 12Hz 1.7B VoiceDesign

Qwen3-TTS supports voice design, custom voice and voice cloning, including Japanese.
For a rough planning estimate, Qwen3-TTS 1.7B Base uses about **6 GB of VRAM** and
Chatterbox Multilingual about **5 GB of VRAM**. These are approximate figures: actual use
depends on runtime, sequence length, attention implementation, precision, and other GPU
workloads. The 1.7B variants can be demanding. With an RTX 3060 12GB, start with 0.6B and
test 1.7B using reduced precision and short utterances.
Do not load multiple large TTS models into VRAM simultaneously.

Model weights are downloaded from Hugging Face using `hf download`. Check each model's
license and model card before use. The app displays the model repository and uses the
repository's own license; do not assume all third-party models share one license.

## Worker setup

See [`docs/VOICE_WORKERS.md`](docs/VOICE_WORKERS.md). The Chatterbox worker listens on
`127.0.0.1:17494`; Qwen listens on `127.0.0.1:17495`. Install each in its own Python
environment. Model weights remain separate from the desktop installer.

## Project status and limitations

This is an incremental development build. Chat history and multiple character profiles
persist locally; Groq chat streams replies and displays token counts when supplied.
Local TTS still requires its matching worker and model. Vocabulary, grammar, and kanji
support saved entries, FSRS-7 spaced review, JSON, and generic UTF-8 `.txt` import/export.
FSRS reviews store due dates and rating history in SQLite; existing entries start as new
cards on their first rating. A bundled,
offline N5–N1 reference dictionary includes 7,811 vocabulary entries, 2,383 kanji, and
526 grammar points, with attribution and license files in `public/data/jlpt/`. Its level
assignments are community estimates, not official JLPT specifications. Voice previews, worker
loading/VRAM status, model download progress/cancellation and checksum validation are
implemented but require runtime validation. Windows NSIS builds are available. Linux has
dedicated RPM/DEB/AppImage bundle settings and app-local Python provisioning, but Linux
packages and runtime behavior still need a native Linux build and testing. See
[`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) for the implementation plan and
verification status.

## Platform and troubleshooting guides

- [Windows setup](docs/WINDOWS_SETUP.md)
- [Bazzite Linux setup](docs/LINUX_BAZZITE_SETUP.md)
- [Voice workers](docs/VOICE_WORKERS.md)
- [Model management](docs/MODEL_MANAGEMENT.md)
- [Build and release](docs/BUILD_RELEASE.md)
- [Troubleshooting](docs/TROUBLESHOOTING.md)
- [Test plan and results](docs/TEST_PLAN.md)

## Original project parity

The original project's conversation behavior is represented by the character prompt,
target-language/native-language split, learner level, response-length controls,
English translation/learning note, language selection, voice replay, and saved chats.
The original repository's Python backend is not copied into this project; this is a
clean Rust desktop implementation using the public README and backend contract as
reference. Compare against the original UI before calling this a complete feature-for-
feature replacement.

## License

The original repository is MIT-licensed. This rewrite scaffold is provided under MIT;
third-party model weights and runtimes retain their own licenses.

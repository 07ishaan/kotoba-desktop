# Windows setup

## Requirements

- Windows 10 or 11, 64-bit.
- Node.js 20 or newer with npm.
- Rust stable with the MSVC toolchain and Visual Studio C++ Build Tools.
- WebView2 Runtime (normally present on supported Windows 10/11 installs).
- Internet access when setting up a local voice worker. Kotoba can install the official
  Python install manager and its maintained Python 3.11 runtime through WinGet if Python
  3.11 is not already available.
- A Groq API key for hosted conversation and Whisper transcription.

Kotoba stores the Groq key in Windows Credential Manager. Older installations migrate
the key from their settings file on first launch; keep the app's Windows user profile
available so the saved credential can be read.

Install the Tauri prerequisites using the [official Tauri prerequisites guide](https://tauri.app/start/prerequisites/).

## Run the desktop app

From PowerShell in the repository:

```powershell
npm install
npm run tauri dev
```

Enter the Groq key in Settings. Do not put a real key in `.env` or commit it.

## Set up a voice worker

In Kotoba, open **Voice Studio** and choose **Install worker**. If Python 3.11 is missing,
Kotoba installs the official Python install manager through WinGet, installs Python 3.11
for the current user, and then builds the selected worker's isolated environment. This
requires an internet connection and can take several minutes. It does not alter the system
Python installation or require opening PowerShell or Command Prompt.

For manual setup, use a terminal and the matching Python launcher version:

```powershell
py -3.11 workers/manage.py install chatterbox
py -3.11 workers/manage.py run chatterbox
```

Or for Qwen:

```powershell
py -3.11 workers/manage.py install qwen
py -3.11 workers/manage.py run qwen
```

Worker environments, model files, and the Hugging Face cache are under
`%LOCALAPPDATA%\VoiceLanguageTutor`. The first model load may require significant disk,
RAM, and GPU memory. See [Voice Workers](VOICE_WORKERS.md).

## Build

```powershell
npm run tauri build
```

The installer packages the desktop app and worker scripts, not Python environments or
model weights. Python is provisioned by Voice Studio when needed. TTS model weights still
need to be selected and downloaded separately from Voice Studio. The
NSIS installer is configured for a per-user install; its Start Menu shortcut has not yet
been verified by installing and launching it on a clean Windows account.

## Launch without a terminal

Build the NSIS installer with `npm run tauri build`, then install the generated `.exe`
from `src-tauri/target/release/bundle/nsis/`. The installer creates a **Kotoba** folder
in the current user's Start Menu and a top-level **Kotoba** shortcut so Start search can
find it by that name. Launch Kotoba from Start; PowerShell and Command Prompt are not
needed. The NSIS installer uses a per-user install and does not require admin rights by
default. The MSI bundle is also built, but use the NSIS installer for the named Kotoba
shortcut.

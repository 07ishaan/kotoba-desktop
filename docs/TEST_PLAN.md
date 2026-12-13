# Test plan and current results

Do not treat compilation as proof that microphone, TTS, or platform permissions work.
Run this matrix on the actual target OS before marking a capability complete.

| Area | Check | Current status |
| --- | --- | --- |
| Startup | Fresh install, first launch, close/relaunch, installed launcher on each OS | Windows NSIS built; user confirmed Kotoba Start Menu launch. Linux not run |
| Settings | Save/reload Groq key, worker URL, voice, auto-play, practice mode, correction level | Keyring storage and legacy migration implemented; Windows save/reload and Linux Secret Service still need manual checks |
| Chat | Missing key, valid key, API errors, long context, retries, each practice mode | Not run |
| Corrections | Correct an incorrect and already-correct sentence; confirm correction persists with the chat | Implemented and build checked; Groq correction behavior not manually exercised |
| Persistence | Create two chats, restart, restore each and continue | Not run; code path added, runtime unverified |
| Migration | Open an existing database and retain all old chat records | Not run |
| Microphone | Grant/deny permission, record, stop, edit, cancel | Not run; duration, cancellation, and draft review controls added |
| Whisper | Japanese, English, automatic detection, network/API failure | Not run; hosted; automatic detection option added |
| Worker setup | Install each Python environment and query `/health` | Windows Chatterbox install/start confirmed by user; Qwen and Linux not run |
| Chatterbox | Model download, Japanese synthesis, reference clip, WAV playback | Windows installation and Japanese synthesis/playback confirmed by user; reference-clip flow not rechecked |
| Qwen | CustomVoice, VoiceDesign, Base clone, model switch/unload, OOM | Not run |
| Model manager | Resume/retry download, state after restart, remove, no weight duplication | Not run; state and removal code added, download progress incomplete |
| Learning data | Create/edit/delete/search, FSRS-7 Again/Hard/Good/Easy ratings, due dates, review logs, and restart persistence | Build and Rust checks passed; scheduler flow not manually exercised |
| Learning import/export | Export and re-import each category, malformed JSON and wrong-category file | Implemented and build checked; round-trip not manually exercised |
| Study activity | Active study time, microphone time, listening time, daily streak, and seven-day chart | Implemented and build checked; runtime accumulation and restart persistence not manually checked |
| Platform UI | Resize, minimum size, keyboard focus, font fallback | Not run |
| Windows | Tauri dev/build, WebView2 mic prompt, release installer | NSIS build and installed Kotoba shortcut confirmed; WebView2 mic prompt still not verified |
| macOS | Universal DMG, Intel and Apple Silicon launches, microphone prompt, Keychain, worker setup | Configuration and bootstrap added; no Mac host available here, so not run |
| Linux packaging | Flatpak build/install/upgrade on a distro with Flatpak; native RPM/DEB/AppImage | Manifest and build script added; no Linux builder available here, so not run |
| Linux runtime | WebKitGTK, Wayland and X11, PipeWire/portal, Secret Service, worker provisioning, CUDA/CPU | Not run |
| Recovery | Worker crash, bad WAV, malformed database row, backup/restore | Backup and restore flow confirmed by user; crash and malformed-data recovery still need checks |

## Available environment during this pass

The shared Windows development environment has Node/npm, Rust/Cargo, Python 3.11, and an
installed Chatterbox environment. The user confirmed Windows Chatterbox speech works.
No Mac or Bazzite/Linux desktop is available in this environment. `cargo check` passed
after adding the macOS Keychain dependencies; the first `--locked` check correctly required
Cargo.lock to record those target dependencies. The Flatpak YAML, AppStream XML, macOS Tauri
config, Info.plist, and shell script syntax were checked. These checks do not replace native
builds; macOS universal packaging and Linux packaging/runtime behavior remain unverified.

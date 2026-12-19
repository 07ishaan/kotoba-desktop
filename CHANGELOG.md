# Changelog

## Unreleased

- Stop prolonged Qwen Base codec repetition after checking decoded silence.
  Trim excess trailing silence in Qwen WAVs, leaving 200 ms after the last
  audible sample when trimming.

- Scoped generated speech to the active voice and conversation. Added Qwen Base
  output checks, one bounded retry, managed synthesis timeouts, stage feedback,
  a conversation stop control and Linux playback recovery. Only Chatterbox adds cheerful
  endings. All Qwen variants preserve the original punctuation.
- Added device preferences, chat-to-study drafts, library filters and sorting,
  history search and learned counts by JLPT level. Grouped file actions under
  Manage files and added a twilight illustration and reduced-motion styling.
- See [desktop review](docs/DESKTOP_REVIEW.md) for test scope and remaining gaps.

- Grant microphone permission requests to Kotoba's Tauri WebView while leaving camera
  requests ungranted, fixing WebKitGTK's Linux default-deny behavior.
- Prefer concurrent `uv pip` downloads for worker dependencies when the managed helper is
  available; retain `pip` as a fallback.

- Fixed Linux and macOS worker setup when standalone Python cannot bootstrap pip through `ensurepip`; virtual environments now use Kotoba's verified `uv` helper to seed pip.
- Added the Hugging Face Xet transfer backend and high-performance mode to model downloads,
  repairing older CLI setups that lack Xet. Voice Studio distinguishes first-time transfer
  setup and updates progress whenever bytes arrive.

- Added a GitHub Actions workflow to build Linux RPM/DEB/AppImage installers and a universal
  macOS DMG for Intel and Apple Silicon, with downloadable 30-day artifacts.
- Fixed the macOS build script's trailing line ending so successful DMG builds also finish
  the script and upload their artifact.
- Fixed Unix worker process-group setup and converted the Tauri PNG icon to RGBA for
  native Linux and macOS builds.
- Made first model download provision Python 3.11 if needed and install the Hugging Face CLI
  into a separate lightweight managed environment; model downloads no longer require a
  separate system-wide CLI or a TTS worker to be installed first. Aligned macOS worker
  paths with the Rust app's Application Support data directory.
- Updated the Linux and universal macOS build scripts to apply their platform-specific
  Tauri bundle configurations, keeping the shared audio-save fix and Qwen worker included
  in those builds.
- Fixed WAV saving to use the generated audio Blob directly instead of re-fetching its
  temporary WebView blob URL, which could fail in the desktop webview.
- Reduced Qwen response latency by reusing encoded Base reference-voice prompts, switching
  off simulated streaming input, and restoring upstream recommended sampling with a fixed
  seed instead of slow/stiff greedy decoding. Cache clears on model unload, switch, and OOM.
- Added a universal macOS DMG build for Intel and Apple Silicon, macOS Keychain storage,
  microphone usage text, and SHA-256-verified per-architecture Python bootstrap. macOS
  worker inference currently uses CPU; signing/notarization credentials and Mac hardware
  validation are needed before public distribution.
- Added a local Flatpak manifest and build script for common Flatpak desktops, including
  Bazzite KDE, Fedora, Ubuntu, and Debian. It packages the Tauri app and its worker
  resources with Wayland/X11, portal, audio, network, Secret Service, and GPU-device
  permissions. Flathub publishing and GPU behavior still need Linux validation; CUDA depends
  on the host NVIDIA Flatpak driver integration.
- Added a Linux-specific Tauri configuration for RPM, DEB, and AppImage bundles, plus a
  Fedora build script and Bazzite/Distrobox setup guide. Linux worker setup now provisions
  Python 3.11 in Kotoba's user data via a SHA-256-verified uv binary when system Python is
  unavailable, and Linux worker shutdown signals the managed process group to release CUDA.
  Windows bundle configuration remains separate; native Linux builds and Bazzite hardware
  validation are still required.
- Made Windows Voice Studio worker setup bootstrap a maintained Python 3.11 runtime
  through the official Python install manager when the user has no compatible Python.
  The desktop install remains a small per-user setup; voice model weights and the user's
  Groq API key remain separate setup steps.
- Changed the JLPT level choices in Add entry to bulk-add all bundled entries for that
  level and category in one SQLite transaction; repeat imports update matching dictionary
  records without duplicating them or discarding FSRS history. Added confirmation prompts
  to individual study-entry and character-picture removals.
- Added an Add entry menu that offers manual entry or bulk-adds the matching vocabulary,
  grammar, or kanji dictionary entries at a chosen JLPT level from N5 through N1.
- Added FSRS-7 scheduling to vocabulary, grammar, and kanji reviews, including Again,
  Hard, Good, and Easy ratings, due-card queues, persisted scheduling states, and review logs.
  Existing study entries are preserved and enter the scheduler as new cards when first reviewed.
- Added streamed Groq replies with provider token usage, Qwen speaker choice, Voice Studio
  previews and live worker loading/VRAM status, cancellable model download progress with
  SHA-256 validation, and a bundled OpenJLPT N5–N1 reference dictionary for vocabulary,
  kanji, and grammar with its CC BY-SA 4.0 notices and source attribution.
- Added persistent multiple-character management: save a character, create another while
  saving the current one, and switch between saved characters. Existing single-character
  settings are migrated into the character library.
- Added character profile pictures in Character Studio, with a preview, change/remove actions,
  and display beside tutor messages. Images are validated, limited to 2 MB, and persisted with
  character settings so they are included in Kotoba backups.
- Aligned profile-picture controls and added a crop screen with horizontal/vertical framing and
  zoom controls; the selected square crop is normalized before saving.
- Added an optional per-character voice design prompt and passed it to Qwen3-TTS 0.6B/1.7B
  CustomVoice and 1.7B VoiceDesign synthesis; Chatterbox and Qwen Base ignore the prompt.
- Capitalized the Kotoba wordmark in the application sidebar.
- Hardened tutor reply parsing so leaked correction labels and “No correction needed” text
  are removed from the spoken target-language bubble and useful corrections stay in the note.
- Changed the Qwen worker installer to use the available Python 3.11 runtime in its own
  virtual environment instead of requiring Python 3.12, which was missing on Windows.
- Fixed Qwen GPU repair to replace its default CPU-only PyTorch with CUDA 12.4 wheels
  when an NVIDIA GPU is detected.
- Fixed Qwen Base reference-audio synthesis without a transcript by using x-vector-only
  cloning; added an optional reference transcript field to Character Studio for ICL mode.
- Added a second managed-worker cleanup path on Tauri's final event-loop exit, in addition
  to window-close cleanup, so Qwen and Chatterbox process trees are stopped on app exit.
- Set Qwen3-TTS 1.7B Base as the default TTS engine, including a one-time migration of
  the existing Chatterbox default; later manual engine selections remain persistent.
- Moved Qwen3-TTS 1.7B Base to the top of Voice Studio's model list and marked it
  Default · Recommended.
- Audited and preserved all 18 files from the supplied fixed Rust/Tauri ZIP.
- Initialized Git and checkpointed the supplied project foundation.
- Fixed chat-save camelCase deserialization and added persistent, distinct conversation
  IDs, History UI, load-chat support, and safe title retention across turns.
- Added SQLite migration bookkeeping without replacing the existing chats table.
- Added persistent manual vocabulary, grammar, and kanji entries with learned status and
  progress counts derived from saved records.
- Added installed-model discovery, confirmed model removal, localhost URL validation,
  backend model/repository allowlisting, and nonblocking Hugging Face CLI downloads.
- Added isolated, lazy-loading Chatterbox and Qwen FastAPI worker implementations and a
  Python environment manager that binds workers to loopback.
- Added Voice Studio worker install/start/health/stop commands, single-managed-engine
  switching, desktop worker logs, microphone duration/cancellation, and automatic Whisper
  detection.
- Added a persisted preferred Groq model while retaining the existing fallback models.
- Added in-chat voice play/pause, stop, seek, volume, and a bounded three-clip in-memory
  cache. Audio object URLs are released when evicted or when the application closes.
- Added persisted conversation modes and correction intensity, including immersion,
  grammar, vocabulary, roleplay, interview, JLPT, daily, and listening practice prompts.
- Added generic UTF-8 `.txt` import and export to Vocabulary, Grammar, and Kanji. It
  supports one Japanese entry per line and tab-delimited columns with a header, preserves
  existing records, and maps available reading, meaning, example, and JLPT fields.
- Added a confirmed, category-scoped action to clear all Vocabulary, Grammar, or Kanji
  entries while leaving the other learning libraries untouched.
- Updated Chatterbox installation to require 0.1.7+, avoid the Python 3.11-incompatible
  legacy `pkuseg` build, and keep `setuptools<81` for Perth watermark initialization.
- Added worker runtime readiness checks so incomplete Chatterbox environments return to
  the install/repair action instead of appearing ready.
- Added Windows, Bazzite, worker, model-management, release, architecture, and
  troubleshooting documentation.
- Reduced the minimum window width and added responsive navigation styling.
- Added per-chat delete and clear-history actions with confirmation, plus styled dropdowns
  whose menu layer stays above the scrolling conversation. The user confirmed both now work.
- Added Windows NSIS Start Menu configuration and Linux RPM/DEB desktop-entry template so
  installed builds can launch from the system app menu without opening a terminal.
- Added a top-level Kotoba Start Menu shortcut in the NSIS install hook; repaired the
  current user's shortcut so Start search can find the already-installed app as Kotoba.
- Persisted Chatterbox playback speed through Rust settings, with range validation and
  a safe `0.8x` fallback for missing or invalid saved values.
- Added flashcard review for saved vocabulary, grammar, and kanji, with answer reveal,
  next-card navigation, and persistent learned-status updates.
- Increased Chatterbox expressiveness for cheerful sentence endings and reduced CFG weight
  to balance the lift with conversational pacing; both parameters remain API-signature gated.
- Added portable `.kotoba` backups for the SQLite database, settings, and imported voice
  references, plus validated restore with an automatic pre-restore database safety copy.
- Moved the Groq API key to Windows Credential Manager / Linux Secret Service, added
  first-launch migration from older plaintext settings, and excluded the key from backups.
- Added SQLite-backed activity time, speaking time, listening time, daily streaks, and a
  seven-day chart. Time is counted only while the app is visible and active, recording, or
  playing generated voice audio.
- Added on-demand learner-message corrections with corrected and natural alternatives,
  grammar and explanation notes, plus examples saved in chat history.
- Added JSON import/export for vocabulary, grammar, and kanji libraries, with category,
  entry-count, data-shape, and file-size validation.

## Known verification limits

Frontend builds and Rust checks pass in the current Windows environment. Windows NSIS
installer generation and the Kotoba Start Menu shortcut have been confirmed. Linux RPM/DEB
package generation and KDE launch require testing on a Fedora/Bazzite-compatible host;
no Bazzite filesystem is available in this environment. Qwen inference and cross-platform
  microphone behavior also remain unverified.

- Added five-second auto-dismiss for bottom-right notifications, JLPT-level filtering for vocabulary, grammar, and kanji JSON/.txt imports, and a responsive, grouped learning toolbar to give multi-action pages more room.

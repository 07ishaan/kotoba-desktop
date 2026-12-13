# Architecture and implementation status

## Current structure

- `src/`: React, TypeScript, Vite, and the Japanese learning UI.
- `src-tauri/`: Tauri 2 desktop shell, Rust commands, Groq HTTP calls, SQLite storage,
  and model download command.
- `workers/chatterbox/`: isolated FastAPI adapter for Chatterbox Multilingual.
- `workers/qwen/`: isolated FastAPI adapter for Qwen3-TTS model variants.
- `workers/manage.py`: creates per-engine Python virtual environments in user data and
  launches workers on `127.0.0.1`.

The supplied Rust/Tauri ZIP remains the foundation. SQLite's existing `chats` table is
kept in place; initialization adds a migration ledger and timestamp index. Settings
remain in the existing JSON file for compatibility. The Chatterbox playback speed
persists as a validated `0.5x`–`1.5x` setting; missing or invalid values use `0.8x`.
The Groq API key uses the OS credential store (Windows Credential Manager or Linux Secret
Service); older plaintext settings are migrated on load. Backup files omit the API key.
Settings includes an exportable `.kotoba` backup containing a consistent SQLite backup,
settings, and imported reference-audio files. Restore validates the database and keeps a
pre-restore database snapshot under the application data directory.

## Request flows

Chat and hosted Whisper calls go from the frontend through Tauri commands to Groq. Audio
generation goes through Rust to the local worker and returns WAV bytes to the frontend.
The Chatterbox and Qwen adapters each load at most one model lazily and serialize
inference. Qwen uses port 17495; Chatterbox uses 17494. The Rust TTS command selects the
Qwen port automatically when the configured URL uses the default Chatterbox port.

The model download command still shells out to the `hf` CLI. Voice Studio can install
the selected engine's isolated environment using the matching Python runtime, then
start, health-check, and stop it. Windows provisions Python through Python Install
Manager/WinGet when needed; Linux uses system Python 3.11 or downloads a hash-pinned uv
binary and provisions Python in app data. Starting one managed worker stops
the other managed engine first. Worker logs are saved under the app data `logs` directory.
Crash restart, manual-process discovery, and install progress remain future work. Worker
adapter source and setup manager are bundled; Python runtimes and model weights are not.

## Phase plan and status

1. **Repository audit:** completed. The supplied ZIP's 18 files matched the starting
   checkout. A Git repository was initialized and the source baseline committed.
2. **Core desktop and data:** in progress. Chat IDs, load-chat command, History screen,
   save payload casing, and migration-safe schema initialization are implemented.
   Backup/restore is implemented. Multiple profiles and secure API-key storage remain.
3. **AI conversation:** partial. Groq chat, prompt personalization, configurable model
   fallbacks, practice modes, persisted correction intensity, and on-demand structured
   message corrections exist. Streaming, token-use reporting, and retry tuning remain.
4. **Voice:** partial. Local worker adapters, environment management, worker
   start/health/stop, microphone duration/cancellation, automatic Whisper language
   detection, and in-chat audio playback controls are present. Windows Chatterbox
   installation and Japanese synthesis were manually confirmed by the user. Reference
   voice selection UI and playback controls are implemented. Qwen and Linux audio still
   need verification; streaming audio remains future work.
5. **Japanese learning:** manual vocabulary, grammar, and kanji entry plus learned
   status are stored in SQLite; saved entries use FSRS-7 review scheduling with persisted
   card state and review logs, and can be imported
   or exported as validated category-specific JSON. The bundled OpenJLPT N5–N1 reference
   data is browsable offline and can be copied into personal study lists; its community
   levels are marked unofficial and its license/attribution notices ship beside the data.
   Progress
   counts are based on saved rows. Active foreground use, microphone capture, and generated
   audio playback contribute to daily study-time, speaking, and listening records; streaks
   and a seven-day chart use those stored records. More advanced linked kanji/vocabulary,
   example validation, and JLPT progress goals remain.
6. **Cross-platform:** shared paths and loopback worker binding are used. Windows and
   Linux runtime testing remains necessary, especially microphone permissions and
   WebKitGTK under Wayland/X11.
7. **Release:** Windows NSIS installer generation and installed Kotoba Start Menu
   launch were confirmed. Linux RPM, DEB, and AppImage configuration plus a Fedora build
   script are present; a Linux build and Bazzite installation have not been run because no
   Linux environment is available here. Follow the guides and [`TEST_PLAN.md`](TEST_PLAN.md)
   to verify launchers on each target OS.

## Security boundaries and known gaps

- Never bind a worker to `0.0.0.0`; `manage.py` uses `127.0.0.1`.
- API keys are not included in settings JSON or backup files. Linux needs an available
  Secret Service/keyring; confirm this integration on the later Linux build.
- Model downloads are constrained to a backend-owned ID/repository allowlist. Do not
  execute downloaded repository scripts.
- Local worker HTTP endpoints are unauthenticated; loopback binding limits network
  exposure but is not a complete local process security boundary.
- No claim of Windows/Linux microphone or TTS runtime success is made until exercised.

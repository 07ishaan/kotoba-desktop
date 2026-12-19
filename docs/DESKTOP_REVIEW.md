# Desktop review and verification

## Scope

Reviewed the React navigation and learning flows, Rust commands and storage, Tauri configuration, Python worker installation and synthesis, platform scripts and test documentation. This pass prioritizes the reported voice failures, learning workflow gaps and UI accessibility. It does not certify the full release matrix.

| Area | Implemented in source | Remaining checks or gaps |
| --- | --- | --- |
| Conversation | Groq, corrections, translations, playback, history search and Study drafts | Live API error recovery and long sessions. Chat-wide furigana and romaji controls remain incomplete. |
| Characters | Profile editing, crop, library and voice reference | Check voice identity across different sentences and character changes by ear. |
| Voice Studio | Engine selection, model and worker management, reference transcript checks | Test interrupted installs and model downloads on clean operating systems. Recheck all voice variants and VRAM under load. |
| Speech | Microphone selection, supported output selection, playback recovery, bounded Qwen retries | Physical devices, permissions, WebKitGTK playback, CPU latency and native process shutdown require desktop testing. |
| Study | Personal lists, dictionary, reviews, filters, sorting and level counts | Level counts measure saved entries only. Full vocabulary to kanji cross-linking remains incomplete. |
| Data and distribution | SQLite, keyring, backups, platform build scripts | Test backup and restore in disposable profiles, update installs, fresh Bazzite and macOS builds. |

## Voice troubleshooting

Use a saved Qwen Base character with one clean voice clip and its exact transcript. Compare Preview, automatic speech, Play voice and Regenerate voice on the same line. Switch characters during a generation and check that old audio never starts.

Waiting for worker means another request is in the queue. Checking worker includes startup. Generating speech means Kotoba is awaiting the WAV. A managed synthesis has a 120 second base deadline plus two seconds per character, capped at 15 minutes. Very slow CPU runs may hit that limit. Stop worker interrupts local processing and releases the worker. Try Play voice again to restart. If playback fails after synthesis, save the WAV to distinguish a media error from a synthesis failure.

On Bazzite check the qwen-worker.log file under the application data logs directory. Compare decode start and result times with the UI stage. Reproduce on KDE Wayland after cold start, after a preview, and after ten automatic replies. Test PipeWire default device changes and verify the app exits without a remaining worker. Do not share personal clips, transcripts or keys.

## Local evidence

- Windows RTX 3060, installed Qwen Base, three direct worker syntheses. Repeating the same greeting after a different two-sentence reply yielded identical WAV bytes. No speaker similarity score was calculated.
- Nine Python tests for environment recovery and Qwen decode handling. Run python -B -m unittest discover -s workers/tests -v with the worker interpreter.
- Two Rust tests for timeout arithmetic and process ID matching. Run cargo test --manifest-path src-tauri/Cargo.toml --lib.
- Run npm run build then node scripts/ui-smoke.cjs with Chrome installed and playwright-core available to Node. The smoke test uses a simulated desktop bridge and Linux user agent in Chrome. It covers a stalled request and cancellation, history filtering, selection to draft, keyboard filters, level totals, device settings and reduced motion. It cannot validate WebKitGTK.
- Vite reports large dictionary chunks. Measure dictionary loading on lower-memory devices before changing the dataset layout.

## Qwen silence regression

The full-text Base pass checks repeated frames for a quiet final second following
audible output. The check depends on the installed Qwen talker interface. The
worker still trims quiet WAV tails if that interface is unavailable. The check
can mistake an unusually long internal silent loop for the end of a reply.
Compare sentence endings, particularly in slower multi-sentence samples.

On a Windows RTX 3060, two affected replies took 24.28 and 23.58 seconds to
decode before the change and 17.27 and 17.70 seconds after it. Their final WAVs
lasted 5.18 and 4.70 seconds. The last active 80 ms windows stayed the same.
A two-sentence control remained 4.72 seconds. These are individual runs.

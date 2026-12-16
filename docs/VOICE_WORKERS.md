# Voice worker setup and API

Each engine uses its own Python environment and listens only on loopback. Workers load
their model on the first synthesis request and serialize generation within the process.
The current adapters expose `GET /health`, `POST /synthesize`, `POST /unload`, and
`POST /shutdown`. Desktop shutdown requests the worker to exit, then verifies the
health endpoint stops responding; Windows also terminates the tracked process tree
as a fallback. Closing the main window terminates every app-managed worker process
tree as well, releasing its CUDA context and model memory.

## Install and run

Chatterbox requires Python 3.11:

```bash
python3.11 workers/manage.py install chatterbox
python3.11 workers/manage.py run chatterbox
```

The Chatterbox installer requires `chatterbox-tts` 0.1.7 or newer and
bootstraps NumPy in its isolated environment. Older releases depend on the
`pkuseg` extension, which fails to compile against Python 3.11 on Windows.
It also pins `setuptools<81` because Chatterbox's Perth watermark package
still imports `pkg_resources`. Kotoba checks that the watermark class loads,
and repairs/restarts the worker if its environment is incomplete.
When `nvidia-smi` detects an NVIDIA GPU, both the Chatterbox and Qwen installers
replace CPU-only PyTorch with official CUDA 12.4 PyTorch 2.6.0 wheels after installing
the worker requirements. Use **Repair / enable GPU** in Voice Studio to update an
existing CPU-only worker; model weights remain in the separate app data model directory.
Without an NVIDIA GPU, the installer keeps the regular PyTorch CPU build. On Windows,
repair first stops Kotoba-owned worker process trees and checks for leftover worker
launchers before recreating the virtual environment.
Voice Studio provisions the Hugging Face `hf` CLI into a separate lightweight environment
automatically the first time the user downloads a model. Worker setup remains independent.
The Chatterbox adapter uses a trailing quiet-gap heuristic to remove post-speech
artifacts. It does not trim or fade every generated waveform, which could otherwise
clip the final phoneme.
Japanese full stops receive an audio-only cheerful ending cue across TTS engines; chat
text and displayed punctuation stay as generated. Chatterbox uses a modest
expressiveness setting, and Qwen CustomVoice/VoiceDesign use a warm delivery
instruction. These are prosody cues, not guaranteed phrase-final pitch contours.
Characters can optionally use a reference clip with Chatterbox Multilingual or Qwen3-TTS
Base voice cloning. Kotoba copies the selected file into its local `voice-references`
app-data folder and passes that app-owned path to the worker at synthesis time. WAV is
recommended; the worker must be able to decode any other selected format. Qwen
CustomVoice and VoiceDesign do not use this reference clip. For Qwen Base, Kotoba uses
x-vector-only cloning if the optional reference transcript is blank; entering the exact
spoken words enables Qwen's ICL mode and can improve cloning quality.
Qwen uses the upstream recommended sampling path with a fixed seed for repeatable
decoding. Base voice-clone prompts are cached for recently used reference clips, avoiding
re-encoding the same speaker audio on every reply; the cache is cleared when the model is
unloaded or switched. Generation uses non-streaming text mode to avoid the extra simulated
streaming work. For Qwen Base, add the exact transcript for the same reference clip in
Character Studio; without it, the worker uses speaker-embedding-only mode, which can clone
less consistently. Keep the same saved character and reference clip between turns.

Qwen works with Python 3.11 or newer; the upstream guide recommends Python 3.12.
Kotoba currently uses Python 3.11 for its Qwen environment so it works on systems
that already installed Python 3.11 for Chatterbox. The two environments remain isolated.

```bash
python3.11 workers/manage.py install qwen
python3.11 workers/manage.py run qwen
```

On Windows, use `py -3.11` in place of `python3.11`.
The manager stores environments under the platform data directory and chooses models
from its `models` subdirectory. Set `KOTOBA_DEVICE=cpu` to force CPU. The default is
CUDA when available, then CPU.

Worker processes started manually stay in the foreground so Ctrl+C shuts them down.
Voice Studio can install the selected worker environment, start/stop it, check its health
endpoint, and stop the other app-managed engine before switching engines. Install progress
is currently shown as one busy state. Desktop-started logs are under
`<app-data>/VoiceLanguageTutor/logs`. Automatic crash restart, detailed install/model
loading progress, and VRAM telemetry are future work.

On Windows, Voice Studio first uses an existing Python 3.11. If it is missing, it installs
the official Python install manager through WinGet and provisions the maintained Python
3.11 runtime for the current user, then uses that interpreter to create the worker
environment. This setup downloads Python and ML dependencies and needs internet access.
If WinGet is unavailable or blocked by device policy, install Python 3.11 manually and
retry. On Linux, Voice Studio first uses `python3.11` from `PATH`. If it is missing, Kotoba
downloads the pinned Astral `uv` release, verifies its SHA-256, and provisions Python 3.11
under the app's user data directory. It never installs Python packages into the Linux
host. The current bootstrap supports x86_64 and aarch64; other Linux architectures need a
system Python 3.11 installation.

When available, worker dependency installation uses Kotoba's app-managed `uv pip` for
concurrent wheel downloads, with `pip` as a fallback. Network throughput still depends on
the package index, network route, and disk speed.

Python, worker environments, and model weights are separate downloads. The desktop
installer does not bundle multi-gigabyte voice weights; select a model in Voice Studio to
download it. No Groq API key is installed by the launcher; users enter their own key in
Settings for hosted chat and Whisper transcription.

## Request formats

Chatterbox:

```json
{"text":"こんにちは。今日は元気ですか？","language":"ja","engine":"chatterbox-multilingual"}
```

Qwen uses the selected catalog ID as `engine`, for example
`qwen3-tts-0.6b-custom`, `qwen3-tts-1.7b-design`, or `qwen3-tts-1.7b-base`. Optional
fields are `speaker`, `instruct`, `reference_audio` (a local path), and `reference_text`.
The Base voice-clone model requires reference audio. The endpoint returns PCM16 WAV.

## Upstream APIs

The Chatterbox adapter uses the multilingual `from_local` and `generate` APIs, including
`language_id` and optional reference audio. The current upstream documents its multilingual
class and supported language IDs in the [Chatterbox README](https://github.com/resemble-ai/chatterbox).
Qwen uses `Qwen3TTSModel.from_pretrained` and chooses `generate_custom_voice`,
`generate_voice_design`, or `generate_voice_clone` according to model type. See the
[Qwen3-TTS quickstart and model API](https://github.com/QwenLM/Qwen3-TTS).

These upstream libraries can change. Install pinned, tested versions before release and
validate function signatures in each isolated environment. No inference run was possible
in the current environment.

On Linux and macOS, virtual environments are seeded with pip, setuptools, and wheel by Kotoba's verified `uv` helper instead of Python `ensurepip`; this supports standalone Python runtimes that do not include the `ensurepip` bootstrap.

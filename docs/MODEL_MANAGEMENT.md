# Model management

Desktop model catalog metadata currently lives in `src/App.tsx`. The Rust download
command accepts a limited set of model IDs and invokes the Hugging Face `hf` CLI. Model
files are stored below the app's local data directory under `models/<model-id>`; worker
environments use the same base directory.

Before downloading, review the model card and license. Model weights are not included in
the desktop installer. Do not run scripts from downloaded repositories. Current gaps:

- Download progress, cancellation, and checksum/manifest verification are not implemented.
- Installed-state discovery checks the completion marker and expected weight files.
- The Rust command validates the requested model ID against its official repository.
- Removing the app-local model directory may leave blobs in the shared Hugging Face
  cache; cache pruning is not implemented.
- Chatterbox/Qwen workers load lazily. Voice Studio stops the other app-managed worker
  on engine switch; manually started orphan processes are not discovered or coordinated.
- Hardware suitability depends on model, audio length, precision, driver, and concurrent
  GPU work; model size alone does not guarantee an RTX 3060 fit.

For Qwen model variants and upstream downloads, use the [official Qwen model list](https://github.com/QwenLM/Qwen3-TTS).

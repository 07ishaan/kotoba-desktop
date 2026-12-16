# Model management

Desktop model catalog metadata currently lives in `src/App.tsx`. The Rust download
command accepts a limited set of model IDs and invokes a Kotoba-managed Hugging Face `hf`
CLI environment. On the first model download, Kotoba provisions Python 3.11 if needed and
downloads `huggingface_hub[cli,hf_xet]` plus `hf_xet>=1.7` into an isolated environment.
The Xet backend provides chunked transfers, with high-performance mode enabled while
models download. Voice Studio identifies first-time setup separately. No separate global
CLI installation or TTS worker installation is required before downloading a model.
Model files are stored below the app's local data directory under `models/<model-id>`;
worker and CLI environments use the same base directory. Worker dependency installation
uses Kotoba's app-managed `uv` helper when available, which downloads independent wheels
concurrently; it falls back to `pip` otherwise. Hugging Face model transfers use
`hf_xet` high-performance mode. Actual throughput depends on network routing, the package
or model host, and disk speed. Compare Hugging Face CDN speed at
[fast.hf.co](https://fast.hf.co/).

Before downloading, review the model card and license. Model weights are not included in
the desktop installer. Do not run scripts from downloaded repositories. Downloads support
progress, cancellation, resume, and SHA-256 verification. Progress is estimated from local
file sizes, and checksum verification reads model files after transfer, which can take extra
time for large models. Remaining gaps:
- Installed-state discovery checks the completion marker and expected weight files.
- The Rust command validates the requested model ID against its official repository.
- Removing the app-local model directory may leave blobs in the shared Hugging Face
  cache; cache pruning is not implemented.
- Chatterbox/Qwen workers load lazily. Voice Studio stops the other app-managed worker
  on engine switch; manually started orphan processes are not discovered or coordinated.
- Hardware suitability depends on model, audio length, precision, driver, and concurrent
  GPU work; model size alone does not guarantee an RTX 3060 fit.

For Qwen model variants and upstream downloads, use the [official Qwen model list](https://github.com/QwenLM/Qwen3-TTS).


"""Local Chatterbox Multilingual worker. Loads one model lazily per process."""
from __future__ import annotations

import io
import importlib.metadata
import inspect
import os
import signal
import threading
import time
import traceback
from pathlib import Path

import numpy as np
import soundfile as sf
import torch
from fastapi import FastAPI, HTTPException
from fastapi.responses import Response
from pydantic import BaseModel, Field

app = FastAPI(title="Kotoba Chatterbox Worker")
lock = threading.Lock()
model = None
model_path: Path | None = None
loading_model: str | None = None
last_load_error: str | None = None
MODEL_ROOT = Path(os.environ.get("KOTOBA_MODEL_ROOT", "models"))
MODEL_ID = "chatterbox-multilingual"


class SynthesisRequest(BaseModel):
    text: str = Field(min_length=1, max_length=4000)
    language: str = "ja"
    engine: str = MODEL_ID
    reference_audio: str | None = None
    reference_text: str | None = None


def trim_quiet_glitch_tail(audio: np.ndarray, sample_rate: int) -> np.ndarray:
    """Remove a low-level artifact block after a sustained quiet gap near the end."""
    if audio.ndim != 1 or audio.size < sample_rate // 2:
        return audio
    frame_size = max(1, sample_rate // 50)  # 20 ms energy frames
    frame_count = audio.size // frame_size
    if frame_count < 10:
        return audio
    framed = audio[:frame_count * frame_size].reshape(frame_count, frame_size)
    rms = np.sqrt(np.mean(np.square(framed, dtype=np.float32), axis=1))
    reference = float(np.percentile(rms, 90))
    quiet_threshold = max(0.002, reference * 0.035)
    speech_threshold = max(0.008, reference * 0.18)
    tail_start = max(0, frame_count - int(np.ceil(4.0 * sample_rate / frame_size)))

    run_start: int | None = None
    for index in range(tail_start, frame_count):
        if rms[index] < quiet_threshold:
            if run_start is None:
                run_start = index
            continue
        if run_start is not None:
            quiet_frames = index - run_start
            continuation = rms[index:]
            active = continuation >= max(0.003, reference * 0.06)
            # A short click can cross the energy threshold, but a spoken phrase
            # has several consecutive active frames. Preserve that phrase even
            # when it follows a long inter-sentence pause.
            padded = np.pad(active.astype(np.int8), (1, 1))
            edges = np.diff(padded)
            run_lengths = np.flatnonzero(edges == -1) - np.flatnonzero(edges == 1)
            speech_continuation = bool(run_lengths.size and np.max(run_lengths) >= 4)
            if quiet_frames >= 10 and not speech_continuation:
                cutoff = max(1, run_start * frame_size - sample_rate // 50)
                return audio[:cutoff]
            run_start = None
    if run_start is not None and frame_count - run_start >= 10:
        cutoff = max(1, run_start * frame_size - sample_rate // 50)
        return audio[:cutoff]
    return audio


def device_name() -> str:
    requested = os.environ.get("KOTOBA_DEVICE", "auto").lower()
    if requested == "cpu":
        return "cpu"
    if requested in ("cuda", "auto") and torch.cuda.is_available():
        return "cuda"
    if requested == "cuda":
        raise RuntimeError("CUDA was requested, but torch.cuda.is_available() is false.")
    return "cpu"


def load_model():
    global model, model_path, loading_model, last_load_error
    path = (MODEL_ROOT / MODEL_ID).resolve()
    if not path.is_dir():
        raise FileNotFoundError(f"Downloaded Chatterbox model directory not found: {path}")
    if model is not None and model_path == path:
        return model
    if model is not None:
        del model
        model = None
        if torch.cuda.is_available():
            torch.cuda.empty_cache()
    from chatterbox.mtl_tts import ChatterboxMultilingualTTS

    loader = getattr(ChatterboxMultilingualTTS, "from_local", None)
    if loader is None:
        raise RuntimeError("Installed Chatterbox version has no from_local loader; check its version/API.")
    loader_parameters = inspect.signature(loader).parameters
    if "device" not in loader_parameters:
        raise RuntimeError(f"Chatterbox from_local signature is unsupported: {inspect.signature(loader)}")
    loading_model = MODEL_ID
    last_load_error = None
    try:
        model = loader(str(path), device=device_name())
        generate_parameters = inspect.signature(model.generate).parameters
        if "language_id" not in generate_parameters:
            del model
            model = None
            raise RuntimeError(f"Chatterbox generate signature lacks language_id: {inspect.signature(ChatterboxMultilingualTTS.generate)}")
        model_path = path
        return model
    except Exception as exc:
        last_load_error = f"{type(exc).__name__}: {exc}"
        raise
    finally:
        loading_model = None


@app.get("/health")
def health():
    memory = None
    if torch.cuda.is_available():
        free, total = torch.cuda.mem_get_info()
        memory = {"total_bytes": total, "free_bytes": free,
                  "allocated_bytes": torch.cuda.memory_allocated(),
                  "reserved_bytes": torch.cuda.memory_reserved()}
    return {"ok": True, "engine": MODEL_ID, "model_loaded": model is not None,
            "model_path": str(model_path) if model_path else None,
            "loading_model": loading_model, "last_load_error": last_load_error,
            "gpu_memory": memory,
            "cuda_available": torch.cuda.is_available(), "device": device_name(),
            "package_version": importlib.metadata.version("chatterbox-tts")}


@app.post("/shutdown")
def shutdown():
    def stop_process():
        time.sleep(0.2)
        os.kill(os.getpid(), signal.SIGTERM)
    threading.Thread(target=stop_process, daemon=True).start()
    return {"ok": True, "stopping": True}


@app.post("/synthesize")
def synthesize(request: SynthesisRequest):
    if request.engine != MODEL_ID:
        raise HTTPException(400, "This worker only serves chatterbox-multilingual.")
    if not request.reference_audio or not request.reference_audio.strip() or not request.reference_text or not request.reference_text.strip():
        raise HTTPException(400, "Voice cloning requires reference audio and its exact transcript.")
    try:
        with lock:
            active = load_model()
            # Use an audio-only sentence-ending cue so the displayed Japanese
            # remains unchanged while declarative stops sound more upbeat.
            spoken_text = request.text.replace("。", "！")
            kwargs = {"language_id": request.language}
            if "exaggeration" in inspect.signature(active.generate).parameters:
                # The model uses this as its emotion/prosody signal. A clearer
                # uplift helps sentence-final exclamation cues survive synthesis.
                kwargs["exaggeration"] = 0.75
            if "cfg_weight" in inspect.signature(active.generate).parameters:
                # Keep the more expressive delivery conversational and measured.
                kwargs["cfg_weight"] = 0.35
            # Slightly cooler sampling reduces unstable syllable bursts in some
            # multilingual generations while remaining within the upstream API.
            if "temperature" in inspect.signature(active.generate).parameters:
                kwargs["temperature"] = 0.65
            if request.reference_audio:
                if "audio_prompt_path" not in inspect.signature(active.generate).parameters:
                    raise HTTPException(500, "Installed Chatterbox API does not support reference audio.")
                ref = Path(request.reference_audio).expanduser().resolve()
                if not ref.is_file():
                    raise HTTPException(400, "Reference audio file does not exist.")
                kwargs["audio_prompt_path"] = str(ref)
            audio = active.generate(spoken_text, **kwargs)
            if hasattr(audio, "detach"):
                audio = audio.detach().float().cpu().numpy()
            audio = np.asarray(audio).squeeze()
            sample_rate = int(active.sr)
            audio = trim_quiet_glitch_tail(audio, sample_rate)
            buf = io.BytesIO()
            sf.write(buf, audio, sample_rate, format="WAV", subtype="PCM_16")
            return Response(buf.getvalue(), media_type="audio/wav")
    except HTTPException:
        raise
    except torch.cuda.OutOfMemoryError as exc:
        global model, model_path
        model = None
        model_path = None
        if torch.cuda.is_available():
            torch.cuda.empty_cache()
        raise HTTPException(503, "Chatterbox ran out of GPU memory. Close other GPU workloads or select CPU.") from exc
    except Exception as exc:
        traceback.print_exc()
        raise HTTPException(500, f"Chatterbox synthesis failed: {type(exc).__name__}: {exc}") from exc


@app.post("/unload")
def unload():
    global model, model_path
    with lock:
        if model is not None:
            del model
            model = None
            model_path = None
            if torch.cuda.is_available():
                torch.cuda.empty_cache()
    return {"ok": True, "model_loaded": False}

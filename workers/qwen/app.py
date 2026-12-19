"""Local Qwen3-TTS worker with lazy, single-model loading."""
from __future__ import annotations

import io
import importlib.metadata
import inspect
import os
import signal
import threading
import time
import traceback
from collections import OrderedDict
from pathlib import Path

import soundfile as sf
import numpy as np
import torch
from fastapi import FastAPI, HTTPException
from fastapi.responses import Response
from pydantic import BaseModel, Field

app = FastAPI(title="Kotoba Qwen3-TTS Worker")
lock = threading.Lock()
model = None
model_id: str | None = None
voice_prompt_cache: OrderedDict[tuple, object] = OrderedDict()
loading_model: str | None = None
last_load_error: str | None = None
MODEL_ROOT = Path(os.environ.get("KOTOBA_MODEL_ROOT", "models"))
MODEL_TYPES = {
    "qwen3-tts-0.6b-custom": "custom",
    "qwen3-tts-1.7b-custom": "custom",
    "qwen3-tts-1.7b-design": "design",
    "qwen3-tts-1.7b-base": "base",
}
LANGUAGES = {"ja":"Japanese", "en":"English", "zh":"Chinese", "ko":"Korean",
             "fr":"French", "de":"German", "es":"Spanish", "it":"Italian",
             "pt":"Portuguese", "ru":"Russian"}
# Keep Qwen's recommended sampling path, while fixing the seed for repeatable
# decoding. Reuse the encoded speaker prompt below so reference audio isn't encoded
# again for every reply.
GENERATION_SETTINGS = {
    "do_sample": True,
    "subtalker_dosample": True,
    "repetition_penalty": 1.05,
}
# Base cloning should prioritize speaker consistency across separate replies.
# Qwen exposes sampling controls for both the main talker and its sub-talker.
BASE_GENERATION_SETTINGS = {
    "do_sample": False,
    "subtalker_dosample": False,
    "repetition_penalty": 1.05,
}
VOICE_PROMPT_CACHE_SIZE = 3


class SynthesisRequest(BaseModel):
    text: str = Field(min_length=1, max_length=4000)
    language: str = "ja"
    engine: str
    speaker: str = "Ono_Anna"
    instruct: str = ""
    reference_audio: str | None = None
    reference_text: str | None = None


def device_settings():
    requested = os.environ.get("KOTOBA_DEVICE", "auto").lower()
    if requested == "cuda" and not torch.cuda.is_available():
        raise RuntimeError("CUDA was requested, but torch.cuda.is_available() is false.")
    device = "cuda:0" if requested != "cpu" and torch.cuda.is_available() else "cpu"
    dtype = torch.bfloat16 if device.startswith("cuda") and torch.cuda.is_bf16_supported() else torch.float16
    if device == "cpu":
        dtype = torch.float32
    return device, dtype


def load_model(selected_id: str):
    global model, model_id, loading_model, last_load_error
    kind = MODEL_TYPES.get(selected_id)
    if kind is None:
        raise ValueError(f"Unsupported Qwen model id: {selected_id}")
    path = (MODEL_ROOT / selected_id).resolve()
    if not path.is_dir():
        raise FileNotFoundError(f"Downloaded Qwen model directory not found: {path}")
    if model is not None and model_id == selected_id:
        return model, kind
    if model is not None:
        del model
        model = None
        model_id = None
        voice_prompt_cache.clear()
        if torch.cuda.is_available():
            torch.cuda.empty_cache()
    from qwen_tts import Qwen3TTSModel

    device, dtype = device_settings()
    loading_model = selected_id
    last_load_error = None
    try:
        model = Qwen3TTSModel.from_pretrained(str(path), device_map=device, dtype=dtype)
        model_id = selected_id
        return model, kind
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
    return {"ok": True, "engine": "qwen3-tts", "model_loaded": model is not None,
            "model_id": model_id, "cuda_available": torch.cuda.is_available(),
            "device": device_settings()[0], "loading_model": loading_model,
            "last_load_error": last_load_error, "gpu_memory": memory,
            "package_version": importlib.metadata.version("qwen-tts")}


@app.post("/shutdown")
def shutdown():
    def stop_process():
        time.sleep(0.2)
        os.kill(os.getpid(), signal.SIGTERM)
    threading.Thread(target=stop_process, daemon=True).start()
    return {"ok": True, "stopping": True}


def checked_method(active, name: str, required: tuple[str, ...]):
    method = getattr(active, name, None)
    if method is None:
        raise RuntimeError(f"Installed Qwen3-TTS model API has no {name} method.")
    signature = inspect.signature(method)
    missing = [parameter for parameter in required if parameter not in signature.parameters]
    if missing:
        raise RuntimeError(f"Installed Qwen3-TTS {name} signature {signature} lacks: {', '.join(missing)}")
    return method


def generate_base(generate, text, language, conditioning):
    # 12 Hz codec. Bound runaway short replies, leaving room for slow speech.
    limit = min(2048, max(144, 48 + 8 * len(text.strip())))
    for full_text in (True, False):
        started = time.monotonic()
        print(f"Qwen Base decode: chars={len(text)} limit={limit} full_text={full_text}", flush=True)
        wavs, rate = generate(text=text, language=language, **conditioning,
                              non_streaming_mode=full_text, max_new_tokens=limit,
                              **BASE_GENERATION_SETTINGS)
        wave = np.asarray(wavs[0]) if wavs is not None and len(wavs) else np.array([])
        seconds = len(wave) / rate if rate and wave.ndim else 0
        print(f"Qwen Base result: audio={seconds:.2f}s elapsed={time.monotonic()-started:.2f}s", flush=True)
        if (seconds >= 0.12 and seconds * 12 < limit - 1 and
                np.isfinite(wave).all() and np.max(np.abs(wave)) >= 0.0001):
            return wavs, rate
        # Change text conditioning on retry, keeping the speaker and both decoders fixed.
        limit = min(2048, limit * 2)
    raise RuntimeError("Qwen Base produced silent, invalid or overlong audio twice. Try a shorter reply.")


@app.post("/synthesize")
def synthesize(request: SynthesisRequest):
    try:
        if not request.text.strip():
            raise HTTPException(400, "There is no text to synthesize.")
        if MODEL_TYPES.get(request.engine) == "base":
            if not request.reference_audio or not request.reference_audio.strip():
                raise HTTPException(400, "Qwen Base requires reference audio and its exact transcript.")
            if not request.reference_text or not request.reference_text.strip():
                raise HTTPException(400, "Qwen Base requires the exact transcript of the reference audio.")
        with lock:
            active, kind = load_model(request.engine)
            # Seeding keeps CustomVoice and VoiceDesign repeatable without forcing
            # greedy decoding. Synthesis is serialized, so global RNG seeding is safe.
            torch.manual_seed(42)
            if torch.cuda.is_available():
                torch.cuda.manual_seed_all(42)
            language = LANGUAGES.get(request.language, request.language)
            if kind == "custom":
                generate = checked_method(active, "generate_custom_voice", ("text", "language", "speaker"))
                wavs, sample_rate = generate(
                    text=request.text, language=language, speaker=request.speaker,
                    instruct=request.instruct.strip() or None, **GENERATION_SETTINGS)
            elif kind == "design":
                generate = checked_method(active, "generate_voice_design", ("text", "language", "instruct"))
                wavs, sample_rate = generate(
                    text=request.text, language=language,
                    instruct=request.instruct.strip() or "Natural conversational voice with a steady pace.", **GENERATION_SETTINGS)
            else:
                if not request.reference_audio:
                    raise HTTPException(400, "Base voice-cloning model requires reference_audio.")
                ref = Path(request.reference_audio).expanduser().resolve()
                if not ref.is_file():
                    raise HTTPException(400, "Reference audio file does not exist.")
                generate = checked_method(active, "generate_voice_clone", ("text", "language", "ref_audio", "ref_text", "x_vector_only_mode"))
                reference_text = request.reference_text.strip()
                stat = ref.stat()
                cache_key = (request.engine, str(ref), stat.st_mtime_ns, stat.st_size, reference_text)
                prompt = voice_prompt_cache.get(cache_key)
                if prompt is not None:
                    voice_prompt_cache.move_to_end(cache_key)
                if prompt is None and hasattr(active, "create_voice_clone_prompt") and "voice_clone_prompt" in inspect.signature(generate).parameters:
                    create_prompt = checked_method(active, "create_voice_clone_prompt", ("ref_audio", "ref_text", "x_vector_only_mode"))
                    prompt = create_prompt(ref_audio=str(ref), ref_text=reference_text,
                                           x_vector_only_mode=False)
                    voice_prompt_cache[cache_key] = prompt
                    voice_prompt_cache.move_to_end(cache_key)
                    while len(voice_prompt_cache) > VOICE_PROMPT_CACHE_SIZE:
                        voice_prompt_cache.popitem(last=False)
                conditioning = ({"voice_clone_prompt": prompt} if prompt is not None else
                                {"ref_audio": str(ref), "ref_text": reference_text,
                                 "x_vector_only_mode": False})
                wavs, sample_rate = generate_base(generate, request.text, language, conditioning)
            buf = io.BytesIO()
            sf.write(buf, wavs[0], int(sample_rate), format="WAV", subtype="PCM_16")
            return Response(buf.getvalue(), media_type="audio/wav")
    except HTTPException:
        raise
    except torch.cuda.OutOfMemoryError as exc:
        global model, model_id
        model = None
        model_id = None
        voice_prompt_cache.clear()
        if torch.cuda.is_available():
            torch.cuda.empty_cache()
        raise HTTPException(503, "Qwen3-TTS ran out of GPU memory. Close other GPU workloads or select CPU.") from exc
    except (FileNotFoundError, ValueError) as exc:
        raise HTTPException(400, str(exc)) from exc
    except Exception as exc:
        traceback.print_exc()
        raise HTTPException(500, f"Qwen3-TTS synthesis failed: {type(exc).__name__}: {exc}") from exc


@app.post("/unload")
def unload():
    global model, model_id
    with lock:
        voice_prompt_cache.clear()
        if model is not None:
            del model
            model = None
            model_id = None
            if torch.cuda.is_available():
                torch.cuda.empty_cache()
    return {"ok": True, "model_loaded": False}

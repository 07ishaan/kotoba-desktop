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
from collections import OrderedDict, deque
from contextlib import contextmanager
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


def trim_quiet_tail(wave, rate):
    """Keep all internal pauses and 200 ms of breathing room after speech."""
    samples = np.asarray(wave)
    if samples.ndim != 1 or len(samples) < rate // 2 or not np.isfinite(samples).all():
        return wave
    # Conservative peak threshold (-60 dBFS), including quiet final consonants.
    audible = np.flatnonzero(np.abs(samples) > 0.001)
    if not audible.size:
        return wave
    end = int(audible[-1]) + 1
    if len(samples) - end < rate // 2:
        return wave
    return samples[:end + rate // 5]


@contextmanager
def stop_silent_loop(active):
    """Watch single-utterance Qwen Base decodes while the worker lock is held."""
    core = getattr(active, "model", None)
    talker = getattr(core, "talker", None)
    decode = getattr(getattr(core, "speech_tokenizer", None), "decode", None)
    eos = getattr(getattr(talker, "config", None), "codec_eos_token_id", None)
    if not isinstance(talker, torch.nn.Module) or not callable(decode) or not isinstance(eos, int):
        yield
        return

    # The installed Qwen wrapper does not forward custom stopping criteria.
    # Its talker returns one complete codec frame per step in hidden_states.
    frames = deque(maxlen=48)
    steps = 0
    disabled = False

    def check_tail(module, inputs, output):
        nonlocal steps, disabled
        if disabled:
            return
        hidden = getattr(output, "hidden_states", None)
        frame = hidden[-1] if isinstance(hidden, tuple) and hidden else None
        if not torch.is_tensor(frame) or frame.ndim != 2 or frame.shape[0] != 1:
            return
        frames.append(frame[0])
        steps += 1
        if steps < 28 or steps % 4:
            return
        try:
            codes = torch.stack(list(frames))
            # 16 repeated primary codes (~1.28s) suggest a loop. Never stop
            # from code repetition alone: decode and check for actual silence.
            if not torch.all(codes[-16:, 0] == codes[-1, 0]).item():
                return
            audio, rate = decode([{"audio_codes": codes}])
            probe = np.asarray(audio[0])
            if probe.ndim != 1 or len(probe) < 2 * rate:
                return
            tail = probe[-rate:]
            if not (np.max(np.abs(probe[:-rate])) > 0.003 and
                    np.max(np.abs(tail)) < 0.001):
                return
            logits = output.logits
            if logits.ndim == 3 and 0 <= eos < logits.shape[-1]:
                logits[0, -1, eos] = torch.finfo(logits.dtype).max
                print(f"Qwen Base stopped silent loop at frame {steps}", flush=True)
        except torch.cuda.OutOfMemoryError:
            raise
        except (AttributeError, IndexError, RuntimeError, ValueError, TypeError) as error:
            disabled = True
            print(f"Qwen silence check unavailable: {type(error).__name__}", flush=True)

    handle = talker.register_forward_hook(check_tail)
    try:
        yield
    finally:
        handle.remove()


def generate_base(generate, text, language, conditioning, active=None):
    # 12 Hz codec. Bound runaway short replies, leaving room for slow speech.
    limit = min(2048, max(144, 48 + 8 * len(text.strip())))
    for full_text in (True, False):
        started = time.monotonic()
        print(f"Qwen Base decode: chars={len(text)} limit={limit} full_text={full_text}", flush=True)
        with stop_silent_loop(active if full_text else None):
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
                wavs, sample_rate = generate_base(generate, request.text, language, conditioning, active)
            buf = io.BytesIO()
            sf.write(buf, trim_quiet_tail(wavs[0], int(sample_rate)), int(sample_rate), format="WAV", subtype="PCM_16")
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

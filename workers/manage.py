"""Create isolated worker environments and run them on loopback only."""
from __future__ import annotations

import os
import platform
import shutil
import subprocess
import sys
import time
import venv
from pathlib import Path

ROOT = Path(__file__).resolve().parent
ENGINES = {"chatterbox": ("chatterbox", 11, 17494), "qwen": ("qwen", 11, 17495)}
TORCH_CUDA_INDEX = "https://download.pytorch.org/whl/cu124"


def nvidia_available() -> bool:
    if os.environ.get("KOTOBA_DEVICE", "auto").lower() == "cpu":
        return False
    nvidia_smi = shutil.which("nvidia-smi")
    if not nvidia_smi:
        return os.environ.get("KOTOBA_DEVICE", "auto").lower() == "cuda"
    try:
        result = subprocess.run([nvidia_smi, "-L"], capture_output=True, text=True, timeout=10)
        return result.returncode == 0 and "GPU" in result.stdout
    except (OSError, subprocess.TimeoutExpired):
        return False


def data_dir() -> Path:
    if os.name == "nt":
        base = Path(os.environ.get("LOCALAPPDATA", Path.home() / "AppData/Local"))
    elif sys.platform == "darwin":
        base = Path.home() / "Library" / "Application Support"
    else:
        base = Path(os.environ.get("XDG_DATA_HOME", Path.home() / ".local/share"))
    result = base / "VoiceLanguageTutor"
    result.mkdir(parents=True, exist_ok=True)
    return result


def environment(engine: str) -> Path:
    return data_dir() / "workers" / engine / ".venv"


def executable(engine: str) -> Path:
    env = environment(engine)
    return env / ("Scripts/python.exe" if os.name == "nt" else "bin/python")


def uv_executable() -> Path | None:
    """Find Kotoba's verified uv bootstrapper, or a user-installed uv."""
    configured = os.environ.get("KOTOBA_UV_PATH")
    candidates = [Path(configured)] if configured else []
    candidates.extend((data_dir() / "runtime" / "uv" / "uv", data_dir() / "runtime" / "uv" / "uv.exe"))
    for candidate in candidates:
        if candidate.is_file():
            return candidate
    found = shutil.which("uv")
    return Path(found) if found else None


def create_environment(env: Path) -> None:
    """Reuse a usable environment after an interrupted package installation."""
    env.parent.mkdir(parents=True, exist_ok=True)
    python = env / ("Scripts/python.exe" if os.name == "nt" else "bin/python")
    if python.is_file():
        try:
            check = subprocess.run([str(python), "-c", "import sys; assert sys.prefix != sys.base_prefix"],
                                   capture_output=True, timeout=20)
            if check.returncode == 0:
                print(f"Reusing worker environment at {env}", flush=True)
                if uv_executable() is None:
                    subprocess.run([str(python), "-m", "ensurepip", "--upgrade"], check=True)
                return
        except (OSError, subprocess.SubprocessError):
            pass
    if env.exists():
        # Keep an incomplete environment rather than deleting user files.
        backup = env.with_name(f"{env.name}-incomplete-{time.time_ns()}")
        env.rename(backup)
        print(f"Preserved incomplete environment at {backup}", flush=True)
    uv = uv_executable()
    if uv is not None:
        result = subprocess.run(
            [str(uv), "venv", "--seed", "--python", sys.executable, str(env)],
            capture_output=True,
            text=True,
        )
        if result.returncode:
            detail = (result.stderr or result.stdout).strip()
            raise RuntimeError(f"Could not create the worker environment with uv: {detail[-1600:]}")
        return

    try:
        venv.EnvBuilder(with_pip=True).create(env)
    except subprocess.CalledProcessError as exc:
        raise RuntimeError(
            "Python could not bootstrap pip with ensurepip. Install uv, then retry worker setup."
        ) from exc


def install_packages(python: Path, *args: str) -> None:
    """Prefer uv's concurrent wheel downloads; keep pip as a portable fallback."""
    uv = uv_executable()
    env = os.environ.copy()
    if uv is not None:
        command = [str(uv), "pip", "install", "--python", str(python), *args]
        # Keep uv's persistent shared cache and respect explicit user tuning.
        # Downloads run concurrently across packages, not in segments of one wheel.
        env.setdefault("UV_CONCURRENT_DOWNLOADS", "80")
        env.setdefault("UV_CONCURRENT_INSTALLS", str(min(16, max(4, os.cpu_count() or 4))))
    else:
        command = [str(python), "-m", "pip", "install", *args]
    subprocess.run(command, check=True, env=env)


def huggingface_cli(engine: str) -> Path:
    env = environment(engine)
    return env / ("Scripts/hf.exe" if os.name == "nt" else "bin/hf")


def install_hf_cli() -> int:
    env = environment("hf-cli")
    create_environment(env)
    python = executable("hf-cli")
    install_packages(python, "--upgrade", "pip", "wheel")
    # Xet is the transfer backend for current Hub model files. Install it explicitly
    # so the standalone app gets parallel/chunked transfers even without a TTS worker.
    install_packages(python, "huggingface_hub[cli,hf_xet]>=0.34,<1", "hf_xet>=1.7")
    cli = huggingface_cli("hf-cli")
    if not cli.is_file():
        raise RuntimeError(f"The Hugging Face CLI was not installed in its managed environment: {cli}")
    subprocess.run([str(cli), "--help"], check=True, stdout=subprocess.DEVNULL)
    print(f"Installed Hugging Face CLI at {env}")
    return 0


def windows_worker_processes(python_exe: Path) -> list[int]:
    """Find venv launcher processes by executable path without matching other Python apps."""
    if os.name != "nt":
        return []
    import ctypes
    from ctypes import wintypes

    class ProcessEntry32W(ctypes.Structure):
        _fields_ = [
            ("dwSize", wintypes.DWORD), ("cntUsage", wintypes.DWORD),
            ("th32ProcessID", wintypes.DWORD), ("th32DefaultHeapID", ctypes.c_size_t),
            ("th32ModuleID", wintypes.DWORD), ("cntThreads", wintypes.DWORD),
            ("th32ParentProcessID", wintypes.DWORD), ("pcPriClassBase", wintypes.LONG),
            ("dwFlags", wintypes.DWORD), ("szExeFile", wintypes.WCHAR * 260),
        ]

    kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
    kernel32.CreateToolhelp32Snapshot.argtypes = [wintypes.DWORD, wintypes.DWORD]
    kernel32.CreateToolhelp32Snapshot.restype = wintypes.HANDLE
    kernel32.Process32FirstW.argtypes = [wintypes.HANDLE, ctypes.POINTER(ProcessEntry32W)]
    kernel32.Process32FirstW.restype = wintypes.BOOL
    kernel32.Process32NextW.argtypes = [wintypes.HANDLE, ctypes.POINTER(ProcessEntry32W)]
    kernel32.Process32NextW.restype = wintypes.BOOL
    kernel32.OpenProcess.argtypes = [wintypes.DWORD, wintypes.BOOL, wintypes.DWORD]
    kernel32.OpenProcess.restype = wintypes.HANDLE
    kernel32.QueryFullProcessImageNameW.argtypes = [wintypes.HANDLE, wintypes.DWORD, wintypes.LPWSTR, ctypes.POINTER(wintypes.DWORD)]
    kernel32.QueryFullProcessImageNameW.restype = wintypes.BOOL
    kernel32.CloseHandle.argtypes = [wintypes.HANDLE]

    snapshot = kernel32.CreateToolhelp32Snapshot(0x00000002, 0)
    if snapshot == wintypes.HANDLE(-1).value:
        raise ctypes.WinError(ctypes.get_last_error())
    target = os.path.normcase(os.path.abspath(str(python_exe)))
    matches: list[int] = []
    try:
        entry = ProcessEntry32W()
        entry.dwSize = ctypes.sizeof(entry)
        more = kernel32.Process32FirstW(snapshot, ctypes.byref(entry))
        while more:
            process = kernel32.OpenProcess(0x1000, False, entry.th32ProcessID)
            if process:
                try:
                    image = ctypes.create_unicode_buffer(32768)
                    size = wintypes.DWORD(len(image))
                    if kernel32.QueryFullProcessImageNameW(process, 0, image, ctypes.byref(size)):
                        if os.path.normcase(os.path.abspath(image.value)) == target:
                            matches.append(int(entry.th32ProcessID))
                finally:
                    kernel32.CloseHandle(process)
            more = kernel32.Process32NextW(snapshot, ctypes.byref(entry))
    finally:
        kernel32.CloseHandle(snapshot)
    return matches


def stop_stale_windows_worker(engine: str) -> None:
    if os.name != "nt":
        return
    python = executable(engine)
    for _ in range(10):
        pids = windows_worker_processes(python)
        if not pids:
            return
        for pid in pids:
            print(f"Stopping leftover {engine} worker process {pid} before environment repair…")
            subprocess.run(["taskkill.exe", "/PID", str(pid), "/T", "/F"], capture_output=True, text=True)
        time.sleep(0.4)
    if windows_worker_processes(python):
        raise RuntimeError(f"The {engine} worker is still using its Python environment. Close Kotoba and stop the worker in Task Manager, then retry repair.")


def install(engine: str) -> int:
    folder, required, _ = ENGINES[engine]
    if sys.version_info.major != 3 or sys.version_info.minor != required:
        print(f"{engine} requires Python 3.{required}; this interpreter is {platform.python_version()}.", file=sys.stderr)
        return 2
    env = environment(engine)
    stop_stale_windows_worker(engine)
    create_environment(env)
    marker = env / ".kotoba-install-complete"
    pending = env / ".kotoba-installing"
    pending.touch()
    marker.unlink(missing_ok=True)
    python = executable(engine)
    requirements = ROOT / folder / "requirements.txt"
    install_packages(python, "pip", "wheel")
    if engine == "chatterbox":
        # Perth still imports pkg_resources, which setuptools removed in 81.
        install_packages(python, "setuptools<81")
        # Chatterbox requires NumPy < 2 on Python 3.11.
        install_packages(python, "numpy>=1.24,<2.0")
    # Install CUDA wheels first so the requirements step can reuse them instead
    # of downloading a second, incompatible PyTorch build first.
    if nvidia_available():
        print(f"NVIDIA GPU detected; installing CUDA-enabled PyTorch 2.6.0 (CUDA 12.4 wheels) for {engine}…")
        cuda_packages = ["torch==2.6.0+cu124", "torchaudio==2.6.0+cu124"]
        if engine == "chatterbox":
            cuda_packages.append("torchvision==0.21.0+cu124")
        if uv_executable() is not None:
            install_packages(python, "--torch-backend", "cu124", *cuda_packages)
        else:
            install_packages(
                python, *cuda_packages,
                "--index-url", TORCH_CUDA_INDEX,
                "--extra-index-url", "https://pypi.org/simple",
            )
    install_packages(python, "-r", str(requirements))
    verify = ("from qwen_tts import Qwen3TTSModel" if engine == "qwen" else
              "from chatterbox.mtl_tts import ChatterboxMultilingualTTS; "
              "import perth; assert callable(perth.PerthImplicitWatermarker)")
    subprocess.run([str(python), "-c", f"import torch, fastapi, uvicorn, soundfile; {verify}"], check=True)
    marker.write_text("complete\n", encoding="utf-8")
    pending.unlink(missing_ok=True)
    print(f"Installed {engine} worker environment at {env}")
    return 0


def run(engine: str, port: int | None) -> int:
    folder, _, default_port = ENGINES[engine]
    python = executable(engine)
    if not python.is_file():
        print(f"Worker environment missing. Install it with: python workers/manage.py install {engine}", file=sys.stderr)
        return 2
    env = os.environ.copy()
    env["KOTOBA_MODEL_ROOT"] = str(data_dir() / "models")
    env.setdefault("KOTOBA_DEVICE", "auto")
    env.setdefault("HF_HOME", str(data_dir() / "huggingface"))
    return subprocess.call([str(python), "-m", "uvicorn", "app:app", "--host", "127.0.0.1", "--port", str(port or default_port)], cwd=ROOT / folder, env=env)


def main() -> int:
    if len(sys.argv) < 3 or sys.argv[1] not in ("install", "run"):
        print("Usage: python workers/manage.py install <chatterbox|qwen|hf-cli> | run <chatterbox|qwen> [port]")
        return 2
    action, engine = sys.argv[1:3]
    if engine == "hf-cli" and action == "install":
        return install_hf_cli()
    if engine not in ENGINES:
        print(f"Unknown engine {engine!r}; choose chatterbox or qwen.", file=sys.stderr)
        return 2
    if action == "install":
        return install(engine)
    if action == "run":
        return run(engine, int(sys.argv[3]) if len(sys.argv) > 3 else None)
    return 2


if __name__ == "__main__":
    raise SystemExit(main())

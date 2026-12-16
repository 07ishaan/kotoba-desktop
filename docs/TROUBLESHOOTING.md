# Troubleshooting

## Groq chat or transcription fails

- Confirm the key is entered in Settings and that the network can reach Groq.
- The Groq key is stored in the operating-system credential vault. If Kotoba reports that
  the secure store is unavailable, unlock or enable the Windows credential store / Linux
  desktop keyring, then restart Kotoba. Keys are excluded from exported backups.
- Chat and Whisper are hosted calls, so they are not offline features.

## Microphone is unavailable

- Check OS privacy settings and select a working input device.
- Close other apps holding the microphone and restart Kotoba.
- Kotoba's Tauri permission handler grants microphone requests from its app WebView and
  leaves camera requests ungranted. WebKitGTK still needs a working PipeWire or
  PulseAudio input device and any system-level desktop permission.
- On KDE/Bazzite, check **System Settings → Privacy & Security → Permissions** and the
  audio input device in **System Settings → Sound**. Ensure PipeWire and WirePlumber are
  running, then fully quit and reopen Kotoba after changing permissions.
- If access remains denied, check KDE's portal service and Kotoba's launch logs. Kotoba
  cannot grant a permission denied by the OS or desktop session.

## TTS worker cannot be reached

- Start the matching worker in a terminal: Chatterbox on port 17494, Qwen on 17495.
- Check `http://127.0.0.1:17494/health` or `http://127.0.0.1:17495/health`.
- Confirm the selected model is downloaded under the app's data `models` directory.
- Worker environments use separate Python 3.11 virtual environments for Chatterbox and
  Qwen. Qwen's upstream guide recommends Python 3.12, but its package supports 3.11.

## CUDA or memory errors

- Set `KOTOBA_DEVICE=cpu` before starting the worker to try CPU inference; it can be slow.
- Close other GPU workloads, use a smaller model, and shorten the text.
- Confirm the installed PyTorch build matches the NVIDIA driver.

## Linux app does not start

- If the launch log says `Failed to create GBM buffer`, `AcceleratedSurfaceDMABuf`, or
  `Error 71` on an NVIDIA system, WebKitGTK's DMABUF renderer may be incompatible with the
  graphics driver. The Linux app now disables this renderer automatically when it detects
  the NVIDIA driver. On an affected system, test from a terminal with
  `WEBKIT_DISABLE_DMABUF_RENDERER=1 voice-language-tutor`.
- Check WebKitGTK 4.1 and GTK runtime libraries on the host/container boundary.
- If using Wayland, test `WAYLAND_DISPLAY`; for X11 check `DISPLAY` and XWayland.
- Check the launch terminal for dynamic library errors; a container build may depend on
  libraries not present on the host.

- If setup fails at `venv` / `ensurepip`, install a Kotoba build that seeds pip with its
  managed `uv` helper, then retry **Install worker**.

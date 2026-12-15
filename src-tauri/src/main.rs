#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

#[cfg(target_os = "linux")]
fn configure_linux_webkit_renderer() {
    // WebKitGTK's DMABUF renderer can fail to allocate GBM buffers with NVIDIA's
    // driver, causing a Tauri window to exit or remain blank during startup. Keep
    // the faster renderer on other GPUs and respect an explicit user override.
    let nvidia_driver_present = std::path::Path::new("/proc/driver/nvidia/version").exists()
        || std::path::Path::new("/dev/nvidia0").exists();

    if nvidia_driver_present && std::env::var_os("WEBKIT_DISABLE_DMABUF_RENDERER").is_none() {
        std::env::set_var("WEBKIT_DISABLE_DMABUF_RENDERER", "1");
    }
}

fn main() {
    #[cfg(target_os = "linux")]
    configure_linux_webkit_renderer();

    voice_language_tutor_lib::run()
}

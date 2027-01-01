if (cfg.stripTauriGlobal) {
  try {
    delete window.__TAURI__;
  } catch (_e) {}
  try {
    if ("__TAURI__" in window) window.__TAURI__ = undefined;
  } catch (_e) {}
}

if (cfg.stripTauriGlobal) {
  try {
    delete window.__TAURI__;
  } catch (_e) {}
  try {
    if ("__TAURI__" in window) window.__TAURI__ = undefined;
  } catch (_e) {}
}

let last = null;
const check = () => {
  try {
    if (document.readyState !== "complete") return;
    let v = false;
    for (const sel of cfg.loggedIn || []) {
      try {
        if (document.querySelector(sel)) {
          v = true;
          break;
        }
      } catch (_e) {}
    }
    if (v !== last) {
      last = v;
      try {
        window.__TAURI_INTERNALS__.invoke("channel_status_update", { channelId: cfg.channelId, loggedIn: v });
      } catch (_e) {}
    }
  } catch (_e) {}
};
setInterval(check, 2000);
check();

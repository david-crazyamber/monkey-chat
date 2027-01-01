let btn = null;
for (const sel of cfg.newChat || []) {
  try {
    const el = document.querySelector(sel);
    if (el) {
      btn = el;
      break;
    }
  } catch (_e) {}
}
if (btn) {
  btn.click();
} else if (cfg.newChatUrl) {
  location.href = cfg.newChatUrl;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const reply = (ok, text, error) => {
  try {
    window.__TAURI_INTERNALS__.invoke("channel_result", {
      requestId: reqId,
      ok: ok,
      text: text || null,
      error: error || null,
      url: location.href,
    });
  } catch (_e) {}
};

const findFirst = (selectors) => {
  for (const sel of selectors || []) {
    try {
      const el = document.querySelector(sel);
      if (el) return el;
    } catch (_e) {}
  }
  return null;
};

const findAll = (selectors) => {
  for (const sel of selectors || []) {
    try {
      const els = document.querySelectorAll(sel);
      if (els.length) return Array.from(els);
    } catch (_e) {}
  }
  return [];
};

const waitFor = async (fn, timeoutMs, intervalMs) => {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const v = fn();
    if (v) return v;
    await sleep(intervalMs || 250);
  }
  return null;
};

const setInput = (el, text) => {
  el.focus();
  if (el.tagName === "TEXTAREA" || el.tagName === "INPUT") {
    const proto = el.tagName === "TEXTAREA" ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, "value").set;
    setter.call(el, text);
    el.dispatchEvent(new Event("input", { bubbles: true }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
    return;
  }
  // contenteditable
  const selection = window.getSelection();
  const range = document.createRange();
  range.selectNodeContents(el);
  selection.removeAllRanges();
  selection.addRange(range);
  let ok = false;
  try {
    ok = document.execCommand("insertText", false, text);
  } catch (_e) {}
  if (!ok || !(el.innerText || "").trim()) {
    el.textContent = text;
    el.dispatchEvent(new InputEvent("input", { bubbles: true, data: text, inputType: "insertText" }));
  }
};

(async () => {
  try {
    const input = await waitFor(() => findFirst(cfg.input), cfg.inputTimeoutMs || 20000, 300);
    if (!input) throw new Error("找不到输入框（可能未登录或页面改版）");

    const before = findAll(cfg.assistant).length;

    setInput(input, prompt);
    await sleep(400);

    const btn = findFirst(cfg.send);
    const clickable = btn && !btn.disabled && btn.getAttribute("aria-disabled") !== "true";
    if (clickable) {
      btn.click();
    } else {
      const opts = { key: "Enter", code: "Enter", keyCode: 13, which: 13, bubbles: true, cancelable: true };
      input.dispatchEvent(new KeyboardEvent("keydown", opts));
      input.dispatchEvent(new KeyboardEvent("keyup", opts));
    }

    const deadline = Date.now() + (cfg.replyTimeoutMs || 180000);
    let lastText = "";
    let stableSince = 0;
    while (Date.now() < deadline) {
      await sleep(500);
      const nodes = findAll(cfg.assistant);
      if (nodes.length <= before) continue;
      const text = (nodes[nodes.length - 1].innerText || "").trim();
      if (!text) continue;
      if (text === lastText) {
        if (!stableSince) stableSince = Date.now();
        if (Date.now() - stableSince >= (cfg.stableMs || 2500)) {
          reply(true, text, null);
          return;
        }
      } else {
        lastText = text;
        stableSince = 0;
      }
    }
    if (lastText) {
      reply(true, lastText, null);
      return;
    }
    throw new Error("等待回答超时（可能被限流、需要验证或站点改版）");
  } catch (e) {
    reply(false, null, String((e && e.message) || e));
  }
})();

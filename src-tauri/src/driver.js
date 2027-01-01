const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const rand = (a, b) => a + Math.random() * (b - a);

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

// Type text like a human: per-character keyboard events with small random delays.
const typeInto = async (el, text) => {
  el.focus();
  const isText = el.tagName === "TEXTAREA" || el.tagName === "INPUT";
  const proto = el.tagName === "TEXTAREA" ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  const setter = isText ? Object.getOwnPropertyDescriptor(proto, "value").set : null;

  if (isText) {
    setter.call(el, "");
    el.dispatchEvent(new Event("input", { bubbles: true }));
  } else {
    const selection = window.getSelection();
    const range = document.createRange();
    range.selectNodeContents(el);
    selection.removeAllRanges();
    selection.addRange(range);
    try {
      document.execCommand("delete", false);
    } catch (_e) {}
  }

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    const opts = { key: ch, bubbles: true, cancelable: true };
    el.dispatchEvent(new KeyboardEvent("keydown", opts));
    el.dispatchEvent(new KeyboardEvent("keypress", opts));
    if (isText) {
      setter.call(el, text.slice(0, i + 1));
      el.dispatchEvent(new Event("input", { bubbles: true }));
    } else {
      try {
        const ok = document.execCommand("insertText", false, ch);
        if (!ok) {
          el.textContent = text.slice(0, i + 1);
          el.dispatchEvent(new InputEvent("input", { bubbles: true, data: ch, inputType: "insertText" }));
        }
      } catch (_e) {
        el.textContent = text.slice(0, i + 1);
        el.dispatchEvent(new InputEvent("input", { bubbles: true, data: ch, inputType: "insertText" }));
      }
    }
    el.dispatchEvent(new KeyboardEvent("keyup", opts));
    await sleep(rand(30, 110));
    if (Math.random() < 0.08) await sleep(rand(200, 500));
  }
  if (isText) el.dispatchEvent(new Event("change", { bubbles: true }));
};

(async () => {
  try {
    const input = await waitFor(() => findFirst(cfg.input), cfg.inputTimeoutMs || 20000, 300);
    if (!input) throw new Error("找不到输入框（可能未登录或页面改版）");

    const beforeNodes = findAll(cfg.assistant).length;
    const beforeBody = document.body.innerText || "";

    await typeInto(input, prompt);
    await sleep(400);

    const hasNewNode = () => findAll(cfg.assistant).length > beforeNodes;
    const bodyDelta = () => {
      const now = document.body.innerText || "";
      if (now.length > beforeBody.length && now.startsWith(beforeBody)) return now.slice(beforeBody.length);
      let i = 0;
      const n = Math.min(now.length, beforeBody.length);
      while (i < n && now[i] === beforeBody[i]) i++;
      return now.slice(i);
    };
    const promptTrim = prompt.trim();
    const deltaAnswer = () => {
      let d = bodyDelta().trim();
      if (d.startsWith(promptTrim)) d = d.slice(promptTrim.length).trim();
      return d;
    };
    const activity = () => hasNewNode() || deltaAnswer().length > 0;

    const sendButton = () => {
      const btn = findFirst(cfg.send);
      const clickable = btn && !btn.disabled && btn.getAttribute("aria-disabled") !== "true";
      return { btn, clickable };
    };
    const clickSend = () => {
      const { btn, clickable } = sendButton();
      if (clickable) {
        btn.click();
        return true;
      }
      return false;
    };
    const pressEnter = () => {
      const opts = { key: "Enter", code: "Enter", keyCode: 13, which: 13, bubbles: true, cancelable: true };
      input.dispatchEvent(new KeyboardEvent("keydown", opts));
      input.dispatchEvent(new KeyboardEvent("keypress", opts));
      input.dispatchEvent(new KeyboardEvent("keyup", opts));
    };

    const clicked = clickSend();
    if (!clicked) pressEnter();
    let sent = !!(await waitFor(activity, 5000, 300));
    if (!sent) {
      if (clicked) {
        pressEnter();
      } else {
        await sleep(200);
        clickSend();
      }
      sent = !!(await waitFor(activity, 6000, 300));
    }

    const deadline = Date.now() + (cfg.replyTimeoutMs || 180000);
    let lastText = "";
    let stableSince = 0;
    while (Date.now() < deadline) {
      await sleep(500);
      let text = "";
      if (hasNewNode()) {
        const nodes = findAll(cfg.assistant);
        text = (nodes[nodes.length - 1].innerText || "").trim();
      }
      if (!text) text = deltaAnswer();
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
    const { btn, clickable } = sendButton();
    if (!sent) {
      throw new Error(
        `消息没有发出去（输入框找到=${!!input}，发送按钮找到=${!!btn}，可点击=${clickable}，可能未登录或页面改版）`,
      );
    }
    throw new Error("等待回答超时（站点没有给出回答，可能被限流、需要验证或未登录）");
  } catch (e) {
    reply(false, null, String((e && e.message) || e));
  }
})();

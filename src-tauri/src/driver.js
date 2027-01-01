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

    const beforeNodes = findAll(cfg.assistant).length;
    const beforeBody = document.body.innerText || "";

    setInput(input, prompt);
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

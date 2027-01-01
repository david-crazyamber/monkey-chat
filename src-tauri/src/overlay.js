(function () {
  const cfg = window.__MONKEY_OVERLAY || { mode: "hidden", channelId: "", label: "", color: "#e8873a" };
  const IDS = ["__monkey_mask", "__monkey_bar"];

  function removeAll() {
    for (const id of IDS) {
      const el = document.getElementById(id);
      if (el && el.parentNode) el.parentNode.removeChild(el);
    }
  }

  function makeMask() {
    removeAll();
    const d = document.createElement("div");
    d.id = "__monkey_mask";
    d.style.cssText =
      "position:fixed;left:0;top:0;right:0;bottom:0;z-index:2147483647;background:#f8fafc;color:#1f2329;" +
      "display:flex;flex-direction:column;align-items:center;justify-content:center;font-family:-apple-system,BlinkMacSystemFont,'PingFang SC',sans-serif;" +
      "cursor:pointer;user-select:none;box-sizing:border-box;border:2px solid #e5e7eb;border-radius:8px;pointer-events:auto;";
    const dot = document.createElement("div");
    dot.style.cssText = "width:14px;height:14px;border-radius:50%;margin-bottom:10px;background:" + (cfg.color || "#e8873a") + ";";
    const t = document.createElement("div");
    t.style.cssText = "font-size:15px;font-weight:700;margin-bottom:6px;max-width:90%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;";
    t.textContent = cfg.label || "渠道";
    const sub = document.createElement("div");
    sub.style.cssText = "font-size:12px;color:#6b7280;";
    sub.textContent = "点击放大操作";
    d.appendChild(dot);
    d.appendChild(t);
    d.appendChild(sub);
    d.onclick = function (ev) {
      ev.preventDefault();
      ev.stopPropagation();
      window.location.href = "monkeychat://enlarge/" + encodeURIComponent(cfg.channelId);
    };
    (document.body || document.documentElement).appendChild(d);
  }

  function makeBar() {
    removeAll();
    const bar = document.createElement("div");
    bar.id = "__monkey_bar";
    bar.style.cssText =
      "position:fixed;top:10px;right:14px;z-index:2147483647;display:flex;align-items:center;gap:10px;background:#ffffff;" +
      "border:1px solid #e5e7eb;border-radius:8px;padding:6px 10px;box-shadow:0 2px 10px rgba(0,0,0,0.12);" +
      "font-family:-apple-system,BlinkMacSystemFont,'PingFang SC',sans-serif;font-size:12px;color:#1f2329;";
    const name = document.createElement("span");
    name.style.cssText = "font-weight:600;max-width:220px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;";
    name.textContent = cfg.label || "渠道";
    const btn = document.createElement("button");
    btn.textContent = "收回小窗";
    btn.style.cssText =
      "font-size:12px;padding:3px 10px;border-radius:5px;border:1px solid #e8873a;background:#e8873a;color:#fff;cursor:pointer;";
    btn.onclick = function (ev) {
      ev.preventDefault();
      ev.stopPropagation();
      window.location.href = "monkeychat://collapse/" + encodeURIComponent(cfg.channelId);
    };
    bar.appendChild(name);
    bar.appendChild(btn);
    (document.body || document.documentElement).appendChild(bar);
  }

  window.__monkeyApplyOverlayOnce = function () {
    const c = window.__MONKEY_OVERLAY || cfg;
    if (!document.body && c.mode !== "hidden") return;
    if (c.mode === "mask") {
      const m = document.getElementById("__monkey_mask");
      if (!m || !m.isConnected) makeMask();
    } else if (c.mode === "enlarged") {
      const b = document.getElementById("__monkey_bar");
      if (!b || !b.isConnected) makeBar();
    } else {
      removeAll();
    }
  };

  window.__monkeyApplyOverlayOnce();
  if (!window.__monkeyOverlayInterval) {
    window.__monkeyOverlayInterval = setInterval(function () {
      try {
        window.__monkeyApplyOverlayOnce();
      } catch (e) {}
    }, 1000);
  }
})();

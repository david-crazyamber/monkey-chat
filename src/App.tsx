import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import type { Agent } from "@mariozechner/pi-agent-core";
import type { AssistantMessage, ToolCall, ToolResultMessage, UserMessage } from "@mariozechner/pi-ai";
import { createAgent } from "./agent";
import {
  CUSTOM_ANTHROPIC,
  CUSTOM_OPENAI,
  CUSTOM_PROVIDERS,
  defaultBaseUrl,
  loadSettings,
  modelSuggestions,
  providerLabel,
  saveSettings,
} from "./settings";
import type { ProviderId, Settings } from "./settings";
import type { ChannelInfo, ChannelStatus, ChannelTypeInfo, RoundDetails, RoundReply } from "./types";

type AnyMessage = UserMessage | AssistantMessage | ToolResultMessage;

function shorten(s: string, n: number) {
  const oneLine = s.replace(/\s+/g, " ").trim();
  return oneLine.length > n ? oneLine.slice(0, n) + "…" : oneLine;
}

function userText(m: UserMessage): string {
  if (typeof m.content === "string") return m.content;
  return m.content.map((c) => (c.type === "text" ? c.text : "")).join("");
}

function RichText({
  text,
  round,
  onCite,
}: {
  text: string;
  round: RoundDetails | null;
  onCite: (r: RoundReply) => void;
}) {
  const parts = useMemo(() => text.split(/(【[^】]{1,20}】)/g), [text]);
  return (
    <>
      {parts.map((part, i) => {
        const match = /^【(.+)】$/.exec(part);
        if (match) {
          const reply = round?.results.find((r) => r.label === match[1] || r.channelId === match[1]);
          if (reply) {
            return (
              <button
                key={i}
                className={"cite" + (reply.ok ? "" : " cite-fail")}
                title="查看该频道的原始回答"
                onClick={() => onCite(reply)}
              >
                {part}
              </button>
            );
          }
        }
        return <span key={i}>{part}</span>;
      })}
    </>
  );
}

function ChatMessages({
  messages,
  streaming,
  onCite,
}: {
  messages: AnyMessage[];
  streaming: AssistantMessage | null;
  onCite: (r: RoundReply) => void;
}) {
  const items: React.ReactNode[] = [];
  const list: AnyMessage[] = streaming ? [...messages, streaming] : messages;
  let round: RoundDetails | null = null;

  list.forEach((m, idx) => {
    if (m.role === "user") {
      items.push(
        <div key={idx} className="msg msg-user">
          <div className="bubble">{userText(m)}</div>
        </div>,
      );
      return;
    }
    if (m.role === "toolResult") {
      const d = m.details as RoundDetails | undefined;
      if (d && Array.isArray(d.results)) round = d;
      return;
    }
    if (m.role === "assistant") {
      const am = m as AssistantMessage;
      const text = am.content
        .filter((b) => b.type === "text")
        .map((b) => (b as { text: string }).text)
        .join("");
      const calls = am.content.filter((b) => b.type === "toolCall") as ToolCall[];
      items.push(
        <div key={idx} className="msg msg-assistant">
          {calls.map((c) => (
            <div key={c.id} className="tool-chip">
              询问频道：
              {typeof c.arguments?.question === "string" ? shorten(c.arguments.question, 60) : "…"}
              {Array.isArray(c.arguments?.channels) && c.arguments.channels.length
                ? `（${c.arguments.channels.join("、")}）`
                : ""}
            </div>
          ))}
          {text ? (
            <div className="bubble">
              <span className="answer-text">
                <RichText text={text} round={round} onCite={onCite} />
              </span>
            </div>
          ) : null}
          {am.stopReason === "error" && am.errorMessage ? <div className="msg-error">{am.errorMessage}</div> : null}
        </div>,
      );
    }
  });

  return <>{items}</>;
}

function SettingsModal({
  settings,
  onSave,
  onClose,
}: {
  settings: Settings;
  onSave: (s: Settings) => void;
  onClose: () => void;
}) {
  const [draft, setDraft] = useState<Settings>(settings);
  const suggestions = modelSuggestions(draft.provider);

  return (
    <div className="modal-mask" onClick={onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <strong>设置</strong>
        </div>
        <label className="field">
          <span>接口协议</span>
          <select
            value={draft.provider}
            onChange={(e) => {
              const provider = e.target.value as ProviderId;
              const prevDefault = defaultBaseUrl(draft.provider);
              const customBaseUrl =
                !draft.customBaseUrl || draft.customBaseUrl === prevDefault
                  ? defaultBaseUrl(provider)
                  : draft.customBaseUrl;
              let modelId = draft.modelId;
              if (provider === CUSTOM_OPENAI && modelSuggestions(CUSTOM_ANTHROPIC).includes(modelId)) modelId = "";
              if (provider === CUSTOM_ANTHROPIC && !modelId) modelId = modelSuggestions(CUSTOM_ANTHROPIC)[0] ?? "";
              setDraft({ ...draft, provider, customBaseUrl, modelId });
            }}
          >
            {CUSTOM_PROVIDERS.map((p) => (
              <option key={p} value={p}>
                {providerLabel(p)}
              </option>
            ))}
          </select>
        </label>
        <label className="field">
          <span>Base URL</span>
          <input
            value={draft.customBaseUrl}
            onChange={(e) => setDraft({ ...draft, customBaseUrl: e.target.value })}
            placeholder={defaultBaseUrl(draft.provider)}
          />
        </label>
        <label className="field">
          <span>模型 ID</span>
          <input
            list={suggestions.length ? "model-suggestions" : undefined}
            value={draft.modelId}
            onChange={(e) => setDraft({ ...draft, modelId: e.target.value })}
            placeholder="模型 ID"
          />
          {suggestions.length ? (
            <datalist id="model-suggestions">
              {suggestions.map((m) => (
                <option key={m} value={m} />
              ))}
            </datalist>
          ) : null}
        </label>
        <label className="field">
          <span>API Key</span>
          <input
            type="password"
            value={draft.apiKey}
            onChange={(e) => setDraft({ ...draft, apiKey: e.target.value })}
            placeholder="你自己的 LLM API key"
          />
        </label>
        <div className="modal-actions">
          <button onClick={onClose}>取消</button>
          <button className="primary" onClick={() => onSave(draft)}>
            保存
          </button>
        </div>
      </div>
    </div>
  );
}

function NewChannelModal({
  types,
  onClose,
  onCreate,
}: {
  types: ChannelTypeInfo[];
  onClose: () => void;
  onCreate: (kind: string, label: string) => void;
}) {
  const [kind, setKind] = useState(types[0]?.id ?? "");
  const [label, setLabel] = useState("");
  return (
    <div className="modal-mask" onClick={onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <strong>新建渠道</strong>
        </div>
        <label className="field">
          <span>渠道类型</span>
          <select value={kind} onChange={(e) => setKind(e.target.value)}>
            {types.map((t) => (
              <option key={t.id} value={t.id}>
                {t.label}
              </option>
            ))}
          </select>
        </label>
        <label className="field">
          <span>名称（可留空，自动命名）</span>
          <input value={label} onChange={(e) => setLabel(e.target.value)} placeholder="比如：DeepSeek（朋友账号）" />
        </label>
        <div className="modal-actions">
          <button onClick={onClose}>取消</button>
          <button className="primary" disabled={!kind} onClick={() => onCreate(kind, label)}>
            创建
          </button>
        </div>
      </div>
    </div>
  );
}

export default function App() {
  const [channels, setChannels] = useState<ChannelInfo[]>([]);
  const [channelTypes, setChannelTypes] = useState<ChannelTypeInfo[]>([]);
  const [channelsLoaded, setChannelsLoaded] = useState(false);
  const [showNewChannel, setShowNewChannel] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<ChannelInfo | null>(null);
  const [settings, setSettings] = useState<Settings>(() => loadSettings());
  const settingsRef = useRef(settings);
  settingsRef.current = settings;

  const [messages, setMessages] = useState<AnyMessage[]>([]);
  const [streaming, setStreaming] = useState<AssistantMessage | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [input, setInput] = useState("");
  const [showSettings, setShowSettings] = useState(false);
  const [citation, setCitation] = useState<RoundReply | null>(null);
  const [highlight, setHighlight] = useState<string | null>(null);
  const [status, setStatus] = useState("");
  const [statuses, setStatuses] = useState<Record<string, ChannelStatus>>({});
  const [activeChannel, setActiveChannel] = useState<string | null>(null);
  const agentRef = useRef<Agent | null>(null);

  const updateSettings = (next: Settings) => {
    setSettings(next);
    saveSettings(next);
  };

  useEffect(() => {
    invoke<ChannelTypeInfo[]>("list_channel_types")
      .then(setChannelTypes)
      .catch((e) => setError(String(e)));
    invoke<ChannelInfo[]>("list_channels")
      .then((list) => {
        setChannels(list);
        setChannelsLoaded(true);
      })
      .catch((e) => {
        setError(String(e));
        setChannelsLoaded(true);
      });
  }, []);

  useEffect(() => {
    if (!channelsLoaded) return;
    const valid = new Set(channels.map((c) => c.id));
    const pruned = settings.selectedChannels.filter((id) => valid.has(id));
    if (pruned.length !== settings.selectedChannels.length) {
      updateSettings({ ...settings, selectedChannels: pruned });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [channelsLoaded, channels]);

  const refreshChannels = async () => {
    const list = await invoke<ChannelInfo[]>("list_channels");
    setChannels(list);
  };

  const handleCreateChannel = async (kind: string, label: string) => {
    try {
      const info = await invoke<ChannelInfo>("create_channel", { kind, label: label.trim() || null });
      await refreshChannels();
      updateSettings({
        ...settingsRef.current,
        selectedChannels: [...settingsRef.current.selectedChannels, info.id],
      });
      setShowNewChannel(false);
    } catch (e) {
      setError(String(e));
    }
  };

  const handleRemoveChannel = async (ch: ChannelInfo) => {
    try {
      await invoke("remove_channel", { channelId: ch.id });
      await refreshChannels();
      updateSettings({
        ...settingsRef.current,
        selectedChannels: settingsRef.current.selectedChannels.filter((id) => id !== ch.id),
      });
      setDeleteTarget(null);
      setActiveChannel((cur) => (cur === ch.id ? null : cur));
    } catch (e) {
      setError(String(e));
    }
  };

  useEffect(() => {
    if (!settings.apiKey || !settings.modelId) {
      agentRef.current = null;
      return;
    }
    let agent: Agent;
    try {
      agent = createAgent({
        provider: settings.provider,
        modelId: settings.modelId,
        apiKey: settings.apiKey,
        customBaseUrl: settings.customBaseUrl,
        channels,
        getSelectedChannels: () => {
          const valid = new Set(channels.map((c) => c.id));
          return settingsRef.current.selectedChannels.filter((id) => valid.has(id));
        },
      });
    } catch (e) {
      setError(String((e as Error)?.message ?? e));
      agentRef.current = null;
      return;
    }
    agentRef.current = agent;
    setMessages([]);
    setStreaming(null);
    setError("");
    const unsub = agent.subscribe((event) => {
      if (event.type === "agent_start") {
        setBusy(true);
        setError("");
      } else if (event.type === "agent_end") {
        setBusy(false);
        setStreaming(null);
        setStatus("");
        setMessages([...event.messages] as AnyMessage[]);
      } else if (event.type === "message_end") {
        setMessages([...agent.state.messages] as AnyMessage[]);
        setStreaming(null);
      } else if (event.type === "message_update") {
        setStreaming((agent.state.streamingMessage ?? event.message) as AssistantMessage);
      } else if (event.type === "tool_execution_start") {
        const args = (event as { args?: { question?: string } }).args;
        setStatus(args?.question ? `正在询问频道：${shorten(args.question, 40)}` : "正在询问频道…");
      } else if (event.type === "tool_execution_end") {
        setStatus("");
      }
    });
    return () => {
      unsub();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [settings.provider, settings.modelId, settings.apiKey, settings.customBaseUrl, channels]);

  useEffect(() => {
    let cancelled = false;
    const poll = () => {
      invoke<ChannelStatus[]>("get_channel_statuses")
        .then((list) => {
          if (cancelled) return;
          const map: Record<string, ChannelStatus> = {};
          for (const s of list) map[s.id] = s;
          setStatuses(map);
        })
        .catch(() => {});
    };
    poll();
    const timer = window.setInterval(poll, 1500);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, []);

  const setActive = (id: string | null) => {
    setActiveChannel(id);
    invoke("set_active_channel", { channelId: id }).catch((e) => setError(String(e)));
  };

  const onCite = useCallback((r: RoundReply) => {
    setCitation(r);
    setHighlight(r.channelId);
    window.setTimeout(() => setHighlight((cur) => (cur === r.channelId ? null : cur)), 5000);
    setActiveChannel(r.channelId);
    invoke("set_active_channel", { channelId: r.channelId }).catch(() => {});
  }, []);

  const send = async () => {
    const agent = agentRef.current;
    const text = input.trim();
    if (!text || busy) return;
    if (!agent) {
      setError("请先在设置里填入 LLM API key 并选择模型");
      setShowSettings(true);
      return;
    }
    setInput("");
    try {
      await agent.prompt(text);
    } catch (e) {
      setError(String((e as Error)?.message ?? e));
    }
  };

  const toggleChannel = (id: string) => {
    const cur = settings.selectedChannels;
    const next = cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id];
    updateSettings({ ...settings, selectedChannels: next });
  };

  const channelById = (id: string) => channels.find((c) => c.id === id);
  const agentReady = !!(settings.apiKey && settings.modelId && settings.customBaseUrl.trim());

  return (
    <div className="app">
      <div className="chat">
        <header className="topbar">
          <div className="brand">Monkey Chat</div>
          {status ? <div className="status">{status}</div> : null}
          {error ? <div className="top-error">{shorten(error, 80)}</div> : null}
          <button className="ghost" onClick={() => setShowSettings(true)}>
            {agentReady ? `${settings.provider} / ${settings.modelId}` : "设置"}
          </button>
        </header>

        <div className="messages">
          {messages.length === 0 && !streaming ? (
            <div className="empty-hint">
              <h2>问我任何问题</h2>
              <p>我会把问题同时派发给右侧选中的频道（元宝、豆包、DeepSeek、千问），再对比它们的回答给你汇总。</p>
              <p>如果右侧某个窗口是空白或要求登录，请直接在弹出的窗口里登录一次，之后会记住。</p>
            </div>
          ) : (
            <ChatMessages messages={messages} streaming={streaming} onCite={onCite} />
          )}
          {busy && !streaming ? <div className="typing">思考中…</div> : null}
        </div>

        <div className="composer">
          <textarea
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                void send();
              }
            }}
            placeholder={agentReady ? "输入问题，Enter 发送，Shift+Enter 换行" : "先在右上角设置里填入 LLM API key"}
            rows={3}
          />
          <button className="primary send-btn" onClick={() => void send()} disabled={busy || !input.trim()}>
            发送
          </button>
        </div>
      </div>

      <aside className="channel-panel">
        <div className="panel-title">频道</div>
        <div className={"channel-item agent-item" + (activeChannel === null ? " active" : "")}>
          <button className="channel-btn" onClick={() => setActive(null)}>
            <span className="dot" style={{ background: "#e8873a" }} />
            <span className="channel-name">Agent</span>
            <span className="channel-state state-agent">{activeChannel === null ? "当前" : "对话"}</span>
          </button>
        </div>
        {channels.map((ch) => {
          const selected = settings.selectedChannels.includes(ch.id);
          const st = statuses[ch.id];
          const busy = !!st?.busy;
          const loggedIn = st ? st.loggedIn : null;
          const active = activeChannel === ch.id;
          const stateKey = busy ? "busy" : loggedIn === true ? "in" : loggedIn === false ? "out" : "loading";
          const stateText = busy ? "工作中" : loggedIn === true ? "已登录" : loggedIn === false ? "未登录" : "加载中";
          return (
            <div
              key={ch.id}
              className={"channel-item" + (active ? " active" : "") + (highlight === ch.id ? " highlight" : "")}
            >
              <label className="channel-check" title="是否参与汇总">
                <input type="checkbox" checked={selected} onChange={() => toggleChannel(ch.id)} />
              </label>
              <button
                className="channel-btn"
                title={active ? "收起" : "放大查看/操作"}
                onClick={() => setActive(active ? null : ch.id)}
              >
                <span className="dot" style={{ background: ch.color }} />
                <span className="channel-name">{ch.label}</span>
                <span className={"channel-state state-" + stateKey}>{stateText}</span>
              </button>
              <button className="channel-del" title="删除渠道" onClick={() => setDeleteTarget(ch)}>
                ×
              </button>
            </div>
          );
        })}
        {channels.length === 0 ? <div className="panel-empty">还没有渠道</div> : null}
        <button className="new-channel-btn" onClick={() => setShowNewChannel(true)}>
          ＋ 新建渠道
        </button>
        <div className="panel-hint">点频道可放大窗口，在里面登录或直接对话</div>
      </aside>

      {showSettings ? (
        <SettingsModal
          settings={settings}
          onClose={() => setShowSettings(false)}
          onSave={(draft) => {
            updateSettings(draft);
            setShowSettings(false);
          }}
        />
      ) : null}

      {showNewChannel ? (
        <NewChannelModal
          types={channelTypes}
          onClose={() => setShowNewChannel(false)}
          onCreate={(kind, label) => void handleCreateChannel(kind, label)}
        />
      ) : null}

      {deleteTarget ? (
        <div className="modal-mask" onClick={() => setDeleteTarget(null)}>
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <div className="modal-head">
              <strong>删除渠道「{deleteTarget.label}」？</strong>
            </div>
            <div className="muted">会关闭它的窗口并清除这个渠道的登录状态，无法恢复。</div>
            <div className="modal-actions">
              <button onClick={() => setDeleteTarget(null)}>取消</button>
              <button className="primary danger" onClick={() => void handleRemoveChannel(deleteTarget)}>
                删除
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {citation ? (
        <div className="modal-mask" onClick={() => setCitation(null)}>
          <div className="modal citation-modal" onClick={(e) => e.stopPropagation()}>
            <div className="modal-head">
              <span className="dot" style={{ background: channelById(citation.channelId)?.color }} />
              <strong>{citation.label}</strong>
              <span className="muted">{new Date(citation.at).toLocaleTimeString()}</span>
              <button className="ghost close-x" onClick={() => setCitation(null)}>
                关闭
              </button>
            </div>
            {citation.ok ? (
              <pre className="citation-text">{citation.text}</pre>
            ) : (
              <div className="msg-error">调用失败：{citation.error}</div>
            )}
            <div className="muted footnote">
              {citation.url ? `来源页面：${citation.url}` : "来源：该频道的对话窗口"}
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}

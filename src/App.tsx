import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import type { Agent } from "@mariozechner/pi-agent-core";
import type { AssistantMessage, ToolCall, ToolResultMessage, UserMessage } from "@mariozechner/pi-ai";
import { createAgent } from "./agent";
import {
  CUSTOM_DEFAULT_BASE_URL,
  CUSTOM_MODELS,
  CUSTOM_PROVIDER,
  loadSettings,
  modelList,
  providerLabel,
  providerList,
  saveSettings,
} from "./settings";
import type { Settings } from "./settings";
import type { ChannelInfo, RoundDetails, RoundReply } from "./types";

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
  const providers = useMemo(() => providerList(), []);
  const models = useMemo(() => modelList(draft.provider), [draft.provider]);

  return (
    <div className="modal-mask" onClick={onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <strong>设置</strong>
        </div>
        <label className="field">
          <span>LLM 提供方</span>
          <select
            value={draft.provider}
            onChange={(e) => {
              const provider = e.target.value;
              const list = modelList(provider);
              const modelId = list.some((m) => m.id === draft.modelId) ? draft.modelId : (list[0]?.id ?? "");
              setDraft({ ...draft, provider, modelId });
            }}
          >
            {providers.map((p) => (
              <option key={p} value={p}>
                {providerLabel(p)}
              </option>
            ))}
          </select>
        </label>
        {draft.provider === CUSTOM_PROVIDER ? (
          <>
            <label className="field">
              <span>Base URL（Anthropic Messages 协议）</span>
              <input
                value={draft.customBaseUrl}
                onChange={(e) => setDraft({ ...draft, customBaseUrl: e.target.value })}
                placeholder={CUSTOM_DEFAULT_BASE_URL}
              />
            </label>
            <label className="field">
              <span>模型 ID（可直接输入）</span>
              <input
                list="custom-models"
                value={draft.modelId}
                onChange={(e) => setDraft({ ...draft, modelId: e.target.value })}
              />
              <datalist id="custom-models">
                {CUSTOM_MODELS.map((m) => (
                  <option key={m} value={m} />
                ))}
              </datalist>
            </label>
          </>
        ) : (
          <label className="field">
            <span>模型</span>
            <select value={draft.modelId} onChange={(e) => setDraft({ ...draft, modelId: e.target.value })}>
              {models.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.name}
                </option>
              ))}
            </select>
          </label>
        )}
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

export default function App() {
  const [channels, setChannels] = useState<ChannelInfo[]>([]);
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
  const agentRef = useRef<Agent | null>(null);

  const updateSettings = (next: Settings) => {
    setSettings(next);
    saveSettings(next);
  };

  useEffect(() => {
    invoke<ChannelInfo[]>("list_channels")
      .then(setChannels)
      .catch((e) => setError(String(e)));
  }, []);

  useEffect(() => {
    if (settings.modelId) return;
    const models = modelList(settings.provider);
    if (models.length) updateSettings({ ...settings, modelId: models[0].id });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [settings.provider]);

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
        getSelectedChannels: () => settingsRef.current.selectedChannels,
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

  const onCite = useCallback((r: RoundReply) => {
    setCitation(r);
    setHighlight(r.channelId);
    window.setTimeout(() => setHighlight((cur) => (cur === r.channelId ? null : cur)), 5000);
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
  const agentReady = !!(
    settings.apiKey &&
    settings.modelId &&
    (settings.provider !== CUSTOM_PROVIDER || settings.customBaseUrl.trim())
  );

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

      <div className="channel-panel">
        {channels.map((ch) => {
          const selected = settings.selectedChannels.includes(ch.id);
          return (
            <section key={ch.id} className={"channel-tile" + (highlight === ch.id ? " highlight" : "")}>
              <header className="channel-head">
                <label className="channel-check">
                  <input type="checkbox" checked={selected} onChange={() => toggleChannel(ch.id)} />
                </label>
                <span className="dot" style={{ background: ch.color }} />
                <span className="channel-name">{ch.label}</span>
              </header>
              <div className="channel-body">窗口加载中…如空白或要求登录，请在该窗口内完成登录</div>
            </section>
          );
        })}
      </div>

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

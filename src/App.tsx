import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import type { Agent } from "@mariozechner/pi-agent-core";
import type { AssistantMessage, ToolCall, ToolResultMessage, UserMessage } from "@mariozechner/pi-ai";
import { createAgent } from "./agent";
import ConfigCanvas from "./ConfigCanvas";
import { FAVICONS } from "./favicons";
import { computeSlotRects, STRIP_W } from "./slots";
import type { AppDataDto, Bot, ChannelStatus, ChannelTypeInfo, Room, RoundDetails, RoundReply } from "./types";

type AnyMessage = UserMessage | AssistantMessage | ToolResultMessage;

interface SessionState {
  id: string;
  messages: AnyMessage[];
  streaming: AssistantMessage | null;
  busy: boolean;
  status: string;
  error: string;
  loaded: boolean;
}

function emptySession(id: string): SessionState {
  return { id, messages: [], streaming: null, busy: false, status: "", error: "", loaded: false };
}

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

function formatActivityTime(ts: number): string {
  if (!ts) return "刚刚创建";
  const d = new Date(ts);
  const now = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (d.toDateString() === now.toDateString()) return `今天 ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  if (d.toDateString() === yesterday.toDateString()) return `昨天 ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  return `${d.getMonth() + 1}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function channelStateText(st?: ChannelStatus): string {
  if (st?.busy) return "工作中";
  if (st?.ready === true) return "就绪";
  if (st?.ready === false) return "未就绪";
  return "检测中";
}

function botReadyFor(b: Bot): boolean {
  return !!(b.apiKey && b.modelId && b.baseUrl);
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
              {typeof c.arguments?.question === "string" ? shorten(c.arguments.question || "", 60) : "…"}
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

export default function App() {
  const [types, setTypes] = useState<ChannelTypeInfo[]>([]);
  const [appData, setAppData] = useState<AppDataDto>({ rooms: [], bots: [], channels: [], sessions: [] });
  const appDataRef = useRef(appData);
  appDataRef.current = appData;

  const [dataLoaded, setDataLoaded] = useState(false);
  const [fatal, setFatal] = useState("");
  const [view, setView] = useState<"chat" | "config">("chat");
  const [currentRoomId, setCurrentRoomId] = useState<string | null>(null);
  const [sessions, setSessions] = useState<Record<string, SessionState>>({});
  const [statuses, setStatuses] = useState<Record<string, ChannelStatus>>({});
  const [activeChannel, setActiveChannel] = useState<string | null>(null);
  const [highlight, setHighlight] = useState<string | null>(null);
  const [citation, setCitation] = useState<RoundReply | null>(null);
  const [input, setInput] = useState("");
  const [newRoomName, setNewRoomName] = useState("");
  const [winSize, setWinSize] = useState({ w: window.innerWidth, h: window.innerHeight });

  useEffect(() => {
    const onResize = () => setWinSize({ w: window.innerWidth, h: window.innerHeight });
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);
  const [roomCreateErr, setRoomCreateErr] = useState("");

  const agentsRef = useRef(new Map<string, Agent>());
  const creatingRoomsRef = useRef(new Set<string>());

  const reload = useCallback(async () => {
    const data = await invoke<AppDataDto>("get_state");
    setAppData(data);
    appDataRef.current = data;
  }, []);

  useEffect(() => {
    void (async () => {
      try {
        const t = await invoke<ChannelTypeInfo[]>("list_channel_types");
        setTypes(t);
        await reload();
        setDataLoaded(true);
      } catch (e) {
        setFatal(String(e));
        setDataLoaded(true);
      }
    })();
  }, [reload]);

  useEffect(() => {
    if (!dataLoaded) return;
    const poll = () => {
      void reload();
      invoke<ChannelStatus[]>("get_channel_statuses")
        .then((list) => {
          const map: Record<string, ChannelStatus> = {};
          for (const s of list) map[s.id] = s;
          setStatuses(map);
        })
        .catch(() => {});
    };
    poll();
    const timer = window.setInterval(poll, 1500);
    return () => window.clearInterval(timer);
  }, [dataLoaded, reload]);

  useEffect(() => {
    if (!dataLoaded) return;
    if (!appData.rooms.length) {
      if (currentRoomId) setCurrentRoomId(null);
      return;
    }
    if (!currentRoomId || !appData.rooms.some((r) => r.id === currentRoomId)) {
      setCurrentRoomId(appData.rooms[0].id);
    }
  }, [dataLoaded, appData.rooms, currentRoomId]);

  const attachAgent = useCallback((sessionId: string, bot: Bot, initialMessages?: AnyMessage[]): Agent | null => {
    const existing = agentsRef.current.get(sessionId);
    if (existing && initialMessages === undefined) return existing;
    try {
      const agent = createAgent({
        provider: bot.provider,
        modelId: bot.modelId,
        apiKey: bot.apiKey,
        customBaseUrl: bot.baseUrl,
        systemPrompt: bot.systemPrompt,
        sessionId,
        getChannels: () => appDataRef.current.channels.filter((c) => c.botId === bot.id),
      });
      if (initialMessages) agent.state.messages = [...initialMessages];
      agentsRef.current.set(sessionId, agent);
      const persist = () => {
        invoke("save_session_messages", { sessionId, messages: agent.state.messages }).catch((e) => {
          console.warn("persist session messages failed", e);
        });
      };
      agent.subscribe((event) => {
        if (event.type === "message_end" || event.type === "agent_end" || event.type === "tool_execution_end") {
          persist();
        }
        setSessions((prev) => {
          const cur = prev[sessionId] ?? { ...emptySession(sessionId), loaded: true };
          const next: SessionState = { ...cur };
          if (event.type === "agent_start") {
            next.busy = true;
            next.error = "";
          } else if (event.type === "agent_end") {
            next.busy = false;
            next.streaming = null;
            next.status = "";
            next.messages = [...event.messages] as AnyMessage[];
          } else if (event.type === "message_end") {
            next.messages = [...agent.state.messages] as AnyMessage[];
            next.streaming = null;
          } else if (event.type === "message_update") {
            next.streaming = (agent.state.streamingMessage ?? event.message) as AssistantMessage;
          } else if (event.type === "tool_execution_start") {
            const args = (event as { args?: { question?: string } }).args;
            next.status = args?.question ? `正在询问渠道：${shorten(args.question, 40)}` : "正在询问渠道…";
          } else if (event.type === "tool_execution_end") {
            next.status = "";
          }
          return { ...prev, [sessionId]: next };
        });
      });
      return agent;
    } catch (e) {
      const msg = String((e as Error)?.message ?? e);
      setSessions((prev) => ({
        ...prev,
        [sessionId]: { ...(prev[sessionId] ?? emptySession(sessionId)), loaded: true, error: msg },
      }));
      return null;
    }
  }, []);

  const currentRoom: Room | null = appData.rooms.find((r) => r.id === currentRoomId) ?? null;
  const currentBot: Bot | null = currentRoom
    ? (appData.bots.find((b) => b.id === currentRoom.botIds[0]) ?? null)
    : null;
  const roomSessionList = useMemo(
    () => (currentRoom ? appData.sessions.filter((s) => s.room_id === currentRoom.id) : []),
    [appData.sessions, currentRoom],
  );
  const currentSessionId = currentRoom
    ? (currentRoom.activeSessionId && roomSessionList.some((s) => s.id === currentRoom.activeSessionId)
        ? currentRoom.activeSessionId
        : roomSessionList[0]?.id)
    : undefined;
  const currentSession = currentSessionId ? sessions[currentSessionId] : undefined;

  const createSession = useCallback(
    async (roomId: string) => {
      const sid = `s-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
      try {
        await invoke("create_session", { sessionId: sid, roomId });
        await reload();
        setSessions((prev) => ({ ...prev, [sid]: { ...emptySession(sid), loaded: true } }));
        const room = appDataRef.current.rooms.find((r) => r.id === roomId);
        const bot = room ? (appDataRef.current.bots.find((b) => b.id === room.botIds[0]) ?? null) : null;
        if (bot) attachAgent(sid, bot, []);
      } catch (e) {
        setFatal(String(e));
      }
    },
    [attachAgent, reload],
  );

  // Ensure every room with no sessions gets a first session.
  useEffect(() => {
    if (!dataLoaded || !currentRoom) return;
    if (roomSessionList.length > 0) return;
    if (creatingRoomsRef.current.has(currentRoom.id)) return;
    creatingRoomsRef.current.add(currentRoom.id);
    void createSession(currentRoom.id).finally(() => {
      creatingRoomsRef.current.delete(currentRoom.id);
    });
  }, [dataLoaded, currentRoom, roomSessionList.length, createSession]);

  // Load messages for the active session from SQLite when not loaded yet.
  useEffect(() => {
    if (!currentSessionId || !currentRoom) return;
    const existing = sessions[currentSessionId];
    if (existing?.loaded) return;
    let cancelled = false;
    void (async () => {
      try {
        const msgs = await invoke<AnyMessage[]>("get_session_messages", { sessionId: currentSessionId });
        if (cancelled) return;
        const parsed = Array.isArray(msgs) ? msgs : [];
        setSessions((prev) => ({
          ...prev,
          [currentSessionId]: { ...emptySession(currentSessionId), messages: parsed, loaded: true },
        }));
        if (currentBot && botReadyFor(currentBot)) attachAgent(currentSessionId, currentBot, parsed);
      } catch (e) {
        if (!cancelled) setFatal(String(e));
      }
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentSessionId, currentRoom?.id, currentBot?.id, sessions[currentSessionId ?? ""]?.loaded]);

  const setActive = useCallback((id: string | null) => {
    setActiveChannel(id);
    invoke("set_active_channel", { channelId: id }).catch(() => {});
  }, []);

  const switchView = useCallback((v: "chat" | "config") => {
    setView(v);
  }, []);

  const onCite = useCallback((r: RoundReply) => {
    setCitation(r);
    setHighlight(r.channelId);
    window.setTimeout(() => setHighlight((cur) => (cur === r.channelId ? null : cur)), 5000);
    setActiveChannel(r.channelId);
    invoke("set_active_channel", { channelId: r.channelId }).catch(() => {});
  }, []);

  const botReady = !!(currentBot && botReadyFor(currentBot));

  const send = async () => {
    const sid = currentSessionId;
    const text = input.trim();
    if (!sid || !text || !currentRoom) return;
    if (!currentBot) {
      setFatal("当前聊天室还没有绑定 BOT，请先去配置页设置");
      return;
    }
    if (!botReady) {
      setFatal("请先在配置页补全 BOT 的 LLM 设置（Base URL / 模型 / API Key）");
      setView("config");
      return;
    }
    if (sessions[sid]?.busy) return;
    setInput("");
    let agent = agentsRef.current.get(sid);
    if (!agent) {
      agent = attachAgent(sid, currentBot) ?? undefined;
    }
    if (!agent) return;
    try {
      await agent.prompt(text);
    } catch (e) {
      const msg = String((e as Error)?.message ?? e);
      setSessions((prev) =>
        prev[sid] ? { ...prev, [sid]: { ...prev[sid], error: msg } } : prev,
      );
    }
  };

  const newChat = () => {
    if (currentRoom) void createSession(currentRoom.id);
  };

  const openRoom = (roomId: string) => {
    setCurrentRoomId(roomId);
    switchView("chat");
  };

  const switchSession = async (sid: string) => {
    if (!currentRoom || !sid) return;
    try {
      await invoke("set_active_session", { roomId: currentRoom.id, sessionId: sid });
      await reload();
    } catch (e) {
      setFatal(String(e));
    }
  };

  const createRoom = async (name: string) => {
    try {
      const room = await invoke<Room>("create_room", { name, botId: null });
      await reload();
      setNewRoomName("");
      setRoomCreateErr("");
      setCurrentRoomId(room.id);
      return room;
    } catch (e) {
      setRoomCreateErr(String(e));
      return null;
    }
  };

  const dockIds = useMemo(() => {
    const roomChIds = currentBot ? appData.channels.filter((c) => c.botId === currentBot.id).map((c) => c.id) : [];
    const rest = appData.channels.map((c) => c.id).filter((id) => !roomChIds.includes(id));
    return [...roomChIds, ...rest];
  }, [appData.channels, currentBot]);
  const dockKey = dockIds.join("|");

  useEffect(() => {
    void invoke("set_dock_channels", { channelIds: dockIds }).catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dockKey]);

  const hasStrip = dockIds.length > 0;
  const slotCards = useMemo(
    () => computeSlotRects(dockIds, winSize.w, winSize.h),
    [dockIds, winSize],
  );
  const topError = fatal || currentSession?.error || "";

  return (
    <div className={"app" + (hasStrip ? " with-strip" : "")}>
      {view === "config" ? (
        currentRoom ? (
          <ConfigCanvas
            room={currentRoom}
            bots={appData.bots}
            channels={appData.channels}
            types={types}
            statuses={statuses}
            activeChannel={activeChannel}
            reload={reload}
            onToggleChannel={(id) => setActive(activeChannel === id ? null : id)}
            onSelectRoom={(roomId) => {
              setCurrentRoomId(roomId);
              switchView("chat");
            }}
            onRoomDeleted={() => {
              void reload();
              switchView("chat");
            }}
          />
        ) : (
          <div className="chat">
            <div className="empty-hint">
              <p>还没有聊天室，先新建一个。</p>
            </div>
          </div>
        )
      ) : (
        <div className="chat">
          {!dataLoaded ? (
            <div className="empty-hint">
              <p>加载中…</p>
            </div>
          ) : appData.rooms.length === 0 ? (
            <div className="empty-hint onboarding">
              <h2>还没有聊天室</h2>
              <p>先建一个聊天室，之后点聊天室旁边的「配置」去配 BOT 和渠道。</p>
              <div className="create-room-row">
                <input
                  value={newRoomName}
                  onChange={(e) => setNewRoomName(e.target.value)}
                  placeholder="聊天室名字，比如：游戏调研"
                  onKeyDown={(e) => {
                    if (e.key === "Enter") void createRoom(newRoomName);
                  }}
                />
                <button className="primary" onClick={() => void createRoom(newRoomName)}>
                  新建聊天室
                </button>
              </div>
              {roomCreateErr ? <p className="msg-error">{roomCreateErr}</p> : null}
            </div>
          ) : currentRoom ? (
            <>
              <header className="topbar">
                <span className="room-title">{currentRoom.name}</span>
                <button onClick={() => switchView("config")}>配置</button>
                <select
                  value={currentSessionId ?? ""}
                  onChange={(e) => void switchSession(e.target.value)}
                  disabled={!roomSessionList.length}
                >
                  {roomSessionList.map((s, i) => (
                    <option key={s.id} value={s.id}>
                      会话 {i + 1}
                    </option>
                  ))}
                </select>
                <button onClick={newChat}>新对话</button>
                <span className="topbar-status">{topError ? shorten(topError, 60) : currentSession?.status || ""}</span>
              </header>

              <div className="messages">
                {!currentBot ? (
                  <div className="empty-hint">
                    <p>这个聊天室还没有 BOT。</p>
                    <p className="muted">点上方聊天室名字旁边的「配置」，在画布上添加并连接 BOT。</p>
                  </div>
                ) : !currentSession || (currentSession.messages.length === 0 && !currentSession.streaming) ? (
                  <div className="empty-hint">
                    <h2>{currentRoom.name}</h2>
                    <p>和 BOT「{currentBot.name}」聊吧。有需要时它会去问这个 BOT 绑定的渠道。</p>
                    {!botReady ? <p className="muted">BOT 的 LLM 设置还没填完，去配置页补全。</p> : null}
                  </div>
                ) : (
                  <ChatMessages
                    messages={currentSession.messages}
                    streaming={currentSession.streaming}
                    onCite={onCite}
                  />
                )}
                {currentSession?.busy ? <div className="typing">思考中…</div> : null}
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
                  placeholder={botReady ? "输入问题，Enter 发送，Shift+Enter 换行" : "先到配置页补全 BOT 的 LLM 设置"}
                  rows={3}
                />
                <button
                  className="primary send-btn"
                  onClick={() => void send()}
                  disabled={!!currentSession?.busy || !input.trim() || !botReady}
                >
                  发送
                </button>
              </div>
            </>
          ) : (
            <div className="empty-hint">
              <p>选择一个聊天室</p>
            </div>
          )}
        </div>
      )}

      {hasStrip ? (
        <div className="dock-cards">
          {slotCards.map((card) => {
            const ch = appData.channels.find((c) => c.id === card.channelId);
            if (!ch) return null;
            const st = statuses[ch.id];
            return (
              <button
                key={card.channelId}
                className="dock-card"
                style={{ left: card.x, top: card.y, width: card.w, height: card.h }}
                title={`${ch.label}（点击放大窗口）`}
                onClick={() => setActive(ch.id)}
              >
                <span className="dock-card-tag">
                  <img src={FAVICONS[ch.type]} alt="" className="channel-favicon" />
                  <span>{ch.label}</span>
                  <span className="dock-card-state">{channelStateText(st)}</span>
                </span>
              </button>
            );
          })}
        </div>
      ) : null}

      <aside className="channel-panel">
        <div className="panel-title">聊天室</div>
        <div className="room-list">
          {appData.rooms.map((r) => {
            const active = r.id === currentRoomId;
            const botsInRoom = r.botIds
              .map((bid) => appData.bots.find((b) => b.id === bid))
              .filter((b): b is Bot => !!b);
            return (
              <div
                key={r.id}
                role="button"
                tabIndex={0}
                className={"room-entry" + (active ? " active" : "")}
                onClick={() => openRoom(r.id)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") openRoom(r.id);
                }}
              >
                <div className="room-entry-name">{r.name}</div>
                <div className="room-entry-time">最后活动：{formatActivityTime(r.lastActiveAt)}</div>
                {botsInRoom.map((bot) => {
                  const chs = appData.channels.filter((c) => c.botId === bot.id);
                  return (
                    <div key={bot.id} className="room-bot-line">
                      <span className="room-bot-name" title={bot.name}>
                        {bot.name}
                      </span>
                      <span className="room-bot-icons">
                        {chs.map((ch) => (
                          <span
                            key={ch.id}
                            role="button"
                            tabIndex={-1}
                            className="channel-badge"
                            title={`${ch.label} · ${channelStateText(statuses[ch.id])}（点击打开窗口）`}
                            onClick={(e) => {
                              e.stopPropagation();
                              setActive(ch.id);
                            }}
                          >
                            <img className="channel-favicon" src={FAVICONS[ch.type]} alt={ch.label} />
                            <span
                              className={
                                "badge-dot state-dot-" +
                                (statuses[ch.id]?.busy
                                  ? "busy"
                                  : statuses[ch.id]?.ready === true
                                    ? "ready"
                                    : statuses[ch.id]?.ready === false
                                      ? "notready"
                                      : "unknown")
                              }
                            />
                          </span>
                        ))}
                      </span>
                    </div>
                  );
                })}
              </div>
            );
          })}
        </div>
        <button className="new-channel-btn" onClick={() => void createRoom("")}>
          ＋ 新建聊天室
        </button>
        <div className="panel-hint">点聊天室进聊天；点图标打开对应渠道窗口</div>
      </aside>

      {citation ? (
        <div className="modal-mask" onClick={() => setCitation(null)}>
          <div className="modal citation-modal" onClick={(e) => e.stopPropagation()}>
            <div className="modal-head">
              <span className="dot" style={{ background: appData.channels.find((c) => c.id === citation.channelId)?.color }} />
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

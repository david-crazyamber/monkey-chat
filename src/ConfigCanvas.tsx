import { useMemo, useState } from "react";
import { ReactFlow, Background, Handle, Position } from "@xyflow/react";
import type { Edge, Node, NodeProps } from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import { invoke } from "@tauri-apps/api/core";
import { DEFAULT_SYSTEM_PROMPT } from "./agent";
import {
  CUSTOM_PROVIDERS,
  defaultBaseUrl,
  loadLegacySettings,
  modelSuggestions,
  providerLabel,
} from "./settings";
import type { ProviderId } from "./settings";
import type { Bot, BotInput, ChannelInfo, ChannelStatus, ChannelTypeInfo, Room } from "./types";

export function legacyBotDefaults(): BotInput {
  const s = loadLegacySettings();
  return {
    name: "BOT",
    provider: s.provider,
    baseUrl: s.customBaseUrl || defaultBaseUrl(s.provider),
    modelId: s.modelId,
    apiKey: s.apiKey,
    systemPrompt: DEFAULT_SYSTEM_PROMPT,
  };
}

function botToInput(bot: Bot): BotInput {
  return {
    name: bot.name,
    provider: bot.provider,
    baseUrl: bot.baseUrl,
    modelId: bot.modelId,
    apiKey: bot.apiKey,
    systemPrompt: bot.systemPrompt,
  };
}

export function BotFormModal({
  bot,
  onClose,
  onSaved,
}: {
  bot?: Bot;
  onClose: () => void;
  onSaved: (saved: Bot | null) => void;
}) {
  const [draft, setDraft] = useState<BotInput>(() => (bot ? botToInput(bot) : legacyBotDefaults()));
  const [err, setErr] = useState("");
  const provider = draft.provider as ProviderId;
  const suggestions = modelSuggestions(provider);

  const save = async () => {
    try {
      if (bot) {
        await invoke("update_bot", { botId: bot.id, input: draft });
        onSaved(null);
      } else {
        const created = await invoke<Bot>("create_bot", { input: draft });
        onSaved(created);
      }
    } catch (e) {
      setErr(String(e));
    }
  };

  return (
    <div className="modal-mask" onClick={onClose}>
      <div className="modal bot-form" onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <strong>{bot ? "BOT 设置" : "新建 BOT"}</strong>
        </div>
        <label className="field">
          <span>名称</span>
          <input value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} />
        </label>
        <label className="field">
          <span>接口协议</span>
          <select
            value={draft.provider}
            onChange={(e) => {
              const next = e.target.value as ProviderId;
              const baseUrl =
                !draft.baseUrl || draft.baseUrl === defaultBaseUrl(provider) ? defaultBaseUrl(next) : draft.baseUrl;
              setDraft({ ...draft, provider: next, baseUrl });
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
            value={draft.baseUrl}
            onChange={(e) => setDraft({ ...draft, baseUrl: e.target.value })}
            placeholder={defaultBaseUrl(provider)}
          />
        </label>
        <label className="field">
          <span>模型 ID</span>
          <input
            list={suggestions.length ? "bot-model-suggestions" : undefined}
            value={draft.modelId}
            onChange={(e) => setDraft({ ...draft, modelId: e.target.value })}
          />
          {suggestions.length ? (
            <datalist id="bot-model-suggestions">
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
        <label className="field">
          <span>系统提示词</span>
          <textarea
            rows={8}
            value={draft.systemPrompt}
            onChange={(e) => setDraft({ ...draft, systemPrompt: e.target.value })}
          />
        </label>
        {err ? <div className="msg-error">{err}</div> : null}
        <div className="modal-actions">
          <button onClick={onClose}>取消</button>
          <button className="primary" onClick={() => void save()}>
            保存
          </button>
        </div>
      </div>
    </div>
  );
}

export function NewRoomModal({
  bots,
  onClose,
  onCreated,
}: {
  bots: Bot[];
  onClose: () => void;
  onCreated: (room: Room) => void;
}) {
  const [name, setName] = useState("");
  const [localBots, setLocalBots] = useState<Bot[]>(bots);
  const [botId, setBotId] = useState(bots[0]?.id ?? "");
  const [showBotForm, setShowBotForm] = useState(false);
  const [err, setErr] = useState("");

  const create = async () => {
    if (!botId) {
      setErr("先选择一个 BOT");
      return;
    }
    try {
      const room = await invoke<Room>("create_room", { name, botId });
      onCreated(room);
    } catch (e) {
      setErr(String(e));
    }
  };

  if (showBotForm) {
    return (
      <BotFormModal
        onClose={() => setShowBotForm(false)}
        onSaved={(created) => {
          if (created) {
            setLocalBots((prev) => [...prev, created]);
            setBotId(created.id);
          }
          setShowBotForm(false);
        }}
      />
    );
  }

  return (
    <div className="modal-mask" onClick={onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <strong>新建聊天室</strong>
        </div>
        <label className="field">
          <span>聊天室名称</span>
          <input value={name} onChange={(e) => setName(e.target.value)} placeholder="比如：游戏调研" />
        </label>
        <label className="field">
          <span>选择 BOT</span>
          {localBots.length ? (
            <select value={botId} onChange={(e) => setBotId(e.target.value)}>
              {localBots.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name}
                </option>
              ))}
            </select>
          ) : (
            <div className="muted">还没有 BOT，先新建一个。</div>
          )}
        </label>
        <button className="new-channel-btn" onClick={() => setShowBotForm(true)}>
          ＋ 新建 BOT
        </button>
        {err ? <div className="msg-error">{err}</div> : null}
        <div className="modal-actions">
          <button onClick={onClose}>取消</button>
          <button className="primary" disabled={!botId} onClick={() => void create()}>
            创建
          </button>
        </div>
      </div>
    </div>
  );
}

interface RoomNodeData {
  room: Room;
  bot: Bot | null;
  onChat: () => void;
  onPickBot: () => void;
  onDelete: () => void;
}

interface BotNodeData {
  bot: Bot;
  onSettings: () => void;
  onAddChannel: () => void;
  onDelete: () => void;
}

interface ChannelNodeData {
  channel: ChannelInfo;
  status?: ChannelStatus;
  active: boolean;
  onToggle: () => void;
  onDisconnect: () => void;
  onConnect: () => void;
  onDelete: () => void;
}

function statusInfo(status?: ChannelStatus): { key: string; text: string } {
  if (status?.busy) return { key: "busy", text: "工作中" };
  if (status?.loggedIn === true) return { key: "in", text: "已登录" };
  if (status?.loggedIn === false) return { key: "out", text: "未登录" };
  return { key: "loading", text: "加载中" };
}

function RoomNode({ data }: NodeProps) {
  const d = data as unknown as RoomNodeData;
  return (
    <div className="flow-node room-node">
      <div className="flow-node-title">{d.room.name}</div>
      <div className="flow-node-sub">{d.bot ? `BOT：${d.bot.name}` : "未选择 BOT"}</div>
      <div className="flow-node-actions">
        <button onClick={d.onChat}>进入聊天</button>
        <button onClick={d.onPickBot}>{d.bot ? "换 BOT" : "选 BOT"}</button>
        <button className="danger-text" onClick={d.onDelete}>
          删除
        </button>
      </div>
      <Handle type="source" position={Position.Right} />
    </div>
  );
}

function BotNode({ data }: NodeProps) {
  const d = data as unknown as BotNodeData;
  return (
    <div className="flow-node bot-node">
      <Handle type="target" position={Position.Left} />
      <div className="flow-node-title">{d.bot.name}</div>
      <div className="flow-node-sub">
        {d.bot.modelId || "未设模型"}
        {d.bot.apiKey ? "" : "（未填 Key）"}
      </div>
      <div className="flow-node-actions">
        <button onClick={d.onSettings}>设置</button>
        <button onClick={d.onAddChannel}>＋ 渠道</button>
        <button className="danger-text" onClick={d.onDelete}>
          删除
        </button>
      </div>
      <Handle type="source" position={Position.Right} />
    </div>
  );
}

function ChannelNode({ data }: NodeProps) {
  const d = data as unknown as ChannelNodeData;
  const st = statusInfo(d.status);
  return (
    <div className={"flow-node channel-node" + (d.active ? " active" : "")}>
      <Handle type="target" position={Position.Left} />
      <div className="flow-channel-head">
        <span className="dot" style={{ background: d.channel.color }} />
        <span className="flow-node-title">{d.channel.label}</span>
        <span className={"channel-state state-" + st.key}>{st.text}</span>
      </div>
      <div className="flow-node-sub">{d.channel.type}</div>
      <div className="flow-node-actions">
        <button onClick={d.onToggle}>{d.active ? "收起" : "放大登录"}</button>
        {d.channel.botId ? (
          <button onClick={d.onDisconnect}>断开</button>
        ) : (
          <button onClick={d.onConnect}>连接</button>
        )}
        <button className="danger-text" onClick={d.onDelete}>
          删除
        </button>
      </div>
    </div>
  );
}

const nodeTypes = { room: RoomNode, bot: BotNode, channel: ChannelNode };

export default function ConfigCanvas({
  rooms,
  bots,
  channels,
  types,
  statuses,
  activeChannelId,
  reload,
  onToggleChannel,
  onSelectRoom,
}: {
  rooms: Room[];
  bots: Bot[];
  channels: ChannelInfo[];
  types: ChannelTypeInfo[];
  statuses: Record<string, ChannelStatus>;
  activeChannelId: string | null;
  reload: () => Promise<void>;
  onToggleChannel: (id: string) => void;
  onSelectRoom: (roomId: string) => void;
}) {
  const [newRoomOpen, setNewRoomOpen] = useState(false);
  const [pickBotRoom, setPickBotRoom] = useState<Room | null>(null);
  const [pendingRoomForNewBot, setPendingRoomForNewBot] = useState<Room | null>(null);
  const [botForm, setBotForm] = useState<{ bot?: Bot } | null>(null);
  const [addChannelBot, setAddChannelBot] = useState<Bot | null>(null);
  const [connectTarget, setConnectTarget] = useState<ChannelInfo | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<{ kind: "room" | "bot" | "channel"; id: string; name: string } | null>(
    null,
  );
  const [err, setErr] = useState("");

  const confirmDelete = async () => {
    if (!deleteTarget) return;
    try {
      if (deleteTarget.kind === "room") await invoke("delete_room", { roomId: deleteTarget.id });
      else if (deleteTarget.kind === "bot") await invoke("delete_bot", { botId: deleteTarget.id });
      else await invoke("remove_channel", { channelId: deleteTarget.id });
      setDeleteTarget(null);
      await reload();
    } catch (e) {
      setErr(String(e));
    }
  };

  const createChannel = async (bot: Bot, kind: string) => {
    try {
      await invoke("create_channel", { botId: bot.id, kind, label: null });
      setAddChannelBot(null);
      await reload();
    } catch (e) {
      setErr(String(e));
    }
  };

  const { nodes, edges } = useMemo(() => {
    const nodes: Node[] = [];
    const edges: Edge[] = [];
    const X_ROOM = 0;
    const X_BOT = 360;
    const X_CH = 720;
    let cursor = 40;
    const placedBots = new Set<string>();

    const placeBotWithChannels = (bot: Bot) => {
      const chs = channels.filter((c) => c.botId === bot.id);
      nodes.push({
        id: `bot-${bot.id}`,
        type: "bot",
        position: { x: X_BOT, y: cursor + 10 },
        data: {
          bot,
          onSettings: () => setBotForm({ bot }),
          onAddChannel: () => setAddChannelBot(bot),
          onDelete: () => setDeleteTarget({ kind: "bot", id: bot.id, name: bot.name }),
        },
      });
      chs.forEach((ch, i) => {
        nodes.push({
          id: `channel-${ch.id}`,
          type: "channel",
          position: { x: X_CH, y: cursor + i * 96 },
          data: {
            channel: ch,
            status: statuses[ch.id],
            active: activeChannelId === ch.id,
            onToggle: () => onToggleChannel(ch.id),
            onDisconnect: () => {
              void invoke("connect_channel", { channelId: ch.id, botId: null }).then(reload);
            },
            onConnect: () => setConnectTarget(ch),
            onDelete: () => setDeleteTarget({ kind: "channel", id: ch.id, name: ch.label }),
          },
        });
        edges.push({ id: `e-${bot.id}-${ch.id}`, source: `bot-${bot.id}`, target: `channel-${ch.id}` });
      });
      return chs.length;
    };

    rooms.forEach((room) => {
      const bot = bots.find((b) => b.id === room.botIds[0]) ?? null;
      const chCount = bot ? channels.filter((c) => c.botId === bot.id).length : 0;
      nodes.push({
        id: `room-${room.id}`,
        type: "room",
        position: { x: X_ROOM, y: cursor + 10 },
        data: {
          room,
          bot,
          onChat: () => onSelectRoom(room.id),
          onPickBot: () => setPickBotRoom(room),
          onDelete: () => setDeleteTarget({ kind: "room", id: room.id, name: room.name }),
        },
      });
      if (bot && !placedBots.has(bot.id)) {
        placedBots.add(bot.id);
        placeBotWithChannels(bot);
        edges.push({ id: `e-${room.id}-${bot.id}`, source: `room-${room.id}`, target: `bot-${bot.id}` });
      } else if (!bot) {
        // no bot yet
      }
      cursor += Math.max(96, chCount * 96 + 24);
    });

    bots
      .filter((b) => !placedBots.has(b.id))
      .forEach((bot) => {
        placedBots.add(bot.id);
        const n = placeBotWithChannels(bot);
        cursor += Math.max(96, n * 96 + 24);
      });

    const detached = channels.filter((c) => !c.botId || !bots.some((b) => b.id === c.botId));
    detached.forEach((ch, i) => {
      nodes.push({
        id: `channel-${ch.id}`,
        type: "channel",
        position: { x: X_CH, y: cursor + i * 96 },
        data: {
          channel: ch,
          status: statuses[ch.id],
          active: activeChannelId === ch.id,
          onToggle: () => onToggleChannel(ch.id),
          onDisconnect: () => {},
          onConnect: () => setConnectTarget(ch),
          onDelete: () => setDeleteTarget({ kind: "channel", id: ch.id, name: ch.label }),
        },
      });
    });

    return { nodes, edges };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rooms, bots, channels, statuses, activeChannelId]);

  return (
    <div className="config-view">
      <div className="config-toolbar">
        <strong>配置</strong>
        <button className="primary" onClick={() => setNewRoomOpen(true)}>
          ＋ 新建聊天室
        </button>
        <button className="ghost" onClick={() => setBotForm({})}>
          ＋ 新建 BOT
        </button>
        {err ? <span className="top-error">{err}</span> : null}
      </div>
      <div className="config-canvas">
        <ReactFlow nodes={nodes} edges={edges} nodeTypes={nodeTypes} fitView proOptions={{ hideAttribution: true }} nodesDraggable={false} nodesConnectable={false} elementsSelectable={false}>
          <Background gap={24} />
        </ReactFlow>
      </div>

      {newRoomOpen ? (
        <NewRoomModal
          bots={bots}
          onClose={() => setNewRoomOpen(false)}
          onCreated={(room) => {
            setNewRoomOpen(false);
            void reload().then(() => onSelectRoom(room.id));
          }}
        />
      ) : null}

      {pickBotRoom ? (
        <div className="modal-mask" onClick={() => setPickBotRoom(null)}>
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <div className="modal-head">
              <strong>为「{pickBotRoom.name}」选择 BOT</strong>
            </div>
            <div className="pick-list">
              {bots.map((b) => (
                <button
                  key={b.id}
                  className="pick-item"
                  onClick={() => {
                    void invoke("update_room", { roomId: pickBotRoom.id, name: null, botId: b.id }).then(() => {
                      setPickBotRoom(null);
                      return reload();
                    });
                  }}
                >
                  {b.name}
                </button>
              ))}
            </div>
            <button
              className="new-channel-btn"
              onClick={() => {
                setPendingRoomForNewBot(pickBotRoom);
                setPickBotRoom(null);
                setBotForm({});
              }}
            >
              ＋ 新建 BOT
            </button>
            <div className="modal-actions">
              <button onClick={() => setPickBotRoom(null)}>取消</button>
            </div>
          </div>
        </div>
      ) : null}

      {botForm ? (
        <BotFormModal
          bot={botForm.bot}
          onClose={() => setBotForm(null)}
          onSaved={(saved) => {
            setBotForm(null);
            void (async () => {
              if (saved && pendingRoomForNewBot) {
                try {
                  await invoke("update_room", { roomId: pendingRoomForNewBot.id, name: null, botId: saved.id });
                } catch (e) {
                  setErr(String(e));
                }
              }
              setPendingRoomForNewBot(null);
              await reload();
            })();
          }}
        />
      ) : null}

      {addChannelBot ? (
        <div className="modal-mask" onClick={() => setAddChannelBot(null)}>
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <div className="modal-head">
              <strong>为「{addChannelBot.name}」添加渠道</strong>
            </div>
            <div className="pick-list">
              {types.map((t) => (
                <button key={t.id} className="pick-item" onClick={() => void createChannel(addChannelBot, t.id)}>
                  <span className="dot" style={{ background: t.color }} /> {t.label}
                </button>
              ))}
            </div>
            <div className="modal-actions">
              <button onClick={() => setAddChannelBot(null)}>取消</button>
            </div>
          </div>
        </div>
      ) : null}

      {connectTarget ? (
        <div className="modal-mask" onClick={() => setConnectTarget(null)}>
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <div className="modal-head">
              <strong>把「{connectTarget.label}」连接到 BOT</strong>
            </div>
            <div className="pick-list">
              {bots.map((b) => (
                <button
                  key={b.id}
                  className="pick-item"
                  onClick={() => {
                    void invoke("connect_channel", { channelId: connectTarget.id, botId: b.id }).then(() => {
                      setConnectTarget(null);
                      return reload();
                    });
                  }}
                >
                  {b.name}
                </button>
              ))}
            </div>
            <div className="modal-actions">
              <button onClick={() => setConnectTarget(null)}>取消</button>
            </div>
          </div>
        </div>
      ) : null}

      {deleteTarget ? (
        <div className="modal-mask" onClick={() => setDeleteTarget(null)}>
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <div className="modal-head">
              <strong>删除「{deleteTarget.name}」？</strong>
            </div>
            <div className="muted">
              {deleteTarget.kind === "channel"
                ? "会关闭窗口并清除这个渠道的登录状态，无法恢复。"
                : deleteTarget.kind === "bot"
                  ? "它的渠道会被断开（保留登录状态），聊天室会失去这个 BOT。"
                  : "聊天室会被删除。"}
            </div>
            <div className="modal-actions">
              <button onClick={() => setDeleteTarget(null)}>取消</button>
              <button className="primary danger" onClick={() => void confirmDelete()}>
                删除
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}

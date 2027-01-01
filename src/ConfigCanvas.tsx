import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ReactFlow, Background, Handle, Position, useEdgesState, useNodesState } from "@xyflow/react";
import type { Connection, Edge, Node, NodeProps, ReactFlowInstance } from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import { invoke } from "@tauri-apps/api/core";
import { DEFAULT_SYSTEM_PROMPT } from "./agent";
import {
  CUSTOM_ANTHROPIC,
  CUSTOM_ANTHROPIC_DEFAULT_BASE_URL,
  CUSTOM_ANTHROPIC_MODELS,
  CUSTOM_PROVIDERS,
  defaultBaseUrl,
  modelSuggestions,
  providerLabel,
} from "./settings";
import type { ProviderId } from "./settings";
import type { Bot, BotInput, ChannelInfo, ChannelStatus, ChannelTypeInfo, Room } from "./types";

function defaultBotInput(): BotInput {
  return {
    name: "",
    provider: CUSTOM_ANTHROPIC,
    baseUrl: CUSTOM_ANTHROPIC_DEFAULT_BASE_URL,
    modelId: CUSTOM_ANTHROPIC_MODELS[0],
    apiKey: "",
    systemPrompt: DEFAULT_SYSTEM_PROMPT,
  };
}

function botToInput(bot: Bot, name?: string): BotInput {
  return {
    name: name ?? bot.name,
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
  bot: Bot;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [draft, setDraft] = useState<BotInput>(() => botToInput(bot));
  const [err, setErr] = useState("");
  const provider = draft.provider as ProviderId;
  const suggestions = modelSuggestions(provider);

  const save = async () => {
    try {
      await invoke("update_bot", { botId: bot.id, input: draft });
      onSaved();
    } catch (e) {
      setErr(String(e));
    }
  };

  return (
    <div className="modal-mask" onClick={onClose}>
      <div className="modal bot-form" onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <strong>BOT 设置</strong>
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

function NameInput({ value, onCommit }: { value: string; onCommit: (name: string) => void }) {
  const [draft, setDraft] = useState(value);
  useEffect(() => setDraft(value), [value]);
  const commit = () => {
    const v = draft.trim();
    if (v && v !== value) onCommit(v);
    else setDraft(value);
  };
  return (
    <input
      className="flow-name-input"
      value={draft}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === "Enter") (e.target as HTMLInputElement).blur();
      }}
      onClick={(e) => e.stopPropagation()}
    />
  );
}

interface RoomNodeData {
  room: Room;
  bot: Bot | null;
  onChat: () => void;
  onRename: (name: string) => void;
  onDelete: () => void;
}

interface BotNodeData {
  bot: Bot;
  types: ChannelTypeInfo[];
  onRename: (name: string) => void;
  onSettings: () => void;
  onAddChannel: (kind: string) => void;
  onDelete: () => void;
}

interface ChannelNodeData {
  channel: ChannelInfo;
  status?: ChannelStatus;
  active: boolean;
  onToggle: () => void;
  onRename: (label: string) => void;
  onDuplicate: () => void;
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
      <NameInput value={d.room.name} onCommit={d.onRename} />
      <div className="flow-node-sub">{d.bot ? `BOT：${d.bot.name}` : "未连接 BOT（拖线到 BOT）"}</div>
      <div className="flow-node-actions">
        <button onClick={d.onChat} disabled={!d.bot}>
          进入聊天
        </button>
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
  const [menuOpen, setMenuOpen] = useState(false);
  return (
    <div className="flow-node bot-node">
      <Handle type="target" position={Position.Left} />
      <NameInput value={d.bot.name} onCommit={d.onRename} />
      <div className="flow-node-sub">
        {d.bot.modelId || "未设模型"}
        {d.bot.apiKey ? "" : "（未填 Key）"}
      </div>
      <div className="flow-node-actions">
        <button onClick={d.onSettings}>设置</button>
        <button onClick={() => setMenuOpen((v) => !v)}>＋ 渠道</button>
        <button className="danger-text" onClick={d.onDelete}>
          删除
        </button>
      </div>
      {menuOpen ? (
        <div className="flow-menu">
          {d.types.map((t) => (
            <button
              key={t.id}
              className="flow-menu-item"
              onClick={() => {
                setMenuOpen(false);
                d.onAddChannel(t.id);
              }}
            >
              <span className="dot" style={{ background: t.color }} />
              {t.label}
            </button>
          ))}
        </div>
      ) : null}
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
        <NameInput value={d.channel.label} onCommit={d.onRename} />
        <span className={"channel-state state-" + st.key}>{st.text}</span>
      </div>
      <div className="flow-node-sub">{d.channel.type}</div>
      <div className="flow-node-actions">
        <button onClick={d.onToggle}>{d.active ? "聚焦窗口" : "打开窗口"}</button>
        <button onClick={d.onDuplicate}>复制</button>
        <button className="danger-text" onClick={d.onDelete}>
          删除
        </button>
      </div>
    </div>
  );
}

const nodeTypes = { room: RoomNode, bot: BotNode, channel: ChannelNode };

export default function ConfigCanvas({
  room,
  bots,
  channels,
  types,
  statuses,
  activeChannel,
  reload,
  onToggleChannel,
  onSelectRoom,
  onRoomDeleted,
}: {
  room: Room;
  bots: Bot[];
  channels: ChannelInfo[];
  types: ChannelTypeInfo[];
  statuses: Record<string, ChannelStatus>;
  activeChannel: string | null;
  reload: () => Promise<void>;
  onToggleChannel: (id: string) => void;
  onSelectRoom: (roomId: string) => void;
  onRoomDeleted: () => void;
}) {
  const [botForm, setBotForm] = useState<Bot | null>(null);
  const [err, setErr] = useState("");

  const roomBotKey = room.botIds.join("|");
  const roomBots = useMemo(
    () => room.botIds.map((bid) => bots.find((b) => b.id === bid)).filter((b): b is Bot => !!b),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [roomBotKey, bots],
  );
  const otherBots = bots.filter((b) => !roomBots.some((rb) => rb.id === b.id));

  const addNewBot = async () => {
    try {
      const created = await invoke<Bot>("create_bot", { input: defaultBotInput() });
      await invoke("add_room_bot", { roomId: room.id, botId: created.id });
      await reload();
    } catch (e) {
      setErr(String(e));
    }
  };

  const connectExistingBot = async (botId: string) => {
    if (!botId) return;
    try {
      await invoke("add_room_bot", { roomId: room.id, botId });
      await reload();
    } catch (e) {
      setErr(String(e));
    }
  };

  const { layoutNodes, layoutEdges } = useMemo(() => {
    const nodes: Node[] = [];
    const edges: Edge[] = [];
    const X_ROOM = 0;
    const X_BOT = 400;
    const X_CH = 800;
    let cursor = 40;

    const roomBot = roomBots[0] ?? null;
    nodes.push({
      id: `room-${room.id}`,
      type: "room",
      position: { x: X_ROOM, y: 40 },
      data: {
        room,
        bot: roomBot,
        onChat: () => onSelectRoom(room.id),
        onRename: (name: string) => {
          void invoke("rename_room", { roomId: room.id, name }).then(reload);
        },
        onDelete: () => {
          void (async () => {
            try {
              await invoke("delete_room", { roomId: room.id });
              await reload();
              onRoomDeleted();
            } catch (e) {
              setErr(String(e));
            }
          })();
        },
      },
    });

    for (const bot of roomBots) {
      const chs = channels.filter((c) => c.botId === bot.id);
      nodes.push({
        id: `bot-${bot.id}`,
        type: "bot",
        position: { x: X_BOT, y: cursor + 10 },
        data: {
          bot,
          types,
          onRename: (name: string) => {
            void invoke("update_bot", { botId: bot.id, input: botToInput(bot, name) }).then(reload);
          },
          onSettings: () => setBotForm(bot),
          onAddChannel: (kind: string) => {
            void invoke("create_channel", { botId: bot.id, kind, label: null }).then(reload);
          },
          onDelete: () => {
            void invoke("delete_bot", { botId: bot.id }).then(reload);
          },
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
            active: activeChannel === ch.id,
            onToggle: () => onToggleChannel(ch.id),
            onRename: (label: string) => {
              void invoke("rename_channel", { channelId: ch.id, label }).then(reload);
            },
            onDuplicate: () => {
              void invoke("duplicate_channel", { channelId: ch.id }).then(reload);
            },
            onDelete: () => {
              void invoke("remove_channel", { channelId: ch.id }).then(reload);
            },
          },
        });
        edges.push({ id: `e-${bot.id}-${ch.id}`, source: `bot-${bot.id}`, target: `channel-${ch.id}` });
      });
      edges.push({ id: `e-${room.id}-${bot.id}`, source: `room-${room.id}`, target: `bot-${bot.id}` });
      cursor += Math.max(160, chs.length * 96 + 32);
    }

    // Show detached channels (copies / disconnected) on the canvas so they can be connected.
    const detached = channels.filter((c) => !c.botId);
    detached.forEach((ch, i) => {
      nodes.push({
        id: `channel-${ch.id}`,
        type: "channel",
        position: { x: X_CH, y: cursor + i * 96 },
        data: {
          channel: ch,
          status: statuses[ch.id],
          active: activeChannel === ch.id,
          onToggle: () => onToggleChannel(ch.id),
          onRename: (label: string) => {
            void invoke("rename_channel", { channelId: ch.id, label }).then(reload);
          },
          onDuplicate: () => {
            void invoke("duplicate_channel", { channelId: ch.id }).then(reload);
          },
          onDelete: () => {
            void invoke("remove_channel", { channelId: ch.id }).then(reload);
          },
        },
      });
    });

    return { layoutNodes: nodes, layoutEdges: edges };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [room, roomBots, channels, types, statuses, activeChannel]);

  const [nodes, setNodes, onNodesChange] = useNodesState<Node>([]);
  const [edges, setEdges, onEdgesChange] = useEdgesState<Edge>([]);
  const flowRef = useRef<ReactFlowInstance | null>(null);
  const nodeIdsKey = useMemo(() => layoutNodes.map((n) => n.id).join("|"), [layoutNodes]);

  useEffect(() => {
    setNodes((prev) => {
      const prevById = new Map(prev.map((n) => [n.id, n]));
      return layoutNodes.map((n) => {
        const old = prevById.get(n.id);
        return old ? { ...n, position: old.position } : n;
      });
    });
  }, [layoutNodes, setNodes]);

  useEffect(() => {
    setEdges((prev) => {
      const selById = new Map(prev.map((e) => [e.id, e.selected]));
      return layoutEdges.map((e) => ({ ...e, selected: selById.get(e.id) ?? false }));
    });
  }, [layoutEdges, setEdges]);

  useEffect(() => {
    if (nodeIdsKey) flowRef.current?.fitView({ padding: 0.25, duration: 200 });
  }, [nodeIdsKey]);

  const handleConnect = useCallback(
    async (conn: Connection) => {
      if (!conn.source || !conn.target) return;
      try {
        if (conn.source.startsWith("room-") && conn.target.startsWith("bot-")) {
          await invoke("add_room_bot", { roomId: conn.source.slice(5), botId: conn.target.slice(4) });
          await reload();
        } else if (conn.source.startsWith("bot-") && conn.target.startsWith("channel-")) {
          await invoke("connect_channel", { channelId: conn.target.slice(8), botId: conn.source.slice(4) });
          await reload();
        }
      } catch (e) {
        setErr(String(e));
      }
    },
    [reload],
  );

  const handleEdgesDelete = useCallback(
    async (deleted: Edge[]) => {
      try {
        for (const e of deleted) {
          if (e.source.startsWith("room-") && e.target.startsWith("bot-")) {
            await invoke("remove_room_bot", { roomId: e.source.slice(5), botId: e.target.slice(4) });
          } else if (e.source.startsWith("bot-") && e.target.startsWith("channel-")) {
            await invoke("connect_channel", { channelId: e.target.slice(8), botId: null });
          }
        }
        await reload();
      } catch (err) {
        setErr(String(err));
      }
    },
    [reload],
  );

  return (
    <div className="config-view">
      <div className="config-toolbar">
        <button onClick={() => onSelectRoom(room.id)}>← 返回聊天</button>
        <strong>配置：{room.name}</strong>
        <button className="primary" onClick={() => void addNewBot()}>
          ＋ 加 BOT 节点
        </button>
        {otherBots.length ? (
          <select value="" onChange={(e) => void connectExistingBot(e.target.value)}>
            <option value="">连接已有 BOT…</option>
            {otherBots.map((b) => (
              <option key={b.id} value={b.id}>
                {b.name}
              </option>
            ))}
          </select>
        ) : null}
        {err ? <span className="top-error">{err}</span> : null}
      </div>
      <div className="config-canvas">
        <ReactFlow
          nodes={nodes}
          edges={edges}
          nodeTypes={nodeTypes}
          onNodesChange={onNodesChange}
          onEdgesChange={onEdgesChange}
          onBeforeDelete={async ({ edges: delEdges }) => ({ nodes: [], edges: delEdges })}
          onConnect={(conn) => void handleConnect(conn)}
          onEdgesDelete={(deleted) => void handleEdgesDelete(deleted)}
          deleteKeyCode={["Backspace", "Delete"]}
          onInit={(inst) => {
            flowRef.current = inst;
          }}
          fitView
          minZoom={0.3}
          maxZoom={2}
        >
          <Background gap={24} />
        </ReactFlow>
      </div>

      {botForm ? (
        <BotFormModal
          bot={botForm}
          onClose={() => setBotForm(null)}
          onSaved={() => {
            setBotForm(null);
            void reload();
          }}
        />
      ) : null}
    </div>
  );
}

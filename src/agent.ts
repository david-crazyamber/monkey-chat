import { Agent } from "@mariozechner/pi-agent-core";
import type { AgentTool } from "@mariozechner/pi-agent-core";
import { Type, getModel } from "@mariozechner/pi-ai";
import type { Model } from "@mariozechner/pi-ai";
import { invoke } from "@tauri-apps/api/core";
import { CUSTOM_PROVIDER } from "./settings";
import type { ChannelInfo, ChannelReply, RoundDetails, RoundReply } from "./types";

export function buildModel(provider: string, modelId: string, customBaseUrl: string): Model<never> {
  if (provider === CUSTOM_PROVIDER) {
    return {
      id: modelId,
      name: modelId,
      api: "anthropic-messages",
      provider: provider as never,
      baseUrl: customBaseUrl,
      reasoning: false,
      input: ["text"],
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      contextWindow: 128000,
      maxTokens: 8192,
    } as unknown as Model<never>;
  }
  return getModel(provider as never, modelId as never);
}

const SYSTEM_PROMPT = `你是 Monkey Chat 的汇总助手。
用户问你问题时，如果需要多方观点或事实核查，调用 ask_channels 工具，把同一个问题派发给用户勾选的 AI 频道（元宝、豆包、DeepSeek、千问），等它们各自回答后，对比它们的相同点和差异，给出汇总回答。
规则：
- 引用某个频道的观点时，用【频道名】标注来源，例如 【元宝】【DeepSeek】。
- 某个频道失败或没回答时，在汇总里说明。
- 闲聊或不需要多方回答的问题，可以直接回答。`;

export function createAgent(params: {
  provider: string;
  modelId: string;
  apiKey: string;
  customBaseUrl: string;
  channels: ChannelInfo[];
  getSelectedChannels: () => string[];
}): Agent {
  const labelOf = (id: string) => params.channels.find((c) => c.id === id)?.label ?? id;
  const resolveId = (raw: string): string => {
    const trimmed = raw.trim();
    if (params.channels.some((c) => c.id === trimmed)) return trimmed;
    const byLabel = params.channels.find((c) => c.label === trimmed);
    return byLabel ? byLabel.id : trimmed;
  };

  const askChannels: AgentTool = {
    name: "ask_channels",
    label: "询问多个 AI 频道",
    description:
      "把同一个问题同时派发给多个 AI 聊天频道（元宝、豆包、DeepSeek、千问），返回每个频道各自的回答。有效 channel id：yuanbao、doubao、deepseek、qwen。",
    parameters: Type.Object({
      question: Type.String({ description: "要派发的问题，完整且自包含" }),
      channels: Type.Optional(
        Type.Array(Type.String({ description: "channel id" }), {
          description: "目标频道 id 列表，省略则使用用户当前勾选的频道",
        }),
      ),
    }),
    execute: async (_toolCallId, args) => {
      const a = args as { question: string; channels?: string[] };
      const ids = (a.channels?.length ? a.channels.map(resolveId) : params.getSelectedChannels()).filter(Boolean);
      if (!ids.length) throw new Error("没有选中任何频道");
      const started = Date.now();
      const results: RoundReply[] = await Promise.all(
        ids.map(async (id) => {
          try {
            const reply = await invoke<ChannelReply>("ask_channel", { channelId: id, prompt: a.question });
            return { channelId: id, label: labelOf(id), ok: true, text: reply.text, url: reply.url, at: Date.now() };
          } catch (e) {
            return {
              channelId: id,
              label: labelOf(id),
              ok: false,
              text: "",
              url: null,
              error: String(e),
              at: Date.now(),
            };
          }
        }),
      );
      const details: RoundDetails = { question: a.question, results, ms: Date.now() - started };
      const body = results
        .map((r) => (r.ok ? `【${r.label}】\n${r.text}` : `【${r.label}】 调用失败：${r.error}`))
        .join("\n\n---\n\n");
      return { content: [{ type: "text", text: body }], details };
    },
  };

  const model = buildModel(params.provider, params.modelId, params.customBaseUrl);
  return new Agent({
    initialState: {
      systemPrompt: SYSTEM_PROMPT,
      model,
      tools: [askChannels],
      thinkingLevel: "off",
    },
    getApiKey: async () => params.apiKey,
  });
}

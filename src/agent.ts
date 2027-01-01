import { Agent } from "@mariozechner/pi-agent-core";
import type { AgentTool } from "@mariozechner/pi-agent-core";
import { Type } from "@mariozechner/pi-ai";
import type { Model } from "@mariozechner/pi-ai";
import { invoke } from "@tauri-apps/api/core";
import { CUSTOM_OPENAI } from "./settings";
import type { ChannelInfo, ChannelReply, RoundDetails, RoundReply } from "./types";

export const DEFAULT_SYSTEM_PROMPT = `你是 Monkey Chat 的汇总助手。
用户问你问题时，如果需要多方观点或事实核查，调用 ask_channels 工具，把同一个问题派发给这个 BOT 绑定的 AI 频道（元宝、豆包、DeepSeek、千问），等它们各自回答后，对比它们的相同点和差异，给出汇总回答。
规则：
- 引用某个频道的观点时，用【频道名】标注来源，例如 【元宝】【DeepSeek】。
- 某个频道失败或没回答时，在汇总里说明。
- 闲聊或不需要多方回答的问题，可以直接回答。`;

export function buildModel(provider: string, modelId: string, customBaseUrl: string): Model<never> {
  const api = provider === CUSTOM_OPENAI ? "openai-completions" : "anthropic-messages";
  return {
    id: modelId,
    name: modelId,
    api,
    provider: provider as never,
    baseUrl: customBaseUrl,
    reasoning: false,
    input: ["text"],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow: 128000,
    maxTokens: 8192,
  } as unknown as Model<never>;
}

export function createAgent(params: {
  provider: string;
  modelId: string;
  apiKey: string;
  customBaseUrl: string;
  systemPrompt: string;
  sessionId: string;
  getChannels: () => ChannelInfo[];
}): Agent {
  const askChannels: AgentTool = {
    name: "ask_channels",
    label: "询问多个 AI 频道",
    description:
      "把同一个问题同时派发给当前 BOT 绑定的全部 AI 聊天频道，返回每个频道各自的回答。用户想多方求证、对比答案时使用。",
    parameters: Type.Object({
      question: Type.String({ description: "要派发的问题，完整且自包含" }),
    }),
    execute: async (_toolCallId, args) => {
      const a = args as { question: string };
      const channels = params.getChannels();
      if (!channels.length) throw new Error("这个 BOT 还没有绑定任何渠道");
      const started = Date.now();
      const results: RoundReply[] = await Promise.all(
        channels.map(async (ch) => {
          try {
            const reply = await invoke<ChannelReply>("ask_channel", {
              channelId: ch.id,
              prompt: a.question,
              sessionId: params.sessionId,
            });
            return { channelId: ch.id, label: ch.label, ok: true, text: reply.text, url: reply.url, at: Date.now() };
          } catch (e) {
            return { channelId: ch.id, label: ch.label, ok: false, text: "", url: null, error: String(e), at: Date.now() };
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
      systemPrompt: params.systemPrompt,
      model,
      tools: [askChannels],
      thinkingLevel: "off",
    },
    getApiKey: async () => params.apiKey,
  });
}

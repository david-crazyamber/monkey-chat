export const CUSTOM_ANTHROPIC = "custom-anthropic";
export const CUSTOM_OPENAI = "custom-openai";
export type ProviderId = typeof CUSTOM_ANTHROPIC | typeof CUSTOM_OPENAI;

export const CUSTOM_PROVIDERS: ProviderId[] = [CUSTOM_ANTHROPIC, CUSTOM_OPENAI];

export const CUSTOM_ANTHROPIC_MODELS = ["doubao-seed-evolving"];
export const CUSTOM_ANTHROPIC_DEFAULT_BASE_URL = "https://ark.cn-beijing.volces.com/api/coding";
export const CUSTOM_OPENAI_DEFAULT_BASE_URL = "https://api.openai.com/v1";

export function providerLabel(p: string): string {
  return p === CUSTOM_OPENAI ? "自定义 OpenAI（Chat Completions）" : "自定义 Anthropic（Messages）";
}

export function defaultBaseUrl(provider: ProviderId): string {
  return provider === CUSTOM_OPENAI ? CUSTOM_OPENAI_DEFAULT_BASE_URL : CUSTOM_ANTHROPIC_DEFAULT_BASE_URL;
}

export function modelSuggestions(provider: ProviderId): string[] {
  return provider === CUSTOM_ANTHROPIC ? CUSTOM_ANTHROPIC_MODELS : [];
}

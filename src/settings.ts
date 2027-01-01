export const CUSTOM_ANTHROPIC = "custom-anthropic";
export const CUSTOM_OPENAI = "custom-openai";
export type ProviderId = typeof CUSTOM_ANTHROPIC | typeof CUSTOM_OPENAI;

export const CUSTOM_PROVIDERS: ProviderId[] = [CUSTOM_ANTHROPIC, CUSTOM_OPENAI];

export const CUSTOM_ANTHROPIC_MODELS = ["doubao-seed-evolving"];
export const CUSTOM_ANTHROPIC_DEFAULT_BASE_URL = "https://ark.cn-beijing.volces.com/api/coding";
export const CUSTOM_OPENAI_DEFAULT_BASE_URL = "https://api.openai.com/v1";

export interface Settings {
  provider: ProviderId;
  modelId: string;
  apiKey: string;
  customBaseUrl: string;
  selectedChannels: string[];
}

const KEY = "monkeychat.settings.v1";

export const DEFAULT_SETTINGS: Settings = {
  provider: CUSTOM_ANTHROPIC,
  modelId: CUSTOM_ANTHROPIC_MODELS[0],
  apiKey: "",
  customBaseUrl: CUSTOM_ANTHROPIC_DEFAULT_BASE_URL,
  selectedChannels: ["yuanbao", "doubao", "deepseek"],
};

export function providerLabel(p: string): string {
  return p === CUSTOM_OPENAI ? "自定义 OpenAI（Chat Completions）" : "自定义 Anthropic（Messages）";
}

export function defaultBaseUrl(provider: ProviderId): string {
  return provider === CUSTOM_OPENAI ? CUSTOM_OPENAI_DEFAULT_BASE_URL : CUSTOM_ANTHROPIC_DEFAULT_BASE_URL;
}

export function modelSuggestions(provider: ProviderId): string[] {
  return provider === CUSTOM_ANTHROPIC ? CUSTOM_ANTHROPIC_MODELS : [];
}

export function loadSettings(): Settings {
  try {
    const raw = localStorage.getItem(KEY);
    if (raw) {
      const saved = JSON.parse(raw) as Partial<Settings>;
      const merged: Settings = { ...DEFAULT_SETTINGS, ...saved };
      if (!CUSTOM_PROVIDERS.includes(merged.provider)) {
        merged.provider = DEFAULT_SETTINGS.provider;
        merged.customBaseUrl = DEFAULT_SETTINGS.customBaseUrl;
        if (!merged.modelId || merged.modelId === "doubao-seed-2.1-lite" || merged.modelId === "glm-5.3-flash") {
          merged.modelId = DEFAULT_SETTINGS.modelId;
        }
      }
      if (merged.provider === CUSTOM_ANTHROPIC) {
        if (!merged.customBaseUrl || merged.customBaseUrl === "https://ark.cn-beijing.volces.com/api/plan") {
          merged.customBaseUrl = DEFAULT_SETTINGS.customBaseUrl;
        }
        if (!merged.modelId || merged.modelId === "doubao-seed-2.1-lite" || merged.modelId === "glm-5.3-flash") {
          merged.modelId = DEFAULT_SETTINGS.modelId;
        }
      }
      return merged;
    }
  } catch {
    // ignore corrupted settings
  }
  return { ...DEFAULT_SETTINGS };
}

export function saveSettings(s: Settings) {
  localStorage.setItem(KEY, JSON.stringify(s));
}

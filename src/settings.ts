export const CUSTOM_ANTHROPIC = "custom-anthropic";
export const CUSTOM_OPENAI = "custom-openai";
export type ProviderId = typeof CUSTOM_ANTHROPIC | typeof CUSTOM_OPENAI;

export const CUSTOM_PROVIDERS: ProviderId[] = [CUSTOM_ANTHROPIC, CUSTOM_OPENAI];

export const CUSTOM_ANTHROPIC_MODELS = ["doubao-seed-evolving"];
export const CUSTOM_ANTHROPIC_DEFAULT_BASE_URL = "https://ark.cn-beijing.volces.com/api/coding";
export const CUSTOM_OPENAI_DEFAULT_BASE_URL = "https://api.openai.com/v1";

const LEGACY_KEY = "monkeychat.settings.v1";

export interface LegacySettings {
  provider: ProviderId;
  modelId: string;
  apiKey: string;
  customBaseUrl: string;
}

const LEGACY_DEFAULTS: LegacySettings = {
  provider: CUSTOM_ANTHROPIC,
  modelId: CUSTOM_ANTHROPIC_MODELS[0],
  apiKey: "",
  customBaseUrl: CUSTOM_ANTHROPIC_DEFAULT_BASE_URL,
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

// The old single-agent settings are only read now to prefill new bots.
export function loadLegacySettings(): LegacySettings {
  try {
    const raw = localStorage.getItem(LEGACY_KEY);
    if (raw) {
      const saved = JSON.parse(raw) as Partial<LegacySettings>;
      const merged: LegacySettings = { ...LEGACY_DEFAULTS, ...saved };
      if (merged.provider !== CUSTOM_ANTHROPIC && merged.provider !== CUSTOM_OPENAI) {
        merged.provider = LEGACY_DEFAULTS.provider;
        merged.customBaseUrl = LEGACY_DEFAULTS.customBaseUrl;
        if (!merged.modelId || merged.modelId === "doubao-seed-2.1-lite" || merged.modelId === "glm-5.3-flash") {
          merged.modelId = LEGACY_DEFAULTS.modelId;
        }
      }
      if (merged.provider === CUSTOM_ANTHROPIC) {
        if (!merged.customBaseUrl || merged.customBaseUrl === "https://ark.cn-beijing.volces.com/api/plan") {
          merged.customBaseUrl = LEGACY_DEFAULTS.customBaseUrl;
        }
        if (!merged.modelId || merged.modelId === "doubao-seed-2.1-lite" || merged.modelId === "glm-5.3-flash") {
          merged.modelId = LEGACY_DEFAULTS.modelId;
        }
      }
      return merged;
    }
  } catch {
    // ignore corrupted settings
  }
  return { ...LEGACY_DEFAULTS };
}

import { getModels, getProviders } from "@mariozechner/pi-ai";

export const CUSTOM_PROVIDER = "custom-anthropic";
export const CUSTOM_MODELS = ["doubao-seed-2.1-lite", "glm-5.3-flash"];
export const CUSTOM_DEFAULT_BASE_URL = "https://ark.cn-beijing.volces.com/api/plan";

export interface Settings {
  provider: string;
  modelId: string;
  apiKey: string;
  customBaseUrl: string;
  selectedChannels: string[];
}

const KEY = "monkeychat.settings.v1";

export const DEFAULT_SETTINGS: Settings = {
  provider: CUSTOM_PROVIDER,
  modelId: CUSTOM_MODELS[0],
  apiKey: "",
  customBaseUrl: CUSTOM_DEFAULT_BASE_URL,
  selectedChannels: ["yuanbao", "doubao", "deepseek"],
};

export function loadSettings(): Settings {
  try {
    const raw = localStorage.getItem(KEY);
    if (raw) return { ...DEFAULT_SETTINGS, ...JSON.parse(raw) };
  } catch {
    // ignore corrupted settings
  }
  return { ...DEFAULT_SETTINGS };
}

export function saveSettings(s: Settings) {
  localStorage.setItem(KEY, JSON.stringify(s));
}

export function providerList(): string[] {
  const preferred = [CUSTOM_PROVIDER, "openai", "anthropic", "deepseek", "moonshotai-cn", "google", "openrouter"];
  const all = getProviders() as string[];
  return [...preferred.filter((p) => p === CUSTOM_PROVIDER || all.includes(p)), ...all.filter((p) => !preferred.includes(p))];
}

export function providerLabel(p: string): string {
  return p === CUSTOM_PROVIDER ? "自定义网关（Anthropic Messages）" : p;
}

export function modelList(provider: string): { id: string; name: string }[] {
  if (provider === CUSTOM_PROVIDER) {
    return CUSTOM_MODELS.map((id) => ({ id, name: id }));
  }
  try {
    return (getModels(provider as never) as unknown as { id: string; name?: string }[]).map((m) => ({
      id: m.id,
      name: m.name || m.id,
    }));
  } catch {
    return [];
  }
}

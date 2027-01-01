import { getModels, getProviders } from "@mariozechner/pi-ai";

export interface Settings {
  provider: string;
  modelId: string;
  apiKey: string;
  selectedChannels: string[];
}

const KEY = "monkeychat.settings.v1";

export const DEFAULT_SETTINGS: Settings = {
  provider: "openai",
  modelId: "",
  apiKey: "",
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
  const preferred = ["openai", "anthropic", "deepseek", "moonshotai-cn", "google", "openrouter"];
  const all = getProviders() as string[];
  return [...preferred.filter((p) => all.includes(p)), ...all.filter((p) => !preferred.includes(p))];
}

export function modelList(provider: string): { id: string; name: string }[] {
  try {
    return (getModels(provider as never) as unknown as { id: string; name?: string }[]).map((m) => ({
      id: m.id,
      name: m.name || m.id,
    }));
  } catch {
    return [];
  }
}

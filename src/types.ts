export interface ChannelTypeInfo {
  id: string;
  label: string;
  url: string;
  color: string;
}

export interface ChannelInfo {
  id: string;
  type: string;
  label: string;
  url: string;
  color: string;
  botId: string | null;
}

export interface Bot {
  id: string;
  name: string;
  provider: string;
  baseUrl: string;
  modelId: string;
  apiKey: string;
  systemPrompt: string;
}

export interface BotInput {
  name: string;
  provider: string;
  baseUrl: string;
  modelId: string;
  apiKey: string;
  systemPrompt: string;
}

export interface Room {
  id: string;
  name: string;
  botIds: string[];
  activeSessionId: string;
  lastActiveAt: number;
}

export interface SessionMeta {
  id: string;
  room_id: string;
  created_at: number;
}

export interface AppDataDto {
  rooms: Room[];
  bots: Bot[];
  channels: ChannelInfo[];
  sessions: SessionMeta[];
}

export interface ChannelReply {
  channelId: string;
  text: string;
  url: string | null;
}

export interface RoundReply {
  channelId: string;
  label: string;
  ok: boolean;
  text: string;
  url: string | null;
  error?: string;
  at: number;
}

export interface RoundDetails {
  question: string;
  results: RoundReply[];
  ms: number;
}

export interface ChannelStatus {
  id: string;
  loggedIn: boolean | null;
  busy: boolean;
  active: boolean;
}

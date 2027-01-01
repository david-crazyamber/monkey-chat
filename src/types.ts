export interface ChannelInfo {
  id: string;
  type: string;
  label: string;
  url: string;
  color: string;
}

export interface ChannelTypeInfo {
  id: string;
  label: string;
  url: string;
  color: string;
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

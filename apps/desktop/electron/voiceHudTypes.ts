export interface VoiceHudPeerItem {
  peerId: string;
  displayName: string;
  isLocal: boolean;
  speaking: boolean;
  muted: boolean;
  deafened: boolean;
  live: boolean;
}

export interface VoiceHudStatePayload {
  roomName: string;
  connected: boolean;
  localMuted: boolean;
  localDeafened: boolean;
  clickThrough: boolean;
  speakersOnly: boolean;
  musicBotTitle: string | null;
  peers: VoiceHudPeerItem[];
}

export type VoiceHudAction =
  | { type: 'toggle-mute' }
  | { type: 'toggle-deafen' }
  | { type: 'toggle-click-through' }
  | { type: 'toggle-speakers-only' }
  | { type: 'close' }
  | { type: 'closed' };

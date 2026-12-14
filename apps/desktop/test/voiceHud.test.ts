import { describe, expect, it } from 'vitest';
import {
  buildVoiceHudPayload,
  clampVoiceHudHeight,
  filterVoiceHudPeers,
} from '../src/webrtc/voiceHud.js';
import type { MeshUiState } from '../src/webrtc/peerMesh.js';

function makeBaseState(overrides: Partial<MeshUiState> = {}): MeshUiState {
  return {
    connected: true,
    joining: false,
    signalingState: 'connected',
    reconnectAttempt: 0,
    error: null,
    roomMode: 'ephemeral',
    isGuestSession: false,
    permanentRoomName: null,
    permanentHasTotp: false,
    permanentTotpSecret: null,
    nostrRelaysConnected: 0,
    nostrRelaysTotal: 0,
    localPeerId: 'local-1',
    displayName: 'Davensport',
    inviteUri: '',
    rendezvousToken: '',
    signalingUrl: '',
    publicSignalingUrl: null,
    mediaEpoch: 1,
    maxPeers: 6,
    peers: [],
    messages: [],
    chatCapacity: 250,
    activeScreenSlots: [],
    maxScreenSlots: 6,
    localScreenSharing: false,
    localCameraActive: false,
    localMuted: false,
    localPtmMuted: false,
    localDeafened: false,
    localSpeaking: false,
    localMicDb: -70,
    localScreenStream: null,
    localScreenStreams: [],
    localCameraStream: null,
    remoteStreams: {},
    remoteScreenStreams: [],
    remoteStreamVolumes: {},
    remoteStreamMuted: {},
    remoteHasStreamAudio: {},
    streamViewers: {},
    viewerQualitySelections: {},
    bandwidthSummary: {
      totalOutboundKbps: 0,
      uplinkCapKbps: 25000,
      budgetUtilizationPct: 0,
      peers: [],
    },
    preferredCodec: 'av1',
    screenPresetId: '1080p30',
    audioProfileId: 'voice-clean',
    e2eeFramesActive: true,
    musicBot: {
      active: false,
      hostPeerId: null,
      hostDisplayName: null,
      nowPlaying: null,
      paused: false,
      startedAtMs: null,
      queue: [],
    },
    musicBotVolumePct: 100,
    musicBotMuted: false,
    musicBotBusy: false,
    soundCuesEnabled: true,
    soundboardVolumePct: 100,
    soundboardMuted: false,
    lastSoundboardNotice: null,
    streamOverlays: {},
    ...overrides,
  };
}

describe('voiceHud helpers', () => {
  it('builds HUD payload with local peer first, speaking suppression when muted, and music bot title', () => {
    const payload = buildVoiceHudPayload(
      makeBaseState({
        roomMode: 'permanent',
        permanentRoomName: 'Toxic',
        localSpeaking: true,
        localMuted: true,
        localScreenSharing: true,
        peers: [
          {
            peerId: 'p-shadow',
            displayName: 'Shadow',
            connectionState: 'connected',
            iceRoute: 'srflx',
            speaking: true,
            muted: false,
            deafened: false,
            screenSharing: false,
            cameraActive: false,
            localVolumePct: 100,
          },
          {
            peerId: 'p-fish',
            displayName: 'Fish',
            connectionState: 'connected',
            iceRoute: 'host',
            speaking: false,
            muted: true,
            deafened: true,
            screenSharing: true,
            cameraActive: false,
            localVolumePct: 100,
          },
        ],
        musicBot: {
          active: true,
          hostPeerId: 'local-1',
          hostDisplayName: 'Davensport',
          paused: false,
          startedAtMs: 1000,
          nowPlaying: {
            id: 't1',
            title: 'Synthwave Radio',
            url: 'https://example.com',
            durationSec: 180,
            requestedBy: 'Davensport',
          },
          queue: [],
        },
      }),
      { clickThrough: true, speakersOnly: false }
    );

    expect(payload.roomName).toBe('Toxic');
    expect(payload.clickThrough).toBe(true);
    expect(payload.musicBotTitle).toBe('Synthwave Radio');
    expect(payload.peers).toHaveLength(3);
    expect(payload.peers[0]).toMatchObject({
      peerId: 'local-1',
      isLocal: true,
      speaking: false, // suppressed because localMuted === true
      muted: true,
      live: true,
    });
    expect(payload.peers[1]).toMatchObject({
      peerId: 'p-shadow',
      isLocal: false,
      speaking: true,
    });
    expect(payload.peers[2]).toMatchObject({
      peerId: 'p-fish',
      muted: true,
      deafened: true,
      live: true,
    });
  });

  it('hides music bot title when paused and uses room mode fallback names', () => {
    const payload = buildVoiceHudPayload(
      makeBaseState({
        roomMode: 'ephemeral',
        permanentRoomName: null,
        musicBot: {
          active: true,
          hostPeerId: 'local-1',
          hostDisplayName: 'Davensport',
          paused: true,
          startedAtMs: 1000,
          nowPlaying: {
            id: 't1',
            title: 'Paused Song',
            url: 'https://example.com',
            durationSec: 180,
            requestedBy: 'Davensport',
          },
          queue: [],
        },
      }),
      { clickThrough: false, speakersOnly: false }
    );

    expect(payload.roomName).toBe('Voice Stage');
    expect(payload.musicBotTitle).toBeNull();
  });

  it('filters active speakers when speakersOnly is enabled', () => {
    const peers = [
      {
        peerId: '1',
        displayName: 'Alpha',
        isLocal: true,
        speaking: false,
        muted: false,
        deafened: false,
        live: false,
      },
      {
        peerId: '2',
        displayName: 'Beta',
        isLocal: false,
        speaking: true,
        muted: false,
        deafened: false,
        live: false,
      },
    ];
    expect(filterVoiceHudPeers(peers, false)).toHaveLength(2);
    expect(filterVoiceHudPeers(peers, true).map((p) => p.displayName)).toEqual(['Beta']);
  });

  it('clamps HUD height within safe bounds and handles non-finite numbers', () => {
    expect(clampVoiceHudHeight(20)).toBe(64);
    expect(clampVoiceHudHeight(900)).toBe(460);
    expect(clampVoiceHudHeight(175.4)).toBe(175);
    expect(clampVoiceHudHeight(Number.NaN)).toBe(120);
  });

  it('treats active Push-To-Mute as muted and suppresses local speaking indicator', () => {
    const payload = buildVoiceHudPayload(
      makeBaseState({
        localMuted: false,
        localPtmMuted: true,
        localSpeaking: true,
      }),
      { clickThrough: false, speakersOnly: false }
    );

    expect(payload.localMuted).toBe(true);
    expect(payload.peers[0]).toMatchObject({
      peerId: 'local-1',
      muted: true,
      speaking: false,
    });
  });
});

import React, { useEffect, useMemo, useState } from 'react';
import type { PlatformCaptureInfo } from '@nullmesh/core';
import { NullMeshClient, type MeshUiState } from './webrtc/peerMesh.js';
import type { AudioPipelineConfig } from './webrtc/audioPipeline.js';
import { RoomGate } from './components/RoomGate.js';
import { VoiceSidebar } from './components/VoiceSidebar.js';
import { StageView } from './components/StageView.js';
import { EphemeralChatDrawer } from './components/EphemeralChatDrawer.js';
import { MediaSettingsModal } from './components/MediaSettingsModal.js';

export const App: React.FC = () => {
  const client = useMemo(() => new NullMeshClient(), []);
  const [state, setState] = useState<MeshUiState>(() => client.getSnapshot());
  const [platformInfo, setPlatformInfo] = useState<PlatformCaptureInfo | null>(null);
  const [audioConfig, setAudioConfig] = useState<AudioPipelineConfig>(() =>
    client.audio.getConfig()
  );
  const [chatOpen, setChatOpen] = useState(true);
  const [modalState, setModalState] = useState<{
    open: boolean;
    mode: 'settings' | 'share-picker';
  }>({ open: false, mode: 'settings' });
  const [pttAccelerator, setPttAccelerator] = useState('CommandOrControl+Shift+Space');
  const [micTestEnabled, setMicTestEnabled] = useState(false);

  const [initialInputDeviceId, setInitialInputDeviceId] = useState(
    () => audioConfig.inputDeviceId ?? ''
  );
  const [initialOutputDeviceId, setInitialOutputDeviceId] = useState(
    () => audioConfig.outputDeviceId ?? ''
  );

  useEffect(() => {
    if (!state.connected || !modalState.open) {
      client.audio.setMicTestEnabled(false);
      setMicTestEnabled(false);
    }
  }, [client, state.connected, modalState.open]);

  useEffect(() => {
    const unsub = client.subscribe(setState);
    let unsubDeepLink: (() => void) | undefined;
    if (window.nullmeshAPI?.isElectron) {
      void window.nullmeshAPI.getPlatformInfo().then(setPlatformInfo);
      unsubDeepLink = window.nullmeshAPI.onDeepLink((inviteUri) => {
        void client.createOrJoinRoom({
          displayName: client.getSnapshot().displayName || 'Peer',
          signalingUrl: 'ws://127.0.0.1:8443',
          inviteInput: inviteUri,
          iceServers: [{ urls: 'stun:stun.l.google.com:19302' }],
          maxScreenSlots: 6,
        });
      });
    }
    return () => {
      unsubDeepLink?.();
      unsub();
      void client.leaveRoom();
    };
  }, [client]);

  // Global PTT listener (Electron globalShortcut + in-window fallback)
  useEffect(() => {
    let unsubPtt: (() => void) | undefined;
    if (window.nullmeshAPI?.isElectron) {
      unsubPtt = window.nullmeshAPI.onPttStateChange((pressed) => {
        client.audio.setPttPressed(pressed);
      });
    }

    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.ctrlKey && ev.shiftKey && ev.key === 'Backspace') {
        ev.preventDefault();
        void client.panicWipe(false);
        return;
      }
      if (audioConfig.transmissionMode === 'ptt' && ev.code === 'Space' && ev.ctrlKey) {
        client.audio.setPttPressed(true);
      }
    };

    const onKeyUp = (ev: KeyboardEvent) => {
      if (audioConfig.transmissionMode === 'ptt' && ev.code === 'Space') {
        client.audio.setPttPressed(false);
      }
    };

    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    return () => {
      unsubPtt?.();
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
    };
  }, [client, audioConfig.transmissionMode]);

  const handleUpdateAudioConfig = async (patch: Partial<AudioPipelineConfig>) => {
    await client.updateAudioConfig(patch);
    const updated = client.audio.getConfig();
    setAudioConfig(updated);
    if (patch.inputDeviceId !== undefined) setInitialInputDeviceId(patch.inputDeviceId);
    if (patch.outputDeviceId !== undefined) setInitialOutputDeviceId(patch.outputDeviceId);
  };

  const handleBindPttHotkey = async (accel: string) => {
    setPttAccelerator(accel);
    if (window.nullmeshAPI?.isElectron) {
      await window.nullmeshAPI.setPttHotkey(accel || null);
    }
  };

  const handleOneOffExport = async (format: 'txt' | 'json') => {
    const content = client.buildOneOffExport(format);
    const filename = `nullmesh-ephemeral-${new Date().toISOString().slice(0, 10)}.${format}`;
    if (window.nullmeshAPI?.isElectron) {
      await window.nullmeshAPI.oneOffExport({
        suggestedFilename: filename,
        content,
        format,
      });
      return;
    }
    const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleExportDebugLog = () => {
    const content = client.exportDebugLog(platformInfo);
    const ts = new Date().toISOString().replace(/[:.]/g, '-');
    const filename = `nullmesh-debug-v${__NULLMESH_VERSION__}-${ts}.txt`;
    const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.click();
    URL.revokeObjectURL(url);
  };

  if (!state.connected) {
    return (
      <RoomGate
        platformInfo={platformInfo}
        joining={state.joining}
        error={state.error}
        initialInputDeviceId={initialInputDeviceId}
        initialOutputDeviceId={initialOutputDeviceId}
        onExportDebugLog={handleExportDebugLog}
        onJoinOrCreate={(cfg) => {
          if (cfg.inputDeviceId !== undefined) setInitialInputDeviceId(cfg.inputDeviceId);
          if (cfg.outputDeviceId !== undefined) setInitialOutputDeviceId(cfg.outputDeviceId);
          return client.createOrJoinRoom(cfg);
        }}
      />
    );
  }

  return (
    <div className={`app-shell ${chatOpen ? '' : 'chat-collapsed'}`}>
      <VoiceSidebar
        state={state}
        transmissionMode={audioConfig.transmissionMode}
        onToggleMute={() => void client.setMuted(!state.localMuted)}
        onToggleDeafen={() => void client.setDeafened(!state.localDeafened)}
        onToggleScreenShare={() => {
          if (state.localScreenSharing) {
            void client.stopScreenShare();
          } else {
            setModalState({ open: true, mode: 'share-picker' });
          }
        }}
        onToggleCamera={() => void client.toggleCamera()}
        onOpenSettings={() => setModalState({ open: true, mode: 'settings' })}
        onPeerVolumeChange={(pid, vol) => client.setPeerVolume(pid, vol)}
        onLeave={() => void client.leaveRoom()}
        onPanicWipe={() => void client.panicWipe(false)}
      />

      <StageView
        state={state}
        chatOpen={chatOpen}
        onToggleChat={() => setChatOpen((v) => !v)}
        onRequestViewerQuality={(pid, preset) =>
          void client.requestRemoteStreamQuality(pid, preset)
        }
        onStreamVolumeChange={(pid, vol) => client.setPeerStreamVolume(pid, vol)}
        onStreamMuteToggle={(pid, muted) => client.setPeerStreamMuted(pid, muted)}
        onWatchingStreamsChange={(watchingIds, hiddenIds) =>
          client.setWatchingStreams(watchingIds, hiddenIds)
        }
        onStartScreenShare={() => setModalState({ open: true, mode: 'share-picker' })}
      />

      {chatOpen && (
        <EphemeralChatDrawer
          messages={state.messages}
          capacity={state.chatCapacity}
          onSendMessage={(txt) => client.sendChatMessage(txt)}
          onWipeChat={() => {
            client.wipeChatHistory();
          }}
          onExportOneOff={handleOneOffExport}
        />
      )}

      <MediaSettingsModal
        open={modalState.open}
        mode={modalState.mode}
        state={state}
        platformInfo={platformInfo}
        audioConfig={audioConfig}
        micTestEnabled={micTestEnabled}
        pttAccelerator={pttAccelerator}
        onClose={() => {
          client.audio.setMicTestEnabled(false);
          setMicTestEnabled(false);
          setModalState((s) => ({ ...s, open: false }));
        }}
        onUpdateAudioConfig={handleUpdateAudioConfig}
        onToggleMicTest={(enabled) => {
          client.audio.setMicTestEnabled(enabled);
          setMicTestEnabled(enabled);
        }}
        onUpdateMediaPrefs={(opts) => client.updateMediaPreferences(opts)}
        onUpdatePttHotkey={handleBindPttHotkey}
        onExportDebugLog={handleExportDebugLog}
        onStartShareWithSource={async (opts) => {
          setModalState((s) => ({ ...s, open: false }));
          await client.startScreenShare(opts);
        }}
      />
    </div>
  );
};

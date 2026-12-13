import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { PlatformCaptureInfo } from '@nullmesh/core';
import type { LocalPreferences, SavedSoundboardClip } from '../electron/localPreferences.js';
import type { SavedPermanentRoom } from '../electron/roomVault.js';
import { NullMeshClient, type MeshUiState, type ResumeRoomPayload } from './webrtc/peerMesh.js';
import type { AudioPipelineConfig } from './webrtc/audioPipeline.js';
import { enumerateAndResolveAudioDevices } from './webrtc/audioDeviceMatch.js';
import { buildVoiceHudPayload } from './webrtc/voiceHud.js';
import { RoomGate } from './components/RoomGate.js';
import { VoiceSidebar, type MusicBotDepsNotice } from './components/VoiceSidebar.js';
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
  const chatOpenRef = useRef(chatOpen);
  chatOpenRef.current = chatOpen;
  const [voiceHudOpen, setVoiceHudOpen] = useState(false);
  const voiceHudOpenRef = useRef(voiceHudOpen);
  voiceHudOpenRef.current = voiceHudOpen;
  const [voiceHudClickThrough, setVoiceHudClickThrough] = useState(false);
  const [voiceHudSpeakersOnly, setVoiceHudSpeakersOnly] = useState(false);
  const voiceHudSpeakersOnlyRef = useRef(voiceHudSpeakersOnly);
  voiceHudSpeakersOnlyRef.current = voiceHudSpeakersOnly;
  const voiceHudDefaultOpenRef = useRef(false);
  const resumeOverrideVoiceHudRef = useRef<boolean | null>(null);
  const resumeInFlightRef = useRef(false);
  const wasConnectedRef = useRef(false);
  const [modalState, setModalState] = useState<{
    open: boolean;
    mode: 'settings' | 'share-picker';
  }>({ open: false, mode: 'settings' });
  const [pttAccelerator, setPttAccelerator] = useState('CommandOrControl+Shift+Space');
  const [muteAccelerator, setMuteAccelerator] = useState('');
  const [deafenAccelerator, setDeafenAccelerator] = useState('');
  const [debugLogAccelerator, setDebugLogAccelerator] = useState('CommandOrControl+5');
  const [debugToast, setDebugToast] = useState<string | null>(null);
  const debugToastTimerRef = useRef<number | null>(null);
  const platformInfoRef = useRef<PlatformCaptureInfo | null>(null);
  platformInfoRef.current = platformInfo;
  const [updateInfo, setUpdateInfo] = useState<{
    updateAvailable: boolean;
    currentVersion: string;
    latestVersion: string | null;
    canSelfUpdate?: boolean;
  } | null>(null);
  const [updatingApp, setUpdatingApp] = useState(false);
  const [updateError, setUpdateError] = useState<string | null>(null);
  const [dismissedUpdateVersion, setDismissedUpdateVersion] = useState<string | null>(null);
  const lastUpdateCheckMsRef = useRef(0);
  const [micTestEnabled, setMicTestEnabled] = useState(false);
  const [musicBotDepsNotice, setMusicBotDepsNotice] = useState<MusicBotDepsNotice | null>(null);

  const [initialInputDeviceId, setInitialInputDeviceId] = useState(
    () => audioConfig.inputDeviceId ?? ''
  );
  const [initialOutputDeviceId, setInitialOutputDeviceId] = useState(
    () => audioConfig.outputDeviceId ?? ''
  );
  const [rememberSettings, setRememberSettings] = useState(false);
  const [savedPrefs, setSavedPrefs] = useState<LocalPreferences>({});
  const [customSoundClips, setCustomSoundClips] = useState<SavedSoundboardClip[]>([]);
  const [vaultAvailable, setVaultAvailable] = useState(false);
  const [savedRooms, setSavedRooms] = useState<SavedPermanentRoom[]>([]);
  const rememberRef = useRef(false);
  const savedPrefsRef = useRef<LocalPreferences>({});
  const customClipsRef = useRef<SavedSoundboardClip[]>([]);
  const savedRoomsRef = useRef<SavedPermanentRoom[]>([]);

  const persistPrefsIfEnabled = useCallback(
    (patch: LocalPreferences, forceEnabled?: boolean) => {
      const merged: LocalPreferences = { ...savedPrefsRef.current, ...patch };
      savedPrefsRef.current = merged;
      setSavedPrefs(merged);
      if ((forceEnabled ?? rememberRef.current) && window.nullmeshAPI?.isElectron) {
        void window.nullmeshAPI.saveLocalPrefs(merged);
      }
    },
    []
  );

  const resolveDeviceLabels = useCallback(
    async (inputId?: string, outputId?: string) => {
      const labels: { inputDeviceLabel?: string; outputDeviceLabel?: string } = {};
      if (inputId === '' && inputId !== undefined) labels.inputDeviceLabel = '';
      if (outputId === '' && outputId !== undefined) labels.outputDeviceLabel = '';
      if ((!inputId && !outputId) || !navigator.mediaDevices?.enumerateDevices) {
        return labels;
      }
      try {
        const list = await navigator.mediaDevices.enumerateDevices();
        if (inputId) {
          const match = list.find((d) => d.kind === 'audioinput' && d.deviceId === inputId);
          if (match?.label) labels.inputDeviceLabel = match.label;
        }
        if (outputId) {
          const match = list.find((d) => d.kind === 'audiooutput' && d.deviceId === outputId);
          if (match?.label) labels.outputDeviceLabel = match.label;
        }
      } catch {
        // Ignore device enumeration errors
      }
      return labels;
    },
    []
  );

  const handleToggleRememberSettings = useCallback(
    async (enabled: boolean, currentSnapshot?: LocalPreferences) => {
      rememberRef.current = enabled;
      setRememberSettings(enabled);
      if (!window.nullmeshAPI?.isElectron) return;
      if (enabled) {
        const snap = client.getSnapshot();
        const cfg = client.audio.getConfig();
        const labels = await resolveDeviceLabels(cfg.inputDeviceId, cfg.outputDeviceId);
        const merged: LocalPreferences = {
          ...savedPrefsRef.current,
          preferredCodec: snap.preferredCodec,
          screenPresetId: snap.screenPresetId,
          audioProfileId: cfg.profileId,
          uplinkCapKbps: snap.bandwidthSummary.uplinkCapKbps,
          maxScreenSlots: snap.maxScreenSlots,
          transmissionMode: cfg.transmissionMode,
          vadThresholdDb: cfg.vadThresholdDb,
          noiseSuppression: cfg.noiseSuppression,
          voiceIsolation: cfg.voiceIsolation,
          smartNoiseGate: cfg.smartNoiseGate,
          echoCancellation: cfg.echoCancellation,
          autoGainControl: cfg.autoGainControl,
          voiceCompressorEnabled: cfg.voiceCompressorEnabled,
          pttAccelerator,
          muteAccelerator,
          deafenAccelerator,
          debugLogAccelerator,
          soundCuesEnabled: client.soundCues.isEnabled(),
          voiceHudEnabled: voiceHudOpenRef.current,
          voiceHudSpeakersOnly: voiceHudSpeakersOnlyRef.current,
          inputDeviceId: cfg.inputDeviceId ?? '',
          outputDeviceId: cfg.outputDeviceId ?? '',
          ...labels,
          ...(snap.connected && snap.displayName ? { displayName: snap.displayName } : {}),
          ...currentSnapshot,
        };
        savedPrefsRef.current = merged;
        setSavedPrefs(merged);
        await window.nullmeshAPI.saveLocalPrefs(merged);
        if (customClipsRef.current.length > 0) {
          await window.nullmeshAPI.saveSoundboardClips(customClipsRef.current);
        }
      } else {
        await window.nullmeshAPI.clearLocalPrefs();
        await window.nullmeshAPI.clearSoundboardClips();
      }
    },
    [
      client,
      pttAccelerator,
      muteAccelerator,
      deafenAccelerator,
      debugLogAccelerator,
      resolveDeviceLabels,
    ]
  );

  useEffect(() => {
    if (!window.nullmeshAPI?.isElectron) return;
    let customDebugBound = false;
    void window.nullmeshAPI.loadLocalPrefs().then(async (res) => {
      if (!res.enabled) {
        void window.nullmeshAPI?.setDebugLogHotkey('CommandOrControl+5');
        return;
      }
      rememberRef.current = true;
      setRememberSettings(true);
      savedPrefsRef.current = res.prefs;
      setSavedPrefs(res.prefs);

      const resolvedPrefsAudio = await enumerateAndResolveAudioDevices(
        {
          inputDeviceId: res.prefs.inputDeviceId,
          inputDeviceLabel: res.prefs.inputDeviceLabel,
          outputDeviceId: res.prefs.outputDeviceId,
          outputDeviceLabel: res.prefs.outputDeviceLabel,
        },
        false
      );

      const audioPatch: Partial<AudioPipelineConfig> = {};
      if (res.prefs.audioProfileId) audioPatch.profileId = res.prefs.audioProfileId;
      if (resolvedPrefsAudio.inputMatchedBy === 'id' || resolvedPrefsAudio.inputMatchedBy === 'label') {
        audioPatch.inputDeviceId = resolvedPrefsAudio.inputDeviceId;
        if (!resumeInFlightRef.current) setInitialInputDeviceId(resolvedPrefsAudio.inputDeviceId);
      } else if (res.prefs.inputDeviceId === '' || res.prefs.inputDeviceId === 'default' || res.prefs.inputDeviceId === 'communications') {
        audioPatch.inputDeviceId = res.prefs.inputDeviceId;
        if (!resumeInFlightRef.current) setInitialInputDeviceId(res.prefs.inputDeviceId);
      }
      if (resolvedPrefsAudio.outputMatchedBy === 'id' || resolvedPrefsAudio.outputMatchedBy === 'label') {
        audioPatch.outputDeviceId = resolvedPrefsAudio.outputDeviceId;
        if (!resumeInFlightRef.current) setInitialOutputDeviceId(resolvedPrefsAudio.outputDeviceId);
      } else if (res.prefs.outputDeviceId === '' || res.prefs.outputDeviceId === 'default' || res.prefs.outputDeviceId === 'communications') {
        audioPatch.outputDeviceId = res.prefs.outputDeviceId;
        if (!resumeInFlightRef.current) setInitialOutputDeviceId(res.prefs.outputDeviceId);
      }
      if (res.prefs.noiseSuppression !== undefined) {
        audioPatch.noiseSuppression = res.prefs.noiseSuppression;
      }
      if (res.prefs.voiceIsolation !== undefined) {
        audioPatch.voiceIsolation = res.prefs.voiceIsolation;
      }
      if (res.prefs.smartNoiseGate !== undefined) {
        audioPatch.smartNoiseGate = res.prefs.smartNoiseGate;
      }
      if (res.prefs.echoCancellation !== undefined) {
        audioPatch.echoCancellation = res.prefs.echoCancellation;
      }
      if (res.prefs.autoGainControl !== undefined) {
        audioPatch.autoGainControl = res.prefs.autoGainControl;
      }
      if (res.prefs.voiceCompressorEnabled !== undefined) {
        audioPatch.voiceCompressorEnabled = res.prefs.voiceCompressorEnabled;
      }
      if (res.prefs.transmissionMode) audioPatch.transmissionMode = res.prefs.transmissionMode;
      if (res.prefs.vadThresholdDb !== undefined) {
        audioPatch.vadThresholdDb = res.prefs.vadThresholdDb;
      }

      const currentSnap = client.getSnapshot();
      if (
        !resumeInFlightRef.current &&
        !currentSnap.connected &&
        !currentSnap.joining &&
        Object.keys(audioPatch).length > 0
      ) {
        void client.audio.updateConfig(audioPatch).then(() => {
          setAudioConfig(client.audio.getConfig());
        });
      }
      if (res.prefs.pttAccelerator !== undefined) {
        setPttAccelerator(res.prefs.pttAccelerator);
        if (res.prefs.pttAccelerator) {
          void window.nullmeshAPI?.setPttHotkey(res.prefs.pttAccelerator);
        }
      }
      if (res.prefs.muteAccelerator !== undefined) {
        setMuteAccelerator(res.prefs.muteAccelerator);
        if (res.prefs.muteAccelerator) {
          void window.nullmeshAPI?.setMuteHotkey(res.prefs.muteAccelerator);
        }
      }
      if (res.prefs.deafenAccelerator !== undefined) {
        setDeafenAccelerator(res.prefs.deafenAccelerator);
        if (res.prefs.deafenAccelerator) {
          void window.nullmeshAPI?.setDeafenHotkey(res.prefs.deafenAccelerator);
        }
      }
      if (res.prefs.debugLogAccelerator !== undefined) {
        customDebugBound = true;
        setDebugLogAccelerator(res.prefs.debugLogAccelerator);
        void window.nullmeshAPI?.setDebugLogHotkey(res.prefs.debugLogAccelerator || null);
      }
      if (!customDebugBound) {
        void window.nullmeshAPI?.setDebugLogHotkey('CommandOrControl+5');
      }
      if (res.prefs.soundCuesEnabled !== undefined) {
        client.setSoundCuesEnabled(res.prefs.soundCuesEnabled);
      }
      if (typeof res.prefs.voiceHudEnabled === 'boolean') {
        voiceHudDefaultOpenRef.current = res.prefs.voiceHudEnabled;
      }
      if (typeof res.prefs.voiceHudSpeakersOnly === 'boolean') {
        setVoiceHudSpeakersOnly(res.prefs.voiceHudSpeakersOnly);
      }
      void window.nullmeshAPI?.loadSoundboardClips().then((clips) => {
        customClipsRef.current = clips;
        setCustomSoundClips(clips);
      });
    });

    void window.nullmeshAPI?.loadRoomVault().then((vault) => {
      setVaultAvailable(vault.available);
      savedRoomsRef.current = vault.rooms;
      setSavedRooms(vault.rooms);
    });
  }, [client]);

  useEffect(() => {
    if (!state.connected || !modalState.open) {
      client.audio.setMicTestEnabled(false);
      setMicTestEnabled(false);
    }
  }, [client, state.connected, modalState.open]);

  useEffect(() => {
    const unsub = client.subscribe(setState);
    let unsubDeepLink: (() => void) | undefined;
    let updateIntervalId: number | undefined;
    let onWindowFocus: (() => void) | undefined;

    const runUpdateCheck = () => {
      if (!window.nullmeshAPI?.isElectron) return;
      lastUpdateCheckMsRef.current = Date.now();
      void window.nullmeshAPI
        .checkForUpdate()
        .then((info) => {
          setUpdateInfo(info);
          if (info.latestVersion) {
            setDismissedUpdateVersion((prev) =>
              prev && prev !== info.latestVersion ? null : prev
            );
          }
        })
        .catch(() => {});
    };

    if (window.nullmeshAPI?.isElectron) {
      void window.nullmeshAPI.getPlatformInfo().then(setPlatformInfo);
      runUpdateCheck();
      updateIntervalId = window.setInterval(runUpdateCheck, 60_000);
      onWindowFocus = () => {
        if (Date.now() - lastUpdateCheckMsRef.current >= 30_000) {
          runUpdateCheck();
        }
      };
      window.addEventListener('focus', onWindowFocus);

      void window.nullmeshAPI
        .consumeResumeRoom()
        .then(async (rawJson) => {
          if (!rawJson) return;
          const resume = JSON.parse(rawJson) as ResumeRoomPayload;
          if (!resume || (resume.roomMode !== 'permanent' && resume.roomMode !== 'ephemeral')) {
            return;
          }
          resumeInFlightRef.current = true;
          try {
            if (typeof resume.voiceHudSpeakersOnly === 'boolean') {
              setVoiceHudSpeakersOnly(resume.voiceHudSpeakersOnly);
            }
            resumeOverrideVoiceHudRef.current =
              typeof resume.voiceHudOpen === 'boolean' ? resume.voiceHudOpen : null;

            const resolvedAudio = await enumerateAndResolveAudioDevices({
              inputDeviceId: resume.inputDeviceId,
              inputDeviceLabel: resume.inputDeviceLabel || savedPrefsRef.current.inputDeviceLabel,
              outputDeviceId: resume.outputDeviceId,
              outputDeviceLabel: resume.outputDeviceLabel || savedPrefsRef.current.outputDeviceLabel,
            });
            setInitialInputDeviceId(resolvedAudio.inputDeviceId);
            setInitialOutputDeviceId(resolvedAudio.outputDeviceId);
            if (rememberRef.current) {
              persistPrefsIfEnabled({
                inputDeviceId: resolvedAudio.inputDeviceId,
                outputDeviceId: resolvedAudio.outputDeviceId,
              });
            }

            await client.createOrJoinRoom({
              displayName: resume.displayName || 'Peer',
              signalingUrl: 'ws://127.0.0.1:8443',
              roomMode: resume.roomMode,
              permanentRoomName: resume.permanentRoomName,
              permanentPassphrase: resume.permanentPassphrase,
              permanentTotpSecret: resume.permanentTotpSecret,
              permanentRelays: resume.permanentRelays,
              inviteInput: resume.inviteUri,
              iceServers: [{ urls: 'stun:stun.l.google.com:19302' }],
              maxScreenSlots: resume.maxScreenSlots ?? 6,
              preferredCodec: resume.preferredCodec,
              screenPresetId: resume.screenPresetId,
              audioProfileId: resume.audioProfileId,
              uplinkCapKbps: resume.uplinkCapKbps,
              inputDeviceId: resolvedAudio.inputDeviceId,
              outputDeviceId: resolvedAudio.outputDeviceId,
              noiseSuppression: resume.noiseSuppression,
              voiceIsolation: resume.voiceIsolation,
              smartNoiseGate: resume.smartNoiseGate,
              echoCancellation: resume.echoCancellation,
              autoGainControl: resume.autoGainControl,
              voiceCompressorEnabled: resume.voiceCompressorEnabled,
              transmissionMode: resume.transmissionMode,
              vadThresholdDb: resume.vadThresholdDb,
            });
          } finally {
            resumeInFlightRef.current = false;
          }
          if (typeof resume.chatOpen === 'boolean') {
            setChatOpen(resume.chatOpen);
          }
          if (resume.recentMessages && resume.recentMessages.length > 0) {
            client.restoreLocalChatMessages(resume.recentMessages);
          }
          if (resume.deafened) {
            client.setDeafened(true);
          } else if (resume.muted) {
            client.setMuted(true);
          }
          setAudioConfig(client.audio.getConfig());

          if (resume.resumeCamera) {
            void client.toggleCamera().catch(() => {});
          }

          if (resume.resumeScreenShare) {
            const shareOpts = resume.resumeScreenShare;
            void (async () => {
              await new Promise((r) => setTimeout(r, 700));
              if (!client.getSnapshot().connected) return;
              const pInfo = await window.nullmeshAPI?.getPlatformInfo().catch(() => null);
              if (pInfo?.displayServer === 'wayland-pipewire') return;
              let resolvedId = shareOpts.sourceId ?? null;
              let resolvedName = shareOpts.sourceName ?? null;
              try {
                const sources = await window.nullmeshAPI?.listCaptureSources();
                if (sources && sources.length > 0) {
                  const exactId = resolvedId
                    ? sources.find((s) => s.id === resolvedId)
                    : undefined;
                  const byName =
                    !exactId && resolvedName
                      ? sources.find(
                          (s) =>
                            s.name === resolvedName &&
                            (!shareOpts.sourceKind || s.kind === shareOpts.sourceKind)
                        )
                      : undefined;
                  const fallbackScreen =
                    !exactId && !byName && shareOpts.sourceKind === 'screen'
                      ? sources.find((s) => s.kind === 'screen')
                      : undefined;
                  const picked = exactId ?? byName ?? fallbackScreen;
                  if (picked) {
                    resolvedId = picked.id;
                    resolvedName = picked.name;
                  } else if (shareOpts.sourceKind === 'window') {
                    return;
                  }
                }
              } catch {
                // Fall back to captured sourceId/name
              }
              await client.startScreenShare({
                ...shareOpts,
                sourceId: resolvedId,
                sourceName: resolvedName,
              });
            })().catch(() => {});
          }

          if (resume.resumeMusicBot) {
            const trackUrls = resume.resumeMusicBot.trackUrls;
            void (async () => {
              await new Promise((r) => setTimeout(r, 900));
              if (!client.getSnapshot().connected) return;
              const botRes = await client.startMusicBot();
              if (botRes.ok && trackUrls.length > 0) {
                for (const url of trackUrls) {
                  await client.sendMusicQuickCommand(`!play ${url}`);
                }
              }
            })().catch(() => {});
          }

          setDebugToast(
            `Updated to v${__NULLMESH_VERSION__} — rejoined ${resume.permanentRoomName || 'your room'}!`
          );
          if (debugToastTimerRef.current !== null) {
            window.clearTimeout(debugToastTimerRef.current);
          }
          debugToastTimerRef.current = window.setTimeout(() => {
            setDebugToast(null);
            debugToastTimerRef.current = null;
          }, 4500);
        })
        .catch(() => {});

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
      if (updateIntervalId !== undefined) window.clearInterval(updateIntervalId);
      if (onWindowFocus) window.removeEventListener('focus', onWindowFocus);
      unsubDeepLink?.();
      unsub();
      void client.leaveRoom();
    };
  }, [client]);

  const handleInstallUpdateAndRelaunch = useCallback(async () => {
    if (!window.nullmeshAPI?.isElectron || updatingApp) return;
    setUpdatingApp(true);
    setUpdateError(null);
    const cfg = client.audio.getConfig();
    const liveLabels = await resolveDeviceLabels(cfg.inputDeviceId, cfg.outputDeviceId);
    const inputDeviceLabel =
      liveLabels.inputDeviceLabel ||
      client.audio.getLocalTrack()?.label ||
      savedPrefsRef.current.inputDeviceLabel;
    const outputDeviceLabel =
      liveLabels.outputDeviceLabel || savedPrefsRef.current.outputDeviceLabel;
    const resume = client.getResumeRoomPayload({
      chatOpen: chatOpenRef.current,
      voiceHudOpen: voiceHudOpenRef.current,
      voiceHudSpeakersOnly: voiceHudSpeakersOnlyRef.current,
      inputDeviceLabel,
      outputDeviceLabel,
    });
    if (voiceHudOpenRef.current) {
      await window.nullmeshAPI.setVoiceHudOpen(false).catch(() => {});
      setVoiceHudOpen(false);
      setVoiceHudClickThrough(false);
    }
    if (client.getSnapshot().connected) {
      await client.leaveRoom();
    }
    try {
      const res = await window.nullmeshAPI.installUpdateAndRelaunch(
        resume ? JSON.stringify(resume) : null
      );
      if (!res.ok) {
        setUpdatingApp(false);
        setUpdateError(res.error ?? 'Failed to start updater.');
      }
    } catch (err) {
      setUpdatingApp(false);
      setUpdateError(err instanceof Error ? err.message : 'Failed to start updater.');
    }
  }, [client, resolveDeviceLabels, updatingApp]);

  const handleExportDebugLog = useCallback(async () => {
    const content = client.exportDebugLog(platformInfoRef.current);
    const ts = new Date().toISOString().replace(/[:.]/g, '-');
    const filename = `nullmesh-debug-v${__NULLMESH_VERSION__}-${ts}.txt`;
    if (window.nullmeshAPI?.isElectron) {
      try {
        const res = await window.nullmeshAPI.saveDebugLogToDownloads({ filename, content });
        setDebugToast(`Saved debug log to Downloads: ${res.filename}`);
        if (debugToastTimerRef.current !== null) {
          window.clearTimeout(debugToastTimerRef.current);
        }
        debugToastTimerRef.current = window.setTimeout(() => {
          setDebugToast(null);
          debugToastTimerRef.current = null;
        }, 3500);
        return;
      } catch {
        // Fall back to Blob download if Downloads write fails
      }
    }
    const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.click();
    URL.revokeObjectURL(url);
  }, [client]);

  // Global hotkeys listener (Electron globalShortcut + in-window PTT/Panic fallback)
  useEffect(() => {
    let unsubPtt: (() => void) | undefined;
    let unsubHotkey: (() => void) | undefined;
    if (window.nullmeshAPI?.isElectron) {
      unsubPtt = window.nullmeshAPI.onPttStateChange((pressed) => {
        client.audio.setPttPressed(pressed);
      });
      unsubHotkey = window.nullmeshAPI.onHotkeyAction((action) => {
        if (action === 'export-debug-log') {
          void handleExportDebugLog();
          return;
        }
        const snap = client.getSnapshot();
        if (!snap.connected) return;
        if (action === 'toggle-mute') {
          void client.setMuted(!snap.localMuted);
        } else if (action === 'toggle-deafen') {
          void client.setDeafened(!snap.localDeafened);
        }
      });
    }

    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.ctrlKey && ev.shiftKey && ev.key === 'Backspace') {
        ev.preventDefault();
        void client.panicWipe(false);
        return;
      }
      if (
        !window.nullmeshAPI?.isElectron &&
        (ev.ctrlKey || ev.metaKey) &&
        !ev.altKey &&
        !ev.shiftKey &&
        ev.key === '5'
      ) {
        ev.preventDefault();
        void handleExportDebugLog();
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
      unsubHotkey?.();
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
    };
  }, [client, audioConfig.transmissionMode, handleExportDebugLog]);

  useEffect(() => {
    if (!window.nullmeshAPI?.isElectron) return;
    return window.nullmeshAPI.onVoiceHudAction((action) => {
      if (action.type === 'closed') {
        setVoiceHudOpen(false);
        setVoiceHudClickThrough(false);
        voiceHudDefaultOpenRef.current = false;
        persistPrefsIfEnabled({ voiceHudEnabled: false });
        return;
      }
      if (action.type === 'toggle-click-through') {
        setVoiceHudClickThrough((v) => !v);
        return;
      }
      if (action.type === 'toggle-speakers-only') {
        const next = !voiceHudSpeakersOnlyRef.current;
        setVoiceHudSpeakersOnly(next);
        persistPrefsIfEnabled({ voiceHudSpeakersOnly: next });
        return;
      }
      const snap = client.getSnapshot();
      if (!snap.connected) return;
      if (action.type === 'toggle-mute') {
        void client.setMuted(!snap.localMuted);
      } else if (action.type === 'toggle-deafen') {
        void client.setDeafened(!snap.localDeafened);
      }
    });
  }, [client, persistPrefsIfEnabled]);

  useEffect(() => {
    const api = window.nullmeshAPI;
    const prevConnected = wasConnectedRef.current;
    wasConnectedRef.current = state.connected;

    if (!prevConnected && state.connected) {
      const shouldOpenHud =
        resumeOverrideVoiceHudRef.current !== null
          ? resumeOverrideVoiceHudRef.current
          : voiceHudDefaultOpenRef.current;
      resumeOverrideVoiceHudRef.current = null;
      if (shouldOpenHud && api?.isElectron && !voiceHudOpenRef.current) {
        void api.setVoiceHudOpen(true).then((res) => {
          setVoiceHudOpen(res.open);
          setVoiceHudClickThrough(res.clickThrough);
        });
      }
    }

    if (!state.connected) {
      if (voiceHudOpenRef.current) {
        setVoiceHudOpen(false);
        setVoiceHudClickThrough(false);
        if (api?.isElectron) {
          void api.setVoiceHudOpen(false);
        }
      }
      return;
    }

    if (voiceHudOpen && api?.isElectron) {
      api.updateVoiceHudState(
        buildVoiceHudPayload(state, {
          clickThrough: voiceHudClickThrough,
          speakersOnly: voiceHudSpeakersOnly,
        })
      );
    }
  }, [state, voiceHudOpen, voiceHudClickThrough, voiceHudSpeakersOnly]);

  const handleToggleVoiceHud = useCallback(async () => {
    const api = window.nullmeshAPI;
    if (!api?.isElectron) return;
    const next = !voiceHudOpenRef.current;
    voiceHudDefaultOpenRef.current = next;
    persistPrefsIfEnabled({ voiceHudEnabled: next });
    const res = await api.setVoiceHudOpen(next);
    setVoiceHudOpen(res.open);
    setVoiceHudClickThrough(res.clickThrough);
  }, [persistPrefsIfEnabled]);

  const handleToggleVoiceHudClickThrough = useCallback(async () => {
    const api = window.nullmeshAPI;
    if (!api?.isElectron || !voiceHudOpenRef.current) return;
    const next = await api.setVoiceHudClickThrough(!voiceHudClickThrough);
    setVoiceHudClickThrough(next);
  }, [voiceHudClickThrough]);

  useEffect(() => {
    if (!state.connected || (state.musicBot.active && state.watchParty.active)) {
      if (!state.connected) {
        setMusicBotDepsNotice(null);
      }
    }
    if (state.musicBot.active || state.watchParty.active) {
      setMusicBotDepsNotice(null);
    }
  }, [state.connected, state.musicBot.active, state.watchParty.active]);

  const handleStartWatchParty = useCallback(async () => {
    const res = await client.startWatchParty();
    if (!res.ok) {
      if (res.depsMissing && res.depsMissing.length > 0) {
        const deps = window.nullmeshAPI?.isElectron
          ? await window.nullmeshAPI.checkMusicBotDeps().catch(() => null)
          : null;
        setMusicBotDepsNotice({
          missing: res.depsMissing,
          canAutoInstall: deps?.canAutoInstall ?? false,
          installing: false,
        });
      } else if (res.error) {
        setMusicBotDepsNotice({
          missing: [],
          canAutoInstall: false,
          installing: false,
          error: res.error,
        });
      }
    } else {
      setMusicBotDepsNotice(null);
    }
  }, [client]);

  const handleStartMusicBot = useCallback(async () => {
    const res = await client.startMusicBot();
    if (!res.ok) {
      if (res.depsMissing && res.depsMissing.length > 0) {
        const deps = window.nullmeshAPI?.isElectron
          ? await window.nullmeshAPI.checkMusicBotDeps().catch(() => null)
          : null;
        setMusicBotDepsNotice({
          missing: res.depsMissing,
          canAutoInstall: deps?.canAutoInstall ?? false,
          installing: false,
        });
      } else if (res.error) {
        setMusicBotDepsNotice({
          missing: [],
          canAutoInstall: false,
          installing: false,
          error: res.error,
        });
      }
    } else {
      setMusicBotDepsNotice(null);
    }
  }, [client]);

  const handleInstallMusicBotDeps = useCallback(async () => {
    if (!window.nullmeshAPI?.isElectron) return;
    setMusicBotDepsNotice((prev) =>
      prev ? { ...prev, installing: true, error: undefined } : prev
    );
    const deps = await window.nullmeshAPI.installMusicBotDeps();
    if (deps.ready) {
      setMusicBotDepsNotice(null);
      await handleStartMusicBot();
    } else {
      setMusicBotDepsNotice({
        missing: deps.missing,
        canAutoInstall: deps.canAutoInstall,
        installing: false,
        error: `Still missing: ${deps.missing.join(', ')}`,
      });
    }
  }, [handleStartMusicBot]);

  const handleUpdateAudioConfig = async (patch: Partial<AudioPipelineConfig>) => {
    await client.updateAudioConfig(patch);
    const updated = client.audio.getConfig();
    setAudioConfig(updated);
    if (patch.inputDeviceId !== undefined) setInitialInputDeviceId(patch.inputDeviceId);
    if (patch.outputDeviceId !== undefined) setInitialOutputDeviceId(patch.outputDeviceId);

    const labels = await resolveDeviceLabels(
      patch.inputDeviceId !== undefined ? patch.inputDeviceId : undefined,
      patch.outputDeviceId !== undefined ? patch.outputDeviceId : undefined
    );
    persistPrefsIfEnabled({
      audioProfileId: updated.profileId,
      inputDeviceId: updated.inputDeviceId ?? '',
      outputDeviceId: updated.outputDeviceId ?? '',
      ...labels,
      noiseSuppression: updated.noiseSuppression,
      voiceIsolation: updated.voiceIsolation,
      smartNoiseGate: updated.smartNoiseGate,
      echoCancellation: updated.echoCancellation,
      autoGainControl: updated.autoGainControl,
      voiceCompressorEnabled: updated.voiceCompressorEnabled,
      transmissionMode: updated.transmissionMode,
      vadThresholdDb: updated.vadThresholdDb,
    });
  };

  const bindGlobalHotkey = async (
    kind: 'ptt' | 'mute' | 'deafen' | 'debug-log',
    accel: string
  ) => {
    const clean = accel.trim();
    if (kind === 'ptt') {
      setPttAccelerator(clean);
      if (window.nullmeshAPI?.isElectron) {
        await window.nullmeshAPI.setPttHotkey(clean || null);
      }
      persistPrefsIfEnabled({ pttAccelerator: clean });
    } else if (kind === 'mute') {
      setMuteAccelerator(clean);
      if (window.nullmeshAPI?.isElectron) {
        await window.nullmeshAPI.setMuteHotkey(clean || null);
      }
      persistPrefsIfEnabled({ muteAccelerator: clean });
    } else if (kind === 'deafen') {
      setDeafenAccelerator(clean);
      if (window.nullmeshAPI?.isElectron) {
        await window.nullmeshAPI.setDeafenHotkey(clean || null);
      }
      persistPrefsIfEnabled({ deafenAccelerator: clean });
    } else {
      setDebugLogAccelerator(clean);
      if (window.nullmeshAPI?.isElectron) {
        await window.nullmeshAPI.setDebugLogHotkey(clean || null);
      }
      persistPrefsIfEnabled({ debugLogAccelerator: clean });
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

  const handleSavePermanentRoom = useCallback(
    async (room: SavedPermanentRoom): Promise<{ ok: boolean; error?: string }> => {
      if (!window.nullmeshAPI?.isElectron) {
        return { ok: false, error: 'Encrypted vault is only available in the desktop app.' };
      }
      const existing = savedRoomsRef.current.filter(
        (r) =>
          r.id !== room.id &&
          !(r.name.toLowerCase() === room.name.toLowerCase() && r.passphrase === room.passphrase)
      );
      const next = [room, ...existing].slice(0, 16);
      const res = await window.nullmeshAPI.saveRoomVault(next);
      if (res.ok) {
        savedRoomsRef.current = res.rooms;
        setSavedRooms(res.rooms);
      }
      return { ok: res.ok, error: res.error };
    },
    []
  );

  const handleDeletePermanentRoom = useCallback(async (roomId: string) => {
    if (!window.nullmeshAPI?.isElectron) return;
    const next = savedRoomsRef.current.filter((r) => r.id !== roomId);
    const res = await window.nullmeshAPI.saveRoomVault(next);
    if (res.ok) {
      savedRoomsRef.current = res.rooms;
      setSavedRooms(res.rooms);
    }
  }, []);

  const handleClearRoomVault = useCallback(async () => {
    if (!window.nullmeshAPI?.isElectron) return;
    await window.nullmeshAPI.clearRoomVault();
    savedRoomsRef.current = [];
    setSavedRooms([]);
  }, []);

  const debugToastBanner = debugToast ? (
    <div
      style={{
        position: 'fixed',
        bottom: 18,
        left: '50%',
        transform: 'translateX(-50%)',
        zIndex: 9999,
        padding: '8px 14px',
        borderRadius: 10,
        background: 'rgba(13, 17, 26, 0.94)',
        border: '1px solid rgba(24, 224, 247, 0.45)',
        boxShadow: '0 8px 28px rgba(0, 0, 0, 0.55)',
        color: '#7deeff',
        fontSize: 12,
        fontWeight: 600,
        pointerEvents: 'none',
      }}
    >
      {debugToast}
    </div>
  ) : null;

  if (!state.connected) {
    return (
      <>
        <RoomGate
        platformInfo={platformInfo}
        joining={state.joining}
        error={state.error}
        initialInputDeviceId={initialInputDeviceId}
        initialOutputDeviceId={initialOutputDeviceId}
        rememberSettings={rememberSettings}
        savedPrefs={savedPrefs}
        vaultAvailable={vaultAvailable}
        savedRooms={savedRooms}
        onSavePermanentRoom={handleSavePermanentRoom}
        onDeletePermanentRoom={handleDeletePermanentRoom}
        onClearRoomVault={handleClearRoomVault}
        onToggleRememberSettings={handleToggleRememberSettings}
        onUpdateSavedPrefs={(patch) => persistPrefsIfEnabled(patch)}
        onExportDebugLog={() => void handleExportDebugLog()}
        updateInfo={updateInfo}
        updatingApp={updatingApp}
        onInstallUpdate={
          updateInfo?.canSelfUpdate !== false ? () => void handleInstallUpdateAndRelaunch() : undefined
        }
        onJoinOrCreate={async (cfg) => {
          if (cfg.inputDeviceId !== undefined) setInitialInputDeviceId(cfg.inputDeviceId);
          if (cfg.outputDeviceId !== undefined) setInitialOutputDeviceId(cfg.outputDeviceId);
          const labels = await resolveDeviceLabels(cfg.inputDeviceId ?? '', cfg.outputDeviceId ?? '');
          persistPrefsIfEnabled({
            displayName: cfg.displayName,
            inputDeviceId: cfg.inputDeviceId ?? '',
            outputDeviceId: cfg.outputDeviceId ?? '',
            ...labels,
            preferredCodec: cfg.preferredCodec,
            screenPresetId: cfg.screenPresetId,
            audioProfileId: cfg.audioProfileId,
            uplinkCapKbps: cfg.uplinkCapKbps,
            maxScreenSlots: cfg.maxScreenSlots,
          });
          await client.createOrJoinRoom(cfg);
          setAudioConfig(client.audio.getConfig());
        }}
      />
      {debugToastBanner}
      </>
    );
  }

  const canAutoRejoin =
    state.roomMode === 'permanent' ? !state.isGuestSession : Boolean(state.inviteUri);
  const showTopUpdateBanner = Boolean(
    updateInfo?.updateAvailable &&
      updateInfo.latestVersion &&
      dismissedUpdateVersion !== updateInfo.latestVersion
  );

  return (
    <div className="app-root">
      {showTopUpdateBanner && updateInfo?.latestVersion && (
        <div className="update-banner">
          <span style={{ fontWeight: 600 }}>
            NullMesh <strong>v{updateInfo.latestVersion}</strong> is available
          </span>
          {updateError && (
            <span style={{ color: '#ffb2b5', fontSize: 11.5 }}>{updateError}</span>
          )}
          {updateInfo.canSelfUpdate !== false ? (
            <button
              type="button"
              className="btn btn-primary"
              disabled={updatingApp}
              style={{ padding: '4px 12px', fontSize: 12 }}
              onClick={() => void handleInstallUpdateAndRelaunch()}
            >
              {updatingApp
                ? 'Updating & Relaunching...'
                : canAutoRejoin
                  ? 'Update & Rejoin'
                  : 'Update & Relaunch'}
            </button>
          ) : (
            <span style={{ fontSize: 11.5, color: 'var(--text-secondary)' }}>
              Relaunch NullMesh from your shortcut to pull update
            </span>
          )}
          {!updatingApp && (
            <button
              type="button"
              className="btn btn-secondary"
              style={{ padding: '3px 8px', fontSize: 11.5 }}
              title="Dismiss update banner"
              onClick={() => setDismissedUpdateVersion(updateInfo.latestVersion)}
            >
              ×
            </button>
          )}
        </div>
      )}
      <div className={`app-shell ${chatOpen ? '' : 'chat-collapsed'}`}>
      <VoiceSidebar
        state={state}
        transmissionMode={audioConfig.transmissionMode}
        onToggleMute={() => void client.setMuted(!state.localMuted)}
        onToggleDeafen={() => void client.setDeafened(!state.localDeafened)}
        onOpenSharePicker={() => setModalState({ open: true, mode: 'share-picker' })}
        onStopScreenShare={() => void client.stopScreenShare()}
        onChangeStreamQuality={(presetId) => {
          void client.updateMediaPreferences({ screenPresetId: presetId });
          persistPrefsIfEnabled({ screenPresetId: presetId });
        }}
        onToggleCamera={() => void client.toggleCamera()}
        onOpenSettings={() => setModalState({ open: true, mode: 'settings' })}
        onPeerVolumeChange={(pid, vol) => client.setPeerVolume(pid, vol)}
        onStartMusicBot={() => void handleStartMusicBot()}
        onStopMusicBot={() => void client.stopMusicBot(true)}
        onMusicBotVolumeChange={(vol) => client.setMusicBotVolume(vol)}
        onMusicBotMuteToggle={(muted) => client.setMusicBotMuted(muted)}
        onMusicQuickCommand={(cmdText) => void client.sendMusicQuickCommand(cmdText)}
        onInstallMusicBotDeps={() => void handleInstallMusicBotDeps()}
        musicBotDepsNotice={musicBotDepsNotice}
        onStartWatchParty={() => void handleStartWatchParty()}
        onStopWatchParty={() => void client.stopWatchParty(true)}
        onWatchPartyVolumeChange={(vol) => client.setWatchPartyVolume(vol)}
        onWatchPartyMuteToggle={(muted) => client.setWatchPartyMuted(muted)}
        onWatchQuickCommand={(cmdText) => void client.sendWatchQuickCommand(cmdText)}
        onScrapeWatchUrl={(url, opts) => client.scrapeWatchUrl(url, opts)}
        onPlayScrapedWatchCandidate={(id) => client.playScrapedWatchCandidate(id)}
        onWatchWithOptions={(url, opts) => client.watchUrlWithOptions(url, opts)}
        onLeave={() => void client.leaveRoom()}
        onPanicWipe={() => {
          savedRoomsRef.current = [];
          setSavedRooms([]);
          void client.panicWipe(false);
        }}
        onReconnect={() => void client.reconnectNow()}
        onCopyPermanentPassphrase={async () => {
          const phrase = client.getPermanentPassphraseForCopy();
          if (!phrase) return false;
          if (window.nullmeshAPI?.isElectron) {
            return window.nullmeshAPI.writeClipboardText(phrase);
          }
          await navigator.clipboard.writeText(phrase);
          return true;
        }}
        onCreateGuestPass={async () => {
          const pass = await client.createPermanentGuestPass();
          if (!pass) return false;
          if (window.nullmeshAPI?.isElectron) {
            return window.nullmeshAPI.writeClipboardText(pass.uri);
          }
          await navigator.clipboard.writeText(pass.uri);
          return true;
        }}
        onRenameDisplayName={async (name) => {
          await client.updateDisplayName(name);
          persistPrefsIfEnabled({ displayName: name.trim().slice(0, 32) });
        }}
        updateInfo={showTopUpdateBanner ? null : updateInfo}
        updatingApp={updatingApp}
        onInstallUpdate={
          updateInfo?.canSelfUpdate !== false ? () => void handleInstallUpdateAndRelaunch() : undefined
        }
        customSoundClips={customSoundClips}
        rememberSettings={rememberSettings}
        onPlaySoundClip={(clip) => void client.playSoundboardClip(clip)}
        onAddSoundClip={(clip) => {
          const next = [...customClipsRef.current, clip].slice(0, 24);
          customClipsRef.current = next;
          setCustomSoundClips(next);
          if (rememberRef.current && window.nullmeshAPI?.isElectron) {
            void window.nullmeshAPI.saveSoundboardClips(next);
          }
        }}
        onDeleteSoundClip={(clipId) => {
          const next = customClipsRef.current.filter((c) => c.id !== clipId);
          customClipsRef.current = next;
          setCustomSoundClips(next);
          if (rememberRef.current && window.nullmeshAPI?.isElectron) {
            void window.nullmeshAPI.saveSoundboardClips(next);
          }
        }}
        onSoundboardVolumeChange={(vol) => client.setSoundboardVolume(vol)}
        onSoundboardMuteToggle={(muted) => client.setSoundboardMuted(muted)}
      />

      <StageView
        state={state}
        chatOpen={chatOpen}
        onToggleChat={() => setChatOpen((v) => !v)}
        voiceHudOpen={voiceHudOpen}
        voiceHudClickThrough={voiceHudClickThrough}
        onToggleVoiceHud={
          window.nullmeshAPI?.isElectron ? () => void handleToggleVoiceHud() : undefined
        }
        onToggleVoiceHudClickThrough={
          window.nullmeshAPI?.isElectron
            ? () => void handleToggleVoiceHudClickThrough()
            : undefined
        }
        onRequestViewerQuality={(pid, preset) =>
          void client.requestRemoteStreamQuality(pid, preset)
        }
        onStreamVolumeChange={(pid, vol) => client.setPeerStreamVolume(pid, vol)}
        onStreamMuteToggle={(pid, muted) => client.setPeerStreamMuted(pid, muted)}
        onWatchPartyVolumeChange={(vol) => client.setWatchPartyVolume(vol)}
        onWatchPartyMuteToggle={(muted) => client.setWatchPartyMuted(muted)}
        onWatchingStreamsChange={(watchingIds, hiddenIds) =>
          client.setWatchingStreams(watchingIds, hiddenIds)
        }
        onStartScreenShare={() => setModalState({ open: true, mode: 'share-picker' })}
        onSwitchCodec={(codec) => {
          void client.updateMediaPreferences({ preferredCodec: codec });
          persistPrefsIfEnabled({ preferredCodec: codec });
        }}
        onReconnect={() => void client.reconnectNow()}
        onSendStreamOverlay={(broadcasterId, type, points) =>
          void client.sendStreamOverlay(broadcasterId, type, points)
        }
      />

      {chatOpen && (
        <EphemeralChatDrawer
          messages={state.messages}
          capacity={state.chatCapacity}
          peers={state.peers}
          localPeerId={state.localPeerId}
          localDisplayName={state.displayName}
          musicBotActive={state.musicBot.active}
          musicBotPaused={state.musicBot.paused}
          onStartMusicBot={() => void handleStartMusicBot()}
          onSendMessage={(txt) => client.sendChatMessage(txt)}
          onSendImage={(dataUrl, caption) => client.sendChatImage(dataUrl, caption)}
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
        muteAccelerator={muteAccelerator}
        deafenAccelerator={deafenAccelerator}
        debugLogAccelerator={debugLogAccelerator}
        soundCuesEnabled={state.soundCuesEnabled}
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
        onToggleSoundCues={(enabled) => {
          client.setSoundCuesEnabled(enabled);
          persistPrefsIfEnabled({ soundCuesEnabled: enabled });
        }}
        rememberSettings={rememberSettings}
        onToggleRememberSettings={(enabled) => void handleToggleRememberSettings(enabled)}
        onUpdateMediaPrefs={async (opts) => {
          await client.updateMediaPreferences(opts);
          persistPrefsIfEnabled(opts);
        }}
        onUpdatePttHotkey={(accel) => bindGlobalHotkey('ptt', accel)}
        onUpdateMuteHotkey={(accel) => bindGlobalHotkey('mute', accel)}
        onUpdateDeafenHotkey={(accel) => bindGlobalHotkey('deafen', accel)}
        onUpdateDebugLogHotkey={(accel) => bindGlobalHotkey('debug-log', accel)}
        onExportDebugLog={() => void handleExportDebugLog()}
        onStartShareWithSource={async (opts) => {
          setModalState((s) => ({ ...s, open: false }));
          await client.startScreenShare(opts);
        }}
      />
      {debugToastBanner}
      </div>
    </div>
  );
};

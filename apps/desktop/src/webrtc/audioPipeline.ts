import { AUDIO_PROFILES, type AudioProfileId } from '@nullmesh/core';

export interface AudioPipelineConfig {
  inputDeviceId?: string;
  outputDeviceId?: string;
  profileId: AudioProfileId;
  noiseSuppression: boolean;
  echoCancellation: boolean;
  autoGainControl: boolean;
  transmissionMode: 'vad' | 'ptt';
  vadThresholdDb: number; // -65 .. -15 dB (-65 = open mic)
  voiceCompressorEnabled: boolean;
}

export type RemoteAudioKind = 'voice' | 'stream' | 'music';

interface RemoteAudioGraph {
  key: string;
  peerId: string;
  trackId: string;
  kind: RemoteAudioKind;
  source: MediaStreamAudioSourceNode;
  gain: GainNode;
  analyser: AnalyserNode;
  data: Float32Array<ArrayBuffer>;
  audioEl: HTMLAudioElement;
  volumePct: number;
  boostConnected: boolean;
  webAudioMode: 'none' | 'direct' | 'compressed';
}

const VAD_HANGOVER_MS = 350;

/**
 * Native-track WebRTC + WebAudio pipeline:
 *  - Sends the direct raw getUserMedia MediaStreamTrack to RTCPeerConnection
 *    so hardware/WebRTC AEC, NS, AGC, and Opus work without AudioContext clock drift.
 *  - Side-chain AnalyserNode meters dB levels and controls `track.enabled` with
 *    a smooth 350ms hangover hold (eliminating rhythmic VAD gate clicks).
 *  - Per-peer WebAudio playback graph with 0% - 200% gain, soft 40ms fade-in,
 *    and master Deafen mute.
 */
export class AudioPipeline {
  private ctx: AudioContext | null = null;
  private rawMicStream: MediaStream | null = null;
  private meterStream: MediaStream | null = null;
  private micSource: MediaStreamAudioSourceNode | null = null;
  private micAnalyser: AnalyserNode | null = null;
  private masterOutputGain: GainNode | null = null;
  private voiceCompressor: DynamicsCompressorNode | null = null;
  private micMonitorGain: GainNode | null = null;
  private micTestEnabled = false;

  private micAnalyseBuf: Float32Array<ArrayBuffer> | null = null;
  private readonly remotePeers = new Map<string, RemoteAudioGraph>();

  private config: AudioPipelineConfig = {
    profileId: 'voice-clean',
    noiseSuppression: AUDIO_PROFILES['voice-clean'].defaultNoiseSuppression,
    echoCancellation: AUDIO_PROFILES['voice-clean'].defaultEchoCancellation,
    autoGainControl: AUDIO_PROFILES['voice-clean'].defaultAutoGainControl,
    transmissionMode: 'vad',
    vadThresholdDb: -65,
    voiceCompressorEnabled: true,
  };

  private localMuted = false;
  private localDeafened = false;
  private pttPressed = false;
  private localSpeaking = false;
  private localLevelDb = -100;
  private lastAboveThresholdMs = 0;

  private ensureContext(): AudioContext {
    if (!this.ctx) {
      // Use playback latency hint + OS hardware sample rate to avoid WebAudio underruns
      this.ctx = new AudioContext({
        latencyHint: 'playback',
      });
      this.masterOutputGain = this.ctx.createGain();
      this.masterOutputGain.gain.value = this.localDeafened ? 0 : 1;
      this.masterOutputGain.connect(this.ctx.destination);

      this.voiceCompressor = this.ctx.createDynamicsCompressor();
      this.voiceCompressor.threshold.setValueAtTime(-22, this.ctx.currentTime);
      this.voiceCompressor.knee.setValueAtTime(12, this.ctx.currentTime);
      this.voiceCompressor.ratio.setValueAtTime(12, this.ctx.currentTime);
      this.voiceCompressor.attack.setValueAtTime(0.003, this.ctx.currentTime);
      this.voiceCompressor.release.setValueAtTime(0.18, this.ctx.currentTime);
      this.voiceCompressor.connect(this.masterOutputGain);
    }
    if (this.ctx.state === 'suspended') {
      void this.ctx.resume();
    }
    return this.ctx;
  }

  getConfig(): AudioPipelineConfig {
    return { ...this.config };
  }

  getLocalTrack(): MediaStreamTrack | null {
    return this.rawMicStream?.getAudioTracks()[0] ?? null;
  }

  getLocalStream(): MediaStream | null {
    return this.rawMicStream;
  }

  isMuted(): boolean {
    return this.localMuted;
  }

  isDeafened(): boolean {
    return this.localDeafened;
  }

  isSpeaking(): boolean {
    return this.localSpeaking;
  }

  getLocalLevelDb(): number {
    return Math.round(this.localLevelDb);
  }

  async startMicrophone(partial?: Partial<AudioPipelineConfig>): Promise<MediaStreamTrack> {
    if (partial) {
      this.config = { ...this.config, ...partial };
    }
    const ctx = this.ensureContext();

    if (this.rawMicStream) {
      for (const track of this.rawMicStream.getTracks()) {
        track.stop();
      }
      this.rawMicStream = null;
    }
    if (this.meterStream) {
      for (const track of this.meterStream.getTracks()) {
        track.stop();
      }
      this.meterStream = null;
    }
    this.disconnectMicMonitor();
    if (this.micSource) {
      this.micSource.disconnect();
      this.micSource = null;
    }

    const isMusicMode = this.config.profileId !== 'voice-clean';
    const constraints: MediaTrackConstraints = {
      channelCount: isMusicMode ? { ideal: 2 } : { ideal: 1 },
      sampleRate: { ideal: 48000 },
      noiseSuppression: this.config.noiseSuppression,
      echoCancellation: this.config.echoCancellation,
      autoGainControl: this.config.autoGainControl,
    };
    if (this.config.inputDeviceId) {
      constraints.deviceId = { exact: this.config.inputDeviceId };
    }

    this.rawMicStream = await navigator.mediaDevices.getUserMedia({
      audio: constraints,
      video: false,
    });

    const track = this.rawMicStream.getAudioTracks()[0]!;
    // Side-chain cloned track for metering so muting/gating `track.enabled` never deadlocks the analyser
    const meterTrack = track.clone();
    meterTrack.enabled = true;
    this.meterStream = new MediaStream([meterTrack]);
    this.micSource = ctx.createMediaStreamSource(this.meterStream);
    this.micAnalyser = ctx.createAnalyser();
    this.micAnalyser.fftSize = 1024;
    this.micAnalyseBuf = new Float32Array(new ArrayBuffer(this.micAnalyser.fftSize * 4));
    this.micSource.connect(this.micAnalyser);

    if (this.config.outputDeviceId) {
      await this.applyOutputDevice(this.config.outputDeviceId);
    }

    if (this.micTestEnabled) {
      this.connectMicMonitor();
    }

    // Keep track open initially during startup hangover window so initial speech isn't clipped
    this.lastAboveThresholdMs = Date.now();
    this.applyGateState();

    return track;
  }

  isMicTestEnabled(): boolean {
    return this.micTestEnabled;
  }

  setMicTestEnabled(enabled: boolean): void {
    this.micTestEnabled = enabled;
    if (enabled) {
      this.connectMicMonitor();
    } else {
      this.disconnectMicMonitor();
    }
  }

  private connectMicMonitor(): void {
    if (!this.ctx || !this.micSource) return;
    if (!this.micMonitorGain) {
      this.micMonitorGain = this.ctx.createGain();
      this.micMonitorGain.gain.value = 1;
      this.micMonitorGain.connect(this.ctx.destination);
    }
    try {
      this.micSource.connect(this.micMonitorGain);
    } catch {
      // ignore if already connected
    }
    if (this.ctx.state === 'suspended') {
      void this.ctx.resume().catch(() => {});
    }
  }

  private disconnectMicMonitor(): void {
    if (this.micSource && this.micMonitorGain) {
      try {
        this.micSource.disconnect(this.micMonitorGain);
      } catch {
        // ignore if not connected
      }
    }
    if (this.micMonitorGain) {
      try {
        this.micMonitorGain.disconnect();
      } catch {
        // ignore
      }
      this.micMonitorGain = null;
    }
  }

  async updateConfig(patch: Partial<AudioPipelineConfig>): Promise<{
    track: MediaStreamTrack | null;
    trackReplaced: boolean;
  }> {
    const needsMicRestart =
      (patch.inputDeviceId !== undefined && patch.inputDeviceId !== this.config.inputDeviceId) ||
      (patch.noiseSuppression !== undefined &&
        patch.noiseSuppression !== this.config.noiseSuppression) ||
      (patch.echoCancellation !== undefined &&
        patch.echoCancellation !== this.config.echoCancellation) ||
      (patch.autoGainControl !== undefined &&
        patch.autoGainControl !== this.config.autoGainControl) ||
      (patch.profileId !== undefined && patch.profileId !== this.config.profileId);

    this.config = { ...this.config, ...patch };

    if (patch.outputDeviceId !== undefined) {
      await this.applyOutputDevice(patch.outputDeviceId);
    }
    if (patch.voiceCompressorEnabled !== undefined) {
      for (const graph of this.remotePeers.values()) {
        if (graph.kind === 'voice') {
          this.applyRemoteGraphRouting(graph);
        }
      }
    }

    if (needsMicRestart && this.rawMicStream) {
      const track = await this.startMicrophone();
      return { track, trackReplaced: true };
    }
    this.applyGateState();
    return { track: this.getLocalTrack(), trackReplaced: false };
  }

  private async applyOutputDevice(deviceId: string): Promise<void> {
    if (this.ctx && 'setSinkId' in this.ctx && typeof this.ctx.setSinkId === 'function') {
      try {
        await (this.ctx as AudioContext & { setSinkId: (id: string) => Promise<void> }).setSinkId(
          deviceId
        );
      } catch {
        // Ignore unsupported sinkId platforms
      }
    }
    for (const graph of this.remotePeers.values()) {
      const el = graph.audioEl as HTMLAudioElement & { setSinkId?: (id: string) => Promise<void> };
      if (typeof el.setSinkId === 'function') {
        try {
          await el.setSinkId(deviceId);
        } catch {
          // Ignore unsupported sinkId platforms
        }
      }
    }
  }

  setMuted(muted: boolean): void {
    this.localMuted = muted;
    this.applyGateState();
  }

  setDeafened(deafened: boolean): void {
    this.localDeafened = deafened;
    if (deafened) {
      this.localMuted = true;
    }
    if (this.masterOutputGain && this.ctx) {
      this.masterOutputGain.gain.setTargetAtTime(deafened ? 0 : 1, this.ctx.currentTime, 0.015);
    }
    for (const graph of this.remotePeers.values()) {
      this.applyRemoteGraphRouting(graph);
    }
    this.applyGateState();
  }

  setPttPressed(pressed: boolean): void {
    this.pttPressed = pressed;
    this.applyGateState();
  }

  private computeRmsDb(analyser: AnalyserNode, buf: Float32Array<ArrayBuffer>): number {
    analyser.getFloatTimeDomainData(buf);
    let sum = 0;
    for (let i = 0; i < buf.length; i++) {
      const s = buf[i]!;
      sum += s * s;
    }
    const rms = Math.sqrt(sum / buf.length);
    return rms > 1e-6 ? Math.max(-100, 20 * Math.log10(rms)) : -100;
  }

  private applyGateState(): void {
    const now = Date.now();
    let open = false;
    if (!this.localMuted && !this.localDeafened) {
      if (this.config.transmissionMode === 'ptt') {
        open = this.pttPressed;
      } else if (this.config.vadThresholdDb <= -64) {
        // Open Mic at minimum slider value
        open = true;
      } else {
        if (this.localLevelDb >= this.config.vadThresholdDb) {
          this.lastAboveThresholdMs = now;
        }
        open = now - this.lastAboveThresholdMs <= VAD_HANGOVER_MS;
      }
    }
    this.localSpeaking = open;

    const track = this.getLocalTrack();
    if (track && track.enabled !== open) {
      track.enabled = open;
    }
  }

  /**
   * Samples local VAD level + remote peer speaking levels (call at ~50-80ms).
   */
  tickMeters(): { localSpeaking: boolean; localDb: number; peerSpeaking: Record<string, boolean> } {
    if (this.micAnalyser && this.micAnalyseBuf) {
      this.localLevelDb = this.computeRmsDb(this.micAnalyser, this.micAnalyseBuf);
      this.applyGateState();
    }

    const peerSpeaking: Record<string, boolean> = {};
    for (const graph of this.remotePeers.values()) {
      if (graph.kind !== 'voice') continue;
      const db = this.computeRmsDb(graph.analyser, graph.data);
      const isActive = db > -54 && graph.volumePct > 0 && !this.localDeafened;
      peerSpeaking[graph.peerId] = Boolean(peerSpeaking[graph.peerId] || isActive);
    }

    return {
      localSpeaking: this.localSpeaking,
      localDb: Math.round(this.localLevelDb),
      peerSpeaking,
    };
  }

  getDiagnostics(): {
    ctxState: AudioContextState | 'uninitialized';
    ctxSampleRate: number | null;
    config: AudioPipelineConfig;
    localMuted: boolean;
    localDeafened: boolean;
    localSpeaking: boolean;
    localLevelDb: number;
    micTestEnabled: boolean;
    track: {
      label: string;
      enabled: boolean;
      muted: boolean;
      readyState: MediaStreamTrackState;
      settings: MediaTrackSettings;
    } | null;
    remoteTrackCount: number;
    remotePlaybackModes: Array<{
      peerId: string;
      kind: RemoteAudioKind;
      mode: 'native-audio' | 'webaudio-boost';
      volumePct: number;
      muted: boolean;
    }>;
  } {
    const track = this.getLocalTrack();
    return {
      ctxState: this.ctx ? this.ctx.state : 'uninitialized',
      ctxSampleRate: this.ctx ? this.ctx.sampleRate : null,
      config: this.getConfig(),
      localMuted: this.localMuted,
      localDeafened: this.localDeafened,
      localSpeaking: this.localSpeaking,
      localLevelDb: Math.round(this.localLevelDb),
      micTestEnabled: this.micTestEnabled,
      track: track
        ? {
            label: track.label,
            enabled: track.enabled,
            muted: track.muted,
            readyState: track.readyState,
            settings: track.getSettings(),
          }
        : null,
      remoteTrackCount: this.remotePeers.size,
      remotePlaybackModes: Array.from(this.remotePeers.values()).map((g) => ({
        peerId: g.peerId,
        kind: g.kind,
        mode: g.boostConnected ? 'webaudio-boost' : 'native-audio',
        volumePct: g.volumePct,
        muted: g.audioEl.muted,
      })),
    };
  }

  private applyRemoteGraphRouting(graph: RemoteAudioGraph): void {
    const clampedPct = Math.max(0, Math.min(200, graph.volumePct));
    const useCompressedVoice =
      graph.kind === 'voice' && this.config.voiceCompressorEnabled && Boolean(this.voiceCompressor);
    const targetMode: 'none' | 'direct' | 'compressed' =
      useCompressedVoice ? 'compressed' : clampedPct > 100 ? 'direct' : 'none';

    if (targetMode === 'none') {
      if (graph.webAudioMode !== 'none') {
        try {
          graph.analyser.disconnect(graph.gain);
          graph.gain.disconnect();
        } catch {
          // ignore
        }
        graph.boostConnected = false;
        graph.webAudioMode = 'none';
      }
      graph.audioEl.volume = clampedPct / 100;
      graph.audioEl.muted = this.localDeafened;
      return;
    }

    graph.audioEl.muted = true;
    const dest = targetMode === 'compressed' ? this.voiceCompressor : this.masterOutputGain;
    if (graph.webAudioMode !== targetMode && dest) {
      try {
        graph.analyser.disconnect(graph.gain);
        graph.gain.disconnect();
      } catch {
        // ignore
      }
      try {
        graph.analyser.connect(graph.gain);
        graph.gain.connect(dest);
        graph.boostConnected = true;
        graph.webAudioMode = targetMode;
      } catch {
        // ignore
      }
    }
    if (this.ctx) {
      graph.gain.gain.setTargetAtTime(clampedPct / 100, this.ctx.currentTime, 0.015);
    }
  }

  attachRemotePeerTrack(
    peerId: string,
    track: MediaStreamTrack,
    volumePct = 100,
    kind: RemoteAudioKind = 'voice'
  ): void {
    const key = `${peerId}:${track.id}`;
    this.detachGraphKey(key);
    const ctx = this.ensureContext();
    if (!this.masterOutputGain) return;

    const isolatedStream = new MediaStream([track]);

    const audioEl = document.createElement('audio');
    audioEl.style.display = 'none';
    audioEl.srcObject = isolatedStream;
    audioEl.autoplay = true;
    if (document.body) {
      document.body.appendChild(audioEl);
    }
    if (this.config.outputDeviceId) {
      const el = audioEl as HTMLAudioElement & { setSinkId?: (id: string) => Promise<void> };
      if (typeof el.setSinkId === 'function') {
        void el.setSinkId(this.config.outputDeviceId).catch(() => {});
      }
    }

    const source = ctx.createMediaStreamSource(isolatedStream);
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 512;
    const data = new Float32Array(new ArrayBuffer(analyser.fftSize * 4));
    const gain = ctx.createGain();

    // Passive side-chain analyser only; native <audio> handles playback <= 100% cleanly
    source.connect(analyser);

    const graph: RemoteAudioGraph = {
      key,
      peerId,
      trackId: track.id,
      kind,
      source,
      gain,
      analyser,
      data,
      audioEl,
      volumePct,
      boostConnected: false,
      webAudioMode: 'none',
    };
    this.applyRemoteGraphRouting(graph);
    void audioEl.play().catch(() => {
      // Ignore autoplay guard before gesture
    });

    this.remotePeers.set(key, graph);
  }

  attachRemotePeerAudio(
    peerId: string,
    stream: MediaStream,
    volumePct = 100,
    kind: RemoteAudioKind = 'voice'
  ): void {
    this.detachRemotePeerAudio(peerId);
    for (const track of stream.getAudioTracks()) {
      this.attachRemotePeerTrack(peerId, track, volumePct, kind);
    }
  }

  reclassifyRemoteTrack(
    peerId: string,
    trackId: string,
    kind: RemoteAudioKind,
    volumePct: number
  ): void {
    const graph = this.remotePeers.get(`${peerId}:${trackId}`);
    if (!graph) return;
    graph.kind = kind;
    graph.volumePct = volumePct;
    this.applyRemoteGraphRouting(graph);
  }

  setRemotePeerVolume(
    peerId: string,
    volumePct: number,
    kind: RemoteAudioKind = 'voice'
  ): void {
    for (const graph of this.remotePeers.values()) {
      if (graph.peerId === peerId && graph.kind === kind) {
        graph.volumePct = volumePct;
        this.applyRemoteGraphRouting(graph);
      }
    }
  }

  detachRemotePeerTrack(peerId: string, trackId: string): void {
    this.detachGraphKey(`${peerId}:${trackId}`);
  }

  detachRemotePeerAudio(peerId: string): void {
    for (const [key, graph] of Array.from(this.remotePeers.entries())) {
      if (graph.peerId === peerId) {
        this.detachGraphKey(key);
      }
    }
  }

  private detachGraphKey(key: string): void {
    const graph = this.remotePeers.get(key);
    if (!graph) return;
    try {
      graph.source.disconnect();
      graph.analyser.disconnect();
      graph.gain.disconnect();
      graph.audioEl.srcObject = null;
      graph.audioEl.remove();
    } catch {
      // ignore
    }
    this.remotePeers.delete(key);
  }

  destroy(): void {
    for (const key of Array.from(this.remotePeers.keys())) {
      this.detachGraphKey(key);
    }
    this.disconnectMicMonitor();
    this.micTestEnabled = false;
    if (this.micSource) {
      try {
        this.micSource.disconnect();
      } catch {
        // ignore
      }
      this.micSource = null;
    }
    if (this.rawMicStream) {
      for (const track of this.rawMicStream.getTracks()) {
        track.stop();
      }
      this.rawMicStream = null;
    }
    if (this.meterStream) {
      for (const track of this.meterStream.getTracks()) {
        track.stop();
      }
      this.meterStream = null;
    }
    if (this.ctx) {
      void this.ctx.close().catch(() => {});
      this.ctx = null;
    }
    this.micAnalyser = null;
    this.voiceCompressor = null;
    this.masterOutputGain = null;
  }
}

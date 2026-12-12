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
}

interface RemoteAudioGraph {
  key: string;
  peerId: string;
  trackId: string;
  source: MediaStreamAudioSourceNode;
  gain: GainNode;
  analyser: AnalyserNode;
  data: Float32Array<ArrayBuffer>;
  audioEl: HTMLAudioElement;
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
  };

  private localMuted = false;
  private localDeafened = false;
  private pttPressed = false;
  private localSpeaking = false;
  private localLevelDb = -100;
  private lastAboveThresholdMs = 0;

  private ensureContext(): AudioContext {
    if (!this.ctx) {
      // Use the host OS's native hardware sample rate to prevent resampling clicks
      this.ctx = new AudioContext({
        latencyHint: 'interactive',
      });
      this.masterOutputGain = this.ctx.createGain();
      this.masterOutputGain.gain.value = this.localDeafened ? 0 : 1;
      this.masterOutputGain.connect(this.ctx.destination);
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
    return rms > 1e-6 ? 20 * Math.log10(rms) : -100;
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
      const db = this.computeRmsDb(graph.analyser, graph.data);
      const isActive = db > -54 && graph.gain.gain.value > 0.01 && !this.localDeafened;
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
    };
  }

  attachRemotePeerTrack(peerId: string, track: MediaStreamTrack, volumePct = 100): void {
    const key = `${peerId}:${track.id}`;
    this.detachGraphKey(key);
    const ctx = this.ensureContext();
    if (!this.masterOutputGain) return;

    const isolatedStream = new MediaStream([track]);

    // Chromium requires a muted/detached <audio> element playing each remote WebRTC
    // stream so WebAudio MediaStreamAudioSourceNode receives live decoded frames.
    const audioEl = document.createElement('audio');
    audioEl.srcObject = isolatedStream;
    audioEl.muted = true;
    audioEl.autoplay = true;
    void audioEl.play().catch(() => {
      // Ignore autoplay guard before gesture
    });

    const source = ctx.createMediaStreamSource(isolatedStream);
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 512;
    const data = new Float32Array(new ArrayBuffer(analyser.fftSize * 4));

    const targetGain = Math.max(0, Math.min(2, volumePct / 100));
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0, ctx.currentTime);
    gain.gain.linearRampToValueAtTime(targetGain, ctx.currentTime + 0.04);

    source.connect(analyser);
    analyser.connect(gain);
    gain.connect(this.masterOutputGain);

    this.remotePeers.set(key, {
      key,
      peerId,
      trackId: track.id,
      source,
      gain,
      analyser,
      data,
      audioEl,
    });
  }

  attachRemotePeerAudio(peerId: string, stream: MediaStream, volumePct = 100): void {
    this.detachRemotePeerAudio(peerId);
    for (const track of stream.getAudioTracks()) {
      this.attachRemotePeerTrack(peerId, track, volumePct);
    }
  }

  setRemotePeerVolume(peerId: string, volumePct: number): void {
    if (!this.ctx) return;
    const gainVal = Math.max(0, Math.min(2, volumePct / 100));
    for (const graph of this.remotePeers.values()) {
      if (graph.peerId === peerId) {
        graph.gain.gain.setTargetAtTime(gainVal, this.ctx.currentTime, 0.015);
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
    this.masterOutputGain = null;
  }
}

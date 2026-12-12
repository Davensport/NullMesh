import { AUDIO_PROFILES, type AudioProfileId } from '@nullmesh/core';

export interface AudioPipelineConfig {
  inputDeviceId?: string;
  outputDeviceId?: string;
  profileId: AudioProfileId;
  noiseSuppression: boolean;
  echoCancellation: boolean;
  autoGainControl: boolean;
  transmissionMode: 'vad' | 'ptt';
  vadThresholdDb: number; // -65 .. -15 dB
}

interface RemoteAudioGraph {
  source: MediaStreamAudioSourceNode;
  gain: GainNode;
  analyser: AnalyserNode;
  data: Float32Array<ArrayBuffer>;
  audioEl: HTMLAudioElement;
}

/**
 * WebAudio voice/music pipeline providing:
 *  - High-fidelity Opus mic capture (toggleable NS/AEC/AGC + Studio 256k mode)
 *  - Real-time RMS Voice Activity Detection (VAD) and Push-To-Talk (PTT) gate
 *  - Per-peer independent gain (0% - 200%) and master Deafen mute
 */
export class AudioPipeline {
  private ctx: AudioContext | null = null;
  private rawMicStream: MediaStream | null = null;
  private micSource: MediaStreamAudioSourceNode | null = null;
  private micAnalyser: AnalyserNode | null = null;
  private micGateGain: GainNode | null = null;
  private processedDest: MediaStreamAudioDestinationNode | null = null;
  private masterOutputGain: GainNode | null = null;

  private micAnalyseBuf: Float32Array<ArrayBuffer> | null = null;
  private readonly remotePeers = new Map<string, RemoteAudioGraph>();

  private config: AudioPipelineConfig = {
    profileId: 'voice-clean',
    noiseSuppression: AUDIO_PROFILES['voice-clean'].defaultNoiseSuppression,
    echoCancellation: AUDIO_PROFILES['voice-clean'].defaultEchoCancellation,
    autoGainControl: AUDIO_PROFILES['voice-clean'].defaultAutoGainControl,
    transmissionMode: 'vad',
    vadThresholdDb: -46,
  };

  private localMuted = false;
  private localDeafened = false;
  private pttPressed = false;
  private localSpeaking = false;
  private localLevelDb = -100;

  private ensureContext(): AudioContext {
    if (!this.ctx) {
      this.ctx = new AudioContext({
        latencyHint: 'interactive',
        sampleRate: 48000,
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
    return this.processedDest?.stream.getAudioTracks()[0] ?? null;
  }

  getLocalStream(): MediaStream | null {
    return this.processedDest?.stream ?? null;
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

    this.micSource = ctx.createMediaStreamSource(this.rawMicStream);
    this.micAnalyser = ctx.createAnalyser();
    this.micAnalyser.fftSize = 1024;
    this.micAnalyseBuf = new Float32Array(new ArrayBuffer(this.micAnalyser.fftSize * 4));

    if (!this.micGateGain) {
      this.micGateGain = ctx.createGain();
      this.processedDest = ctx.createMediaStreamDestination();
      this.micGateGain.connect(this.processedDest);
    }

    this.micSource.connect(this.micAnalyser);
    this.micAnalyser.connect(this.micGateGain);
    this.applyGateState();

    const track = this.processedDest!.stream.getAudioTracks()[0]!;
    return track;
  }

  async updateConfig(patch: Partial<AudioPipelineConfig>): Promise<MediaStreamTrack | null> {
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
      return this.startMicrophone();
    }
    this.applyGateState();
    return this.getLocalTrack();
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
      this.masterOutputGain.gain.setTargetAtTime(deafened ? 0 : 1, this.ctx.currentTime, 0.01);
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
    if (!this.micGateGain || !this.ctx) return;
    let open = false;
    if (!this.localMuted && !this.localDeafened) {
      if (this.config.transmissionMode === 'ptt') {
        open = this.pttPressed;
      } else {
        open = this.localLevelDb >= this.config.vadThresholdDb;
      }
    }
    this.localSpeaking = open;
    this.micGateGain.gain.setTargetAtTime(open ? 1 : 0, this.ctx.currentTime, 0.008);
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
    for (const [peerId, graph] of this.remotePeers.entries()) {
      const db = this.computeRmsDb(graph.analyser, graph.data);
      peerSpeaking[peerId] = db > -52 && graph.gain.gain.value > 0.01 && !this.localDeafened;
    }

    return {
      localSpeaking: this.localSpeaking,
      localDb: Math.round(this.localLevelDb),
      peerSpeaking,
    };
  }

  attachRemotePeerAudio(peerId: string, stream: MediaStream, volumePct = 100): void {
    this.detachRemotePeerAudio(peerId);
    const ctx = this.ensureContext();
    if (!this.masterOutputGain) return;

    // Chromium requires a muted/detached <audio> element playing the remote WebRTC
    // stream so WebAudio MediaStreamAudioSourceNode receives live decoded frames.
    const audioEl = document.createElement('audio');
    audioEl.srcObject = stream;
    audioEl.muted = true;
    audioEl.autoplay = true;
    void audioEl.play().catch(() => {
      // Ignore autoplay guard before gesture
    });

    const source = ctx.createMediaStreamSource(stream);
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 512;
    const data = new Float32Array(new ArrayBuffer(analyser.fftSize * 4));

    const gain = ctx.createGain();
    gain.gain.value = Math.max(0, Math.min(2, volumePct / 100));

    source.connect(analyser);
    analyser.connect(gain);
    gain.connect(this.masterOutputGain);

    this.remotePeers.set(peerId, { source, gain, analyser, data, audioEl });
  }

  setRemotePeerVolume(peerId: string, volumePct: number): void {
    const graph = this.remotePeers.get(peerId);
    if (!graph || !this.ctx) return;
    const gainVal = Math.max(0, Math.min(2, volumePct / 100));
    graph.gain.gain.setTargetAtTime(gainVal, this.ctx.currentTime, 0.015);
  }

  detachRemotePeerAudio(peerId: string): void {
    const graph = this.remotePeers.get(peerId);
    if (!graph) return;
    try {
      graph.source.disconnect();
      graph.analyser.disconnect();
      graph.gain.disconnect();
      graph.audioEl.srcObject = null;
    } catch {
      // ignore
    }
    this.remotePeers.delete(peerId);
  }

  destroy(): void {
    for (const peerId of Array.from(this.remotePeers.keys())) {
      this.detachRemotePeerAudio(peerId);
    }
    if (this.rawMicStream) {
      for (const track of this.rawMicStream.getTracks()) {
        track.stop();
      }
      this.rawMicStream = null;
    }
    if (this.ctx) {
      void this.ctx.close().catch(() => {});
      this.ctx = null;
    }
    this.micSource = null;
    this.micAnalyser = null;
    this.micGateGain = null;
    this.processedDest = null;
    this.masterOutputGain = null;
  }
}

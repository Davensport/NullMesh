export type VideoCodecPreference = 'av1' | 'hevc' | 'h264' | 'vp9';

export interface VideoQualityPreset {
  id: VideoPresetId;
  label: string;
  width: number;
  height: number;
  fps: number;
  targetBitrateKbps: number;
  minBitrateKbps: number;
}

export type VideoPresetId =
  | '4k60'
  | '1440p60-high'
  | '1440p60-balanced'
  | '1080p60-ultra'
  | '1080p60-balanced'
  | '1080p30'
  | '720p60'
  | '720p30'
  | '480p30';

export const VIDEO_PRESETS: Record<VideoPresetId, VideoQualityPreset> = {
  '4k60': {
    id: '4k60',
    label: '2160p60 (4K Source)',
    width: 3840,
    height: 2160,
    fps: 60,
    targetBitrateKbps: 28000,
    minBitrateKbps: 10000,
  },
  '1440p60-high': {
    id: '1440p60-high',
    label: 'High · 1440p60 (16 Mbps)',
    width: 2560,
    height: 1440,
    fps: 60,
    targetBitrateKbps: 16000,
    minBitrateKbps: 6000,
  },
  '1440p60-balanced': {
    id: '1440p60-balanced',
    label: '1440p60 Balanced (10 Mbps)',
    width: 2560,
    height: 1440,
    fps: 60,
    targetBitrateKbps: 10000,
    minBitrateKbps: 4000,
  },
  '1080p60-ultra': {
    id: '1080p60-ultra',
    label: '1080p60 Ultra (10 Mbps)',
    width: 1920,
    height: 1080,
    fps: 60,
    targetBitrateKbps: 10000,
    minBitrateKbps: 3500,
  },
  '1080p60-balanced': {
    id: '1080p60-balanced',
    label: '1080p60 Balanced (6 Mbps)',
    width: 1920,
    height: 1080,
    fps: 60,
    targetBitrateKbps: 6000,
    minBitrateKbps: 2200,
  },
  '1080p30': {
    id: '1080p30',
    label: 'Medium · 1080p30 (4.5 Mbps)',
    width: 1920,
    height: 1080,
    fps: 30,
    targetBitrateKbps: 4500,
    minBitrateKbps: 1500,
  },
  '720p60': {
    id: '720p60',
    label: '720p60 (3.5 Mbps)',
    width: 1280,
    height: 720,
    fps: 60,
    targetBitrateKbps: 3500,
    minBitrateKbps: 1200,
  },
  '720p30': {
    id: '720p30',
    label: 'Low · 720p30 (1.8 Mbps)',
    width: 1280,
    height: 720,
    fps: 30,
    targetBitrateKbps: 1800,
    minBitrateKbps: 600,
  },
  '480p30': {
    id: '480p30',
    label: '480p30 Saver (900 kbps)',
    width: 854,
    height: 480,
    fps: 30,
    targetBitrateKbps: 900,
    minBitrateKbps: 350,
  },
};

export type AudioProfileId = 'studio-256' | 'music-128' | 'voice-clean';

export interface AudioProfile {
  id: AudioProfileId;
  label: string;
  bitrateBps: number;
  stereo: boolean;
  fec: boolean;
  dtx: boolean;
  minPtimeMs: number;
  defaultNoiseSuppression: boolean;
  defaultEchoCancellation: boolean;
  defaultAutoGainControl: boolean;
}

export const AUDIO_PROFILES: Record<AudioProfileId, AudioProfile> = {
  'studio-256': {
    id: 'studio-256',
    label: 'Studio / Music (Opus 256 kbps Stereo)',
    bitrateBps: 256000,
    stereo: true,
    fec: true,
    dtx: false,
    minPtimeMs: 10,
    defaultNoiseSuppression: false,
    defaultEchoCancellation: false,
    defaultAutoGainControl: false,
  },
  'music-128': {
    id: 'music-128',
    label: 'High-Fidelity Stream (Opus 128 kbps Stereo)',
    bitrateBps: 128000,
    stereo: true,
    fec: true,
    dtx: false,
    minPtimeMs: 10,
    defaultNoiseSuppression: false,
    defaultEchoCancellation: false,
    defaultAutoGainControl: false,
  },
  'voice-clean': {
    id: 'voice-clean',
    label: 'Clean Low-Latency Voice (Opus 96 kbps)',
    bitrateBps: 96000,
    stereo: false,
    fec: true,
    dtx: false,
    minPtimeMs: 10,
    defaultNoiseSuppression: true,
    defaultEchoCancellation: true,
    defaultAutoGainControl: true,
  },
};

export interface RtpCodecDescriptor {
  mimeType: string;
  clockRate?: number;
  channels?: number;
  sdpFmtpLine?: string;
}

const CODEC_FALLBACK_ORDER: Record<VideoCodecPreference, VideoCodecPreference[]> = {
  av1: ['av1', 'hevc', 'h264', 'vp9'],
  hevc: ['hevc', 'av1', 'h264', 'vp9'],
  h264: ['h264', 'av1', 'hevc', 'vp9'],
  vp9: ['vp9', 'av1', 'hevc', 'h264'],
};

function classifyVideoMime(mimeType: string): VideoCodecPreference | 'rtx-aux' | 'other' {
  const lower = mimeType.toLowerCase();
  if (lower === 'video/av1') return 'av1';
  if (lower === 'video/h265' || lower === 'video/hevc') return 'hevc';
  if (lower === 'video/h264') return 'h264';
  if (lower === 'video/vp9') return 'vp9';
  if (lower === 'video/rtx' || lower === 'video/red' || lower === 'video/ulpfec') {
    return 'rtx-aux';
  }
  return 'other';
}

function h264ProfileRank(fmtp?: string): number {
  if (!fmtp) return 5;
  const lower = fmtp.toLowerCase();
  const modePenalty = lower.includes('packetization-mode=0') ? 10 : 0;
  let profileRank = 5;
  if (lower.includes('profile-level-id=4d00')) profileRank = 0;
  else if (lower.includes('profile-level-id=6400')) profileRank = 1;
  else if (lower.includes('profile-level-id=42e0')) profileRank = 2;
  else if (lower.includes('profile-level-id=4200')) profileRank = 3;
  return modePenalty + profileRank;
}

/**
 * Orders RTCRtpCapabilities video codecs so AV1 is prioritized first (with
 * HEVC/H.264/VP9 fallback) while preserving RTX/RED/FEC payload entries.
 */
export function orderVideoCodecs<T extends RtpCodecDescriptor>(
  codecs: readonly T[],
  preferred: VideoCodecPreference = 'av1'
): T[] {
  const order = CODEC_FALLBACK_ORDER[preferred];
  const score = (c: T): number => {
    const kind = classifyVideoMime(c.mimeType);
    if (kind === 'rtx-aux') return 5000;
    if (kind === 'other') return 1000;
    const idx = order.indexOf(kind);
    const base = idx === -1 ? 990 : idx * 100;
    if (kind === 'h264') {
      return base + h264ProfileRank(c.sdpFmtpLine);
    }
    return base;
  };

  return [...codecs].sort((a, b) => score(a) - score(b));
}

/**
 * Rewrites the `m=video` payload list in an SDP string so the preferred codec
 * (default AV1) and its associated RTX payload types appear first.
 */
export function prioritizeVideoCodecInSdp(
  sdp: string,
  preferred: VideoCodecPreference = 'av1'
): string {
  const lines = sdp.split(/\r?\n/);
  const lineEnding = sdp.includes('\r\n') ? '\r\n' : '\n';

  let inVideoSection = false;
  let mVideoIndex = -1;
  const ptToCodec = new Map<string, string>();
  const ptToFmtp = new Map<string, string>();
  const rtxToApt = new Map<string, string>();

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (line.startsWith('m=')) {
      if (line.startsWith('m=video ')) {
        inVideoSection = true;
        mVideoIndex = i;
      } else {
        inVideoSection = false;
      }
      continue;
    }
    if (!inVideoSection) continue;

    const rtpmapMatch = /^a=rtpmap:(\d+)\s+([A-Za-z0-9_-]+)\//i.exec(line);
    if (rtpmapMatch) {
      ptToCodec.set(rtpmapMatch[1]!, rtpmapMatch[2]!.toLowerCase());
      continue;
    }
    const rtxMatch = /^a=fmtp:(\d+)\s+.*apt=(\d+)/i.exec(line);
    if (rtxMatch) {
      rtxToApt.set(rtxMatch[1]!, rtxMatch[2]!);
      continue;
    }
    const fmtpMatch = /^a=fmtp:(\d+)\s+(.+)$/i.exec(line);
    if (fmtpMatch) {
      ptToFmtp.set(fmtpMatch[1]!, fmtpMatch[2]!);
    }
  }

  if (mVideoIndex === -1) return sdp;

  const mParts = lines[mVideoIndex]!.split(' ');
  if (mParts.length <= 3) return sdp;

  const header = mParts.slice(0, 3);
  const payloads = mParts.slice(3);
  const order = CODEC_FALLBACK_ORDER[preferred];

  const rankPt = (pt: string): number => {
    const rawCodec = ptToCodec.get(pt);
    const effectivePt = rawCodec === 'rtx' ? (rtxToApt.get(pt) ?? '') : pt;
    const effectiveCodec = ptToCodec.get(effectivePt);
    const normalized =
      effectiveCodec === 'h265'
        ? 'hevc'
        : (effectiveCodec as VideoCodecPreference | undefined);
    const idx = normalized ? order.indexOf(normalized) : -1;
    let base = idx === -1 ? 9900 : idx * 100;
    if (normalized === 'h264') {
      base += h264ProfileRank(ptToFmtp.get(effectivePt)) * 2;
    }
    return rawCodec === 'rtx' ? base + 1 : base;
  };

  const reordered = [...payloads].sort((a, b) => rankPt(a) - rankPt(b));
  lines[mVideoIndex] = [...header, ...reordered].join(' ');
  return lines.join(lineEnding);
}

function optimizeSingleAudioSection(
  sectionLines: string[],
  profile: { bitrateBps: number; stereo: boolean; fec: boolean; dtx: boolean; minPtimeMs: number }
): string[] {
  let opusPt: string | null = null;
  const redPts = new Set<string>();

  for (const line of sectionLines) {
    const opusMatch = /^a=rtpmap:(\d+)\s+opus\/48000\/2/i.exec(line);
    if (opusMatch && !opusPt) {
      opusPt = opusMatch[1]!;
      continue;
    }
    const redMatch = /^a=rtpmap:(\d+)\s+red\/48000\/2/i.exec(line);
    if (redMatch) {
      redPts.add(redMatch[1]!);
    }
  }

  if (!opusPt) return sectionLines;

  const lines = [...sectionLines];
  const mParts = lines[0]!.split(' ');
  if (mParts.length > 3) {
    const header = mParts.slice(0, 3);
    const payloads = mParts.slice(3).filter((pt) => !redPts.has(pt));
    const withoutOpus = payloads.filter((pt) => pt !== opusPt);
    lines[0] = [...header, opusPt, ...withoutOpus].join(' ');
  }

  const filteredLines =
    redPts.size > 0
      ? lines.filter((line) => {
          for (const pt of redPts) {
            if (
              line.startsWith(`a=rtpmap:${pt} `) ||
              line.startsWith(`a=fmtp:${pt} `) ||
              line.startsWith(`a=rtcp-fb:${pt} `)
            ) {
              return false;
            }
          }
          return true;
        })
      : lines;

  let fmtpIndex = -1;
  let rtpmapIndex = -1;
  for (let i = 0; i < filteredLines.length; i++) {
    const line = filteredLines[i]!;
    if (line.startsWith(`a=rtpmap:${opusPt} `)) {
      rtpmapIndex = i;
    } else if (line.startsWith(`a=fmtp:${opusPt} `)) {
      fmtpIndex = i;
    }
  }

  const params = new Map<string, string>();
  if (fmtpIndex !== -1) {
    const rawFmtp = filteredLines[fmtpIndex]!.slice(`a=fmtp:${opusPt} `.length);
    for (const pair of rawFmtp.split(';')) {
      const trimmed = pair.trim();
      if (!trimmed) continue;
      const eq = trimmed.indexOf('=');
      if (eq === -1) {
        params.set(trimmed, '');
      } else {
        params.set(trimmed.slice(0, eq), trimmed.slice(eq + 1));
      }
    }
  }

  params.set('maxaveragebitrate', String(profile.bitrateBps));
  params.set('maxplaybackrate', '48000');
  params.set('stereo', profile.stereo ? '1' : '0');
  params.set('sprop-stereo', profile.stereo ? '1' : '0');
  params.set('useinbandfec', profile.fec ? '1' : '0');
  params.set('usedtx', profile.dtx ? '1' : '0');
  params.set('minptime', String(profile.minPtimeMs));
  params.set('cbr', '0');

  const serialized = Array.from(params.entries())
    .map(([k, v]) => (v === '' ? k : `${k}=${v}`))
    .join(';');
  const newFmtpLine = `a=fmtp:${opusPt} ${serialized}`;

  if (fmtpIndex !== -1) {
    filteredLines[fmtpIndex] = newFmtpLine;
  } else if (rtpmapIndex !== -1) {
    filteredLines.splice(rtpmapIndex + 1, 0, newFmtpLine);
  }

  return filteredLines;
}

/**
 * Tunes Opus SDP parameters (`a=fmtp:<pt>`) for each `m=audio` section:
 *  - First `m=audio` section (voice mic): uses `profileId`
 *  - Additional `m=audio` sections (screen-share system audio): stereo 192 kbps
 * Also strips `audio/red` (RFC 2198) in every audio section so WebRTC emits
 * pure Opus frames compatible with SFrame frame-level E2EE.
 */
export function optimizeOpusSdp(sdp: string, profileId: AudioProfileId): string {
  const voiceProfile = AUDIO_PROFILES[profileId];
  const systemAudioProfile = {
    bitrateBps: 192_000,
    stereo: true,
    fec: true,
    dtx: false,
    minPtimeMs: 10,
  };
  const lineEnding = sdp.includes('\r\n') ? '\r\n' : '\n';
  const lines = sdp.split(/\r?\n/);

  const sections: string[][] = [];
  let current: string[] = [];
  for (const line of lines) {
    if (line.startsWith('m=')) {
      sections.push(current);
      current = [line];
    } else {
      current.push(line);
    }
  }
  sections.push(current);

  let audioSectionIdx = 0;
  const outputLines: string[] = [];
  for (const section of sections) {
    if (section[0]?.startsWith('m=audio ')) {
      const profile = audioSectionIdx === 0 ? voiceProfile : systemAudioProfile;
      audioSectionIdx++;
      outputLines.push(...optimizeSingleAudioSection(section, profile));
    } else {
      outputLines.push(...section);
    }
  }

  return outputLines.join(lineEnding);
}

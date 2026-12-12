import { execFile } from 'node:child_process';
import { desktopCapturer, type Session } from 'electron';
import type {
  AudioBackend,
  CaptureBackend,
  EncoderCandidate,
  PlatformCaptureInfo,
} from '@nullmesh/core';

export interface DesktopCaptureSourceItem {
  id: string;
  name: string;
  kind: 'screen' | 'window';
  thumbnailDataUrl: string;
  appIconDataUrl: string | null;
  displayId: string;
}

function execText(cmd: string, args: string[], timeoutMs = 1800): Promise<string> {
  return new Promise((resolve) => {
    execFile(cmd, args, { timeout: timeoutMs, windowsHide: true }, (err, stdout, stderr) => {
      if (err) {
        resolve('');
        return;
      }
      resolve(`${stdout}\n${stderr}`);
    });
  });
}

async function detectHardwareEncoders(platform: NodeJS.Platform): Promise<EncoderCandidate[]> {
  const candidates: EncoderCandidate[] = [];

  // Probe FFmpeg encoder list read-only if installed on PATH
  const ffmpegOut = await execText('ffmpeg', ['-hide_banner', '-encoders']);
  if (ffmpegOut) {
    if (ffmpegOut.includes('av1_nvenc')) {
      candidates.push({
        codec: 'av1',
        implementation: 'nvenc',
        hardware: true,
        maxResolution: '3840x2160@60',
      });
    }
    if (ffmpegOut.includes('av1_amf')) {
      candidates.push({
        codec: 'av1',
        implementation: 'amf',
        hardware: true,
        maxResolution: '3840x2160@60',
      });
    }
    if (ffmpegOut.includes('av1_vaapi')) {
      candidates.push({
        codec: 'av1',
        implementation: 'vaapi',
        hardware: true,
        maxResolution: '3840x2160@60',
      });
    }
    if (ffmpegOut.includes('av1_qsv')) {
      candidates.push({
        codec: 'av1',
        implementation: 'qsv',
        hardware: true,
        maxResolution: '3840x2160@60',
      });
    }
    if (ffmpegOut.includes('libsvtav1')) {
      candidates.push({
        codec: 'av1',
        implementation: 'svt-av1',
        hardware: false,
        maxResolution: '2560x1440@60',
      });
    }
    if (ffmpegOut.includes('hevc_nvenc')) {
      candidates.push({
        codec: 'hevc',
        implementation: 'nvenc',
        hardware: true,
        maxResolution: '3840x2160@60',
      });
    }
    if (ffmpegOut.includes('h264_nvenc')) {
      candidates.push({
        codec: 'h264',
        implementation: 'nvenc',
        hardware: true,
        maxResolution: '3840x2160@60',
      });
    }
    if (ffmpegOut.includes('h264_vaapi')) {
      candidates.push({
        codec: 'h264',
        implementation: 'vaapi',
        hardware: true,
        maxResolution: '2560x1440@60',
      });
    }
  }

  // Linux VAAPI probe via vainfo if ffmpeg wasn't installed
  if (platform === 'linux' && candidates.length === 0) {
    const vainfo = await execText('vainfo', []);
    if (vainfo.includes('VAProfileAV1')) {
      candidates.push({
        codec: 'av1',
        implementation: 'vaapi',
        hardware: true,
        maxResolution: '3840x2160@60',
      });
    }
    if (vainfo.includes('VAProfileH264')) {
      candidates.push({
        codec: 'h264',
        implementation: 'vaapi',
        hardware: true,
        maxResolution: '2560x1440@60',
      });
    }
  }

  // Chromium built-in WebRTC software encoders always present as fallback
  candidates.push(
    {
      codec: 'av1',
      implementation: 'libaom',
      hardware: false,
      maxResolution: '2560x1440@60',
    },
    {
      codec: 'h264',
      implementation: 'openh264',
      hardware: false,
      maxResolution: '1920x1080@60',
    },
    {
      codec: 'vp9',
      implementation: 'libvpx',
      hardware: false,
      maxResolution: '2560x1440@60',
    }
  );

  return candidates;
}

export async function probePlatformMediaCapabilities(
  isRamTempBacked: boolean
): Promise<PlatformCaptureInfo> {
  const platform = process.platform;
  const osKind: PlatformCaptureInfo['os'] =
    platform === 'win32' ? 'windows' : platform === 'linux' ? 'linux' : 'other';

  let displayServer: CaptureBackend = 'browser-display';
  let audioBackend: AudioBackend = 'web-audio';
  let portalAvailable = false;

  if (platform === 'win32') {
    displayServer = 'dxgi-wgc';
    audioBackend = 'wasapi';
    portalAvailable = false;
  } else if (platform === 'linux') {
    const isWayland =
      process.env.XDG_SESSION_TYPE === 'wayland' || Boolean(process.env.WAYLAND_DISPLAY);
    displayServer = isWayland ? 'wayland-pipewire' : 'x11-xshm';

    const pwCheck = await execText('pw-cli', ['info', '0']);
    const hasPipeWire = pwCheck.length > 0;
    audioBackend = hasPipeWire ? 'pipewire' : 'pulseaudio';
    portalAvailable = isWayland && hasPipeWire;
  }

  const encoders = await detectHardwareEncoders(platform);

  return {
    os: osKind,
    displayServer,
    audioBackend,
    portalAvailable,
    isRamTempBacked,
    encoders,
    drmRestricted: false,
    hdcpEnforced: false,
    captureBlockingEnabled: false,
  };
}

export async function listDesktopCaptureSources(): Promise<DesktopCaptureSourceItem[]> {
  const sources = await desktopCapturer.getSources({
    types: ['screen', 'window'],
    thumbnailSize: { width: 320, height: 180 },
    fetchWindowIcons: true,
  });

  return sources.map((src) => ({
    id: src.id,
    name: src.name,
    kind: src.id.startsWith('screen:') ? 'screen' : 'window',
    thumbnailDataUrl: src.thumbnail.toDataURL(),
    appIconDataUrl: src.appIcon ? src.appIcon.toDataURL() : null,
    displayId: src.display_id,
  }));
}

/**
 * Configures Electron's display-media handler for unrestricted desktop/window
 * capture (Windows DXGI/WGC + WASAPI loopback, Linux PipeWire/X11) with zero
 * DRM or content-protection blackout checks.
 */
export function registerUnrestrictedDisplayMediaHandler(
  targetSession: Session,
  getPendingSourceId: () => string | null,
  clearPendingSourceId: () => void
): void {
  const platform = process.platform;
  const isWaylandLinux =
    platform === 'linux' &&
    (process.env.XDG_SESSION_TYPE === 'wayland' || Boolean(process.env.WAYLAND_DISPLAY));

  // On Wayland, Chromium invokes xdg-desktop-portal PipeWire picker natively when
  // useSystemPicker is true; on Windows/X11 we support custom source selection + loopback audio.
  targetSession.setDisplayMediaRequestHandler(
    async (request, callback) => {
      try {
        const selectedId = getPendingSourceId();
        clearPendingSourceId();

        const sources = await desktopCapturer.getSources({
          types: ['screen', 'window'],
          thumbnailSize: { width: 1, height: 1 },
        });

        const chosen =
          (selectedId ? sources.find((s) => s.id === selectedId) : undefined) ??
          sources.find((s) => s.id.startsWith('screen:')) ??
          sources[0];

        if (!chosen) {
          callback({});
          return;
        }

        if (platform === 'win32' && request.audioRequested) {
          callback({ video: chosen, audio: 'loopback' });
        } else {
          callback({ video: chosen });
        }
      } catch {
        callback({});
      }
    },
    isWaylandLinux ? { useSystemPicker: true } : undefined
  );
}

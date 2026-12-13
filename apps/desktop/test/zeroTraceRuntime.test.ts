import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  createEphemeralRuntimeDir,
  getZeroTraceChromiumSwitches,
  scrubAndRemoveDirSync,
} from '../electron/zeroTraceRuntime.js';

describe('Electron Zero-Trace Runtime Helper', () => {
  it('generates OS-specific zero-trace and PipeWire/WGC media switches', () => {
    const linuxWayland = getZeroTraceChromiumSwitches('linux', {
      XDG_SESSION_TYPE: 'wayland',
      WAYLAND_DISPLAY: 'wayland-0',
    });
    const waylandFeat = linuxWayland.find((s) => s.flag === 'enable-features')?.value ?? '';
    expect(waylandFeat).toContain('WebRTCPipeWireCapturer');
    expect(waylandFeat).toContain('VaapiVideoEncoder');
    expect(linuxWayland.some((s) => s.flag === 'disk-cache-size' && s.value === '0')).toBe(true);
    expect(linuxWayland.some((s) => s.flag === 'disable-crash-reporter')).toBe(true);

    const winSwitches = getZeroTraceChromiumSwitches('win32', {});
    const winFeat = winSwitches.find((s) => s.flag === 'enable-features')?.value ?? '';
    expect(winFeat).toContain('D3D12VideoEncodeAccelerator');
    expect(winFeat).toContain('WebRtcAV1HWEncode');
    expect(winFeat).toContain('MediaFoundationH264CbpEncoding');
    expect(winFeat).toContain('MediaFoundationAV1Encoding');
    expect(winFeat).toContain('WebRtcAllowWgcDesktopCapturer');
    expect(winFeat).toContain('WebRtcAllowWgcZeroHz');
  });

  it('creates an ephemeral runtime dir and synchronously scrubs & deletes all files', () => {
    const mockRamRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'nullmesh-ram-test-'));
    const runtime = createEphemeralRuntimeDir(process.platform, {
      NULLMESH_RAM_DIR: mockRamRoot,
    });

    expect(runtime.isRamBacked).toBe(true);
    expect(fs.existsSync(runtime.dir)).toBe(true);

    const nestedDir = path.join(runtime.dir, 'u', 'nested');
    fs.mkdirSync(nestedDir, { recursive: true });
    const sampleFile = path.join(nestedDir, 'ephemeral.bin');
    fs.writeFileSync(sampleFile, Buffer.from('temporary-chromium-handle-data'));

    const res = scrubAndRemoveDirSync(runtime.dir);
    expect(res.filesScrubbed).toBe(1);
    expect(res.bytesScrubbed).toBeGreaterThan(0);
    expect(fs.existsSync(runtime.dir)).toBe(false);

    fs.rmSync(mockRamRoot, { recursive: true, force: true });
  });
});

export interface SimpleMediaDevice {
  kind: string;
  deviceId: string;
  label: string;
}

export type DeviceMatchKind = 'default' | 'id' | 'label' | 'fallback-default';

export interface ResolvedAudioDevices {
  inputDeviceId: string;
  outputDeviceId: string;
  inputMatchedBy: DeviceMatchKind;
  outputMatchedBy: DeviceMatchKind;
}

function resolveSingleDevice(
  devices: readonly SimpleMediaDevice[],
  kind: 'audioinput' | 'audiooutput',
  requestedId?: string,
  requestedLabel?: string
): { id: string; matchedBy: DeviceMatchKind } {
  const cleanId = requestedId?.trim() ?? '';
  const cleanLabel = requestedLabel?.trim() ?? '';

  if (!cleanId && !cleanLabel) {
    return { id: '', matchedBy: 'default' };
  }
  if (cleanId === 'default' || cleanId === 'communications') {
    return { id: cleanId, matchedBy: 'default' };
  }

  const scoped = devices.filter((d) => d.kind === kind);
  if (cleanId && scoped.some((d) => d.deviceId === cleanId)) {
    return { id: cleanId, matchedBy: 'id' };
  }

  if (cleanLabel) {
    const hardware = scoped.filter(
      (d) => d.deviceId !== 'default' && d.deviceId !== 'communications'
    );
    const pool = hardware.length > 0 ? [...hardware, ...scoped] : scoped;
    const exact = pool.find((d) => d.label === cleanLabel);
    if (exact) {
      return { id: exact.deviceId, matchedBy: 'label' };
    }
    const lower = cleanLabel.toLowerCase();
    const ci = pool.find((d) => d.label.trim().toLowerCase() === lower);
    if (ci) {
      return { id: ci.deviceId, matchedBy: 'label' };
    }
  }

  return { id: '', matchedBy: 'fallback-default' };
}

export function resolveAudioDevicesForSession(
  devices: readonly SimpleMediaDevice[],
  requested: {
    inputDeviceId?: string;
    inputDeviceLabel?: string;
    outputDeviceId?: string;
    outputDeviceLabel?: string;
  }
): ResolvedAudioDevices {
  const input = resolveSingleDevice(
    devices,
    'audioinput',
    requested.inputDeviceId,
    requested.inputDeviceLabel
  );
  const output = resolveSingleDevice(
    devices,
    'audiooutput',
    requested.outputDeviceId,
    requested.outputDeviceLabel
  );
  return {
    inputDeviceId: input.id,
    outputDeviceId: output.id,
    inputMatchedBy: input.matchedBy,
    outputMatchedBy: output.matchedBy,
  };
}

export async function enumerateAndResolveAudioDevices(
  requested: {
    inputDeviceId?: string;
    inputDeviceLabel?: string;
    outputDeviceId?: string;
    outputDeviceLabel?: string;
  },
  allowMicProbe = true
): Promise<ResolvedAudioDevices> {
  if (typeof navigator === 'undefined' || !navigator.mediaDevices?.enumerateDevices) {
    return {
      inputDeviceId: '',
      outputDeviceId: '',
      inputMatchedBy: 'fallback-default',
      outputMatchedBy: 'fallback-default',
    };
  }

  try {
    let list = await navigator.mediaDevices.enumerateDevices();
    const hasLabels = list.some(
      (d) => (d.kind === 'audioinput' || d.kind === 'audiooutput') && Boolean(d.label)
    );
    if (
      allowMicProbe &&
      !hasLabels &&
      (Boolean(requested.inputDeviceLabel) || Boolean(requested.outputDeviceLabel)) &&
      typeof navigator.mediaDevices.getUserMedia === 'function'
    ) {
      try {
        const temp = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
        for (const t of temp.getTracks()) t.stop();
        list = await navigator.mediaDevices.enumerateDevices();
      } catch {
        // Proceed with whatever device list is available without blocking
      }
    }
    return resolveAudioDevicesForSession(list, requested);
  } catch {
    return {
      inputDeviceId: '',
      outputDeviceId: '',
      inputMatchedBy: 'fallback-default',
      outputMatchedBy: 'fallback-default',
    };
  }
}

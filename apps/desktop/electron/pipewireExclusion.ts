export interface PipeWireLinkPair {
  outputPortId: number;
  inputPortId: number;
}

export interface PipeWireLinkPlan {
  captureSinkFound: boolean;
  linksToCreate: PipeWireLinkPair[];
  excludedNodes: number;
  includedNodes: number;
}

export interface PipeWireAudioApp {
  id: string;
  label: string;
  appName: string;
  pid?: number;
}

export interface PipeWireIncludeFilter {
  appName?: string;
  pid?: number;
}

interface PwPortInfo {
  id: number;
  direction: string;
  channel: string;
}

interface PwNodeInfo {
  id: number;
  props: Record<string, unknown>;
}

/**
 * Lists active external audio playback apps visible in PipeWire (`Stream/Output/Audio`),
 * excluding NullMesh's own process tree and NullMesh's ephemeral capture sink.
 */
export function listPipeWireAudioApps(
  dump: unknown,
  excludedPids: ReadonlySet<number>
): PipeWireAudioApp[] {
  if (!Array.isArray(dump)) return [];

  const clientPidById = new Map<number, number>();
  const clientNameById = new Map<number, string>();
  const streamNodes: PwNodeInfo[] = [];

  for (const item of dump) {
    if (!item || typeof item !== 'object') continue;
    const obj = item as {
      id?: unknown;
      type?: unknown;
      info?: { props?: Record<string, unknown> };
    };
    const props = obj.info?.props ?? {};
    if (obj.type === 'PipeWire:Interface:Client' && typeof obj.id === 'number') {
      const pid = Number(props['application.process.id']);
      if (Number.isFinite(pid) && pid > 0) clientPidById.set(obj.id, pid);
      const appName = props['application.name'];
      if (typeof appName === 'string' && appName.length > 0) clientNameById.set(obj.id, appName);
    } else if (
      obj.type === 'PipeWire:Interface:Node' &&
      typeof obj.id === 'number' &&
      props['media.class'] === 'Stream/Output/Audio'
    ) {
      streamNodes.push({ id: obj.id, props });
    }
  }

  const seen = new Map<string, PipeWireAudioApp>();
  for (const node of streamNodes) {
    const props = node.props;
    const clientId = Number(props['client.id']);
    const rawPid =
      props['application.process.id'] ??
      (Number.isFinite(clientId) ? clientPidById.get(clientId) : undefined);
    const pid = Number(rawPid);
    const validPid = Number.isFinite(pid) && pid > 0 ? pid : undefined;

    const appNameRaw =
      (typeof props['application.name'] === 'string' && props['application.name']) ||
      (Number.isFinite(clientId) ? clientNameById.get(clientId) : undefined) ||
      (typeof props['node.name'] === 'string' && props['node.name']) ||
      (typeof props['media.name'] === 'string' && props['media.name']) ||
      '';
    const appName = appNameRaw.trim();
    const nodeName = typeof props['node.name'] === 'string' ? props['node.name'] : '';
    const candidateNames = [appName, nodeName, props['media.name']].filter(
      (s): s is string => typeof s === 'string' && s.length > 0
    );

    const isExcluded =
      (validPid !== undefined && excludedPids.has(validPid)) ||
      candidateNames.some((n) => /nullmesh/i.test(n)) ||
      nodeName.startsWith('nullmesh_cap_');

    if (isExcluded || !appName) continue;

    const dedupeKey = validPid !== undefined ? `pid:${validPid}` : `name:${appName.toLowerCase()}`;
    if (!seen.has(dedupeKey)) {
      seen.set(dedupeKey, {
        id: dedupeKey,
        label: validPid !== undefined ? `${appName} (PID ${validPid})` : appName,
        appName,
        pid: validPid,
      });
    }
  }

  return Array.from(seen.values()).sort((a, b) => a.label.localeCompare(b.label));
}

/**
 * Computes `pw-link` connections from active `Stream/Output/Audio` nodes
 * into `captureSinkName`'s input ports, excluding any stream belonging to
 * NullMesh (by process PID, client PID lookup, or application/node name) and
 * optionally filtering to a single target application.
 */
export function planPipeWireExclusionLinks(
  dump: unknown,
  captureSinkName: string,
  excludedPids: ReadonlySet<number>,
  includeFilter?: PipeWireIncludeFilter | null
): PipeWireLinkPlan {
  if (!Array.isArray(dump)) {
    return { captureSinkFound: false, linksToCreate: [], excludedNodes: 0, includedNodes: 0 };
  }

  const clientPidById = new Map<number, number>();
  const clientNameById = new Map<number, string>();
  const existingLinks = new Set<string>();
  const streamNodes: PwNodeInfo[] = [];
  const portsByNode = new Map<number, PwPortInfo[]>();
  let captureSinkId: number | null = null;

  // Pass 1: Collect PipeWire clients, existing links, nodes, and ports
  for (const item of dump) {
    if (!item || typeof item !== 'object') continue;
    const obj = item as {
      id?: unknown;
      type?: unknown;
      info?: {
        direction?: unknown;
        'output-port-id'?: unknown;
        'input-port-id'?: unknown;
        props?: Record<string, unknown>;
      };
    };

    const type = obj.type;
    const props = obj.info?.props ?? {};

    if (type === 'PipeWire:Interface:Client' && typeof obj.id === 'number') {
      const pid = Number(props['application.process.id']);
      if (Number.isFinite(pid) && pid > 0) {
        clientPidById.set(obj.id, pid);
      }
      const appName = props['application.name'];
      if (typeof appName === 'string' && appName.length > 0) {
        clientNameById.set(obj.id, appName);
      }
      continue;
    }

    if (type === 'PipeWire:Interface:Link' && obj.info) {
      const outId = Number(obj.info['output-port-id']);
      const inId = Number(obj.info['input-port-id']);
      if (Number.isFinite(outId) && Number.isFinite(inId)) {
        existingLinks.add(`${outId}:${inId}`);
      }
      continue;
    }

    if (type === 'PipeWire:Interface:Node' && typeof obj.id === 'number') {
      if (props['node.name'] === captureSinkName) {
        captureSinkId = obj.id;
      } else if (props['media.class'] === 'Stream/Output/Audio') {
        streamNodes.push({ id: obj.id, props });
      }
      continue;
    }

    if (type === 'PipeWire:Interface:Port' && typeof obj.id === 'number') {
      const nodeId = Number(props['node.id']);
      if (!Number.isFinite(nodeId)) continue;
      const rawDir = obj.info?.direction ?? props['port.direction'];
      const direction = typeof rawDir === 'string' ? rawDir.toLowerCase() : '';
      const rawChan = props['audio.channel'];
      const channel = typeof rawChan === 'string' ? rawChan.toUpperCase() : '';
      let list = portsByNode.get(nodeId);
      if (!list) {
        list = [];
        portsByNode.set(nodeId, list);
      }
      list.push({ id: obj.id, direction, channel });
    }
  }

  if (captureSinkId === null) {
    return { captureSinkFound: false, linksToCreate: [], excludedNodes: 0, includedNodes: 0 };
  }

  const sinkInPorts = (portsByNode.get(captureSinkId) ?? []).filter(
    (p) => p.direction === 'input' || p.direction === 'in'
  );
  if (sinkInPorts.length === 0) {
    return { captureSinkFound: false, linksToCreate: [], excludedNodes: 0, includedNodes: 0 };
  }

  const sinkFl = sinkInPorts.find((p) => p.channel === 'FL') ?? sinkInPorts[0]!;
  const sinkFr =
    sinkInPorts.find((p) => p.channel === 'FR') ?? sinkInPorts[1] ?? sinkFl;

  const linksToCreate: PipeWireLinkPair[] = [];
  let excludedNodes = 0;
  let includedNodes = 0;

  const enqueueLink = (outputPortId: number, inputPortId: number) => {
    const key = `${outputPortId}:${inputPortId}`;
    if (existingLinks.has(key)) return;
    existingLinks.add(key);
    linksToCreate.push({ outputPortId, inputPortId });
  };

  for (const node of streamNodes) {
    const props = node.props;
    const clientId = Number(props['client.id']);
    const rawPid = props['application.process.id'] ?? (Number.isFinite(clientId) ? clientPidById.get(clientId) : undefined);
    const pid = Number(rawPid);

    const candidateNames = [
      props['application.name'],
      Number.isFinite(clientId) ? clientNameById.get(clientId) : undefined,
      props['node.name'],
      props['media.name'],
    ].filter((s): s is string => typeof s === 'string' && s.length > 0);

    const nodeName = typeof props['node.name'] === 'string' ? props['node.name'] : '';
    const isExcluded =
      (Number.isFinite(pid) && pid > 0 && excludedPids.has(pid)) ||
      candidateNames.some((n) => /nullmesh/i.test(n)) ||
      nodeName === captureSinkName ||
      nodeName.startsWith('nullmesh_cap_');

    if (isExcluded) {
      excludedNodes++;
      continue;
    }

    if (includeFilter && (includeFilter.pid !== undefined || includeFilter.appName)) {
      const targetPid = includeFilter.pid;
      const targetName = includeFilter.appName?.trim().toLowerCase() ?? '';
      const matchesPid =
        targetPid !== undefined && Number.isFinite(pid) && pid > 0 && pid === targetPid;
      const matchesName =
        targetName.length > 0 &&
        candidateNames.some((n) => {
          const lower = n.toLowerCase();
          return lower.includes(targetName) || targetName.includes(lower);
        });
      if (!matchesPid && !matchesName) {
        excludedNodes++;
        continue;
      }
    }

    includedNodes++;
    const outPorts = (portsByNode.get(node.id) ?? []).filter(
      (p) => p.direction === 'output' || p.direction === 'out'
    );
    if (outPorts.length === 0) continue;

    if (outPorts.length === 1 || outPorts[0]!.channel === 'MONO') {
      const p = outPorts[0]!;
      enqueueLink(p.id, sinkFl.id);
      if (sinkFr.id !== sinkFl.id) {
        enqueueLink(p.id, sinkFr.id);
      }
      continue;
    }

    let mappedAny = false;
    for (const p of outPorts) {
      if (p.channel === 'FL' || p.channel === 'AUX0') {
        enqueueLink(p.id, sinkFl.id);
        mappedAny = true;
      } else if (p.channel === 'FR' || p.channel === 'AUX1') {
        enqueueLink(p.id, sinkFr.id);
        mappedAny = true;
      }
    }

    if (!mappedAny) {
      enqueueLink(outPorts[0]!.id, sinkFl.id);
      if (outPorts[1] && sinkFr.id !== sinkFl.id) {
        enqueueLink(outPorts[1].id, sinkFr.id);
      }
    }
  }

  return {
    captureSinkFound: true,
    linksToCreate,
    excludedNodes,
    includedNodes,
  };
}

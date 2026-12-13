import http from 'node:http';
import { WebSocketServer, WebSocket, type RawData } from 'ws';
import {
  MAX_ROOM_PEERS,
  isValidPeerId,
  isValidRoomToken,
  type ClientToServerSignal,
  type ServerToClientSignal,
} from '@nullmesh/core';

export interface SignalingServerOptions {
  host?: string;
  port?: number;
  maxPeersPerRoom?: number;
  maxPayloadBytes?: number;
  heartbeatMs?: number;
}

export interface SignalingMetrics {
  activeRooms: number;
  activePeers: number;
}

export interface NullMeshSignalingServer {
  readonly port: number;
  readonly host: string;
  readonly url: string;
  getMetrics(): SignalingMetrics;
  destroy(): Promise<void>;
}

interface AttachedClient {
  socket: WebSocket;
  roomToken: string | null;
  peerId: string | null;
  alive: boolean;
}

/**
 * Stateless, RAM-only, zero-log WebSocket rendezvous server.
 *
 * Security & Zero-Trace guarantees:
 *  - Performs ZERO disk writes and ZERO console/file logging of client IPs,
 *    headers, room tokens, peer IDs, or encrypted signaling envelopes.
 *  - Only observes opaque 64-hex SHA-256 `roomToken` hashes and `peerId` strings.
 *  - Enforces a strict 6-peer cap per room (`room-full` on 7th joiner).
 *  - Immediately deletes peer and empty room entries from RAM on disconnect.
 */
export async function createSignalingServer(
  options: SignalingServerOptions = {}
): Promise<NullMeshSignalingServer> {
  const host = options.host ?? '127.0.0.1';
  const requestedPort = options.port ?? 0;
  const maxPeersPerRoom = Math.max(
    2,
    Math.min(MAX_ROOM_PEERS, options.maxPeersPerRoom ?? MAX_ROOM_PEERS)
  );
  const maxPayloadBytes = options.maxPayloadBytes ?? 65536;
  const heartbeatMs = options.heartbeatMs ?? 15000;

  // Strictly RAM-only maps: roomToken -> (peerId -> WebSocket)
  const rooms = new Map<string, Map<string, WebSocket>>();
  const clients = new Map<WebSocket, AttachedClient>();

  const httpServer = http.createServer((_req, res) => {
    res.writeHead(200, {
      'content-type': 'application/json',
      'cache-control': 'no-store',
    });
    res.end(
      JSON.stringify({
        service: 'nullmesh-signaling',
        ephemeral: true,
        logging: false,
        maxPeersPerRoom,
      })
    );
  });

  const wss = new WebSocketServer({
    server: httpServer,
    maxPayload: maxPayloadBytes,
    perMessageDeflate: false,
  });

  function sendJson(ws: WebSocket, msg: ServerToClientSignal): void {
    if (ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(msg));
    }
  }

  function detachClient(ws: WebSocket): void {
    const state = clients.get(ws);
    if (!state) return;
    clients.delete(ws);

    if (!state.roomToken || !state.peerId) return;
    const room = rooms.get(state.roomToken);
    if (!room) return;

    const currentSocket = room.get(state.peerId);
    if (currentSocket === ws) {
      room.delete(state.peerId);
    }

    if (room.size === 0) {
      rooms.delete(state.roomToken);
    } else {
      const leftMsg: ServerToClientSignal = {
        type: 'peer-left',
        peerId: state.peerId,
      };
      for (const peerWs of room.values()) {
        sendJson(peerWs, leftMsg);
      }
    }

    state.roomToken = null;
    state.peerId = null;
  }

  function handleMessage(ws: WebSocket, raw: RawData): void {
    const state = clients.get(ws);
    if (!state) return;

    let parsed: ClientToServerSignal;
    try {
      const text = typeof raw === 'string' ? raw : Buffer.isBuffer(raw) ? raw.toString('utf8') : String(raw);
      parsed = JSON.parse(text) as ClientToServerSignal;
    } catch {
      sendJson(ws, { type: 'error', code: 'BAD_JSON', message: 'Invalid JSON frame' });
      return;
    }

    if (!parsed || typeof parsed !== 'object') {
      sendJson(ws, { type: 'error', code: 'BAD_FRAME', message: 'Malformed frame' });
      return;
    }

    if (parsed.type === 'ping') {
      state.alive = true;
      sendJson(ws, { type: 'pong' });
      return;
    }

    if (parsed.type === 'join') {
      if (state.roomToken !== null) {
        sendJson(ws, { type: 'error', code: 'ALREADY_JOINED', message: 'Already in room' });
        return;
      }
      if (!isValidRoomToken(parsed.roomToken) || !isValidPeerId(parsed.peerId)) {
        sendJson(ws, {
          type: 'error',
          code: 'INVALID_CREDENTIALS',
          message: 'Invalid opaque roomToken or peerId',
        });
        ws.close(1008, 'INVALID_CREDENTIALS');
        return;
      }

      let room = rooms.get(parsed.roomToken);
      if (!room) {
        room = new Map<string, WebSocket>();
        rooms.set(parsed.roomToken, room);
      }

      const existingWs = room.get(parsed.peerId);
      if (existingWs) {
        detachClient(existingWs);
        try {
          existingWs.terminate();
        } catch {
          // ignore
        }
        room = rooms.get(parsed.roomToken);
        if (!room) {
          room = new Map<string, WebSocket>();
          rooms.set(parsed.roomToken, room);
        }
      }

      if (room.size >= maxPeersPerRoom) {
        sendJson(ws, { type: 'room-full', maxPeers: maxPeersPerRoom });
        ws.close(1008, 'ROOM_FULL');
        return;
      }

      const existingPeers = Array.from(room.keys());
      room.set(parsed.peerId, ws);
      state.roomToken = parsed.roomToken;
      state.peerId = parsed.peerId;

      sendJson(ws, {
        type: 'joined',
        peerId: parsed.peerId,
        peers: existingPeers,
        maxPeers: maxPeersPerRoom,
      });

      const joinedNotice: ServerToClientSignal = {
        type: 'peer-joined',
        peerId: parsed.peerId,
      };
      for (const peerId of existingPeers) {
        const peerWs = room.get(peerId);
        if (peerWs) {
          sendJson(peerWs, joinedNotice);
        }
      }
      return;
    }

    if (parsed.type === 'leave') {
      detachClient(ws);
      ws.close(1000, 'LEFT_ROOM');
      return;
    }

    if (parsed.type === 'relay') {
      if (!state.roomToken || !state.peerId) {
        sendJson(ws, { type: 'error', code: 'NOT_JOINED', message: 'Join a room before relaying' });
        return;
      }
      const room = rooms.get(state.roomToken);
      if (!room) return;

      if (!parsed.envelope || typeof parsed.envelope.ciphertext !== 'string') {
        sendJson(ws, { type: 'error', code: 'BAD_ENVELOPE', message: 'Missing encrypted envelope' });
        return;
      }

      const relayMsg: ServerToClientSignal = {
        type: 'relay',
        from: state.peerId,
        envelope: parsed.envelope,
      };

      if (parsed.to === '*') {
        for (const [peerId, peerWs] of room.entries()) {
          if (peerId !== state.peerId) {
            sendJson(peerWs, relayMsg);
          }
        }
      } else {
        const target = room.get(parsed.to);
        if (target) {
          sendJson(target, relayMsg);
        }
      }
      return;
    }

    sendJson(ws, { type: 'error', code: 'UNKNOWN_TYPE', message: 'Unsupported message type' });
  }

  wss.on('connection', (ws) => {
    const clientState: AttachedClient = {
      socket: ws,
      roomToken: null,
      peerId: null,
      alive: true,
    };
    clients.set(ws, clientState);

    ws.on('pong', () => {
      clientState.alive = true;
    });

    ws.on('message', (data) => {
      handleMessage(ws, data);
    });

    ws.on('close', () => {
      detachClient(ws);
    });

    ws.on('error', () => {
      detachClient(ws);
    });
  });

  const heartbeatTimer = setInterval(() => {
    for (const [ws, state] of clients.entries()) {
      if (!state.alive) {
        detachClient(ws);
        ws.terminate();
        continue;
      }
      state.alive = false;
      if (ws.readyState === WebSocket.OPEN) {
        ws.ping();
      }
    }
  }, heartbeatMs);
  heartbeatTimer.unref();

  await new Promise<void>((resolve, reject) => {
    const onError = (err: Error) => {
      httpServer.off('error', onError);
      reject(err);
    };
    httpServer.once('error', onError);
    httpServer.listen(requestedPort, host, () => {
      httpServer.off('error', onError);
      resolve();
    });
  });

  const addr = httpServer.address();
  const actualPort = typeof addr === 'object' && addr ? addr.port : requestedPort;

  return {
    port: actualPort,
    host,
    url: `ws://${host}:${actualPort}`,
    getMetrics(): SignalingMetrics {
      let activePeers = 0;
      for (const room of rooms.values()) {
        activePeers += room.size;
      }
      return {
        activeRooms: rooms.size,
        activePeers,
      };
    },
    async destroy(): Promise<void> {
      clearInterval(heartbeatTimer);
      for (const ws of clients.keys()) {
        try {
          ws.terminate();
        } catch {
          // ignore
        }
      }
      clients.clear();
      rooms.clear();

      await new Promise<void>((resolve) => {
        wss.close(() => {
          httpServer.close(() => resolve());
        });
      });
    },
  };
}

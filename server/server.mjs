import { createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync } from 'node:fs';
import { dirname, isAbsolute, resolve } from 'node:path';
import { createServer as createHttpServer } from 'node:http';
import { fileURLToPath, pathToFileURL } from 'node:url';
import sirv from 'sirv';
import { WebSocketServer } from 'ws';
import { createPresence } from './presence.mjs';

/**
 * EngineCube duel relay server.
 *
 * Responsibilities:
 * - Rooms (create/join by code) and presence for online duels.
 * - Relays the duel protocol between the two players.
 * - Enforces fairness server-side: only the host may send the config and
 *   scrambles, every scramble must match its pre-committed hash, a reveal is
 *   only relayed after BOTH players have committed, and reveals are verified
 *   against their commitments. Violations notify the victim with a
 *   `{type:'cheat'}` duel message instead of relaying the bad data.
 *
 * Transport is plain WebSocket JSON:
 *   client -> server: {kind:'create'|'join'|'relay', ...}
 *   server -> client: {kind:'created'|'joined'|'peerJoined'|'peerLeft'|'relay'|'error', ...}
 */

const ROOM_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const MAX_PAYLOAD = 512 * 1024;
const RATE_WINDOW_MS = 10000;
const RATE_MAX_MESSAGES = 600;
const APP_DIRECTORY = fileURLToPath(new URL('../dist/', import.meta.url));
const APP_ENTRY = new URL('../dist/index.html', import.meta.url);

function notFound(_req, res) {
  res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
  res.end('not found');
}

function sha256Hex(input) {
  return createHash('sha256').update(input, 'utf8').digest('hex');
}

const r4 = (n) => Math.round(n * 10000) / 10000;
const r2 = (n) => Math.round(n * 100) / 100;

/** Mirrors serializeMetrics() in src/engine/anticheat.ts — keep in sync. */
function serializeMetrics(metrics) {
  if (!metrics || typeof metrics !== 'object' || metrics.samples === 0) return 'cam=0';
  const parts = [
    'cam=1',
    `cov=${r4(Number(metrics.coverage) || 0)}`,
    `gap=${Math.round(Number(metrics.longestStillGapMs) || 0)}`,
    `n=${metrics.samples}`,
    `dark=${r4(Number(metrics.darkRatio) || 0)}`,
    `drop=${metrics.droppedFrames}`,
  ];
  if (metrics.frameHash) parts.push(`fh=${metrics.frameHash}`);
  if (metrics.lumaStd != null) parts.push(`ls=${r2(Number(metrics.lumaStd))}`);
  if (metrics.staticRatio != null) parts.push(`st=${r4(Number(metrics.staticRatio))}`);
  if (metrics.livenessPassed != null) parts.push(`live=${metrics.livenessPassed ? 1 : 0}`);
  return parts.join('|');
}

/** Mirrors commitmentInput() in src/net/protocol.ts — keep in sync. */
function commitmentFor(round, reveal) {
  return sha256Hex(
    [
      'duel-commit',
      round,
      reveal.timeMs,
      reveal.penalty,
      serializeMetrics(reveal.metrics ?? null),
      reveal.salt,
    ].join('|')
  );
}

/** Mirrors scrambleCommitment() in src/net/protocol.ts — keep in sync. */
function scrambleHashFor(scramble, salt) {
  return sha256Hex(['duel-scramble', scramble, salt].join('|'));
}

function isCommitmentHash(value) {
  return typeof value === 'string' && /^([0-9a-f]{64}|fnv:[0-9a-f]{16})$/.test(value);
}

function validReveal(reveal) {
  if (!reveal || typeof reveal !== 'object') return false;
  if (!Number.isFinite(reveal.timeMs) || reveal.timeMs < 10 || reveal.timeMs > 3600000) return false;
  if (!['OK', '+2', 'DNF'].includes(reveal.penalty)) return false;
  if (typeof reveal.salt !== 'string' || reveal.salt.length === 0 || reveal.salt.length > 128) return false;
  const m = reveal.metrics;
  if (m != null) {
    if (typeof m !== 'object') return false;
    if (!Number.isFinite(m.coverage) || m.coverage < 0 || m.coverage > 1) return false;
    if (!Number.isFinite(m.darkRatio) || m.darkRatio < 0 || m.darkRatio > 1) return false;
    if (!Number.isInteger(m.samples) || m.samples < 0 || m.samples > 40000) return false;
    if (!Number.isInteger(m.droppedFrames) || m.droppedFrames < 0 || m.droppedFrames > 40000) return false;
    if (!Number.isFinite(m.longestStillGapMs) || m.longestStillGapMs < 0 || m.longestStillGapMs > 3600000) return false;
    if (m.frameHash != null && (typeof m.frameHash !== 'string' || !/^[0-9a-f]{16}$/.test(m.frameHash))) return false;
    if (m.lumaStd != null && (!Number.isFinite(m.lumaStd) || m.lumaStd < 0 || m.lumaStd > 128)) return false;
    if (m.staticRatio != null && (!Number.isFinite(m.staticRatio) || m.staticRatio < 0 || m.staticRatio > 1)) return false;
    if (m.livenessPassed != null && typeof m.livenessPassed !== 'boolean') return false;
  }
  return true;
}

function randomRoomCode(taken) {
  for (let attempt = 0; attempt < 50; attempt++) {
    const bytes = randomBytes(6);
    let code = '';
    for (const b of bytes) code += ROOM_ALPHABET[b % ROOM_ALPHABET.length];
    if (!taken.has(code)) return code;
  }
  return null;
}

function cleanName(name) {
  return typeof name === 'string' ? name.trim().slice(0, 24) : '';
}

export async function startServer(port = Number(process.env.PORT) || 8787, options = {}) {
  const rooms = new Map();
  const hasApp = existsSync(APP_ENTRY);
  if (!hasApp && process.env.VITE_SAME_ORIGIN_RELAY === 'true') {
    throw new Error('The production app is missing. Run npm run build before starting the server.');
  }
  const serveApp = hasApp ? sirv(APP_DIRECTORY, {
    etag: true,
    maxAge: 0,
    onNoMatch: notFound,
    setHeaders(res, pathname) {
      if (pathname.startsWith('/assets/')) {
        res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
      }
    },
  }) : notFound;

  const { accountDb, accountUrl, accountToken, creatorUsername, secure = process.env.NODE_ENV === 'production' } = options;
  let accounts;
  let ranked;
  if (accountDb || accountUrl) {
    const { openAccounts } = await import('./accounts.mjs');
    const { createRanked } = await import('./ranked.mjs');
    accounts = await openAccounts({ accountDb, accountUrl, accountToken, creatorUsername, secure });
    ranked = createRanked(accounts, secure);
  }
  const presence = createPresence(accounts, secure);

  function readStats() {
    const { users, sessions, guests } = presence.snapshot();
    const { queued, matches } = ranked?.activity() ?? { queued: [], matches: [] };
    const queueCounts = { ranked: 0, unranked: 0 };
    for (const { id, username, mode } of queued) {
      queueCounts[mode]++;
      users.set(id, { username, status: mode === 'ranked' ? 'Ranked queue' : 'Unranked queue' });
    }
    const games = matches.map(({ id, mode, status, players }) => {
      for (const player of players) {
        users.set(player.id, { username: player.username, status: `${mode[0].toUpperCase()}${mode.slice(1)} duel` });
      }
      return { id, mode, status, players: players.map(({ username }) => username) };
    });
    for (const room of rooms.values()) {
      if (!room.guest || room.phase !== 'rounds' || (room.reveals?.host && room.reveals?.guest)) continue;
      const players = [room.host, room.guest].map((client, index) => {
        const account = sessions.get(client.session);
        if (!account) return client.name || `Guest ${index + 1}`;
        users.set(account.id, { username: account.username, status: 'Casual duel' });
        return account.username;
      });
      games.push({ id: room.statsId, mode: 'casual', status: `Round ${room.currentRound}`, players });
    }
    return {
      online: users.size + guests,
      guests,
      players: [...users.values()].sort((a, b) => a.username.localeCompare(b.username)),
      queued: queueCounts,
      games,
    };
  }

  const httpServer = createHttpServer((req, res) => {
    const path = req.url.split('?')[0];
    if (path === '/api/account' || path.startsWith('/api/account/')) {
      if (!accounts) {
        res.writeHead(503, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
        res.end(JSON.stringify({ error: 'Account play is unavailable right now. You can still join a casual duel.' }));
        return;
      }
      void accounts.handle(req, res, path, readStats).catch((err) => {
        console.error('Account request failed:', err.message);
        if (!res.headersSent) res.writeHead(500, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
        res.end(JSON.stringify({ error: 'Account request failed.' }));
      });
      return;
    }
    if (req.url === '/health' && req.method === 'GET') {
      res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
      res.end(JSON.stringify({ ok: true, rooms: rooms.size }));
      return;
    }
    if (req.method === 'GET' || req.method === 'HEAD') return serveApp(req, res);
    notFound(req, res);
  });

  const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_PAYLOAD });
  httpServer.on('upgrade', (req, socket, head) => {
    if (req.url === '/ranked' && ranked) return ranked.upgrade(req, socket, head);
    if (req.url.startsWith('/presence?')) {
      const browser = new URLSearchParams(req.url.slice('/presence?'.length)).get('browser');
      return presence.upgrade(req, socket, head, browser);
    }
    if (req.url !== '/ws') {
      socket.destroy();
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws, req));
  });

  const send = (client, payload) => {
    if (client.ws.readyState === 1) client.ws.send(JSON.stringify(payload));
  };
  const sendError = (client, message) => send(client, { kind: 'error', message });
  const relayToPeer = (client, msg) => {
    const peer = client.room?.[client.role === 'host' ? 'guest' : 'host'];
    if (peer) send(peer, { kind: 'relay', msg });
  };
  const cheatNotify = (offender, reason) => {
    const peer = offender.room?.[offender.role === 'host' ? 'guest' : 'host'];
    if (peer) send(peer, { kind: 'relay', msg: { type: 'cheat', reason } });
    sendError(offender, reason);
  };

  function handleRelay(client, msg) {
    const room = client.room;
    if (!room) return sendError(client, 'You are not in a room.');
    if (!msg || typeof msg !== 'object' || typeof msg.type !== 'string') {
      return sendError(client, 'Malformed message.');
    }

    switch (msg.type) {
      case 'config': {
        if (client.role !== 'host') return sendError(client, 'Only the host sends the match config.');
        const { winsNeeded, scrambleHashes } = msg;
        if (!Number.isInteger(winsNeeded) || winsNeeded < 1 || winsNeeded > 25) {
          return sendError(client, 'Invalid winsNeeded.');
        }
        if (
          !Array.isArray(scrambleHashes) ||
          scrambleHashes.length !== winsNeeded * 2 - 1 ||
          !scrambleHashes.every(isCommitmentHash)
        ) {
          return sendError(client, 'Invalid scramble commitments.');
        }
        room.config = {
          puzzle: String(msg.puzzle ?? '').slice(0, 32),
          winsNeeded,
          scrambleHashes,
        };
        room.phase = 'config';
        return relayToPeer(client, msg);
      }
      case 'round': {
        if (client.role !== 'host') return sendError(client, 'Only the host sends scrambles.');
        if (!room.config) return sendError(client, 'No match config yet.');
        const { round, scramble, salt } = msg;
        if (!Number.isInteger(round) || typeof scramble !== 'string' || typeof salt !== 'string') {
          return sendError(client, 'Malformed round message.');
        }
        const expected = room.config.scrambleHashes[round - 1];
        if (!expected || scrambleHashFor(scramble, salt) !== expected) {
          return cheatNotify(client, 'Scramble commitment mismatch — host sent a different scramble than committed.');
        }
        room.phase = 'rounds';
        room.currentRound = round;
        room.commits = { host: null, guest: null };
        room.reveals = { host: null, guest: null };
        return relayToPeer(client, msg);
      }
      case 'commit': {
        if (!room.commits || room.currentRound !== msg.round) {
          return sendError(client, 'No active round for that commit.');
        }
        if (!isCommitmentHash(msg.commitment)) return sendError(client, 'Invalid commitment.');
        room.commits[client.role] = msg.commitment;
        return relayToPeer(client, msg);
      }
      case 'reveal': {
        if (!room.commits || room.currentRound !== msg.round) {
          return sendError(client, 'No active round for that reveal.');
        }
        if (!room.commits.host || !room.commits.guest || !room.commits[client.role]) {
          return sendError(client, 'Both commitments are required before any reveal.');
        }
        if (!validReveal(msg.reveal)) {
          return cheatNotify(client, 'Invalid reveal data.');
        }
        if (commitmentFor(msg.round, msg.reveal) !== room.commits[client.role]) {
          return cheatNotify(client, 'Commitment mismatch — revealed result does not match the locked-in commitment.');
        }
        room.reveals[client.role] = msg.reveal;
        return relayToPeer(client, msg);
      }
      case 'cheat':
        return sendError(client, 'Clients may not send cheat messages.');
      case 'bye':
        room.phase = 'lobby';
        return relayToPeer(client, msg);
      default:
        // hello, ready and any informational messages relay as-is.
        return relayToPeer(client, msg);
    }
  }

  wss.on('connection', (ws, req) => {
    const client = {
      ws,
      role: null,
      room: null,
      name: '',
      session: accounts?.getSessionHash(req),
      isAlive: true,
      rateCount: 0,
      rateWindowStart: Date.now(),
    };
    ws._engineClient = client;
    ws.on('pong', () => {
      client.isAlive = true;
    });
    ws.on('message', (data) => {
      const now = Date.now();
      if (now - client.rateWindowStart > RATE_WINDOW_MS) {
        client.rateWindowStart = now;
        client.rateCount = 0;
      }
      if (++client.rateCount > RATE_MAX_MESSAGES) {
        sendError(client, 'Rate limit exceeded.');
        return;
      }
      let payload;
      try {
        payload = JSON.parse(data.toString());
      } catch {
        return sendError(client, 'Malformed JSON.');
      }
      if (!payload || typeof payload !== 'object' || typeof payload.kind !== 'string') {
        return sendError(client, 'Malformed message.');
      }

      if (payload.kind === 'create') {
        if (client.room) return sendError(client, 'Already in a room.');
        const code = randomRoomCode(rooms);
        if (!code) return sendError(client, 'Could not allocate a room code.');
        client.role = 'host';
        client.name = cleanName(payload.name);
        const room = {
          code,
          statsId: randomBytes(8).toString('hex'),
          host: client,
          guest: null,
          phase: 'lobby',
          config: null,
          currentRound: 0,
          commits: null,
          reveals: null,
          createdAt: now,
        };
        client.room = room;
        rooms.set(code, room);
        return send(client, { kind: 'created', roomCode: code, role: 'host' });
      }

      if (payload.kind === 'join') {
        if (client.room) return sendError(client, 'Already in a room.');
        const code = String(payload.roomCode ?? '').trim().toUpperCase();
        const room = rooms.get(code);
        if (!room || room.guest) return sendError(client, 'Room not found or already full.');
        client.role = 'guest';
        client.name = cleanName(payload.name);
        client.room = room;
        room.guest = client;
        send(client, { kind: 'joined', roomCode: code, role: 'guest' });
        send(room.host, { kind: 'peerJoined' });
        return send(client, { kind: 'peerJoined' });
      }

      if (payload.kind === 'relay') {
        return handleRelay(client, payload.msg);
      }

      return sendError(client, 'Unknown message kind.');
    });

    ws.on('close', () => {
      const room = client.room;
      if (!room) return;
      rooms.delete(room.code);
      const peer = room[client.role === 'host' ? 'guest' : 'host'];
      if (peer) send(peer, { kind: 'peerLeft' });
      client.room = null;
    });
  });

  const heartbeat = setInterval(() => {
    for (const ws of wss.clients) {
      const client = ws._engineClient;
      if (client && !client.isAlive) {
        ws.terminate();
        continue;
      }
      if (client) client.isAlive = false;
      ws.ping();
    }
  }, 30000);
  heartbeat.unref?.();

  await new Promise((resolve, reject) => {
    httpServer.once('error', reject);
    httpServer.listen(port, '0.0.0.0', () => {
      httpServer.off('error', reject);
      resolve();
    });
  });
  const actualPort = httpServer.address().port;

  return {
    httpServer,
    wss,
    port: actualPort,
    rooms,
    async close() {
      clearInterval(heartbeat);
      for (const ws of wss.clients) ws.terminate();
      await new Promise((resolve) => wss.close(resolve));
      await ranked?.close();
      await presence.close();
      await new Promise((resolve) => httpServer.close(resolve));
      await accounts?.close();
    },
  };
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  const secure = process.env.NODE_ENV === 'production';
  const accountUrl = process.env.TURSO_DATABASE_URL;
  const accountToken = process.env.TURSO_AUTH_TOKEN;
  const accountDb = accountUrl ? undefined :
    process.env.ENGINECUBE_ACCOUNT_DB || (secure ? undefined : resolve('.data/enginecube.sqlite'));
  if (accountDb) {
    if (!isAbsolute(accountDb)) throw new Error('ENGINECUBE_ACCOUNT_DB must be an absolute file path.');
    // A production path must point into an existing persistent mount.
    if (!secure) mkdirSync(dirname(accountDb), { recursive: true });
  }
  const creatorUsername = process.env.ENGINECUBE_CREATOR_USERNAME;
  const server = await startServer(undefined, { accountDb, accountUrl, accountToken, creatorUsername, secure });
  console.log(`EngineCube listening on port ${server.port}`);
  process.once('SIGTERM', () => void server.close());
}

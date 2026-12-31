import { randomInt, randomUUID } from 'node:crypto';
import { WebSocketServer } from 'ws';
import { sameOrigin } from './accounts.mjs';

const DIRECTIONS = ['left', 'right', 'up', 'down'];
const MAX_RATING_GAP = 50;
const MAX_QUEUE_SIZE = 5000;
const INVITATION_MS = 60000;
const AXES = [['R', 'L'], ['U', 'D'], ['F', 'B']];
const MOVES = ['', "'", '2'];
const MAX_START_DELAY_MS = 45000;
const MAX_SOLVE_MS = 300000;
const LIVENESS_MS = 120000;

function scramble3x3() {
  const moves = [];
  let previousAxis = -1;
  for (let i = 0; i < 20; i++) {
    let axis = randomInt(previousAxis < 0 ? 3 : 2);
    if (previousAxis >= 0 && axis >= previousAxis) axis++;
    moves.push(AXES[axis][randomInt(2)] + MOVES[randomInt(3)]);
    previousAxis = axis;
  }
  return moves.join(' ');
}

function cameraAccepted(metrics, elapsedMs) {
  if (!metrics || typeof metrics !== 'object') return false;
  const { samples, durationMs, coverage, darkRatio, droppedFrames, longestStillGapMs,
    livenessPassed, staticRatio, lumaStd, frameHash } = metrics;
  const inRange = (value, low, high) => Number.isFinite(value) && value >= low && value <= high;
  const tolerance = Math.min(1250, 400 + elapsedMs * 0.05);
  return (
    livenessPassed === true &&
    typeof frameHash === 'string' && /^[0-9a-f]{16}$/.test(frameHash) &&
    inRange(durationMs, Math.max(0, elapsedMs - tolerance), elapsedMs + tolerance) &&
    Number.isInteger(samples) && inRange(samples, Math.max(8, durationMs / 180), durationMs / 65 + 2) &&
    Number.isInteger(droppedFrames) && inRange(droppedFrames, 0, Math.max(1, samples * 0.15)) &&
    inRange(coverage, 0.15, 1) && inRange(darkRatio, 0, 0.15) &&
    inRange(staticRatio, 0, 0.65) && inRange(lumaStd, 0.35, 128) &&
    inRange(longestStillGapMs, 0, Math.min(durationMs + 150, 5000))
  );
}

export function createRanked(accounts, secure) {
  const queues = { ranked: new Map(), unranked: new Map() };
  const matches = new Set();
  const active = new Map();
  const online = new Map();
  const invitations = new Map();
  const wss = new WebSocketServer({ noServer: true, maxPayload: 4096 });
  const send = (player, msg) => {
    if (player.ws.readyState === 1) player.ws.send(JSON.stringify(msg));
  };
  const error = (player, message) => send(player, { type: 'error', message });

  function removeFromQueue(player) {
    if (!player.queue) return;
    player.queue.delete(player.id);
    player.queue = null;
    active.delete(player.id);
  }

  function closeMatch(match, message) {
    if (!matches.delete(match)) return;
    clearTimeout(match.timer);
    for (const player of match.players) {
      active.delete(player.id);
      player.match = null;
      if (message) send(player, { type: 'cancelled', message });
    }
  }

  function setDeadline(match, ms, message) {
    clearTimeout(match.timer);
    match.timer = setTimeout(() => closeMatch(match, message), ms);
    match.timer.unref();
  }

  async function enqueue(player, account, mode) {
    if (active.has(player.id) || invitations.has(player.id)) {
      return error(player, 'Your account is already searching, playing, or handling an invitation.');
    }
    active.set(player.id, player);
    player.rating = account.rating;
    const queue = queues[mode];
    let opponent;
    for (const candidate of queue.values()) {
      if (candidate.ws.readyState !== 1) {
        removeFromQueue(candidate);
        continue;
      }
      if (mode === 'ranked' && Math.abs(candidate.rating - player.rating) > MAX_RATING_GAP) continue;
      const opponentAccount = await accounts.authenticate(candidate.sessionHash);
      if (player.ws.readyState !== 1 || active.get(player.id) !== player) return;
      if (queue.get(candidate.id) !== candidate || candidate.ws.readyState !== 1) continue;
      if (!opponentAccount) {
        removeFromQueue(candidate);
        candidate.ws.close(1008, 'Sign in again');
        continue;
      }
      opponent = candidate;
      break;
    }

    if (!opponent && queue.size >= MAX_QUEUE_SIZE) {
      active.delete(player.id);
      return error(player, 'The match queue is full. Try again later.');
    }
    send(player, { type: 'queued', mode, rating: player.rating });
    if (!opponent) {
      queue.set(player.id, player);
      player.queue = queue;
      return;
    }

    removeFromQueue(opponent);
    startMatch(opponent, player, mode, performance.now());
  }

  function closeInvitation(invitation, message) {
    if (invitations.get(invitation.from.id) !== invitation) return;
    clearTimeout(invitation.timer);
    for (const participant of [invitation.from, invitation.to]) {
      invitations.delete(participant.id);
      if (message) send(participant, { type: 'invitationClosed', id: invitation.id, message });
    }
  }

  async function invite(player, username, now) {
    if (typeof username !== 'string' || !/^[a-z0-9_]{3,20}$/i.test(username.trim())) {
      return error(player, 'Enter the other player’s username.');
    }
    const key = username.trim().toLowerCase();
    if (key === player.username.toLowerCase()) return error(player, 'Choose another player.');
    if (active.has(player.id) || invitations.has(player.id)) return error(player, 'Finish your current activity first.');
    if (now - player.lastInvitationAt < 3000) return error(player, 'Wait a moment before sending another challenge.');
    const available = (candidate) => candidate.ws.readyState === 1 && !active.has(candidate.id) && !invitations.has(candidate.id);
    let opponent;
    for (const candidate of [...(online.get(key) ?? [])].reverse()) {
      if (!available(candidate)) continue;
      if (await accounts.authenticate(candidate.sessionHash) && available(candidate)) {
        opponent = candidate;
        break;
      }
    }
    if (player.ws.readyState !== 1) return;
    if (!available(player)) return error(player, 'Finish your current activity first.');
    if (!opponent) return error(player, 'That player needs to be signed in and available on the Ranked tab.');

    player.lastInvitationAt = now;
    const invitation = { id: randomUUID(), from: player, to: opponent, timer: null };
    invitations.set(player.id, invitation);
    invitations.set(opponent.id, invitation);
    invitation.timer = setTimeout(() => closeInvitation(invitation, 'The challenge expired.'), INVITATION_MS);
    invitation.timer.unref();
    send(player, { type: 'invitationSent', id: invitation.id, username: opponent.username });
    send(opponent, { type: 'invited', id: invitation.id, username: player.username });
  }

  async function respondToInvitation(player, msg) {
    const invitation = invitations.get(player.id);
    if (!invitation || invitation.id !== msg.id) return error(player, 'That challenge is no longer available.');
    if (msg.type === 'cancelInvitation' && invitation.from === player) {
      return closeInvitation(invitation, 'Challenge cancelled.');
    }
    if (invitation.to !== player) return error(player, 'Only the invited player can respond.');
    if (msg.type === 'declineInvitation') return closeInvitation(invitation, 'Challenge declined.');
    if (msg.type !== 'acceptInvitation') return error(player, 'That invitation action is unavailable.');
    const { from } = invitation;
    const challengerAccount = await accounts.authenticate(from.sessionHash);
    if (invitations.get(player.id) !== invitation) return;
    if (player.ws.readyState !== 1 || from.ws.readyState !== 1 || !challengerAccount) {
      return closeInvitation(invitation, 'The challenger is no longer available.');
    }
    closeInvitation(invitation);
    startMatch(from, player, 'friendly', performance.now());
  }

  function showScramble(match, now) {
    match.startBy = now + MAX_START_DELAY_MS;
    if (match.ranked) {
      for (const player of match.players) match.startBy = Math.min(match.startBy, player.passedAt + LIVENESS_MS);
    }
    const startInMs = Math.max(0, Math.floor(match.startBy - now));
    const scramble = scramble3x3();
    setDeadline(match, startInMs, 'The start window expired. Elo was unchanged.');
    for (const participant of match.players) send(participant, { type: 'scramble', scramble, startInMs });
  }

  function scheduleSolveDeadline(match) {
    if (match.players.some((player) => player.startedAt === null)) return;
    const unfinished = match.players.filter((player) => player.finishedMs === null);
    const deadline = Math.min(...unfinished.map((player) => player.startedAt + MAX_SOLVE_MS));
    setDeadline(match, deadline - performance.now(), 'The solve expired. Elo was unchanged.');
  }

  function startMatch(first, second, mode, now) {
    const ranked = mode === 'ranked';
    const match = { id: randomUUID(), players: [first, second], mode, ranked, timer: null, startBy: null, settlement: null };
    matches.add(match);
    match.players.forEach((participant, i) => {
      active.set(participant.id, participant);
      participant.match = match;
      participant.passedAt = null;
      participant.startedAt = null;
      participant.finishedMs = null;
      const opponent = match.players[1 - i];
      if (!ranked) return send(participant, {
        type: mode === 'unranked' ? 'unrankedMatch' : 'friendlyMatch',
        opponent: opponent.username,
      });
      participant.direction = DIRECTIONS[randomInt(DIRECTIONS.length)];
      send(participant, {
        type: 'challenged',
        direction: participant.direction,
        opponent: opponent.username,
        opponentRating: opponent.rating,
      });
    });
    if (ranked) setDeadline(match, 90000, 'Both players must pass the camera check before the match expires.');
    else showScramble(match, now);
  }

  async function complete(match) {
    clearTimeout(match.timer);
    const [first, second] = match.players;
    const firstScore = first.finishedMs === second.finishedMs ? 0.5 : Number(first.finishedMs < second.finishedMs);
    try {
      const updated = match.ranked
        ? await accounts.rateMatch(match.id, first.id, second.id, firstScore)
        : await Promise.all([accounts.profile(first.id), accounts.profile(second.id)]);
      closeMatch(match);
      [first, second].forEach((player, i) => send(player, {
        type: 'result',
        ranked: match.ranked,
        ratingDelta: match.ranked ? updated[i].rating - player.rating : 0,
        account: updated[i],
        opponent: updated[1 - i],
        timeMs: player.finishedMs,
        opponentTimeMs: match.players[1 - i].finishedMs,
      }));
    } catch (err) {
      console.error('Unable to save ranked result:', err.message);
      closeMatch(match, 'The rating update could not be saved.');
    }
  }

  function handle(player, msg, now, account) {
    if (msg.type === 'queue') return enqueue(player, account, 'ranked');
    if (msg.type === 'queueUnranked') return enqueue(player, account, 'unranked');
    if (msg.type === 'invite') return invite(player, msg.username, now);
    if (['acceptInvitation', 'declineInvitation', 'cancelInvitation'].includes(msg.type)) {
      return respondToInvitation(player, msg);
    }

    const match = player.match;
    if (match?.settlement) return;
    if (msg.type === 'switchUnranked') {
      if (match && (!match.ranked || player.startedAt !== null)) {
        return error(player, 'Leave the current match first.');
      }
      if (match) closeMatch(match, 'A player switched to unranked. Elo was unchanged.');
      return enqueue(player, account, 'unranked');
    }
    if (msg.type === 'leave') {
      if (match) return closeMatch(match, 'A player left the match. Elo was unchanged.');
      removeFromQueue(player);
      return send(player, { type: 'cancelled', message: 'Search cancelled.' });
    }
    if (!match) return error(player, 'Find a match first.');

    if (msg.type === 'ready' && match.ranked && match.startBy === null) {
      if (msg.direction !== player.direction) return error(player, 'Pass the current camera check.');
      player.passedAt ??= now;
      if (match.players.every((participant) => participant.passedAt !== null)) {
        showScramble(match, performance.now());
      }
      return;
    }

    if (msg.type === 'start' && match.startBy !== null && player.startedAt === null) {
      if (now > match.startBy) {
        return closeMatch(match, 'The start window or camera check expired. Elo was unchanged.');
      }
      player.startedAt = now;
      scheduleSolveDeadline(match);
      return;
    }

    if (msg.type === 'finish' && player.startedAt !== null && player.finishedMs === null) {
      const elapsedMs = Math.round(now - player.startedAt);
      const valid = match.ranked ? elapsedMs >= 2000 && cameraAccepted(msg.metrics, elapsedMs) : elapsedMs >= 10;
      if (!valid || elapsedMs > MAX_SOLVE_MS) {
        return closeMatch(match, match.ranked
          ? 'A solve did not meet ranked timing or camera requirements. Elo was unchanged.'
          : 'A solve was outside the allowed timing window.');
      }
      player.finishedMs = elapsedMs;
      send(player, { type: 'submitted' });
      if (match.players.every((participant) => participant.finishedMs !== null)) match.settlement = complete(match);
      else scheduleSolveDeadline(match);
      return;
    }
    return error(player, 'That action is unavailable at this stage of the match.');
  }

  wss.on('connection', (ws, account, sessionHash) => {
    const player = { ws, id: account.id, username: account.username, sessionHash, queue: null, match: null, lastInvitationAt: -Infinity };
    const usernameKey = player.username.toLowerCase();
    const connections = online.get(usernameKey) ?? new Set();
    connections.add(player);
    online.set(usernameKey, connections);
    let alive = true;
    let count = 0;
    let pending = 0;
    let messages = Promise.resolve();
    let windowStart = performance.now();
    ws.on('pong', () => { alive = true; });
    const heartbeat = setInterval(() => {
      if (!alive) return ws.terminate();
      alive = false;
      ws.ping();
    }, 30000);
    heartbeat.unref();
    ws.on('error', () => ws.terminate());
    ws.on('close', () => {
      clearInterval(heartbeat);
      connections.delete(player);
      if (connections.size === 0) online.delete(usernameKey);
      const invitation = invitations.get(player.id);
      if (invitation && (invitation.from === player || invitation.to === player)) {
        closeInvitation(invitation, 'A player disconnected.');
      }
      removeFromQueue(player);
      if (player.match) {
        if (!player.match.settlement) closeMatch(player.match, 'A player disconnected. Elo was unchanged.');
      } else if (active.get(player.id) === player) {
        active.delete(player.id);
      }
    });
    ws.on('message', (data) => {
      const now = performance.now();
      if (now - windowStart >= 10000) {
        windowStart = now;
        count = 0;
      }
      if (++count > 30 || pending >= 30) return ws.close(1008, 'Rate limit exceeded');
      let msg;
      try {
        msg = JSON.parse(data.toString());
      } catch {
        return error(player, 'Invalid ranked message.');
      }
      if (!msg || typeof msg.type !== 'string') return error(player, 'Invalid ranked message.');
      pending++;
      messages = messages.then(async () => {
        if (ws.readyState !== 1) return;
        const currentAccount = await accounts.authenticate(sessionHash);
        if (ws.readyState !== 1) return;
        if (!currentAccount) return ws.close(1008, 'Sign in again');
        await handle(player, msg, now, currentAccount);
      }).catch(() => {
        ws.close(1011, 'Account storage temporarily unavailable');
      }).finally(() => { pending--; });
    });
  });

  return {
    activity() {
      return {
        queued: Object.entries(queues).flatMap(([mode, queue]) => [...queue.values()].map(({ id, username }) => ({ id, username, mode }))),
        matches: [...matches].map((match) => ({
          id: match.id,
          mode: match.mode,
          status: match.settlement ? 'Saving result' : match.startBy === null ? 'Camera check'
            : match.players.some((player) => player.startedAt !== null) ? 'Solving' : 'Scrambling',
          players: match.players.map(({ id, username }) => ({ id, username })),
        })),
      };
    },
    async upgrade(req, socket, head) {
      const sessionHash = accounts.getSessionHash(req);
      let account;
      try {
        account = sameOrigin(req, secure) && await accounts.authenticate(sessionHash);
      } catch {
        return socket.end('HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\n\r\n');
      }
      if (socket.destroyed) return;
      if (!account) return socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
      wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws, account, sessionHash));
    },
    async close() {
      const awaiting = [];
      for (const match of matches) {
        if (match.settlement) awaiting.push(match.settlement);
        else closeMatch(match);
      }
      for (const ws of wss.clients) ws.terminate();
      await new Promise((resolve) => wss.close(resolve));
      await Promise.allSettled(awaiting);
    },
  };
}

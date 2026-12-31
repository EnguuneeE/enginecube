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
  const queue = new Map();
  const matches = new Set();
  const active = new Set();
  const online = new Map();
  const invitations = new Map();
  const wss = new WebSocketServer({ noServer: true, maxPayload: 4096 });
  const send = (player, msg) => {
    if (player.ws.readyState === 1) player.ws.send(JSON.stringify(msg));
  };
  const error = (player, message) => send(player, { type: 'error', message });

  function removeFromQueue(player) {
    if (queue.get(player.id) !== player) return;
    queue.delete(player.id);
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

  function enqueue(player, account) {
    if (active.has(player.id) || invitations.has(player.id)) {
      return error(player, 'Your account is already searching, playing, or handling an invitation.');
    }
    player.rating = account.rating;
    let opponent;
    for (const candidate of queue.values()) {
      if (candidate.ws.readyState !== 1) {
        removeFromQueue(candidate);
        continue;
      }
      if (Math.abs(candidate.rating - player.rating) > MAX_RATING_GAP) continue;
      if (!accounts.authenticate(candidate.sessionHash)) {
        removeFromQueue(candidate);
        candidate.ws.close(1008, 'Sign in again');
        continue;
      }
      opponent = candidate;
      break;
    }

    if (!opponent && queue.size >= MAX_QUEUE_SIZE) return error(player, 'The ranked queue is full. Try again later.');
    active.add(player.id);
    send(player, { type: 'queued', rating: player.rating });
    if (!opponent) {
      queue.set(player.id, player);
      return;
    }

    queue.delete(opponent.id);
    startMatch(opponent, player, true);
  }

  function closeInvitation(invitation, message) {
    if (invitations.get(invitation.from.id) !== invitation) return;
    clearTimeout(invitation.timer);
    for (const participant of [invitation.from, invitation.to]) {
      invitations.delete(participant.id);
      if (message) send(participant, { type: 'invitationClosed', id: invitation.id, message });
    }
  }

  function invite(player, username, now) {
    if (typeof username !== 'string' || !/^[a-z0-9_]{3,20}$/i.test(username.trim())) {
      return error(player, 'Enter the other player’s username.');
    }
    const key = username.trim().toLowerCase();
    if (key === player.username.toLowerCase()) return error(player, 'Choose another player.');
    if (active.has(player.id) || invitations.has(player.id)) return error(player, 'Finish your current activity first.');
    if (now - player.lastInvitationAt < 3000) return error(player, 'Wait a moment before sending another challenge.');
    const opponent = [...(online.get(key) ?? [])].reverse().find((candidate) =>
      candidate.ws.readyState === 1 && !active.has(candidate.id) && !invitations.has(candidate.id) &&
      accounts.authenticate(candidate.sessionHash)
    );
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

  function respondToInvitation(player, msg, now) {
    const invitation = invitations.get(player.id);
    if (!invitation || invitation.id !== msg.id) return error(player, 'That challenge is no longer available.');
    if (msg.type === 'cancelInvitation' && invitation.from === player) {
      return closeInvitation(invitation, 'Challenge cancelled.');
    }
    if (invitation.to !== player) return error(player, 'Only the invited player can respond.');
    if (msg.type === 'declineInvitation') return closeInvitation(invitation, 'Challenge declined.');
    if (msg.type !== 'acceptInvitation') return error(player, 'That invitation action is unavailable.');
    const { from } = invitation;
    if (from.ws.readyState !== 1 || !accounts.authenticate(from.sessionHash)) {
      return closeInvitation(invitation, 'The challenger is no longer available.');
    }
    closeInvitation(invitation);
    startMatch(from, player, false, now);
  }

  function showScramble(match, now) {
    match.scrambleAt = now;
    const scramble = scramble3x3();
    setDeadline(match, MAX_START_DELAY_MS + MAX_SOLVE_MS, 'The solve expired. Elo was unchanged.');
    for (const participant of match.players) send(participant, { type: 'scramble', scramble });
  }

  function startMatch(first, second, ranked, now) {
    const match = { id: randomUUID(), players: [first, second], ranked, timer: null, scrambleAt: null };
    matches.add(match);
    match.players.forEach((participant, i) => {
      active.add(participant.id);
      participant.match = match;
      participant.passedAt = null;
      participant.startedAt = null;
      participant.finishedMs = null;
      const opponent = match.players[1 - i];
      if (!ranked) return send(participant, { type: 'friendlyMatch', opponent: opponent.username });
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

  function complete(match) {
    const [first, second] = match.players;
    const firstScore = first.finishedMs === second.finishedMs ? 0.5 : Number(first.finishedMs < second.finishedMs);
    try {
      const updated = match.ranked
        ? accounts.rateMatch(match.id, first.id, second.id, firstScore)
        : [accounts.profile(first.id), accounts.profile(second.id)];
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
    if (msg.type === 'queue') return enqueue(player, account);
    if (msg.type === 'invite') return invite(player, msg.username, now);
    if (['acceptInvitation', 'declineInvitation', 'cancelInvitation'].includes(msg.type)) {
      return respondToInvitation(player, msg, now);
    }

    const match = player.match;
    if (msg.type === 'leave') {
      if (match) return closeMatch(match, 'A player left the match. Elo was unchanged.');
      removeFromQueue(player);
      return send(player, { type: 'cancelled', message: 'Search cancelled.' });
    }
    if (!match) return error(player, 'Find a match first.');

    if (msg.type === 'ready' && match.ranked && match.scrambleAt === null) {
      if (msg.direction !== player.direction) return error(player, 'Pass the current camera check.');
      player.passedAt ??= now;
      if (match.players.every((participant) => participant.passedAt !== null)) {
        showScramble(match, now);
      }
      return;
    }

    if (msg.type === 'start' && match.scrambleAt !== null && player.startedAt === null) {
      if (now - match.scrambleAt > MAX_START_DELAY_MS || (match.ranked && now - player.passedAt > LIVENESS_MS)) {
        return closeMatch(match, 'The start window or camera check expired. Elo was unchanged.');
      }
      player.startedAt = now;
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
      if (match.players.every((participant) => participant.finishedMs !== null)) complete(match);
      return;
    }
    return error(player, 'That action is unavailable at this stage of the match.');
  }

  wss.on('connection', (ws, account, sessionHash) => {
    const player = { ws, id: account.id, username: account.username, sessionHash, match: null, lastInvitationAt: -Infinity };
    const usernameKey = player.username.toLowerCase();
    const connections = online.get(usernameKey) ?? new Set();
    connections.add(player);
    online.set(usernameKey, connections);
    let alive = true;
    let count = 0;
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
      if (player.match) closeMatch(player.match, 'A player disconnected. Elo was unchanged.');
    });
    ws.on('message', (data) => {
      const now = performance.now();
      if (now - windowStart >= 10000) {
        windowStart = now;
        count = 0;
      }
      if (++count > 30) return ws.close(1008, 'Rate limit exceeded');
      const currentAccount = accounts.authenticate(sessionHash);
      if (!currentAccount) return ws.close(1008, 'Sign in again');
      let msg;
      try {
        msg = JSON.parse(data.toString());
      } catch {
        return error(player, 'Invalid ranked message.');
      }
      if (!msg || typeof msg.type !== 'string') return error(player, 'Invalid ranked message.');
      handle(player, msg, now, currentAccount);
    });
  });

  return {
    upgrade(req, socket, head) {
      const sessionHash = accounts.getSessionHash(req);
      const account = sameOrigin(req, secure) && accounts.authenticate(sessionHash);
      if (!account) return socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
      wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws, account, sessionHash));
    },
    async close() {
      for (const match of matches) closeMatch(match);
      for (const ws of wss.clients) ws.terminate();
      await new Promise((resolve) => wss.close(resolve));
    },
  };
}

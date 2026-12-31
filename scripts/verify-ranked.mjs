import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, readdirSync, rmdirSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as delay } from 'node:timers/promises';
import WebSocket from 'ws';
import { startServer } from '../server/server.mjs';

const directory = mkdtempSync(join(tmpdir(), 'enginecube-ranked-'));
const accountDb = join(directory, 'accounts.sqlite');
const password = 'ranked integration fixture';
let server;
let origin;
let db;
const clients = new Set();

async function restart(creatorUsername) {
  if (server) await server.close();
  server = await startServer(0, { accountDb, creatorUsername, secure: false });
  origin = 'http://127.0.0.1:' + server.port;
}

async function account(path = '', { username, cookie, post = Boolean(path) } = {}) {
  const response = await fetch(origin + '/api/account' + path, {
    method: post ? 'POST' : 'GET',
    headers: {
      Origin: origin,
      ...(cookie ? { Cookie: cookie } : {}),
      ...(username ? { 'Content-Type': 'application/json' } : {}),
    },
    body: username ? JSON.stringify({ username, password }) : undefined,
  });
  return { status: response.status, data: await response.json(), cookie: response.headers.get('set-cookie') };
}

async function connect(cookie, path = '/ranked') {
  const key = path === '/ws' ? 'kind' : 'type';
  const ws = new WebSocket(origin.replace('http:', 'ws:') + path, {
    origin,
    headers: cookie ? { Cookie: cookie } : {},
    handshakeTimeout: 3000,
  });
  clients.add(ws);
  ws.once('close', () => clients.delete(ws));
  const inbox = [];
  const waiters = new Map();
  ws.on('message', (payload) => {
    const message = JSON.parse(payload);
    const waiter = waiters.get(message[key]);
    if (waiter) waiter(message);
    else inbox.push(message);
  });
  await new Promise((resolve, reject) => {
    ws.once('open', resolve);
    ws.once('error', reject);
  });
  return {
    send: (type, data) => ws.send(JSON.stringify({ [key]: type, ...data })),
    receive(type) {
      const index = inbox.findIndex((message) => message[key] === type);
      if (index >= 0) return Promise.resolve(inbox.splice(index, 1)[0]);
      return new Promise((resolve, reject) => {
        const timeout = setTimeout(() => {
          waiters.delete(type);
          reject(new Error('Timed out waiting for ' + type));
        }, 4000);
        waiters.set(type, (message) => {
          clearTimeout(timeout);
          waiters.delete(type);
          resolve(message);
        });
      });
    },
  };
}

async function openPresence(browser, cookie) {
  const ws = new WebSocket(origin.replace('http:', 'ws:') + '/presence?browser=' + browser.repeat(32), {
    origin,
    headers: cookie ? { Cookie: cookie } : {},
    handshakeTimeout: 3000,
  });
  clients.add(ws);
  ws.once('close', () => clients.delete(ws));
  return new Promise((resolve, reject) => {
    ws.once('message', (message) => resolve(JSON.parse(message.toString())));
    ws.once('error', reject);
  });
}

async function startMatch(host, guest) {
  host.send('queue');
  await host.receive('queued');
  guest.send('queue');
  await guest.receive('queued');
  const [hostChallenge, guestChallenge] = await Promise.all([host.receive('challenged'), guest.receive('challenged')]);
  host.send('ready', { direction: hostChallenge.direction });
  guest.send('ready', { direction: guestChallenge.direction });
  const [first, second] = await Promise.all([host.receive('scramble'), guest.receive('scramble')]);
  assert.equal(first.scramble, second.scramble);
  assert.equal(first.scramble.split(' ').length, 20);
  assert.equal(first.startInMs, second.startInMs);
  assert.ok(first.startInMs > 0 && first.startInMs <= 45000);
  host.send('start');
  guest.send('start');
  return performance.now();
}

function cameraMetrics(startedAt) {
  const durationMs = performance.now() - startedAt;
  return {
    durationMs, samples: Math.round(durationMs / 100), droppedFrames: 0, coverage: 0.7,
    longestStillGapMs: 200, darkRatio: 0, staticRatio: 0.1, lumaStd: 4,
    frameHash: '0123456789abcdef', livenessPassed: true,
  };
}

try {
  const legacy = new DatabaseSync(accountDb);
  legacy.exec(`
    CREATE TABLE accounts (
      id INTEGER PRIMARY KEY,
      username TEXT NOT NULL COLLATE NOCASE UNIQUE,
      salt TEXT NOT NULL,
      password_hash TEXT NOT NULL,
      rating INTEGER NOT NULL DEFAULT 1200,
      games INTEGER NOT NULL DEFAULT 0
    );
    INSERT INTO accounts VALUES (1, 'LegacyPlayer', '', '', 1232, 2);
  `);
  legacy.close();
  await restart();
  db = new DatabaseSync(accountDb);
  const legacyRating = () => db.prepare("SELECT rating FROM accounts WHERE username = 'LegacyPlayer'").get().rating;
  assert.equal(legacyRating(), 132);
  await assert.rejects(connect(), /403/);
  const registration = await account('/register', { username: 'RankedHost' });
  assert.equal(registration.status, 200);
  assert.deepEqual(registration.data.account, { username: 'RankedHost', rating: 100, games: 0 });
  assert.match(registration.cookie, /HttpOnly; SameSite=Strict/);
  assert.equal((await account('/register', { username: 'rankedhost' })).status, 409);
  const second = await account('/register', { username: 'RankedGuest' });
  assert.equal(second.status, 200);
  const hostCookie = registration.cookie.split(';')[0];
  const guestCookie = second.cookie.split(';')[0];
  const [host, guest] = await Promise.all([connect(hostCookie), connect(guestCookie)]);

  const farAccount = await account('/register', { username: 'FarPlayer' });
  const edgeAccount = await account('/register', { username: 'EdgePlayer' });
  const setRating = db.prepare('UPDATE accounts SET rating = ? WHERE username = ?');
  setRating.run(151, 'FarPlayer');
  setRating.run(150, 'EdgePlayer');
  const [far, edge, duplicate] = await Promise.all([
    connect(farAccount.cookie.split(';')[0]), connect(edgeAccount.cookie.split(';')[0]), connect(hostCookie),
  ]);
  host.send('queue');
  await host.receive('queued');
  duplicate.send('queue');
  assert.match((await duplicate.receive('error')).message, /already searching/);
  far.send('queue');
  assert.equal((await far.receive('queued')).rating, 151);
  edge.send('queue');
  assert.equal((await edge.receive('queued')).rating, 150);
  const [atBoundary, matchedHost] = await Promise.all([host.receive('challenged'), edge.receive('challenged')]);
  assert.equal(atBoundary.opponent, 'EdgePlayer');
  assert.equal(atBoundary.opponentRating, 150);
  assert.equal(matchedHost.opponent, 'RankedHost');
  host.send('leave');
  await Promise.all([host.receive('cancelled'), edge.receive('cancelled')]);
  far.send('leave');
  assert.equal((await far.receive('cancelled')).message, 'Search cancelled.');

  host.send('invite', { username: 'farplayer' });
  const sent = await host.receive('invitationSent');
  const incoming = await far.receive('invited');
  assert.equal(sent.id, incoming.id);
  assert.equal(incoming.username, 'RankedHost');
  far.send('acceptInvitation', { id: incoming.id });
  const [friendlyHost, friendlyGuest] = await Promise.all([host.receive('friendlyMatch'), far.receive('friendlyMatch')]);
  assert.equal(friendlyHost.opponent, 'FarPlayer');
  assert.equal(friendlyGuest.opponent, 'RankedHost');
  const [hostScramble, guestScramble] = await Promise.all([host.receive('scramble'), far.receive('scramble')]);
  assert.equal(hostScramble.scramble, guestScramble.scramble);
  host.send('start');
  far.send('start');
  await delay(100);
  host.send('finish');
  await host.receive('submitted');
  await delay(60);
  far.send('finish');
  const [friendlyResult, farResult] = await Promise.all([host.receive('result'), far.receive('result')]);
  assert.equal(friendlyResult.ranked, false);
  assert.equal(friendlyResult.ratingDelta, 0);
  assert.deepEqual(friendlyResult.account, { username: 'RankedHost', rating: 100, games: 0 });
  assert.deepEqual(farResult.account, { username: 'FarPlayer', rating: 151, games: 0 });
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM ranked_matches').get().count, 0);

  far.send('invite', { username: 'EdgePlayer' });
  await far.receive('invitationSent');
  const declined = await edge.receive('invited');
  edge.send('declineInvitation', { id: declined.id });
  const [declineNotice] = await Promise.all([far.receive('invitationClosed'), edge.receive('invitationClosed')]);
  assert.equal(declineNotice.message, 'Challenge declined.');

  edge.send('queueUnranked');
  assert.equal((await edge.receive('queued')).mode, 'unranked');
  host.send('queue');
  assert.equal((await host.receive('queued')).mode, 'ranked');
  guest.send('queue');
  await guest.receive('queued');
  const [rankedHost] = await Promise.all([host.receive('challenged'), guest.receive('challenged')]);
  assert.equal(rankedHost.opponent, 'RankedGuest');
  edge.send('leave');
  await edge.receive('cancelled');
  far.send('queueUnranked');
  assert.equal((await far.receive('queued')).rating, 151);
  host.send('switchUnranked');
  await host.receive('cancelled');
  const rankedCancellation = await guest.receive('cancelled');
  assert.match(rankedCancellation.message, /switched to unranked/);
  assert.equal((await host.receive('queued')).mode, 'unranked');
  const [unrankedHost, unrankedGuest] = await Promise.all([host.receive('unrankedMatch'), far.receive('unrankedMatch')]);
  assert.equal(unrankedHost.opponent, 'FarPlayer');
  assert.equal(unrankedGuest.opponent, 'RankedHost');
  const [unrankedScramble, farScramble] = await Promise.all([host.receive('scramble'), far.receive('scramble')]);
  assert.equal(unrankedScramble.scramble, farScramble.scramble);
  host.send('start');
  far.send('start');
  await delay(100);
  host.send('finish');
  far.send('finish');
  const [unrankedResult, unrankedFarResult] = await Promise.all([host.receive('result'), far.receive('result')]);
  assert.equal(unrankedResult.ranked, false);
  assert.equal(unrankedResult.ratingDelta, 0);
  assert.deepEqual(unrankedResult.account, friendlyResult.account);
  assert.deepEqual(unrankedFarResult.account, farResult.account);
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM ranked_matches').get().count, 0);

  let startedAt = await startMatch(host, guest);
  await delay(2250);
  host.send('finish', { metrics: cameraMetrics(startedAt) });
  await host.receive('submitted');
  await delay(650);
  guest.send('finish', { metrics: cameraMetrics(startedAt) });
  const [hostResult, guestResult] = await Promise.all([host.receive('result'), guest.receive('result')]);
  assert.equal(hostResult.ranked, true);
  assert.equal(hostResult.ratingDelta, 16);
  assert.equal(guestResult.ratingDelta, 0);
  assert.equal(hostResult.account.rating, 116);
  assert.equal(guestResult.account.rating, 100);
  const { delta, second_delta: secondDelta } = db.prepare('SELECT delta, second_delta FROM ranked_matches').get();
  assert.deepEqual([delta, secondDelta], [16, 0]);
  assert.equal(hostResult.account.games, 1);
  assert.equal(guestResult.account.games, 1);

  db.prepare('UPDATE accounts SET rating = ?, games = ? WHERE username = ?').run(116, 3, 'EdgePlayer');
  const expectedStandings = [
    { rank: 1, username: 'LegacyPlayer', rating: 132, games: 2 },
    { rank: 2, username: 'EdgePlayer', rating: 116, games: 3 },
    { rank: 2, username: 'RankedHost', rating: 116, games: 1 },
    { rank: 4, username: 'RankedGuest', rating: 100, games: 1 },
  ];
  const standings = await account('/leaderboard', { post: false });
  assert.equal(standings.status, 200);
  assert.deepEqual(standings.data.players, expectedStandings);

  startedAt = await startMatch(host, guest);
  await delay(2250);
  host.send('finish', { metrics: { ...cameraMetrics(startedAt), livenessPassed: false } });
  const [cancelled] = await Promise.all([host.receive('cancelled'), guest.receive('cancelled')]);
  assert.match(cancelled.message, /Elo was unchanged/);
  assert.equal((await account('', { cookie: hostCookie })).data.account.rating, 116);

  await restart();
  assert.deepEqual((await account('/leaderboard', { post: false })).data.players, expectedStandings);
  assert.equal(legacyRating(), 132);
  assert.equal((await account('', { cookie: hostCookie })).data.account.rating, 116);
  const login = await account('/login', { username: 'rankedguest' });
  assert.equal(login.status, 200);
  assert.deepEqual(login.data.account, guestResult.account);
  const loginCookie = login.cookie.split(';')[0];
  assert.equal((await account('/logout', { cookie: loginCookie })).status, 200);
  assert.equal((await account('', { cookie: loginCookie })).data.account, null);
  await restart('rankedhost');
  const owner = await account('', { cookie: hostCookie });
  assert.deepEqual(owner.data.account, { ...hostResult.account, creator: true });
  assert.equal((await account('', { cookie: guestCookie })).data.account.creator, undefined);
  assert.equal((await account('/register', { username: 'RANKEDHOST' })).status, 409);
  const creatorStandings = (await account('/leaderboard', { post: false })).data;
  assert.equal(creatorStandings.creator, 'RankedHost');
  assert.deepEqual(creatorStandings.players.filter((player) => player.creator), [
    { rank: 2, username: 'RankedHost', rating: 116, games: 1, creator: true },
  ]);

  assert.equal((await account('/stats', { post: false })).status, 401);
  assert.equal((await account('/stats', { cookie: guestCookie, post: false })).status, 403);
  assert.equal((await openPresence('a', hostCookie)).creator, true);
  assert.equal((await openPresence('b', hostCookie)).creator, true);
  assert.equal((await openPresence('c', guestCookie)).creator, false);
  await Promise.all([openPresence('d'), openPresence('d')]);
  const statsBefore = await account('/stats', { cookie: hostCookie, post: false });
  assert.equal(statsBefore.status, 200);
  assert.equal(statsBefore.data.online, 3);
  assert.equal(statsBefore.data.guests, 1);
  assert.deepEqual(statsBefore.data.players.map((player) => player.username), ['RankedGuest', 'RankedHost']);

  const [statsHost, statsGuest] = await Promise.all([connect(hostCookie), connect(guestCookie)]);
  statsHost.send('queue');
  await statsHost.receive('queued');
  const waiting = (await account('/stats', { cookie: hostCookie, post: false })).data;
  assert.equal(waiting.queued.ranked, 1);
  assert.equal(waiting.players.find(({ username }) => username === 'RankedHost').status, 'Ranked queue');
  statsGuest.send('queue');
  await Promise.all([statsHost.receive('challenged'), statsGuest.receive('challenged')]);
  const live = (await account('/stats', { cookie: hostCookie, post: false })).data;
  assert.equal(live.queued.ranked, 0);
  assert.equal(live.games.length, 1);
  assert.equal(live.games[0].mode, 'ranked');
  assert.deepEqual(live.games[0].players, ['RankedHost', 'RankedGuest']);
  statsGuest.send('leave');
  await statsHost.receive('cancelled');
  assert.deepEqual((await account('/stats', { cookie: hostCookie, post: false })).data.games, []);

  const [roomHost, roomGuest] = await Promise.all([connect(hostCookie, '/ws'), connect(null, '/ws')]);
  roomHost.send('create', { name: 'Host display name' });
  const { roomCode } = await roomHost.receive('created');
  roomGuest.send('join', { name: 'Guest Cuber', roomCode });
  await roomHost.receive('peerJoined');
  assert.deepEqual((await account('/stats', { cookie: hostCookie, post: false })).data.games, []);
  const scramble = 'R U R2';
  const salt = 'stats-test-round';
  const scrambleHash = createHash('sha256').update(['duel-scramble', scramble, salt].join('|')).digest('hex');
  roomHost.send('relay', { msg: { type: 'config', puzzle: '3x3', winsNeeded: 1, scrambleHashes: [scrambleHash] } });
  await roomGuest.receive('relay');
  roomHost.send('relay', { msg: { type: 'round', round: 1, scramble, salt, startInMs: 5000 } });
  await roomGuest.receive('relay');
  const casualStats = (await account('/stats', { cookie: hostCookie, post: false })).data;
  const [casual] = casualStats.games;
  assert.equal(casual.mode, 'casual');
  assert.deepEqual(casual.players, ['RankedHost', 'Guest Cuber']);
  assert.notEqual(casual.id, roomCode);
  roomHost.send('relay', { msg: { type: 'bye' } });
  await roomGuest.receive('relay');
  assert.deepEqual((await account('/stats', { cookie: hostCookie, post: false })).data.games, []);
  console.log('ALL DUEL, MATCHMAKING, ACCOUNT, AND ELO CHECKS PASSED');
} finally {
  for (const ws of clients) ws.terminate();
  if (server) await server.close();
  db?.close();
  for (const file of readdirSync(directory)) unlinkSync(join(directory, file));
  rmdirSync(directory);
}

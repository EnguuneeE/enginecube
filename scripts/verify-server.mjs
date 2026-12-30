import { createHash } from 'node:crypto';
import WebSocket from 'ws';
import { startServer } from '../server/server.mjs';

let failures = 0;
function check(cond, msg) {
  if (!cond) {
    failures++;
    console.error(`FAIL: ${msg}`);
  }
}

const sha256 = (s) => createHash('sha256').update(s, 'utf8').digest('hex');
const scrambleHash = (scramble, salt) => sha256(['duel-scramble', scramble, salt].join('|'));
const commitment = (round, timeMs, penalty, salt) =>
  sha256(['duel-commit', round, timeMs, penalty, 'cam=0', salt].join('|'));

class TestClient {
  constructor(url, label) {
    this.label = label;
    this.messages = [];
    this.ws = new WebSocket(url);
    this.ws.on('message', (data) => {
      try {
        this.messages.push(JSON.parse(data.toString()));
      } catch {
        // ignore
      }
    });
    this.opened = new Promise((resolve, reject) => {
      this.ws.once('open', resolve);
      this.ws.once('error', reject);
    });
  }
  send(payload) {
    this.ws.send(JSON.stringify(payload));
  }
  relay(msg) {
    this.send({ kind: 'relay', msg });
  }
  async waitFor(predicate, label, timeoutMs = 4000) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const idx = this.messages.findIndex(predicate);
      if (idx >= 0) return this.messages.splice(idx, 1)[0];
      await new Promise((r) => setTimeout(r, 25));
    }
    throw new Error(`${this.label}: timed out waiting for ${label}; got ${JSON.stringify(this.messages)}`);
  }
  has(predicate) {
    return this.messages.some(predicate);
  }
  close() {
    try {
      this.ws.terminate();
    } catch {
      // ignore
    }
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function main() {
  const server = await startServer(0);
  const url = `ws://127.0.0.1:${server.port}/ws`;
  let host;
  let guest;
  try {
    // Health endpoint
    const healthRes = await fetch(`http://127.0.0.1:${server.port}/health`);
    const health = await healthRes.json();
    check(health.ok === true, 'health endpoint ok');

    host = new TestClient(url, 'host');
    guest = new TestClient(url, 'guest');
    await Promise.all([host.opened, guest.opened]);

    // Room creation + wrong-code join rejected
    host.send({ kind: 'create', name: 'Host' });
    const created = await host.waitFor((m) => m.kind === 'created', 'created');
    const code = created.roomCode;
    check(typeof code === 'string' && code.length === 6, `room code shape (${code})`);

    guest.send({ kind: 'join', roomCode: 'ZZZZZZ', name: 'Guest' });
    const wrongJoin = await guest.waitFor((m) => m.kind === 'error', 'wrong-room error');
    check(/not found or already full/i.test(wrongJoin.message), 'wrong room code rejected');

    guest.send({ kind: 'join', roomCode: code, name: 'Guest' });
    await guest.waitFor((m) => m.kind === 'joined', 'joined');
    await host.waitFor((m) => m.kind === 'peerJoined', 'host sees peer');
    await guest.waitFor((m) => m.kind === 'peerJoined', 'guest sees peer');
    check(server.rooms.size === 1, 'one room tracked');

    // Guest may not send config (host-only)
    guest.relay({ type: 'config', matchId: 'x', winsNeeded: 2, scrambleHashes: [] });
    const guestConfigError = await guest.waitFor((m) => m.kind === 'error', 'guest config error');
    check(/only the host/i.test(guestConfigError.message), 'guest config rejected');

    // Host config with committed scrambles (first to 2 => 3 possible rounds)
    const scrambles = ["R U' R2 F", "F2 U' B L2", "R2 D' F U'"];
    const salts = ['salt-one', 'salt-two', 'salt-three'];
    const hashes = scrambles.map((s, i) => scrambleHash(s, salts[i]));
    host.relay({
      type: 'config',
      matchId: 'match-1',
      puzzle: '3x3',
      winsNeeded: 2,
      hostName: 'Host',
      scrambleHashes: hashes,
    });
    const seenConfig = await guest.waitFor((m) => m.kind === 'relay' && m.msg.type === 'config', 'config relay');
    check(seenConfig.msg.matchId === 'match-1', 'config relayed to guest');

    // Valid round 1 scramble relayed
    host.relay({ type: 'round', round: 1, scramble: scrambles[0], salt: salts[0], startInMs: 100 });
    const round1 = await guest.waitFor((m) => m.kind === 'relay' && m.msg.type === 'round', 'round 1 relay');
    check(round1.msg.scramble === scrambles[0], 'valid scramble relayed');

    // Reveal before both commits must be blocked
    guest.relay({
      type: 'reveal',
      round: 1,
      reveal: { timeMs: 9000, penalty: 'OK', metrics: null, salt: 'guestsalt' },
    });
    const earlyError = await guest.waitFor((m) => m.kind === 'error', 'early reveal error');
    check(/commitments/i.test(earlyError.message), 'early reveal blocked');
    await sleep(300);
    check(!host.has((m) => m.kind === 'relay' && m.msg.type === 'reveal'), 'early reveal not relayed to host');

    // Both commit round 1
    host.relay({ type: 'commit', round: 1, commitment: commitment(1, 10000, 'OK', 'hostsalt') });
    guest.relay({ type: 'commit', round: 1, commitment: commitment(1, 11000, 'OK', 'guestsalt') });
    await guest.waitFor((m) => m.kind === 'relay' && m.msg.type === 'commit', 'host commit relayed');
    await host.waitFor((m) => m.kind === 'relay' && m.msg.type === 'commit', 'guest commit relayed');

    // Tampered reveal (committed 11000, reveals 8000) -> cheat notice, not relayed
    guest.relay({
      type: 'reveal',
      round: 1,
      reveal: { timeMs: 8000, penalty: 'OK', metrics: null, salt: 'guestsalt' },
    });
    const cheat1 = await host.waitFor(
      (m) => m.kind === 'relay' && m.msg.type === 'cheat',
      'commitment-mismatch cheat notice'
    );
    check(/commitment/i.test(cheat1.msg.reason), 'tampered reveal flagged as commitment mismatch');
    await sleep(300);
    check(!host.has((m) => m.kind === 'relay' && m.msg.type === 'reveal'), 'tampered reveal not relayed');

    // Honest host reveal relays to guest
    host.relay({
      type: 'reveal',
      round: 1,
      reveal: { timeMs: 10000, penalty: 'OK', metrics: null, salt: 'hostsalt' },
    });
    const hostReveal = await guest.waitFor(
      (m) => m.kind === 'relay' && m.msg.type === 'reveal',
      'honest reveal relayed'
    );
    check(hostReveal.msg.reveal.timeMs === 10000, 'honest reveal content relayed');

    // Round 2: honest flow both ways
    host.relay({ type: 'round', round: 2, scramble: scrambles[1], salt: salts[1], startInMs: 100 });
    await guest.waitFor((m) => m.kind === 'relay' && m.msg.type === 'round', 'round 2 relay');
    host.relay({ type: 'commit', round: 2, commitment: commitment(2, 9500, '+2', 'hs2') });
    guest.relay({ type: 'commit', round: 2, commitment: commitment(2, 10500, 'OK', 'gs2') });
    guest.relay({
      type: 'reveal',
      round: 2,
      reveal: { timeMs: 10500, penalty: 'OK', metrics: null, salt: 'gs2' },
    });
    const guestReveal = await host.waitFor(
      (m) => m.kind === 'relay' && m.msg.type === 'reveal',
      'guest honest reveal relayed'
    );
    check(guestReveal.msg.reveal.timeMs === 10500, 'guest honest reveal relayed in round 2');

    // Round 3: swapped scramble (hash mismatch) -> cheat notice to guest
    host.relay({ type: 'round', round: 3, scramble: "R U R' U R U2 R'", salt: salts[2], startInMs: 100 });
    const cheat2 = await guest.waitFor(
      (m) => m.kind === 'relay' && m.msg.type === 'cheat',
      'scramble-swap cheat notice'
    );
    check(/scramble/i.test(cheat2.msg.reason), 'swapped scramble flagged');
    await sleep(300);
    check(!guest.has((m) => m.kind === 'relay' && m.msg.type === 'round'), 'swapped scramble not relayed');

    // Disconnect cleanup: guest leaves -> host gets peerLeft, room removed
    guest.close();
    await host.waitFor((m) => m.kind === 'peerLeft', 'peerLeft on disconnect');
    await sleep(200);
    check(server.rooms.size === 0, 'room cleaned up after disconnect');
  } finally {
    host?.close();
    guest?.close();
    await server.close();
  }

  if (failures > 0) {
    console.error(`Total failures: ${failures}`);
    process.exit(1);
  }
  console.log('ALL SERVER CHECKS PASSED');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { promisify } from 'node:util';

const derive = promisify(scrypt);
const COOKIE = 'enginecube_session';
const SESSION_MS = 30 * 24 * 60 * 60 * 1000;
const WINDOW_MS = 15 * 60 * 1000;
const MIN_RATING = 100;
const PREVIOUS_START_RATING = 1200;
const HASH_OPTIONS = { N: 32768, r: 8, p: 3, maxmem: 64 * 1024 * 1024 };
const tokenHash = (token) => createHash('sha256').update(token).digest('hex');
const publicAccount = (row) => ({ username: row.username, rating: row.rating, games: row.games });

export function sameOrigin(req, secure) {
  const scheme = secure ? 'https' : 'http';
  return req.headers.origin === scheme + '://' + req.headers.host;
}

export function accountResponse(res, status, body) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(JSON.stringify(body));
}

async function readCredentials(req) {
  if (req.headers['content-type']?.split(';')[0] !== 'application/json') return null;
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size <= 2048) chunks.push(chunk);
  }
  if (size > 2048) return null;
  try {
    const { username, password } = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (typeof username !== 'string' || typeof password !== 'string') return null;
    const name = username.trim();
    if (!/^[a-zA-Z0-9_]{3,20}$/.test(name) || password.length < 12 || password.length > 128) return null;
    return { name, password };
  } catch {
    return null;
  }
}

export function openAccounts(filename, secure) {
  const db = new DatabaseSync(filename);
  db.exec('PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;');
  db.exec(`
    CREATE TABLE IF NOT EXISTS accounts (
      id INTEGER PRIMARY KEY,
      username TEXT NOT NULL COLLATE NOCASE UNIQUE,
      salt TEXT NOT NULL,
      password_hash TEXT NOT NULL,
      rating INTEGER NOT NULL DEFAULT ${MIN_RATING},
      games INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS sessions (
      token_hash TEXT PRIMARY KEY,
      account_id INTEGER NOT NULL REFERENCES accounts(id),
      expires_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS sessions_expiry ON sessions(expires_at);
    CREATE TABLE IF NOT EXISTS ranked_matches (
      id TEXT PRIMARY KEY,
      first_id INTEGER NOT NULL REFERENCES accounts(id),
      second_id INTEGER NOT NULL REFERENCES accounts(id),
      first_score REAL NOT NULL,
      delta INTEGER NOT NULL,
      completed_at INTEGER NOT NULL
    );
  `);
  db.exec('BEGIN IMMEDIATE');
  try {
    if (db.prepare('PRAGMA user_version').get().user_version === 0) {
      // Keep progress relative to the former starting rating and apply the new floor.
      db.prepare('UPDATE accounts SET rating = MAX(?, rating - ?)')
        .run(MIN_RATING, PREVIOUS_START_RATING - MIN_RATING);
      db.exec(`
        ALTER TABLE ranked_matches ADD COLUMN second_delta INTEGER NOT NULL DEFAULT 0;
        UPDATE ranked_matches SET second_delta = -delta;
        PRAGMA user_version = 1;
      `);
    }
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    db.close();
    throw error;
  }
  const byId = db.prepare('SELECT id, username, rating, games FROM accounts WHERE id = ?');
  const byName = db.prepare('SELECT * FROM accounts WHERE username = ?');
  const insertAccount = db.prepare('INSERT INTO accounts (username, salt, password_hash, rating) VALUES (?, ?, ?, ?)');
  const insertSession = db.prepare('INSERT INTO sessions VALUES (?, ?, ?)');
  const deleteSession = db.prepare('DELETE FROM sessions WHERE token_hash = ?');
  const expireSessions = db.prepare('DELETE FROM sessions WHERE expires_at <= ?');
  const sessionAccount = db.prepare(`
    SELECT accounts.id, username, rating, games FROM sessions
    JOIN accounts ON accounts.id = sessions.account_id
    WHERE token_hash = ? AND expires_at > ?
  `);
  const insertMatch = db.prepare(`
    INSERT INTO ranked_matches (id, first_id, second_id, first_score, delta, completed_at, second_delta)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `);
  const updateRating = db.prepare('UPDATE accounts SET rating = ?, games = games + 1 WHERE id = ?');
  const limits = new Map();
  let nextSweep = 0;
  let pendingHashes = 0;
  const fallbackSalt = randomBytes(16).toString('hex');
  const fallbackHash = randomBytes(64);

  function getSessionHash(req) {
    const token = req.headers.cookie?.match(/(?:^|;\s*)enginecube_session=([0-9a-f]{64})(?:;|$)/)?.[1];
    return token ? tokenHash(token) : null;
  }

  function authenticate(hash) {
    return hash ? sessionAccount.get(hash, Date.now()) : undefined;
  }

  function setCookie(res, token, maxAge) {
    res.setHeader('Set-Cookie', COOKIE + '=' + token + '; Path=/; HttpOnly; SameSite=Strict; Max-Age=' +
      maxAge + (secure ? '; Secure' : ''));
  }

  function rateLimited(req, name) {
    const now = Date.now();
    if (now >= nextSweep) {
      nextSweep = now + WINDOW_MS;
      for (const [key, limit] of limits) if (limit.until <= now) limits.delete(key);
      expireSessions.run(now);
    }
    const ip = req.socket.remoteAddress ?? 'unknown';
    for (const [key, maxAttempts] of [['address:' + ip, 40], ['name:' + name.toLowerCase(), 8]]) {
      let limit = limits.get(key);
      if (!limit || limit.until <= now) {
        if (limits.size >= 10000) return true;
        limit = { count: 0, until: now + WINDOW_MS };
        limits.set(key, limit);
      }
      if (++limit.count > maxAttempts) return true;
    }
    return pendingHashes >= 2;
  }

  async function handle(req, res, path) {
    const current = getSessionHash(req);
    if (req.method === 'GET' && path === '/api/account') {
      const account = authenticate(current);
      return accountResponse(res, 200, { account: account ? publicAccount(account) : null });
    }
    if (req.method !== 'POST' || !sameOrigin(req, secure)) {
      return accountResponse(res, 403, { error: 'Open the account page directly to continue.' });
    }
    if (path === '/api/account/logout') {
      if (current) deleteSession.run(current);
      setCookie(res, '', 0);
      return accountResponse(res, 200, { account: null });
    }
    if (path !== '/api/account/register' && path !== '/api/account/login') {
      return accountResponse(res, 404, { error: 'Account endpoint not found.' });
    }
    const credentials = await readCredentials(req);
    if (!credentials) {
      return accountResponse(res, 400, { error: 'Use 3–20 letters, numbers or underscores and a 12–128 character password.' });
    }
    const { name, password } = credentials;
    if (rateLimited(req, name)) {
      return accountResponse(res, 429, { error: 'Too many attempts. Try again later.' });
    }

    const registering = path.endsWith('/register');
    const existing = byName.get(name);
    const salt = registering ? randomBytes(16).toString('hex') : existing?.salt ?? fallbackSalt;
    pendingHashes++;
    let hash;
    try {
      hash = await derive(password, salt, 64, HASH_OPTIONS);
    } finally {
      pendingHashes--;
    }

    let account = existing;
    if (registering) {
      if (byName.get(name)) return accountResponse(res, 409, { error: 'That username is already taken.' });
      const inserted = insertAccount.run(name, salt, hash.toString('hex'), MIN_RATING);
      account = byId.get(inserted.lastInsertRowid);
    } else {
      const expected = existing ? Buffer.from(existing.password_hash, 'hex') : fallbackHash;
      if (!timingSafeEqual(expected, hash) || !existing) {
        return accountResponse(res, 401, { error: 'Username or password is incorrect.' });
      }
    }
    if (current) deleteSession.run(current);
    const token = randomBytes(32).toString('hex');
    insertSession.run(tokenHash(token), account.id, Date.now() + SESSION_MS);
    setCookie(res, token, SESSION_MS / 1000);
    return accountResponse(res, 200, { account: publicAccount(account) });
  }

  function rateMatch(id, firstId, secondId, firstScore) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const first = byId.get(firstId);
      const second = byId.get(secondId);
      const expected = 1 / (1 + 10 ** ((second.rating - first.rating) / 400));
      const delta = Math.round(32 * (firstScore - expected));
      const firstRating = Math.max(MIN_RATING, first.rating + delta);
      const secondRating = Math.max(MIN_RATING, second.rating - delta);
      insertMatch.run(
        id, firstId, secondId, firstScore, firstRating - first.rating, Date.now(), secondRating - second.rating
      );
      updateRating.run(firstRating, firstId);
      updateRating.run(secondRating, secondId);
      const result = [publicAccount(byId.get(firstId)), publicAccount(byId.get(secondId))];
      db.exec('COMMIT');
      return result;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }

  return {
    authenticate, getSessionHash, handle, rateMatch,
    profile: (id) => publicAccount(byId.get(id)),
    close: () => db.close(),
  };
}

import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { promisify } from 'node:util';
import { createClient } from '@libsql/client/web';

const derive = promisify(scrypt);
const COOKIE = 'enginecube_session';
const SESSION_MS = 30 * 24 * 60 * 60 * 1000;
const WINDOW_MS = 15 * 60 * 1000;
const MIN_RATING = 100;
const PREVIOUS_START_RATING = 1200;
const HASH_OPTIONS = { N: 32768, r: 8, p: 3, maxmem: 64 * 1024 * 1024 };
const tokenHash = (token) => createHash('sha256').update(token).digest('hex');
const execute = (db, sql, ...args) => db.execute({ sql, args });
const get = async (db, sql, ...args) => (await execute(db, sql, ...args)).rows[0];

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

function openLocalDatabase(filename) {
  const sqlite = new DatabaseSync(filename);
  sqlite.exec('PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;');
  let pending = Promise.resolve();
  function serialize(work) {
    const result = pending.then(work);
    pending = result.catch(() => {});
    return result;
  }
  const connection = {
    execute(statement) {
      const { sql, args = [] } = typeof statement === 'string' ? { sql: statement } : statement;
      return { rows: sqlite.prepare(sql).all(...args) };
    },
    batch(statements) { return statements.map((statement) => connection.execute(statement)); },
  };
  const write = (work) => serialize(async () => {
    sqlite.exec('BEGIN IMMEDIATE');
    try {
      const result = await work(connection);
      sqlite.exec('COMMIT');
      return result;
    } catch (error) {
      sqlite.exec('ROLLBACK');
      throw error;
    }
  });
  return {
    execute: (statement) => serialize(() => connection.execute(statement)),
    batch: (statements) => write(() => connection.batch(statements)),
    write,
    async close() {
      await pending;
      sqlite.close();
    },
  };
}

function openHostedDatabase(url, authToken) {
  const client = createClient({ url, authToken, tls: true });
  return {
    execute: (statement) => client.execute(statement),
    batch: (statements) => client.batch(statements, 'write'),
    async write(work) {
      const tx = await client.transaction('write');
      try {
        const result = await work(tx);
        await tx.commit();
        return result;
      } catch (error) {
        await tx.rollback().catch(() => {});
        throw error;
      } finally {
        tx.close();
      }
    },
    close: () => client.close(),
  };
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

export async function openAccounts({ accountDb, accountUrl, accountToken, creatorUsername, secure }) {
  const remote = Boolean(accountUrl);
  if (remote) {
    const url = new URL(accountUrl);
    if (!['https:', 'libsql:'].includes(url.protocol) || url.username || url.password || url.search || url.hash || !accountToken) {
      throw new Error('Hosted accounts require a TLS database URL and a separate auth token.');
    }
  }
  const db = remote ? openHostedDatabase(accountUrl, accountToken) : openLocalDatabase(accountDb);
  try {
    await db.batch([`CREATE TABLE IF NOT EXISTS accounts (
      id INTEGER PRIMARY KEY,
      username TEXT NOT NULL COLLATE NOCASE UNIQUE,
      salt TEXT NOT NULL,
      password_hash TEXT NOT NULL,
      rating INTEGER NOT NULL DEFAULT ${MIN_RATING},
      games INTEGER NOT NULL DEFAULT 0
    )`, `CREATE TABLE IF NOT EXISTS sessions (
      token_hash TEXT PRIMARY KEY,
      account_id INTEGER NOT NULL REFERENCES accounts(id),
      expires_at INTEGER NOT NULL
    )`,
    'CREATE INDEX IF NOT EXISTS sessions_expiry ON sessions(expires_at)',
    'CREATE INDEX IF NOT EXISTS ranked_leaderboard ON accounts(rating DESC, username) WHERE games > 0',
    `CREATE TABLE IF NOT EXISTS ranked_matches (
      id TEXT PRIMARY KEY,
      first_id INTEGER NOT NULL REFERENCES accounts(id),
      second_id INTEGER NOT NULL REFERENCES accounts(id),
      first_score REAL NOT NULL,
      delta INTEGER NOT NULL,
      completed_at INTEGER NOT NULL,
      second_delta INTEGER NOT NULL DEFAULT 0
    )`]);
    if (!remote) await migrateLocalAccounts(db);
  } catch (error) {
    await db.close();
    throw error;
  }
  const byId = (client, id) => get(client, 'SELECT id, username, rating, games FROM accounts WHERE id = ?', id);
  const creatorName = creatorUsername?.trim();
  const creator = creatorName ? await get(db, 'SELECT id, username FROM accounts WHERE username = ?', creatorName) : undefined;
  if (creatorName && !creator) console.warn('The configured Creator username has no account.');
  const isCreator = (row) => Boolean(creator && row?.id === creator.id);
  const publicAccount = (row) => ({
    username: row.username,
    rating: row.rating,
    games: row.games,
    ...(isCreator(row) ? { creator: true } : {}),
  });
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
    if (!hash) return;
    return get(db, `SELECT accounts.id, username, rating, games, expires_at AS expiresAt FROM sessions
      JOIN accounts ON accounts.id = sessions.account_id
      WHERE token_hash = ? AND expires_at > ?`, hash, Date.now());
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
      void execute(db, 'DELETE FROM sessions WHERE expires_at <= ?', now).catch(() => {
        console.error('Unable to remove expired account sessions.');
      });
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

  async function handle(req, res, path, readStats) {
    if (req.method === 'GET' && path === '/api/account/leaderboard') {
      const { rows } = await db.execute(`
        SELECT RANK() OVER (ORDER BY rating DESC) AS rank, id, username, rating, games
        FROM (
          SELECT id, username, rating, games FROM accounts WHERE games > 0
          ORDER BY rating DESC, username COLLATE NOCASE
          LIMIT 50
        )
        ORDER BY rating DESC, username COLLATE NOCASE
      `);
      return accountResponse(res, 200, {
        players: rows.map((row) => ({ rank: row.rank, ...publicAccount(row) })),
        ...(creator ? { creator: creator.username } : {}),
      });
    }
    const current = getSessionHash(req);
    if (req.method === 'GET' && path === '/api/account/stats') {
      const account = await authenticate(current);
      if (!account) return accountResponse(res, 401, { error: 'Sign in as the Creator to view live stats.' });
      if (!isCreator(account)) return accountResponse(res, 403, { error: 'This page is only available to the Creator.' });
      return accountResponse(res, 200, readStats());
    }
    if (req.method === 'GET' && path === '/api/account') {
      const account = await authenticate(current);
      return accountResponse(res, 200, { account: account ? publicAccount(account) : null });
    }
    if (req.method !== 'POST' || !sameOrigin(req, secure)) {
      return accountResponse(res, 403, { error: 'Open the account page directly to continue.' });
    }
    if (path === '/api/account/logout') {
      if (current) await execute(db, 'DELETE FROM sessions WHERE token_hash = ?', current);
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
    const registering = path.endsWith('/register');
    if (registering && creatorName?.toLowerCase() === name.toLowerCase()) {
      return accountResponse(res, 409, { error: 'That username is reserved.' });
    }
    if (rateLimited(req, name)) {
      return accountResponse(res, 429, { error: 'Too many attempts. Try again later.' });
    }

    pendingHashes++;
    let hash, existing, salt;
    try {
      if (!registering) existing = await get(db, 'SELECT * FROM accounts WHERE username = ?', name);
      salt = registering ? randomBytes(16).toString('hex') : existing?.salt ?? fallbackSalt;
      hash = await derive(password, salt, 64, HASH_OPTIONS);
    } finally {
      pendingHashes--;
    }

    let account = existing;
    if (registering) {
      account = await get(db, `INSERT INTO accounts (username, salt, password_hash, rating) VALUES (?, ?, ?, ?)
        ON CONFLICT(username) DO NOTHING RETURNING id, username, rating, games`, name, salt, hash.toString('hex'), MIN_RATING);
      if (!account) return accountResponse(res, 409, { error: 'That username is already taken.' });
    } else {
      const expected = existing ? Buffer.from(existing.password_hash, 'hex') : fallbackHash;
      if (!timingSafeEqual(expected, hash) || !existing) {
        return accountResponse(res, 401, { error: 'Username or password is incorrect.' });
      }
    }
    const token = randomBytes(32).toString('hex');
    const sessions = [{ sql: 'INSERT INTO sessions VALUES (?, ?, ?)', args: [tokenHash(token), account.id, Date.now() + SESSION_MS] }];
    if (current) sessions.push({ sql: 'DELETE FROM sessions WHERE token_hash = ?', args: [current] });
    await db.batch(sessions);
    setCookie(res, token, SESSION_MS / 1000);
    return accountResponse(res, 200, { account: publicAccount(account) });
  }

  function rateMatch(id, firstId, secondId, firstScore) {
    return db.write(async (tx) => {
      const first = await byId(tx, firstId);
      const second = await byId(tx, secondId);
      const expected = 1 / (1 + 10 ** ((second.rating - first.rating) / 400));
      const delta = Math.round(32 * (firstScore - expected));
      const firstRating = Math.max(MIN_RATING, first.rating + delta);
      const secondRating = Math.max(MIN_RATING, second.rating - delta);
      await tx.batch([
        {
          sql: `INSERT INTO ranked_matches (id, first_id, second_id, first_score, delta, completed_at, second_delta)
            VALUES (?, ?, ?, ?, ?, ?, ?)`,
          args: [id, firstId, secondId, firstScore, firstRating - first.rating, Date.now(), secondRating - second.rating],
        },
        { sql: 'UPDATE accounts SET rating = ?, games = games + 1 WHERE id = ?', args: [firstRating, firstId] },
        { sql: 'UPDATE accounts SET rating = ?, games = games + 1 WHERE id = ?', args: [secondRating, secondId] },
      ]);
      return [publicAccount({ ...first, rating: firstRating, games: first.games + 1 }),
        publicAccount({ ...second, rating: secondRating, games: second.games + 1 })];
    });
  }

  return {
    authenticate, getSessionHash, handle, isCreator, rateMatch,
    profile: async (id) => publicAccount(await byId(db, id)),
    close: () => db.close(),
  };
}

function migrateLocalAccounts(db) {
  return db.write(async (tx) => {
    if ((await get(tx, 'PRAGMA user_version')).user_version === 0) {
      // Move legacy ratings to the current starting scale once.
      await execute(tx, 'UPDATE accounts SET rating = MAX(?, rating - ?)', MIN_RATING, PREVIOUS_START_RATING - MIN_RATING);
      const columns = (await tx.execute('PRAGMA table_info(ranked_matches)')).rows;
      if (!columns.some((column) => column.name === 'second_delta')) {
        await tx.execute('ALTER TABLE ranked_matches ADD COLUMN second_delta INTEGER NOT NULL DEFAULT 0');
        await tx.execute('UPDATE ranked_matches SET second_delta = -delta');
      }
      await tx.execute('PRAGMA user_version = 1');
    }
  });
}

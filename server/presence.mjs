import { WebSocket, WebSocketServer } from 'ws';

export function createPresence(accounts, secure) {
  const wss = new WebSocketServer({ noServer: true, maxPayload: 256 });
  const connections = new Map();
  const heartbeat = setInterval(() => {
    for (const [socket, connection] of connections) {
      if (socket.readyState !== WebSocket.OPEN) continue;
      if (!connection.alive) socket.terminate();
      else {
        connection.alive = false;
        socket.ping();
      }
    }
  }, 30000);
  heartbeat.unref();

  return {
    upgrade(req, socket, head, browser) {
      const scheme = secure ? 'https' : 'http';
      if (!/^[0-9a-f]{32}$/.test(browser ?? '') || req.headers.origin !== `${scheme}://${req.headers.host}`) {
        socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
        return;
      }
      const session = accounts?.getSessionHash(req);
      wss.handleUpgrade(req, socket, head, (ws) => {
        const connection = { browser, session, account: null, alive: true };
        connections.set(ws, connection);
        ws.on('pong', () => { connection.alive = true; });
        ws.on('error', () => ws.terminate());
        ws.on('close', () => connections.delete(ws));
        void Promise.resolve(session ? accounts.authenticate(session) : null).then((account) => {
          if (ws.readyState !== WebSocket.OPEN) return;
          connection.account = account;
          ws.send(JSON.stringify({ creator: accounts?.isCreator(account) ?? false }));
        }).catch(() => {
          if (ws.readyState === WebSocket.OPEN) ws.close(1011, 'Account lookup unavailable');
        });
      });
    },

    snapshot() {
      const users = new Map();
      const sessions = new Map();
      const anonymousBrowsers = new Set();
      const signedInBrowsers = new Set();
      const now = Date.now();
      for (const [socket, { browser, session, account }] of connections) {
        if (socket.readyState !== WebSocket.OPEN) continue;
        if (account && account.expiresAt > now) {
          users.set(account.id, { username: account.username, status: 'Online' });
          sessions.set(session, account);
          signedInBrowsers.add(browser);
        } else {
          anonymousBrowsers.add(browser);
        }
      }
      for (const browser of signedInBrowsers) anonymousBrowsers.delete(browser);
      return { users, sessions, guests: anonymousBrowsers.size };
    },

    async close() {
      clearInterval(heartbeat);
      for (const socket of wss.clients) socket.terminate();
      await new Promise((resolve) => wss.close(resolve));
    },
  };
}

import { useEffect, useState } from 'react';

interface LiveStats {
  online: number;
  guests: number;
  players: { username: string; status: string }[];
  queued: { ranked: number; unranked: number };
  games: { id: string; mode: string; status: string; players: string[] }[];
}

const REFRESH_MS = 10000;

export function LiveStatsView({ onOpenRanked }: { onOpenRanked: () => void }) {
  const [stats, setStats] = useState<LiveStats | null>(null);
  const [error, setError] = useState('');
  const [needsSignIn, setNeedsSignIn] = useState(false);

  useEffect(() => {
    let pending: AbortController | undefined;
    let closed = false;
    let accessDenied = false;

    async function refresh() {
      if (closed || accessDenied || pending || document.hidden) return;
      const request = new AbortController();
      pending = request;
      try {
        const response = await fetch('/api/account/stats', { signal: request.signal });
        if (closed) return;
        if (response.status === 401 || response.status === 403) {
          accessDenied = true;
          setStats(null);
          setNeedsSignIn(true);
          setError('Sign in with the Creator account to view live statistics.');
        } else if (response.ok) {
          const data: LiveStats = await response.json();
          if (!closed) {
            setStats(data);
            setError('');
          }
        } else {
          throw new Error('Stats unavailable');
        }
      } catch {
        if (!closed) setError('Could not refresh live statistics.');
      } finally {
        pending = undefined;
      }
    }

    void refresh();
    const interval = window.setInterval(refresh, REFRESH_MS);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      closed = true;
      pending?.abort();
      window.clearInterval(interval);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, []);

  return (
    <main className="duel-main" aria-labelledby="live-stats-title">
      <section className="duel-card live-stats">
        <div className="duel-setup-head">
          <h2 id="live-stats-title">Live statistics</h2>
          {stats && !error && <span className="pill-tag">Updates every 10s</span>}
        </div>
        {error && <p className="online-error" role="status">{error}{stats && ' Showing the last update.'}</p>}
        {needsSignIn && <button className="btn-sm" onClick={onOpenRanked}>Open Ranked to sign in</button>}
        {!stats && !error && <p className="muted" role="status">Loading live statistics…</p>}
        {stats && (
          <>
            <dl className="live-stats-counts">
              <div><dt>Online now (CCU)</dt><dd className="mono">{stats.online}</dd></div>
              <div><dt>Signed in</dt><dd className="mono">{stats.players.length}</dd></div>
              <div><dt>Guests</dt><dd className="mono">{stats.guests}</dd></div>
              <div><dt>Active duels</dt><dd className="mono">{stats.games.length}</dd></div>
            </dl>
            <p className="muted">Ranked queue {stats.queued.ranked} · Unranked queue {stats.queued.unranked}</p>
            <div className="live-stats-lists">
              <section className="elo-standings" aria-labelledby="live-players-title">
                <h3 id="live-players-title">Players online</h3>
                {stats.players.length === 0 ? <p className="muted">No signed-in players online.</p> : (
                  <ul>
                    {stats.players.map(({ username, status }) => (
                      <li key={username}><strong>{username}</strong><span className="pill-tag">{status}</span></li>
                    ))}
                  </ul>
                )}
              </section>
              <section className="elo-standings" aria-labelledby="live-duels-title">
                <h3 id="live-duels-title">Duels in progress</h3>
                {stats.games.length === 0 ? <p className="muted">No duels in progress.</p> : (
                  <ul>
                    {stats.games.map(({ id, mode, status, players }) => (
                      <li key={id}>
                        <strong>{players.join(' vs ')}</strong>
                        <span className="pill-tag">{mode[0].toUpperCase() + mode.slice(1)} · {status}</span>
                      </li>
                    ))}
                  </ul>
                )}
              </section>
            </div>
            <p className="muted">Signed-in players count once per account. Guests count once per browser.</p>
          </>
        )}
      </section>
    </main>
  );
}

import { useEffect, useState } from 'react';

interface PlayerStanding {
  rank: number;
  username: string;
  rating: number;
  games: number;
  creator?: true;
}

export function EloLeaderboard({ username }: { username?: string }) {
  const [players, setPlayers] = useState<PlayerStanding[]>([]);
  const [creator, setCreator] = useState<string | undefined>();
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading');
  const [refresh, setRefresh] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    setStatus('loading');
    async function load() {
      try {
        const response = await fetch('/api/account/leaderboard', { signal: controller.signal });
        if (!response.ok) throw new Error('Leaderboard unavailable');
        const data: { players: PlayerStanding[]; creator?: string } = await response.json();
        if (controller.signal.aborted) return;
        setPlayers(data.players);
        setCreator(data.creator);
        setStatus('ready');
      } catch {
        if (!controller.signal.aborted) setStatus('error');
      }
    }
    void load();
    return () => controller.abort();
  }, [refresh]);

  return (
    <section className="elo-standings" aria-labelledby="elo-leaderboard-title">
      <div className="duel-setup-head">
        <h3 id="elo-leaderboard-title">Elo leaderboard</h3>
        <button className="btn-sm" disabled={status === 'loading'} onClick={() => setRefresh((value) => value + 1)}>
          Refresh
        </button>
      </div>
      {status === 'loading' && <p className="muted" role="status">Loading standings…</p>}
      {status === 'error' && (
        <p className="muted" role="status">
          {players.length > 0 ? 'Could not refresh standings. Showing the last loaded results.' : 'The leaderboard is unavailable right now.'}
        </p>
      )}
      {status === 'ready' && players.length === 0 && (
        <p className="muted">Players appear here after completing their first ranked match.</p>
      )}
      {creator && !players.some((player) => player.creator) && (
        <p className="row-gap-xs room-actions"><span>{creator}</span><span className="pill-tag creator-tag">Creator</span></p>
      )}
      {players.length > 0 && (
        <table className="elo-leaderboard" aria-label="Top 50 ranked 3×3 players by Elo">
          <thead>
            <tr>
              <th scope="col">Rank</th>
              <th scope="col">Player</th>
              <th scope="col">Elo</th>
              <th scope="col">Games</th>
            </tr>
          </thead>
          <tbody>
            {players.map((player) => (
              <tr key={player.username} className={player.username === username ? 'leaderboard-current' : undefined}>
                <td className="mono">{player.rank}</td>
                <th scope="row">
                  <span className="row-gap-xs room-actions leaderboard-player">
                    <span>{player.username}{player.username === username && <span className="muted"> (you)</span>}</span>
                    {player.creator && <span className="pill-tag creator-tag">Creator</span>}
                  </span>
                </th>
                <td className="mono">{player.rating}</td>
                <td className="mono">{player.games}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}

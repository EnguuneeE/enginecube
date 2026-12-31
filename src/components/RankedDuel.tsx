import { FormEvent, useCallback, useEffect, useRef, useState } from 'react';
import { CameraMetricsSummary, LivenessDirection } from '../engine/anticheat';
import { formatTime } from '../engine/stats';
import { challengeInviteLink, readChallengeInvite } from '../net/roomInvite';
import { notifyPresenceAccountChanged } from '../net/presence';
import { CameraPanel } from './CameraPanel';
import { EloLeaderboard } from './EloLeaderboard';

interface Account {
  username: string;
  rating: number;
  games: number;
  creator?: true;
}

type QueueMode = 'ranked' | 'unranked';
type MatchMode = QueueMode | 'friendly';

type RankedEvent =
  | { type: 'queued'; mode: QueueMode; rating: number }
  | { type: 'challenged'; direction: LivenessDirection; opponent: string; opponentRating: number }
  | { type: 'invited' | 'invitationSent'; id: string; username: string }
  | { type: 'invitationClosed'; id: string; message: string }
  | { type: 'friendlyMatch' | 'unrankedMatch'; opponent: string }
  | { type: 'scramble'; scramble: string; startInMs: number }
  | { type: 'submitted' }
  | { type: 'cancelled' | 'error'; message: string }
  | { type: 'result'; ranked: boolean; ratingDelta: number; account: Account; opponent: Account; timeMs: number; opponentTimeMs: number };

type Stage = 'lobby' | 'queued' | 'challenge' | 'scramble' | 'running' | 'submitted' | 'result';
type Result = Extract<RankedEvent, { type: 'result' }>;

async function accountRequest(action = '', credentials?: { username: string; password: string }, signal?: AbortSignal) {
  const response = await fetch('/api/account' + action, {
    method: action ? 'POST' : 'GET',
    headers: credentials ? { 'Content-Type': 'application/json' } : undefined,
    body: credentials ? JSON.stringify(credentials) : undefined,
    signal,
  });
  if (!response.headers.get('content-type')?.includes('application/json')) {
    throw new Error('Accounts are unavailable on this host.');
  }
  const data = await response.json();
  if (!response.ok) throw new Error(data.error ?? 'Account request failed.');
  return data.account as Account | null;
}

export function RankedDuel({ onOpenDuels }: { onOpenDuels: () => void }) {
  const [account, setAccount] = useState<Account | null>(null);
  const [loading, setLoading] = useState(true);
  const [available, setAvailable] = useState(true);
  const [accountAttempt, setAccountAttempt] = useState(0);
  const [authMode, setAuthMode] = useState<'login' | 'register'>('login');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [stage, setStage] = useState<Stage>('lobby');
  const [connection, setConnection] = useState<'connecting' | 'open' | 'closed'>('connecting');
  const [connectionAttempt, setConnectionAttempt] = useState(0);
  const [invitation, setInvitation] = useState<{ id: string; username: string; incoming: boolean } | null>(null);
  const [notice, setNotice] = useState('');
  const [invitedBy] = useState(readChallengeInvite);
  const [showInviteLink, setShowInviteLink] = useState(false);
  const [mode, setMode] = useState<MatchMode>('ranked');
  const [opponent, setOpponent] = useState<{ username: string; rating?: number } | null>(null);
  const [direction, setDirection] = useState<LivenessDirection>('left');
  const [passed, setPassed] = useState(false);
  const [scramble, setScramble] = useState('');
  const [startSeconds, setStartSeconds] = useState(0);
  const [elapsedMs, setElapsedMs] = useState(0);
  const [result, setResult] = useState<Result | null>(null);
  const socket = useRef<WebSocket | null>(null);
  const startedAt = useRef(0);
  const startDeadline = useRef(0);
  const metrics = useRef<CameraMetricsSummary | null>(null);
  const claimStage = useRef<Stage>('lobby');
  const inCamera = mode === 'ranked' && (stage === 'challenge' || stage === 'scramble' || stage === 'running');
  const username = account?.username;

  const go = useCallback((next: Stage) => {
    claimStage.current = next;
    setStage(next);
  }, []);

  useEffect(() => {
    if (stage !== 'scramble') return;
    const interval = window.setInterval(() => {
      setStartSeconds(Math.max(0, Math.ceil((startDeadline.current - performance.now()) / 1000)));
    }, 200);
    return () => window.clearInterval(interval);
  }, [stage]);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    accountRequest('', undefined, controller.signal)
      .then((current) => {
        if (controller.signal.aborted) return;
        setAvailable(true);
        setAccount(current);
      })
      .catch((err) => {
        if (controller.signal.aborted) return;
        setError(err instanceof Error ? err.message : 'Could not load your account.');
        setAvailable(false);
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [accountAttempt]);

  function send(message: object) {
    if (socket.current?.readyState !== WebSocket.OPEN) return false;
    socket.current.send(JSON.stringify(message));
    return true;
  }

  function leave() {
    send({ type: 'leave' });
    go('lobby');
  }

  useEffect(() => {
    if (stage !== 'running') return;
    const interval = window.setInterval(() => setElapsedMs(performance.now() - startedAt.current), 50);
    return () => window.clearInterval(interval);
  }, [stage]);

  useEffect(() => {
    if (!inCamera) return;
    function checkVisibility() {
      if (!document.hidden) return;
      socket.current?.close();
      go('lobby');
      setError('Keep the ranked duel open during the camera check and solve. Elo was unchanged.');
    }
    document.addEventListener('visibilitychange', checkVisibility);
    return () => document.removeEventListener('visibilitychange', checkVisibility);
  }, [go, inCamera]);

  async function submitAuth(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const form = event.currentTarget;
    const data = new FormData(form);
    setBusy(true);
    setError('');
    try {
      const next = await accountRequest('/' + authMode, {
        username: String(data.get('username')),
        password: String(data.get('password')),
      });
      form.reset();
      setAccount(next);
      notifyPresenceAccountChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Account request failed.');
    } finally {
      setBusy(false);
    }
  }

  async function signOut() {
    setBusy(true);
    setError('');
    setNotice('');
    setShowInviteLink(false);
    try {
      setAccount(await accountRequest('/logout'));
      notifyPresenceAccountChanged();
      go('lobby');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not sign out.');
    } finally {
      setBusy(false);
    }
  }

  async function reconnect() {
    setBusy(true);
    setError('');
    try {
      const current = await accountRequest();
      setAccount(current);
      if (current) setConnectionAttempt((attempt) => attempt + 1);
      else {
        notifyPresenceAccountChanged();
        go('lobby');
        setError('Your session expired. Sign in again to play.');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not reconnect.');
    } finally {
      setBusy(false);
    }
  }

  useEffect(() => {
    if (!username) return;
    setConnection('connecting');
    const url = new URL('/ranked', window.location.href);
    url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
    const ws = new WebSocket(url);
    socket.current = ws;
    const timeout = window.setTimeout(() => ws.close(), 45000);
    ws.onopen = () => {
      window.clearTimeout(timeout);
      if (socket.current === ws) setConnection('open');
    };
    ws.onclose = (event) => {
      window.clearTimeout(timeout);
      if (socket.current !== ws) return;
      socket.current = null;
      setConnection('closed');
      setInvitation(null);
      if (event.code === 1008 && event.reason === 'Sign in again') {
        setAccount(null);
        notifyPresenceAccountChanged();
        go('lobby');
        setError('Your session expired. Sign in again to play.');
        return;
      }
      if (claimStage.current === 'lobby' || claimStage.current === 'result') return;
      go('lobby');
      setError('The duel connection closed. Reconnect to play again.');
    };
    ws.onmessage = ({ data }) => {
      if (socket.current !== ws) return;
      const message = JSON.parse(data) as RankedEvent;
      switch (message.type) {
        case 'queued':
          setMode(message.mode);
          setAccount((current) => current ? { ...current, rating: message.rating } : null);
          go('queued');
          break;
        case 'challenged':
        case 'friendlyMatch':
        case 'unrankedMatch':
          setError('');
          setNotice('');
          setInvitation(null);
          setResult(null);
          setPassed(false);
          setElapsedMs(0);
          metrics.current = null;
          if (message.type !== 'challenged') {
            setMode(message.type === 'unrankedMatch' ? 'unranked' : 'friendly');
            setOpponent({ username: message.opponent });
            break;
          }
          setMode('ranked');
          setOpponent({ username: message.opponent, rating: message.opponentRating });
          setDirection(message.direction);
          go('challenge');
          break;
        case 'invited':
        case 'invitationSent':
          setError('');
          setNotice('');
          setInvitation({ id: message.id, username: message.username, incoming: message.type === 'invited' });
          break;
        case 'invitationClosed':
          setInvitation((current) => current?.id === message.id ? null : current);
          setNotice(message.message);
          break;
        case 'scramble': {
          const startInMs = message.startInMs ?? 45000;
          setScramble(message.scramble);
          startDeadline.current = performance.now() + startInMs;
          setStartSeconds(Math.ceil(startInMs / 1000));
          go('scramble');
          break;
        }
        case 'submitted':
          go('submitted');
          break;
        case 'result':
          setAccount(message.account);
          setResult(message);
          go('result');
          break;
        case 'cancelled':
          setNotice(message.message);
          go('lobby');
          break;
        case 'error':
          setError(message.message);
          if (claimStage.current === 'queued') go('lobby');
          break;
      }
    };
    return () => {
      if (socket.current === ws) socket.current = null;
      window.clearTimeout(timeout);
      ws.close();
    };
  }, [connectionAttempt, go, username]);

  function findMatch(nextMode: QueueMode) {
    const current = claimStage.current;
    const canSwitch = mode === 'ranked' && (current === 'challenge' || current === 'scramble');
    if (current !== 'lobby' && (!canSwitch || nextMode !== 'unranked')) return;
    const type = nextMode === 'ranked' ? 'queue' : canSwitch ? 'switchUnranked' : 'queueUnranked';
    if (!send({ type })) return;
    setError('');
    setNotice('');
    setMode(nextMode);
    go('queued');
  }

  function challengePlayer(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const target = new FormData(event.currentTarget).get('opponent');
    if (typeof target !== 'string' || !send({ type: 'invite', username: target.trim() })) return;
    setError('');
    setNotice('');
  }

  async function copyChallengeLink() {
    if (!username) return;
    const link = challengeInviteLink(username);
    try {
      await navigator.clipboard.writeText(link);
      setNotice('Challenge link copied.');
      setShowInviteLink(false);
    } catch {
      setShowInviteLink(true);
    }
  }

  function start() {
    if (claimStage.current !== 'scramble' || performance.now() >= startDeadline.current || (mode === 'ranked' && !passed)) return;
    if (!send({ type: 'start' })) return;
    startedAt.current = performance.now();
    go('running');
  }

  function finish() {
    if (claimStage.current !== 'running' || !send({ type: 'finish', metrics: metrics.current })) return;
    setElapsedMs(performance.now() - startedAt.current);
    go('submitted');
  }

  return (
    <section className="duel-card ranked-card" aria-labelledby="ranked-title">
      <div className="duel-setup-head">
        <h2 id="ranked-title">
          {stage === 'lobby' || mode === 'ranked' ? 'Ranked 3×3' : mode === 'friendly' ? 'Friendly 3×3 duel' : 'Unranked 3×3 duel'}
        </h2>
      </div>
      {error && <p className="online-error" role="alert">{error}</p>}
      {account && notice && <p role="status">{notice}</p>}
      {loading && <p role="status">Loading account…</p>}
      {!loading && !available && (
        <div className="row-gap-xs room-actions">
          <button className="btn-sm" onClick={() => {
            setError('');
            setAccountAttempt((attempt) => attempt + 1);
          }}>Try again</button>
          <button className="btn-sm" onClick={onOpenDuels}>Open casual duels</button>
        </div>
      )}
      {!loading && available && !account && invitedBy && (
        <p>Sign in or create an account to challenge {invitedBy}.</p>
      )}
      {!loading && available && !account && (
        <form className="duel-field" onSubmit={submitAuth}>
          <div className="seg-group full" role="group" aria-label="Account action">
            <button type="button" aria-pressed={authMode === 'login'} className={authMode === 'login' ? 'active' : ''}
              disabled={busy} onClick={() => { setAuthMode('login'); setError(''); }}>Sign in</button>
            <button type="button" aria-pressed={authMode === 'register'} className={authMode === 'register' ? 'active' : ''}
              disabled={busy} onClick={() => { setAuthMode('register'); setError(''); }}>Sign up</button>
          </div>
          <label className="duel-field">
            <span className="detail-label">Username</span>
            <input className="input" name="username" autoComplete="username" autoCapitalize="none"
              spellCheck={false} minLength={3} maxLength={20} pattern="[a-zA-Z0-9_]+"
              aria-describedby={authMode === 'register' ? 'ranked-username-help' : undefined} required />
            {authMode === 'register' && <span id="ranked-username-help" className="muted">3–20 letters, numbers, or underscores.</span>}
          </label>
          <label className="duel-field">
            <span className="detail-label">Password</span>
            <input className="input" name="password" type="password" minLength={12} maxLength={128}
              autoComplete={authMode === 'register' ? 'new-password' : 'current-password'}
              aria-describedby={authMode === 'register' ? 'ranked-password-help' : undefined} required />
            {authMode === 'register' && <span id="ranked-password-help" className="muted">Use at least 12 characters.</span>}
          </label>
          <div className="row-gap-xs">
            <button className="btn-sm primary" disabled={busy}>{authMode === 'register' ? 'Create account' : 'Sign in'}</button>
          </div>
        </form>
      )}
      {account && (
        <>
          <div className="row-gap-xs room-actions">
            <strong>{account.username}</strong>
            {account.creator && <span className="pill-tag creator-tag">Creator</span>}
            <span className="pill-tag mono">{account.rating} Elo · {account.games} ranked games</span>
            {(stage === 'lobby' || stage === 'result') && <button className="btn-sm" disabled={busy} onClick={() => void signOut()}>Sign out</button>}
          </div>
          {connection === 'connecting' && <p role="status">Connecting…</p>}
          {connection === 'closed' && (
            <button className="btn-sm" disabled={busy} onClick={() => void reconnect()}>Reconnect</button>
          )}
          {invitation && (
            <section className="online-panel" aria-label="Friendly challenge">
              <p role="status">
                {invitation.incoming ? `${invitation.username} challenged you to a friendly duel.` : `Waiting for ${invitation.username} to respond.`}
              </p>
              <div className="row-gap-xs">
                {invitation.incoming ? (
                  <>
                    <button className="btn-sm primary" onClick={() => send({ type: 'acceptInvitation', id: invitation.id })}>Accept</button>
                    <button className="btn-sm" onClick={() => send({ type: 'declineInvitation', id: invitation.id })}>Decline</button>
                  </>
                ) : (
                  <button className="btn-sm" onClick={() => send({ type: 'cancelInvitation', id: invitation.id })}>Cancel challenge</button>
                )}
              </div>
            </section>
          )}
          {stage === 'lobby' && (
            <>
              <p className="muted">Ranked play requires a camera and pairs you with someone within 50 Elo. Unranked play works without a camera and leaves Elo unchanged.</p>
              <div className="row-gap-xs room-actions">
                <button className="btn-sm primary" disabled={busy || connection !== 'open' || Boolean(invitation)}
                  onClick={() => findMatch('ranked')}>Find ranked match</button>
                <button className="btn-sm" disabled={busy || connection !== 'open' || Boolean(invitation)}
                  onClick={() => findMatch('unranked')}>Play unranked</button>
              </div>
              <form className="duel-field" onSubmit={challengePlayer}>
                <label className="detail-label" htmlFor="friendly-opponent">Challenge a player</label>
                <div className="row-gap-xs room-actions">
                  <input className="input" id="friendly-opponent" name="opponent" placeholder="Username"
                    autoComplete="off" autoCapitalize="none" spellCheck={false}
                    defaultValue={invitedBy} required minLength={3} maxLength={20} pattern="[a-zA-Z0-9_]+" />
                  <button className="btn-sm" disabled={busy || connection !== 'open' || Boolean(invitation)}>Send challenge</button>
                </div>
                <p className="muted">Ask the other player to open Ranked. Friendly duels leave Elo unchanged.</p>
              </form>
              <div className="row-gap-xs">
                <button className="btn-sm" onClick={() => void copyChallengeLink()}>Copy my challenge link</button>
              </div>
              {showInviteLink && (
                <label className="duel-field">
                  <span className="detail-label">Your challenge link</span>
                  <input className="input mono" readOnly value={challengeInviteLink(account.username)}
                    onFocus={(event) => event.target.select()} />
                </label>
              )}
            </>
          )}
          {stage === 'queued' && <p role="status">{mode === 'ranked' ? 'Looking for an opponent within 50 Elo…' : 'Looking for an unranked opponent…'}</p>}
          {stage === 'challenge' && (
            <>
              <p role="status">{passed ? 'Camera check passed. Waiting for your opponent.' : 'Pass the camera check to reveal the scramble.'}</p>
              <div className="row-gap-xs">
                <button className="btn-sm" onClick={() => findMatch('unranked')}>Play unranked</button>
              </div>
            </>
          )}
          {(stage === 'scramble' || stage === 'running') && (
            <>
              <p className="mono ranked-scramble">{scramble}</p>
              {stage === 'scramble' ? (
                <>
                  <p>Apply the scramble, then start your solve.</p>
                  <p role="timer" className="mono">Time to start {startSeconds}s</p>
                  <div className="row-gap-xs room-actions">
                    <button className="btn-sm primary" disabled={startSeconds === 0 || (mode === 'ranked' && !passed)} onClick={start}>Start solve</button>
                    {mode === 'ranked' && !passed && <button className="btn-sm" onClick={() => findMatch('unranked')}>Play unranked</button>}
                  </div>
                </>
              ) : (
                <button className="btn-sm primary" onClick={finish}>Stop solve · {formatTime(elapsedMs, 2)}</button>
              )}
            </>
          )}
          {inCamera && (
            <CameraPanel
              running={stage === 'running'}
              onMetrics={(sample) => { metrics.current = sample; }}
              rankedDirection={direction}
              onLivenessPass={() => {
                if (claimStage.current === 'scramble' ||
                  (claimStage.current === 'challenge' && send({ type: 'ready', direction }))) setPassed(true);
              }}
              onCameraUnavailable={() => {
                metrics.current = null;
                setPassed(false);
              }}
              lockFacing={passed}
            />
          )}
          {stage === 'submitted' && <p role="status">Solve submitted. Waiting for your opponent.</p>}
          {stage === 'result' && result && (
            <>
              <p role="status">
                {result.timeMs < result.opponentTimeMs ? 'You won' : result.timeMs > result.opponentTimeMs ? 'You lost' : 'Draw'}
                {' · '}{formatTime(result.timeMs, 3)} vs {formatTime(result.opponentTimeMs, 3)} ({result.opponent.username})
              </p>
              <p className="muted">
                {result.ranked && result.ratingDelta !== 0
                  ? `${result.ratingDelta > 0 ? '+' : ''}${result.ratingDelta} Elo · New rating ${result.account.rating}`
                  : 'Elo unchanged.'}
              </p>
              <button className="btn-sm primary" onClick={() => go('lobby')}>Play again</button>
            </>
          )}
          {stage !== 'lobby' && stage !== 'result' && (
            <button className="btn-sm" onClick={leave}>
              {stage === 'queued' ? 'Cancel search' : 'Leave match'}
            </button>
          )}
          {opponent && (stage === 'challenge' || stage === 'scramble' || stage === 'running' || stage === 'submitted') && (
            <span className="muted">Opponent {opponent.username}{opponent.rating !== undefined && ` · ${opponent.rating} Elo`}</span>
          )}
        </>
      )}
      {(stage === 'lobby' || stage === 'result') && <EloLeaderboard username={username} />}
    </section>
  );
}

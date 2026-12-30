import { useState } from 'react';
import { readRoomInvite, roomInviteLink } from '../net/roomInvite';
import { RoomRequest, ServerConnectionApi } from '../net/serverPeer';

interface ServerLinkPanelProps {
  conn: ServerConnectionApi;
  localName: string;
  peerName: string;
  onStartAsHost: () => void;
  onLeave: () => void;
}

const SERVER_URL_KEY = 'enginecube.serverUrl';
const SAME_ORIGIN_RELAY = import.meta.env.VITE_SAME_ORIGIN_RELAY === 'true'
  ? window.location.origin
  : '';

function defaultRelayUrl(): string {
  try {
    const saved = localStorage.getItem(SERVER_URL_KEY)?.trim();
    if (saved) return saved;
  } catch {
    // A configured relay still works when browser storage is unavailable.
  }
  return import.meta.env.VITE_SERVER_URL?.trim() ||
    SAME_ORIGIN_RELAY ||
    (import.meta.env.DEV ? `http://${window.location.hostname}:8787` : '');
}

export function ServerLinkPanel({ conn, localName, peerName, onStartAsHost, onLeave }: ServerLinkPanelProps) {
  const [invite] = useState(readRoomInvite);
  const [url, setUrl] = useState(() => invite?.server || defaultRelayUrl());
  const [joinCode, setJoinCode] = useState(invite?.code ?? '');
  const [showRelay, setShowRelay] = useState(!url || Boolean(invite?.server));
  const [copyStatus, setCopyStatus] = useState('');
  const connecting = conn.status === 'connecting';
  const inRoom = conn.status === 'waiting' || conn.isConnected;
  const shareLink = inRoom && conn.role === 'host' ? roomInviteLink(conn.roomCode, conn.relayUrl) : '';
  const canJoin = Boolean(url.trim()) && /^[A-Z0-9]{6}$/.test(joinCode);

  const requestRoom = (request: RoomRequest) => {
    setCopyStatus('');
    if (!invite) {
      try {
        localStorage.setItem(SERVER_URL_KEY, url.trim());
      } catch {
        // Joining does not depend on browser storage.
      }
    }
    conn.enterRoom(url, request);
  };

  const copyInvite = async () => {
    try {
      await navigator.clipboard.writeText(shareLink);
      setCopyStatus('Invite link copied.');
    } catch {
      setCopyStatus('Select the invite link and copy it manually.');
    }
  };

  return (
    <section className="online-panel" aria-label="Server room connection">
      <div className="camera-head">
        <span className="detail-label">Server room</span>
        <span className="pill-tag mono" role="status">
          {conn.isConnected
            ? `Connected${peerName ? ` to ${peerName}` : ''}`
            : conn.status === 'waiting' ? 'Waiting for opponent'
              : connecting ? 'Connecting…' : 'Not connected'}
        </span>
      </div>

      {conn.error && <p className="online-error" role="alert">{conn.error}</p>}

      {!inRoom && (
        <>
          <details className="duel-field" open={showRelay} onToggle={(e) => setShowRelay(e.currentTarget.open)}>
            <summary>Relay server</summary>
            <label className="duel-field mt-xs">
              <span className="detail-label">Relay URL</span>
              <input
                className="input mono"
                value={url}
                onChange={(e) => setUrl(e.target.value)}
                placeholder="https://your-duel-relay.example.com"
                inputMode="url"
                autoComplete="off"
                autoCapitalize="none"
                spellCheck={false}
                disabled={connecting}
              />
            </label>
          </details>
          {connecting ? (
            <button className="btn-sm" onClick={conn.disconnect}>Cancel</button>
          ) : (
            <>
              {!invite && (
                <button
                  className="btn-sm primary"
                  disabled={!url.trim()}
                  onClick={() => requestRoom({ kind: 'create', name: localName })}
                >
                  Create room
                </button>
              )}
              <form className="duel-field" onSubmit={(e) => {
                e.preventDefault();
                if (canJoin) requestRoom({ kind: 'join', name: localName, roomCode: joinCode });
              }}>
                <label className="detail-label" htmlFor="duel-room-code">Room code</label>
                <div className="row-gap-xs room-actions">
                  <input
                    id="duel-room-code"
                    className="input mono room-code-input"
                    value={joinCode}
                    onChange={(e) => setJoinCode(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6))}
                    placeholder="ABC123"
                    autoCapitalize="characters"
                    autoComplete="off"
                    spellCheck={false}
                  />
                  <button className={`btn-sm${invite ? ' primary' : ''}`} disabled={!canJoin}>Join room</button>
                </div>
              </form>
            </>
          )}
        </>
      )}

      {conn.status === 'waiting' && shareLink && (
        <>
          <div className="room-code-display mono">{conn.roomCode}</div>
          <label className="duel-field">
            <span className="detail-label">Invite link</span>
            <input className="input mono" readOnly value={shareLink} onFocus={(e) => e.target.select()} />
          </label>
          <div className="row-gap-xs room-actions">
            <button className="btn-sm primary" onClick={() => void copyInvite()}>Copy invite link</button>
            <button className="btn-sm danger-btn" onClick={onLeave}>Leave room</button>
          </div>
          {copyStatus && <span role="status" className="muted">{copyStatus}</span>}
        </>
      )}

      {conn.isConnected && (
        <div className="online-connected">
          <div className="row-gap-xs room-actions">
            {conn.role === 'host' ? (
              <button className="btn-sm primary" onClick={onStartAsHost}>Start match (you host)</button>
            ) : (
              <span className="pill-tag">Waiting for the host to start…</span>
            )}
            <button className="btn-sm danger-btn" onClick={onLeave}>Disconnect</button>
          </div>
        </div>
      )}
    </section>
  );
}

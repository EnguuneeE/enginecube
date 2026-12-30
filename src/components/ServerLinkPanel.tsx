import { useState } from 'react';
import { ServerConnectionApi } from '../net/serverPeer';

interface ServerLinkPanelProps {
  conn: ServerConnectionApi;
  localName: string;
  peerName: string;
  onStartAsHost: () => void;
  onLeave: () => void;
}

const SERVER_URL_KEY = 'enginecube.serverUrl';

function initialServerUrl(): string {
  try {
    return (
      window.localStorage.getItem(SERVER_URL_KEY) ??
      (import.meta.env.VITE_SERVER_URL as string | undefined) ??
      ''
    );
  } catch {
    return '';
  }
}

function initialRoomFromHash(): string {
  try {
    const match = window.location.hash.match(/room=([A-Za-z0-9]+)/i);
    return match ? match[1].toUpperCase() : '';
  } catch {
    return '';
  }
}

export function ServerLinkPanel({ conn, localName, peerName, onStartAsHost, onLeave }: ServerLinkPanelProps) {
  const [url, setUrl] = useState(initialServerUrl);
  const [joinCode, setJoinCode] = useState(initialRoomFromHash);
  const [copied, setCopied] = useState(false);

  const handleConnect = () => {
    try {
      window.localStorage.setItem(SERVER_URL_KEY, url.trim());
    } catch {
      // ignore storage failures
    }
    conn.connect(url);
  };

  const copyInviteLink = () => {
    const link = `${window.location.origin}${window.location.pathname}#room=${conn.roomCode}`;
    void navigator.clipboard.writeText(link);
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1200);
  };

  const statusLabel =
    conn.status === 'connected'
      ? `Connected${peerName ? ` to ${peerName}` : ''}`
      : conn.status === 'connecting'
        ? 'Connecting…'
        : conn.status === 'lobby'
          ? 'Connected to server'
          : conn.status === 'waiting'
            ? 'In room — waiting for opponent'
            : conn.status === 'error'
              ? 'Connection error'
              : 'Not connected';

  return (
    <section className="online-panel" aria-label="Server room connection">
      <div className="camera-head">
        <span className="detail-label">Server room</span>
        <span className="pill-tag mono">
          <span className={`cam-dot ${conn.isConnected ? 'on' : ''}`} aria-hidden="true" />
          {statusLabel}
        </span>
      </div>

      {conn.error && <p className="online-error">{conn.error}</p>}

      {!conn.isSocketOpen && (
        <>
          <p className="muted duel-hint">
            Connect to the duel relay server (deploy <code>server/server.mjs</code> — see
            render.yaml). The server enforces scramble commitments and commit–reveal timing for
            both players.
          </p>
          <div className="duel-field">
            <span className="detail-label">Server URL</span>
            <input
              className="input mono"
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              placeholder="wss://your-server.example.com or https://…"
              autoComplete="off"
            />
          </div>
          <button
            className="btn-sm primary"
            disabled={conn.status === 'connecting' || url.trim().length < 8}
            onClick={handleConnect}
          >
            Connect to server
          </button>
        </>
      )}

      {conn.status === 'lobby' && (
        <>
          <div className="row-gap-xs">
            <button className="btn-sm primary" onClick={() => conn.createRoom(localName)}>
              Create room
            </button>
            <button className="btn-sm danger-btn" onClick={() => conn.disconnect()}>
              Disconnect
            </button>
          </div>
          <div className="duel-field">
            <span className="detail-label">…or join a room code</span>
            <div className="row-gap-xs">
              <input
                className="input mono room-code-input"
                value={joinCode}
                maxLength={6}
                onChange={(e) => setJoinCode(e.target.value.toUpperCase())}
                placeholder="ABC123"
                aria-label="Room code"
              />
              <button
                className="btn-sm"
                disabled={joinCode.trim().length < 4}
                onClick={() => conn.joinRoom(joinCode, localName)}
              >
                Join room
              </button>
            </div>
          </div>
        </>
      )}

      {conn.status === 'waiting' && (
        <>
          <div className="room-code-display mono">{conn.roomCode}</div>
          <p className="muted duel-hint">
            Share this code (or the invite link) with your opponent. They open EngineCube →
            Duels → Online → Server room, enter the same server URL, and join this code.
          </p>
          <div className="row-gap-xs">
            <button className="btn-sm" onClick={copyInviteLink}>
              {copied ? 'Copied' : 'Copy invite link'}
            </button>
            <button className="btn-sm danger-btn" onClick={() => conn.disconnect()}>
              Leave
            </button>
          </div>
        </>
      )}

      {conn.isConnected && (
        <div className="online-connected">
          <p className="muted duel-hint">
            Linked through the server (room {conn.roomCode}). The host picks the puzzle/format
            and starts; scrambles and time commitments are verified by the server before either
            side can reveal.
          </p>
          <div className="row-gap-xs">
            {conn.role === 'host' && (
              <button className="btn-sm primary" onClick={onStartAsHost}>
                Start match (you host)
              </button>
            )}
            {conn.role === 'guest' && (
              <span className="pill-tag">Waiting for the host to start…</span>
            )}
            <button className="btn-sm danger-btn" onClick={onLeave}>
              Disconnect
            </button>
          </div>
        </div>
      )}
    </section>
  );
}

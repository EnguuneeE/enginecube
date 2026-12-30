import { useState } from 'react';
import { PeerConnectionApi } from '../net/peer';

interface OnlineLinkPanelProps {
  peer: PeerConnectionApi;
  peerName: string;
  onStartAsHost: () => void;
  onLeave: () => void;
}

export function OnlineLinkPanel({ peer, peerName, onStartAsHost, onLeave }: OnlineLinkPanelProps) {
  const [remoteCode, setRemoteCode] = useState('');
  const [copyStatus, setCopyStatus] = useState('');
  const [joining, setJoining] = useState(false);

  const copyCode = async () => {
    try {
      await navigator.clipboard.writeText(peer.localCode);
      setCopyStatus('Code copied.');
    } catch {
      setCopyStatus('Select the code and copy it manually.');
    }
  };

  const statusLabel =
    peer.status === 'connected'
      ? `Connected${peerName ? ` to ${peerName}` : ''}`
      : peer.status === 'preparing'
        ? 'Preparing…'
        : peer.status === 'waiting'
          ? peer.role === 'host'
            ? 'Waiting for your opponent to reply…'
            : 'Waiting for the host to finish connecting…'
          : peer.status === 'error'
            ? 'Connection error'
            : 'Not connected';

  return (
    <section className="online-panel" aria-label="Online connection">
      <div className="camera-head">
        <span className="detail-label">Internet link (WebRTC)</span>
        <span className="pill-tag mono">
          <span className={`cam-dot ${peer.isConnected ? 'on' : ''}`} aria-hidden="true" />
          {statusLabel}
        </span>
      </div>

      {peer.error && <p className="online-error">{peer.error}</p>}
      {peer.localCode && copyStatus && <p role="status" className="muted">{copyStatus}</p>}

      {!peer.isConnected && peer.role === null && (
        <>
          <p className="muted duel-hint">
            No account or server needed: exchange two short codes with your opponent (chat,
            voice call, messages — any way you like) and you are directly linked peer-to-peer.
          </p>
          <div className="row-gap-xs">
            <button className="btn-sm primary" onClick={() => void peer.generateOffer()}>
              I’m hosting — create invite code
            </button>
            <button className="btn-sm" onClick={() => setJoining((v) => !v)}>
              I have an invite
            </button>
          </div>
          {joining && (
            <div className="duel-field">
              <span className="detail-label">Paste the host’s invite code</span>
              <textarea
                className="input mono duel-code-input"
                rows={3}
                value={remoteCode}
                onChange={(e) => setRemoteCode(e.target.value)}
                placeholder="Paste invite code here…"
              />
              <button
                className="btn-sm primary"
                disabled={
                  peer.status === 'preparing' || remoteCode.trim().length < 20
                }
                onClick={() => void peer.generateAnswer(remoteCode)}
              >
                Create my reply code
              </button>
            </div>
          )}
        </>
      )}

      {!peer.isConnected && peer.role === 'host' && (
        <>
          <div className="duel-field">
            <span className="detail-label">1 · Send this invite code to your opponent</span>
            <textarea
              className="input mono duel-code-input"
              rows={3}
              value={peer.localCode}
              readOnly
              onFocus={(e) => e.target.select()}
              placeholder="Generate an invite code first…"
            />
            <div className="row-gap-xs room-actions">
              <button className="btn-sm" onClick={() => void copyCode()} disabled={!peer.localCode}>
                Copy code
              </button>
              <button className="btn-sm" disabled={peer.status === 'preparing'} onClick={() => {
                setCopyStatus('');
                void peer.generateOffer();
              }}>
                Regenerate
              </button>
            </div>
          </div>
          <div className="duel-field">
            <span className="detail-label">2 · Paste your opponent’s reply code</span>
            <textarea
              className="input mono duel-code-input"
              rows={3}
              value={remoteCode}
              onChange={(e) => setRemoteCode(e.target.value)}
              placeholder="Paste reply code here…"
            />
            <button
              className="btn-sm primary"
              disabled={peer.status === 'preparing' || remoteCode.trim().length < 20}
              onClick={() => void peer.completeFromAnswer(remoteCode)}
            >
              Complete connection
            </button>
          </div>
        </>
      )}

      {!peer.isConnected && peer.role === 'guest' && peer.localCode && (
        <div className="duel-field">
          <span className="detail-label">Send this reply code back to the host</span>
          <textarea
            className="input mono duel-code-input"
            rows={3}
            value={peer.localCode}
            readOnly
            onFocus={(e) => e.target.select()}
          />
          <button className="btn-sm" onClick={() => void copyCode()}>
            Copy code
          </button>
          <p className="muted duel-hint">
            Once the host pastes it, you will connect automatically. Stay on this tab/name —
            the host picks the puzzle and format and starts the match.
          </p>
        </div>
      )}

      {!peer.isConnected && peer.role && (
        <button className="btn-sm" onClick={() => {
          setCopyStatus('');
          onLeave();
        }}>Cancel connection</button>
      )}

      {peer.isConnected && (
        <div className="online-connected">
          <p className="muted duel-hint">
            Linked peer-to-peer. Times are locked in with hash commitments before either side
            reveals, so neither player can adjust after seeing the other’s result. Camera
            attestation (if enabled) is included in each commitment.
          </p>
          <div className="row-gap-xs">
            {peer.role === 'host' && (
              <button className="btn-sm primary" onClick={onStartAsHost}>
                Start match (you host)
              </button>
            )}
            {peer.role === 'guest' && (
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

import { useCallback, useEffect, useRef, useState } from 'react';
import { OnlineMessage } from './protocol';

/**
 * Manual-signaling WebRTC peer connection: codes are exchanged by copy/paste,
 * so the game works from a purely static host (e.g. GitHub Pages) with no
 * signaling server. A single STUN server is used to help NAT traversal.
 */
export type PeerStatus = 'idle' | 'preparing' | 'waiting' | 'connected' | 'error';
export type PeerRole = 'host' | 'guest';

export interface PeerHandlers {
  onMessage: (msg: OnlineMessage) => void;
  onOpen: () => void;
  onDisconnect: () => void;
}

const RTC_CONFIG: RTCConfiguration = {
  iceServers: [{ urls: 'stun:stun.l.google.com:19302' }],
};

function encodeDescription(desc: RTCSessionDescriptionInit): string {
  const json = JSON.stringify(desc);
  const bytes = new TextEncoder().encode(json);
  let binary = '';
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK) {
    binary += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  }
  return btoa(binary);
}

function decodeDescription(code: string, expectedType: 'offer' | 'answer'): RTCSessionDescriptionInit {
  const binary = atob(code.trim());
  const bytes = Uint8Array.from(binary, (c) => c.charCodeAt(0));
  const parsed = JSON.parse(new TextDecoder().decode(bytes)) as RTCSessionDescriptionInit;
  if (parsed.type !== expectedType || typeof parsed.sdp !== 'string') {
    throw new Error(`Expected a ${expectedType} code.`);
  }
  return parsed;
}

function waitForIceComplete(pc: RTCPeerConnection, timeoutMs = 5000): Promise<void> {
  if (pc.iceGatheringState === 'complete') return Promise.resolve();
  return new Promise((resolve) => {
    const done = () => {
      window.clearTimeout(timeout);
      pc.removeEventListener('icegatheringstatechange', check);
      resolve();
    };
    const check = () => {
      if (pc.iceGatheringState === 'complete') done();
    };
    const timeout = window.setTimeout(done, timeoutMs);
    pc.addEventListener('icegatheringstatechange', check);
  });
}

export function usePeerConnection(handlers: PeerHandlers) {
  const pcRef = useRef<RTCPeerConnection | null>(null);
  const channelRef = useRef<RTCDataChannel | null>(null);
  const handlersRef = useRef(handlers);
  const wasOpenRef = useRef(false);
  const disconnectNotifiedRef = useRef(false);

  const [status, setStatus] = useState<PeerStatus>('idle');
  const [role, setRole] = useState<PeerRole | null>(null);
  const [localCode, setLocalCode] = useState('');
  const [error, setError] = useState<string | null>(null);

  // Always point at the latest handlers without resubscribing the channel.
  handlersRef.current = handlers;
  useEffect(() => {
    handlersRef.current = handlers;
  });

  const notifyDisconnect = useCallback(() => {
    wasOpenRef.current = false;
    if (disconnectNotifiedRef.current) return;
    disconnectNotifiedRef.current = true;
    handlersRef.current.onDisconnect();
  }, []);

  const attachChannel = useCallback(
    (channel: RTCDataChannel) => {
      channelRef.current = channel;
      channel.onopen = () => {
        wasOpenRef.current = true;
        disconnectNotifiedRef.current = false;
        setStatus('connected');
        setError(null);
        handlersRef.current.onOpen();
      };
      channel.onmessage = (ev) => {
        try {
          const msg = JSON.parse(String(ev.data)) as OnlineMessage;
          if (msg && typeof msg === 'object' && typeof msg.type === 'string') {
            handlersRef.current.onMessage(msg);
          }
        } catch {
          // ignore malformed messages
        }
      };
      channel.onclose = () => {
        setStatus((s) => (s === 'connected' ? 'idle' : s));
        if (wasOpenRef.current) notifyDisconnect();
      };
      channel.onerror = () => {
        if (wasOpenRef.current) notifyDisconnect();
      };
    },
    [notifyDisconnect]
  );

  const teardown = useCallback(() => {
    const channel = channelRef.current;
    const pc = pcRef.current;
    channelRef.current = null;
    pcRef.current = null;
    wasOpenRef.current = false;
    if (channel) {
      channel.onopen = null;
      channel.onclose = null;
      channel.onmessage = null;
      channel.onerror = null;
    }
    if (pc) pc.ondatachannel = null;
    try {
      channel?.close();
    } catch {
      // ignore
    }
    try {
      pc?.close();
    } catch {
      // ignore
    }
  }, []);

  useEffect(() => teardown, [teardown]);

  const fail = useCallback((message: string) => {
    setError(message);
    setStatus('error');
  }, []);

  const createPeerConnection = useCallback(() => {
    teardown();
    const pc = new RTCPeerConnection(RTC_CONFIG);
    pcRef.current = pc;
    return pc;
  }, [teardown]);

  const generateOffer = useCallback(async () => {
    if (typeof RTCPeerConnection === 'undefined') {
      fail('WebRTC is not supported in this browser.');
      return;
    }
    let pc: RTCPeerConnection | undefined;
    try {
      setStatus('preparing');
      setError(null);
      setRole('host');
      setLocalCode('');
      pc = createPeerConnection();
      const channel = pc.createDataChannel('enginecube-duel');
      attachChannel(channel);
      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      await waitForIceComplete(pc);
      if (pcRef.current !== pc) return;
      if (!pc.localDescription) throw new Error('Could not create an invite code.');
      setLocalCode(encodeDescription(pc.localDescription));
      setStatus('waiting');
    } catch (err) {
      if (pc && pcRef.current !== pc) return;
      fail(err instanceof Error ? err.message : 'Could not create an invite code.');
    }
  }, [attachChannel, createPeerConnection, fail]);

  const generateAnswer = useCallback(
    async (remoteCode: string) => {
      if (typeof RTCPeerConnection === 'undefined') {
        fail('WebRTC is not supported in this browser.');
        return;
      }
      let pc: RTCPeerConnection | undefined;
      try {
        setStatus('preparing');
        setError(null);
        setRole('guest');
        setLocalCode('');
        pc = createPeerConnection();
        pc.ondatachannel = (ev) => {
          if (pcRef.current === pc) attachChannel(ev.channel);
        };
        await pc.setRemoteDescription(decodeDescription(remoteCode, 'offer'));
        const answer = await pc.createAnswer();
        await pc.setLocalDescription(answer);
        await waitForIceComplete(pc);
        if (pcRef.current !== pc) return;
        if (!pc.localDescription) throw new Error('Could not create a reply code.');
        setLocalCode(encodeDescription(pc.localDescription));
        setStatus('waiting');
      } catch (err) {
        if (pc && pcRef.current !== pc) return;
        teardown();
        setRole(null);
        fail(err instanceof Error ? `Invalid invite code. ${err.message}` : 'Invalid invite code.');
      }
    },
    [attachChannel, createPeerConnection, fail, teardown]
  );

  const completeFromAnswer = useCallback(
    async (remoteCode: string) => {
      const pc = pcRef.current;
      if (!pc) {
        fail('Generate an invite code first.');
        return;
      }
      try {
        setStatus('preparing');
        setError(null);
        await pc.setRemoteDescription(decodeDescription(remoteCode, 'answer'));
        if (pcRef.current === pc) setStatus((current) => current === 'connected' ? current : 'waiting');
      } catch (err) {
        if (pcRef.current !== pc) return;
        fail(err instanceof Error ? `Invalid reply code. ${err.message}` : 'Invalid reply code.');
      }
    },
    [fail]
  );

  const send = useCallback((msg: OnlineMessage): boolean => {
    const ch = channelRef.current;
    if (!ch || ch.readyState !== 'open') return false;
    ch.send(JSON.stringify(msg));
    return true;
  }, []);

  const disconnect = useCallback(() => {
    teardown();
    setStatus('idle');
    setLocalCode('');
    setRole(null);
    setError(null);
  }, [teardown]);

  return {
    status,
    role,
    localCode,
    error,
    generateOffer,
    generateAnswer,
    completeFromAnswer,
    send,
    disconnect,
    isConnected: status === 'connected',
  };
}

export type PeerConnectionApi = ReturnType<typeof usePeerConnection>;

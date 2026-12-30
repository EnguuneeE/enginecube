import { useCallback, useEffect, useRef, useState } from 'react';
import { OnlineMessage } from './protocol';

/**
 * Client for the EngineCube relay server (server/server.mjs).
 * Exposes the same shape as usePeerConnection so the duel logic can swap
 * transports: manual WebRTC codes vs. server rooms.
 */
export type ServerConnStatus = 'idle' | 'connecting' | 'lobby' | 'waiting' | 'connected' | 'error';
export type ServerRole = 'host' | 'guest';

export interface ServerHandlers {
  onMessage: (msg: OnlineMessage) => void;
  onOpen: () => void;
  onDisconnect: () => void;
}

function normalizeServerUrl(input: string): string {
  let url = input.trim();
  if (url.startsWith('http://')) url = `ws://${url.slice('http://'.length)}`;
  else if (url.startsWith('https://')) url = `wss://${url.slice('https://'.length)}`;
  else if (!url.includes('://')) url = `wss://${url}`;
  url = url.replace(/\/+$/, '');
  if (!url.endsWith('/ws')) url = `${url}/ws`;
  return url;
}

export function useServerConnection(handlers: ServerHandlers) {
  const wsRef = useRef<WebSocket | null>(null);
  const handlersRef = useRef(handlers);
  const intentionalCloseRef = useRef(false);
  const wasConnectedRef = useRef(false);

  const [status, setStatus] = useState<ServerConnStatus>('idle');
  const [role, setRole] = useState<ServerRole | null>(null);
  const [roomCode, setRoomCode] = useState('');
  const [error, setError] = useState<string | null>(null);

  handlersRef.current = handlers;
  useEffect(() => {
    handlersRef.current = handlers;
  });

  const resetRoomState = useCallback(() => {
    setRoomCode('');
    setRole(null);
    wasConnectedRef.current = false;
  }, []);

  const connect = useCallback(
    (rawUrl: string) => {
      const url = normalizeServerUrl(rawUrl);
      try {
        wsRef.current?.close();
      } catch {
        // ignore
      }
      intentionalCloseRef.current = false;
      wasConnectedRef.current = false;
      setStatus('connecting');
      setError(null);
      resetRoomState();
      let ws: WebSocket;
      try {
        ws = new WebSocket(url);
      } catch {
        setError('Invalid server URL.');
        setStatus('error');
        return;
      }
      wsRef.current = ws;
      ws.onopen = () => {
        setStatus((s) => (s === 'connecting' ? 'lobby' : s));
        setError(null);
      };
      ws.onmessage = (ev) => {
        let env: { kind?: string; roomCode?: string; role?: string; message?: string; msg?: OnlineMessage };
        try {
          env = JSON.parse(String(ev.data));
        } catch {
          return;
        }
        switch (env.kind) {
          case 'created':
            setRoomCode(env.roomCode ?? '');
            setRole('host');
            setStatus('waiting');
            return;
          case 'joined':
            setRoomCode(env.roomCode ?? '');
            setRole('guest');
            setStatus('waiting');
            return;
          case 'peerJoined':
            wasConnectedRef.current = true;
            setStatus('connected');
            setError(null);
            handlersRef.current.onOpen();
            return;
          case 'peerLeft': {
            const was = wasConnectedRef.current;
            resetRoomState();
            setStatus('lobby');
            if (was) handlersRef.current.onDisconnect();
            return;
          }
          case 'relay':
            if (env.msg && typeof env.msg === 'object' && typeof env.msg.type === 'string') {
              handlersRef.current.onMessage(env.msg);
            }
            return;
          case 'error':
            setError(typeof env.message === 'string' ? env.message : 'Server error.');
            return;
          default:
            return;
        }
      };
      ws.onerror = () => {
        setError('Could not connect to the duel server. Check the URL and that the server is deployed.');
        setStatus((s) => (s === 'connected' ? s : 'error'));
      };
      ws.onclose = () => {
        if (intentionalCloseRef.current) {
          setStatus('idle');
          resetRoomState();
          return;
        }
        if (wasConnectedRef.current) {
          wasConnectedRef.current = false;
          handlersRef.current.onDisconnect();
        }
        if (wsRef.current === ws) {
          setStatus((s) => (s === 'connected' ? s : 'error'));
        }
      };
    },
    [resetRoomState]
  );

  const sendRaw = useCallback((payload: unknown): boolean => {
    const ws = wsRef.current;
    if (!ws || ws.readyState !== WebSocket.OPEN) return false;
    ws.send(JSON.stringify(payload));
    return true;
  }, []);

  const createRoom = useCallback(
    (name: string) => {
      setError(null);
      sendRaw({ kind: 'create', name });
    },
    [sendRaw]
  );

  const joinRoom = useCallback(
    (code: string, name: string) => {
      setError(null);
      sendRaw({ kind: 'join', roomCode: code.trim().toUpperCase(), name });
    },
    [sendRaw]
  );

  const send = useCallback(
    (msg: OnlineMessage): boolean => sendRaw({ kind: 'relay', msg }),
    [sendRaw]
  );

  const disconnect = useCallback(() => {
    intentionalCloseRef.current = true;
    try {
      wsRef.current?.close();
    } catch {
      // ignore
    }
    wsRef.current = null;
    resetRoomState();
    setStatus('idle');
    setError(null);
  }, [resetRoomState]);

  useEffect(() => {
    return () => {
      intentionalCloseRef.current = true;
      try {
        wsRef.current?.close();
      } catch {
        // ignore
      }
    };
  }, []);

  return {
    status,
    role,
    roomCode,
    error,
    connect,
    createRoom,
    joinRoom,
    send,
    disconnect,
    isConnected: status === 'connected',
    isSocketOpen: status === 'lobby' || status === 'waiting' || status === 'connected',
  };
}

export type ServerConnectionApi = ReturnType<typeof useServerConnection>;

import { useCallback, useEffect, useRef, useState } from 'react';
import { OnlineMessage } from './protocol';

/**
 * Client for the EngineCube relay server (server/server.mjs).
 * Exposes the same shape as usePeerConnection so the duel logic can swap
 * transports: manual WebRTC codes vs. server rooms.
 */
export type ServerConnStatus = 'idle' | 'connecting' | 'lobby' | 'waiting' | 'connected' | 'error';
export type ServerRole = 'host' | 'guest';
export type RoomRequest = { kind: 'create'; name: string } | { kind: 'join'; name: string; roomCode: string };

export interface ServerHandlers {
  onMessage: (msg: OnlineMessage) => void;
  onOpen: () => void;
  onDisconnect: () => void;
}

function normalizeServerUrl(input: string): string {
  const value = input.trim();
  const url = new URL(value.includes('://') ? value : `wss://${value}`);
  if (url.protocol === 'http:') url.protocol = 'ws:';
  if (url.protocol === 'https:') url.protocol = 'wss:';
  if (!['ws:', 'wss:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
    throw new Error('Enter a valid HTTP or WebSocket relay URL.');
  }
  url.pathname = url.pathname.replace(/\/+$/, '');
  if (!url.pathname.endsWith('/ws')) url.pathname = `${url.pathname.replace(/\/$/, '')}/ws`;
  return url.href;
}

export function useServerConnection(handlers: ServerHandlers) {
  const wsRef = useRef<WebSocket | null>(null);
  const handlersRef = useRef(handlers);
  const wasConnectedRef = useRef(false);

  const [status, setStatus] = useState<ServerConnStatus>('idle');
  const [role, setRole] = useState<ServerRole | null>(null);
  const [roomCode, setRoomCode] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [relayUrl, setRelayUrl] = useState('');

  handlersRef.current = handlers;
  useEffect(() => {
    handlersRef.current = handlers;
  });

  const resetRoomState = useCallback(() => {
    setRoomCode('');
    setRole(null);
    wasConnectedRef.current = false;
  }, []);

  const enterRoom = useCallback(
    (rawUrl: string, request: RoomRequest) => {
      wsRef.current?.close();
      wsRef.current = null;
      setError(null);
      resetRoomState();
      let ws: WebSocket;
      try {
        const url = normalizeServerUrl(rawUrl);
        ws = new WebSocket(url);
        setRelayUrl(url);
      } catch {
        setError('Enter a valid relay URL. Use a secure relay (wss://) for an HTTPS site.');
        setStatus('error');
        return;
      }
      setStatus('connecting');
      wsRef.current = ws;
      const timeout = window.setTimeout(() => {
        if (wsRef.current !== ws) return;
        wsRef.current = null;
        ws.close();
        setStatus('error');
        setError('The relay took too long to respond. Try again.');
      }, 45000);
      ws.onopen = () => {
        if (wsRef.current === ws) ws.send(JSON.stringify(request));
      };
      ws.onmessage = (ev) => {
        if (wsRef.current !== ws) return;
        let env: { kind?: string; roomCode?: string; role?: string; message?: string; msg?: OnlineMessage };
        try {
          env = JSON.parse(String(ev.data));
        } catch {
          return;
        }
        switch (env.kind) {
          case 'created':
            window.clearTimeout(timeout);
            setRoomCode(env.roomCode ?? '');
            setRole('host');
            setStatus('waiting');
            return;
          case 'joined':
            window.clearTimeout(timeout);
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
            window.clearTimeout(timeout);
            setStatus((current) => current === 'connecting' ? 'lobby' : current);
            setError(typeof env.message === 'string' ? env.message : 'Server error.');
            return;
          default:
            return;
        }
      };
      ws.onclose = () => {
        window.clearTimeout(timeout);
        if (wsRef.current !== ws) return;
        wsRef.current = null;
        const wasConnected = wasConnectedRef.current;
        resetRoomState();
        setStatus('error');
        setError('Connection to the duel relay closed. Check the relay URL and try again.');
        if (wasConnected) handlersRef.current.onDisconnect();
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

  const send = useCallback(
    (msg: OnlineMessage): boolean => sendRaw({ kind: 'relay', msg }),
    [sendRaw]
  );

  const disconnect = useCallback(() => {
    wsRef.current?.close();
    wsRef.current = null;
    resetRoomState();
    setStatus('idle');
    setError(null);
  }, [resetRoomState]);

  useEffect(() => {
    return () => {
      wsRef.current?.close();
      wsRef.current = null;
    };
  }, []);

  return {
    status,
    role,
    roomCode,
    error,
    relayUrl,
    enterRoom,
    send,
    disconnect,
    isConnected: status === 'connected',
  };
}

export type ServerConnectionApi = ReturnType<typeof useServerConnection>;

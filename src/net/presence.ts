import { useEffect, useState } from 'react';

const BROWSER_KEY = 'enginecube.presenceBrowser';
const ACCOUNT_EVENT = 'enginecube.presenceAccount';

function browserId() {
  const fresh = Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) => byte.toString(16).padStart(2, '0')).join('');
  try {
    const existing = localStorage.getItem(BROWSER_KEY);
    if (existing && /^[0-9a-f]{32}$/.test(existing)) return existing;
    localStorage.setItem(BROWSER_KEY, fresh);
  } catch {
    // Tabs still report presence when storage is unavailable.
  }
  return fresh;
}

export function notifyPresenceAccountChanged() {
  window.dispatchEvent(new Event(ACCOUNT_EVENT));
  try {
    localStorage.setItem(ACCOUNT_EVENT, String(Date.now()));
  } catch {
    // The current tab still receives the notification.
  }
}

export function usePresence() {
  const [creator, setCreator] = useState(false);
  useEffect(() => {
    if (!import.meta.env.DEV && import.meta.env.VITE_SAME_ORIGIN_RELAY !== 'true') return;
    const url = new URL('/presence', window.location.href);
    url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
    url.searchParams.set('browser', browserId());
    let socket: WebSocket | undefined;
    let retryTimer = 0;
    let retryMs = 2000;

    function connect() {
      const connection = new WebSocket(url);
      socket = connection;
      connection.onmessage = (event) => {
        if (socket !== connection) return;
        retryMs = 2000;
        setCreator(JSON.parse(event.data).creator === true);
      };
      connection.onclose = () => {
        if (socket !== connection) return;
        socket = undefined;
        retryTimer = window.setTimeout(connect, retryMs);
        retryMs = Math.min(retryMs * 2, 30000);
      };
    }

    function closeConnection() {
      window.clearTimeout(retryTimer);
      const previous = socket;
      socket = undefined;
      previous?.close();
    }

    function onAccountChange() {
      setCreator(false);
      closeConnection();
      retryMs = 2000;
      connect();
    }

    function onStorage(event: StorageEvent) {
      if (event.key === ACCOUNT_EVENT) onAccountChange();
    }

    window.addEventListener(ACCOUNT_EVENT, onAccountChange);
    window.addEventListener('storage', onStorage);
    connect();
    return () => {
      window.removeEventListener(ACCOUNT_EVENT, onAccountChange);
      window.removeEventListener('storage', onStorage);
      closeConnection();
    };
  }, []);
  return creator;
}

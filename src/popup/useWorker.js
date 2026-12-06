import { useEffect, useRef, useState } from 'react';
import { currentSession, endpoint, rememberSession } from '../session.js';

/** Stores the worker's session when it is newer than the popup's; true if it was. */
export function adoptSession({ token, user_uuid, domain }) {
  const mine = currentSession();
  if (mine.token === token && mine.userUuid === user_uuid) return false;
  rememberSession(domain || endpoint(), { token, userUuid: user_uuid });
  return true;
}

/**
 * The popup's line to the service worker. Everything the popup shows about the
 * socket and the call comes down this port, and nothing is stored: the worker
 * holds both in memory and pushes them on connect, so a popup opened minutes
 * later is told the truth rather than reading a cached "connected" for a
 * socket that died with the worker.
 */
export function useWorker({ onCall, onSession, onSignedOut } = {}) {
  const [realtime, setRealtime] = useState({ connected: false, cable_ready: false });
  const portRef = useRef(null);
  const onCallRef = useRef(onCall);
  onCallRef.current = onCall;
  const onSessionRef = useRef(onSession);
  onSessionRef.current = onSession;
  const onSignedOutRef = useRef(onSignedOut);
  onSignedOutRef.current = onSignedOut;

  useEffect(() => {
    const port = chrome.runtime.connect({ name: 'main' });
    portRef.current = port;
    const listener = (msg) => {
      if (!msg?.event) return;
      if (msg.event === 'realtime') setRealtime({ connected: !!msg.connected, cable_ready: !!msg.cable_ready });
      else if (msg.event === 'call') onCallRef.current?.(msg);
      // The worker signed in again with the Device QR: the popup's API calls
      // need the new token too.
      else if (msg.event === 'session' && msg.token && msg.user_uuid) {
        if (adoptSession(msg)) onSessionRef.current?.(msg);
      } else if (msg.event === 'signed_out') onSignedOutRef.current?.();
    };
    port.onMessage.addListener(listener);
    port.postMessage({ event: 'status' });
    return () => {
      port.onMessage.removeListener(listener);
      try { port.disconnect(); } catch { /* already gone */ }
      portRef.current = null;
    };
  }, []);

  const post = (msg) => portRef.current?.postMessage(msg);
  return { realtime, post };
}

/** A one-off message to the worker, from a page that does not hold a port. */
export function tellWorker(msg) {
  const port = chrome.runtime.connect();
  port.postMessage(msg);
}

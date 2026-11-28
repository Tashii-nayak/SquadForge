// Live updates. One long-lived connection to the API's event stream (Server-Sent Events, read
// with fetch so the Authorization header can be sent). Every event does two things:
//   1. marks the query cache stale, so whatever is on screen refetches;
//   2. if this user was alerted by it, shows a toast.
// The stream is resumable: on reconnect the client sends the last event id it saw and the server
// replays what was missed. While disconnected, useLoad polls instead.
import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useNavigate } from 'react-router-dom';
import { API_BASE } from './api';
import { useAuth } from './auth';

interface ServerEvent {
  id: number;
  type: string;
  payload: { title?: string; body?: string; notified?: string[]; projectId?: string; threadId?: string; step?: unknown };
}
interface Toast { key: number; title: string; body: string; projectId?: string }

/** `retired`: this tab gave up its live connection to other tabs of the same account and polls instead. */
type Listener = (event: ServerEvent) => void;
const LiveContext = createContext<{ connected: boolean; retired: boolean; listeners: Set<Listener> }>({ connected: false, retired: false, listeners: new Set() });
export const useLive = () => useContext(LiveContext);

/** Run `handler` for every live event (for example the concierge's progress). */
export function useServerEvents(handler: Listener) {
  const { listeners } = useContext(LiveContext);
  const ref = useRef(handler);
  ref.current = handler;
  useEffect(() => {
    const listener: Listener = (event) => ref.current(event);
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  }, [listeners]);
}

export type { ServerEvent };

const RECONNECT_MS = [1000, 2000, 5000, 10000];
/** The server sends a keep-alive every 25 seconds. Silence for longer than this means the connection is dead. */
const SILENCE_LIMIT_MS = 45_000;
const TOAST_MS = 7000;
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Read one SSE response, calling `onBlock(eventName, data)` for each complete event and `onBytes` for any data at all. */
async function readStream(res: Response, onBlock: (event: string, data: string) => void, onBytes: () => void) {
  const reader = res.body!.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  for (;;) {
    const { value, done } = await reader.read();
    if (done) return;
    onBytes();
    buffer += decoder.decode(value, { stream: true });
    let cut: number;
    while ((cut = buffer.indexOf('\n\n')) >= 0) {
      const block = buffer.slice(0, cut);
      buffer = buffer.slice(cut + 2);
      const event = block.match(/^event: (.+)$/m)?.[1];
      const data = block.match(/^data: (.+)$/m)?.[1];
      if (event && data) onBlock(event, data);
    }
  }
}

export function LiveProvider({ children }: { children: ReactNode }) {
  const { token, user } = useAuth();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [connected, setConnected] = useState(false);
  const [retired, setRetired] = useState(false);
  const listeners = useRef(new Set<Listener>());
  const [toasts, setToasts] = useState<Toast[]>([]);
  const userId = useRef<string | null>(null);
  userId.current = user?.id ?? null;

  const dismiss = useCallback((key: number) => setToasts((list) => list.filter((t) => t.key !== key)), []);

  useEffect(() => {
    if (!token) return;
    const controller = new AbortController();
    let lastId: number | null = null;
    let attempt = 0;
    let evicted = false;
    /** The newest event that already existed when this page connected for the first time. */
    let startId: number | null = null;
    setRetired(false);

    // Events can arrive slightly out of id order, and a reconnect replays a few already handled,
    // so "seen" is a set of ids, not a high-water mark. `lastId` is only the reconnect cursor.
    const seen = new Set<number>();
    const handle = (event: ServerEvent) => {
      if (seen.has(event.id)) return;
      seen.add(event.id);
      if (seen.size > 500) seen.delete(seen.values().next().value as number);
      lastId = Math.max(lastId ?? 0, event.id);
      // A reconnect replays a few events from before this page was opened. They refresh data, but
      // the user has already been told about them, so they must not pop up again.
      const isNews = startId !== null && event.id > startId;
      if (isNews) listeners.current.forEach((listener) => listener(event));
      // Workflow progress changes no stored data, so it does not refresh the screen.
      if (event.type === 'agent.step') return;
      queryClient.invalidateQueries();
      const { title, body, notified, projectId } = event.payload;
      if (isNews && title && body && userId.current && notified?.includes(userId.current)) {
        const key = event.id;
        setToasts((list) => [...list.filter((t) => t.key !== key), { key, title, body, projectId }].slice(-3));
        setTimeout(() => dismiss(key), TOAST_MS);
      }
    };

    // One controller per connection attempt, so a dead connection can be dropped without stopping the loop.
    let attemptController: AbortController | null = null;
    let lastBytes = Date.now();
    const drop = () => attemptController?.abort();
    // A network that silently disappears never errors the stream, so two things watch for it:
    // the browser's offline event, and a timer that notices the keep-alives have stopped.
    const watchdog = setInterval(() => {
      if (Date.now() - lastBytes > SILENCE_LIMIT_MS) drop();
    }, 5000);
    let wake: (() => void) | null = null;
    const onOnline = () => wake?.(); // reconnect immediately instead of waiting out the backoff
    window.addEventListener('offline', drop);
    window.addEventListener('online', onOnline);
    // A page kept in the browser's back/forward cache must not sit on a connection: browsers allow
    // only about six per site. Release it when the page is hidden away and reconnect if it returns.
    window.addEventListener('pagehide', drop);
    window.addEventListener('pageshow', onOnline);

    (async () => {
      while (!controller.signal.aborted) {
        attemptController = new AbortController();
        const signal = attemptController.signal;
        lastBytes = Date.now(); // each attempt gets the full silence allowance, including a slow first response
        controller.signal.addEventListener('abort', drop, { once: true });
        try {
          const res = await fetch(`${API_BASE}/events/stream${lastId === null ? '' : `?after=${lastId}`}`, {
            headers: { authorization: `Bearer ${token}` },
            signal,
          });
          if (res.status === 401) return; // the session ended; the API client signs the user out
          if (!res.ok || !res.body) throw new Error(`stream responded ${res.status}`);
          attempt = 0;
          lastBytes = Date.now();
          setConnected(true);
          await readStream(res, (name, data) => {
            const parsed = JSON.parse(data);
            if (name === 'evicted') {
              // Too many tabs for this account: the server retired this stream. Do not fight for a
              // slot by reconnecting; this tab falls back to polling.
              evicted = true;
            } else if (name === 'ready') {
              if (lastId === null && typeof parsed.latestId === 'number') {
                lastId = parsed.latestId;
                startId = parsed.latestId;
              }
              // Anything that changed while we were away is picked up by one refetch.
              else if (typeof parsed.latestId !== 'number') queryClient.invalidateQueries();
            } else {
              handle(parsed as ServerEvent);
            }
          }, () => {
            lastBytes = Date.now();
          });
        } catch {
          // fall through to reconnect
        }
        if (controller.signal.aborted) return;
        setConnected(false);
        if (evicted) {
          setRetired(true);
          return;
        }
        const delay = RECONNECT_MS[Math.min(attempt, RECONNECT_MS.length - 1)];
        await Promise.race([sleep(delay), new Promise<void>((resolve) => { wake = resolve; })]);
        wake = null;
        attempt += 1;
      }
    })();

    return () => {
      clearInterval(watchdog);
      window.removeEventListener('offline', drop);
      window.removeEventListener('online', onOnline);
      window.removeEventListener('pagehide', drop);
      window.removeEventListener('pageshow', onOnline);
      controller.abort();
      setConnected(false);
    };
  }, [token, queryClient, dismiss]);

  return (
    <LiveContext.Provider value={{ connected, retired, listeners: listeners.current }}>
      {children}
      <div className="toasts" role="status" aria-live="polite">
        {toasts.map((toast) => (
          <button
            key={toast.key}
            className="toast"
            onClick={() => {
              dismiss(toast.key);
              if (toast.projectId) navigate(`/projects/${toast.projectId}`);
            }}
          >
            <strong>{toast.title}</strong>
            <span>{toast.body}</span>
          </button>
        ))}
      </div>
    </LiveContext.Provider>
  );
}

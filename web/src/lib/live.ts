import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiFailure, get, withMode } from './api.ts';

type VersionListener = (version: number) => void;

// One event stream per tab, shared by every view that wants to stay current.
let source: EventSource | null = null;
const listeners = new Set<VersionListener>();
let latest = 0;

function connect(): void {
  if (source) return;
  source = new EventSource(withMode('/api/events'));
  source.addEventListener('v', (event) => {
    latest = Number((event as MessageEvent<string>).data);
    for (const listener of listeners) listener(latest);
  });
  // After a drop the browser reconnects by itself; anything missed is picked up
  // because the server sends the current version first.
}

function disconnect(): void {
  source?.close();
  source = null;
}

function subscribe(listener: VersionListener): () => void {
  listeners.add(listener);
  connect();
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) disconnect();
  };
}

export interface Live<T> {
  data: T | null;
  /** Set when the very first load fails, or when the session is no longer valid. */
  error: ApiFailure | null;
  refresh: () => Promise<void>;
}

/**
 * Keeps a server view fresh: reloads when the server announces a newer version,
 * when the tab becomes visible again, and on a slow timer as a safety net.
 */
export function useLive<T extends { v: number }>(path: string, options: { stream: boolean }): Live<T> {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<ApiFailure | null>(null);
  const version = useRef(0);
  const inFlight = useRef<Promise<void> | null>(null);
  const again = useRef(false);

  const refresh = useCallback((): Promise<void> => {
    if (inFlight.current) {
      // A change arrived mid-request: run once more afterwards so it is not lost.
      again.current = true;
      return inFlight.current;
    }
    const run = (async () => {
      try {
        const next = await get<T>(path);
        version.current = next.v;
        setData(next);
        setError(null);
      } catch (failure) {
        if (failure instanceof ApiFailure && (failure.status === 401 || failure.status === 403)) setError(failure);
        else if (version.current === 0) setError(failure instanceof ApiFailure ? failure : new ApiFailure('NETWORK', '网络好像不太稳', 0));
      } finally {
        inFlight.current = null;
        if (again.current) {
          again.current = false;
          void refresh();
        }
      }
    })();
    inFlight.current = run;
    return run;
  }, [path]);

  useEffect(() => {
    void refresh();
    const onVisible = () => {
      if (document.visibilityState === 'visible') void refresh();
    };
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('online', onVisible);
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') void refresh();
    }, 20_000);
    return () => {
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('online', onVisible);
      window.clearInterval(timer);
    };
  }, [refresh]);

  useEffect(() => {
    if (!options.stream) return;
    return subscribe((next) => {
      if (next > version.current) void refresh();
    });
  }, [options.stream, refresh]);

  return { data, error, refresh };
}

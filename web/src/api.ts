import { useEffect, useRef, useState } from 'preact/hooks';
import type { Action, ApiError, Joined, Status, TripView } from '../../src/core/protocol.ts';

export class ApiFailure extends Error { code: string; constructor(code: string, message: string) { super(message); this.code = code; } }

async function call<T>(path: string, body?: unknown, token?: string): Promise<T> {
  let res: Response;
  try {
    res = await fetch(path, { method: body === undefined ? 'GET' : 'POST', headers: { ...(body === undefined ? {} : { 'Content-Type': 'application/json' }), ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  } catch { throw new ApiFailure('OFFLINE', 'No connection. Check your internet and try again.'); }
  const data = await res.json().catch(() => null) as T | ApiError | null;
  if (!res.ok || !data) { const e = (data as ApiError | null)?.error; throw new ApiFailure(e?.code ?? 'HTTP', e?.message ?? 'Something went wrong. Try again.'); }
  return data as T;
}

export const createTrip = (input: { name: string; limit: number; suggested: number }) => call<TripView>('/api/trips', input);
export const readStatus = () => call<Status>('/api/status');
export const readTrip = (code: string) => call<TripView>(`/api/trips/${code}`);
export const joinTrip = (code: string, name: string) => call<Joined>(`/api/trips/${code}/join`, { name });
export const act = (who: Joined, action: Action) => call<{ ok: true }>(`/api/trips/${who.code}/act`, action, who.token);

/** Live view of a trip: one socket, reconnects by itself, also when a phone wakes up. */
export function useTrip(code: string | null): { view: TripView | null; online: boolean; gone: boolean } {
  const [view, setView] = useState<TripView | null>(null);
  const [online, setOnline] = useState(true);
  const [gone, setGone] = useState(false);
  const socket = useRef<WebSocket | null>(null);
  useEffect(() => {
    setView(null); setGone(false);
    if (!code) return;
    let stop = false, wait = 400, timer = 0, beat = 0;
    const connect = () => {
      if (stop) return;
      const ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/api/trips/${code}/live`);
      socket.current = ws;
      ws.onopen = () => { wait = 400; setOnline(true); beat = window.setInterval(() => ws.readyState === 1 && ws.send('ping'), 25_000); };
      ws.onmessage = (m) => { if (m.data !== 'pong') setView(JSON.parse(m.data)); };
      ws.onclose = () => {
        clearInterval(beat);
        if (stop) return;
        setOnline(false);
        readTrip(code).then(setView, (e) => { if (e instanceof ApiFailure && e.code === 'NO_TRIP') { stop = true; setGone(true); } });
        timer = window.setTimeout(connect, wait); wait = Math.min(wait * 2, 8000);
      };
    };
    const wake = () => { if (document.visibilityState === 'visible' && socket.current?.readyState === 3) { clearTimeout(timer); connect(); } };
    connect();
    document.addEventListener('visibilitychange', wake);
    return () => { stop = true; clearTimeout(timer); clearInterval(beat); document.removeEventListener('visibilitychange', wake); socket.current?.close(); };
  }, [code]);
  return { view, online, gone };
}

const KEY = (code: string) => `potluck:${code}`;
export const remember = (j: Joined) => { try { localStorage.setItem(KEY(j.code), JSON.stringify(j)); } catch { /* private mode */ } };
export const recall = (code: string): Joined | null => { try { return JSON.parse(localStorage.getItem(KEY(code)) ?? 'null'); } catch { return null; } };
export const money = (cents: number) => `$${(cents / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
export const short = (cents: number) => (cents % 100 ? money(cents) : `$${(cents / 100).toLocaleString('en-US')}`);

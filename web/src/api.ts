import { useEffect, useRef, useState } from 'preact/hooks';
import { link, ours, t, page } from './i18n.ts';
import { unusedCards, type Taken } from './reading.ts';
import { FAMILIES, EACH, COMPANIONS, TRIP } from '../../src/core/example.ts';
import type { Action, ApiError, Created, Joined, TripView } from '../../src/core/protocol.ts';

export class ApiFailure extends Error { code: string; constructor(code: string, message: string) { super(message); this.code = code; } }

async function call<T>(path: string, body?: unknown, token?: string): Promise<T> {
  let res: Response;
  try {
    res = await fetch(path, { method: body === undefined ? 'GET' : 'POST', headers: { ...(body === undefined ? {} : { 'Content-Type': 'application/json' }), ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  } catch { throw new ApiFailure('OFFLINE', t('No connection. Check your internet and try again.')); }
  const data = await res.json().catch(() => null) as T | ApiError | null;
  if (!res.ok || !data) { const e = (data as ApiError | null)?.error; throw new ApiFailure(e?.code ?? 'HTTP', t(e?.message ?? 'Something went wrong. Try again.')); }
  return data as T;
}

export const createTrip = (input: { name: string; suggested: number; everyonePays?: boolean; demo?: boolean }) => call<Created>('/api/trips', input);
const readTrip = (code: string) => call<TripView>(`/api/trips/${code}`);
/** With the key somebody joins as one of the people who go along. */
export const joinTrip = (code: string, name: string, key?: string, /** The public half of the key of this phone. */ wallet?: string) => call<Joined>(`/api/trips/${code}/join`, { name, ...(key ? { key } : {}), ...(wallet ? { wallet } : {}) });
export const act = (who: Joined, action: Action) => call<{ ok: true }>(`/api/trips/${who.code}/act`, action, who.token);

/** The trip of the story: both companions are on this page, and the example families have paid in. */
export interface Demo { code: string; key: string; who: Joined[] }
export async function startDemo(): Promise<Demo> {
  const { code, key } = await createTrip({ name: TRIP, suggested: EACH, demo: true }), who: Joined[] = [];
  for (const name of COMPANIONS) who.push(await joinTrip(code, name, key));
  await act(who[0], { do: 'seed', families: FAMILIES, cents: EACH });
  return { code, key, who };
}

/** The two links of a trip. The key stands behind the #: browsers never send that part to a server. */
export const familyLink = link;
/** The same trip once more in this browser, as somebody else: for whoever tries it out with only one device. */
export const secondSelf = (code: string) => `${page(`/t/${code}`)}&family`;
export const second = new URLSearchParams(location.search).has('family');
export const companionLink = (code: string, key: string) => `${familyLink(code)}#k=${key}`;
export const keyInLink = () => location.hash.match(/^#k=([\w-]+)$/)?.[1];

/** The view as the page shows it. `unused`: cards that this device has seen and that were never made; after the end the server does not name them any more. */
export interface PageView extends TripView { unused?: Taken[] }
function pageView(v: TripView): PageView {
  const key = `potluck:${v.code}:cards`, cards = v.cards.map(({ id, holder }) => ({ id, holder }));
  try {
    if (v.settled) return { ...ours(v), unused: unusedCards(JSON.parse(localStorage.getItem(key) ?? '[]'), v) };
    if (cards.length) localStorage.setItem(key, JSON.stringify(cards));
  } catch { /* private mode */ }
  return ours(v);
}

/** Live view of a trip: one socket, reconnects by itself, also when a phone wakes up. */
export function useTrip(code: string | null): { view: PageView | null; online: boolean; gone: boolean } {
  const [view, setView] = useState<PageView | null>(null);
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
      ws.onmessage = (m) => { if (m.data !== 'pong') setView(pageView(JSON.parse(m.data))); };
      ws.onclose = () => {
        clearInterval(beat);
        if (stop) return;
        setOnline(false);
        // Only as long as nothing newer has come: not for another trip, and not after the next socket.
        const still = () => !stop && socket.current === ws;
        readTrip(code).then((v) => { if (still()) setView(pageView(v)); }, (e) => { if (!stop && e instanceof ApiFailure && e.code === 'NO_TRIP') { stop = true; setGone(true); } });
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

const KEY = (code: string) => `potluck:${code}${second ? ':family' : ''}`;
export const remember = (j: Joined) => { try { localStorage.setItem(KEY(j.code), JSON.stringify(j)); } catch { /* private mode */ } };
export const recall = (code: string): Joined | null => { try { return JSON.parse(localStorage.getItem(KEY(code)) ?? 'null'); } catch { return null; } };

// A key of one's own for paying in. This browser makes it, keeps it, and gives it to nobody, not even to this page:
// it can only be asked to sign. Where a browser cannot do that, the demo pays in as it does for everyone else.
import { useEffect, useRef } from 'preact/hooks';
import type { Joined, TripView } from '../../src/core/protocol.ts';
import { act, ApiFailure } from './api.ts';
import { base58, paysIn, Tapped } from './signing.ts';

const toBytes = (base64: string) => Uint8Array.from(atob(base64), (c) => c.charCodeAt(0)), toBase64 = (bytes: ArrayBuffer) => btoa(String.fromCharCode(...new Uint8Array(bytes)));
const asked = <T,>(r: IDBRequest<T>) => new Promise<T>((done, fail) => { r.onsuccess = () => done(r.result); r.onerror = () => fail(r.error); });
async function store(mode: IDBTransactionMode): Promise<IDBObjectStore> {
  const open = indexedDB.open('potluck', 1); open.onupgradeneeded = () => open.result.createObjectStore('keys');
  return (await asked(open)).transaction('keys', mode).objectStore('keys');
}

let kept: Promise<{ pair: CryptoKeyPair; raw: Uint8Array<ArrayBuffer> } | null> | undefined;
/** The key of this browser, the same one for every trip. Null: it cannot make one, or not keep it. */
const own = () => kept ??= (async () => {
  let pair = await asked((await store('readonly')).get('pay')) as CryptoKeyPair | undefined;
  if (!pair) {
    const fresh = await crypto.subtle.generateKey({ name: 'Ed25519' }, false, ['sign', 'verify']) as CryptoKeyPair;
    await asked((await store('readwrite')).put(fresh, 'pay')); pair = fresh;
  }
  return { pair, raw: new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey)) };
})().catch(() => null);

/** The public half, for joining a trip. Nobody waits long for it. */
export const ownKey = async (): Promise<string | undefined> => { const k = await Promise.race([own(), new Promise<null>((r) => setTimeout(() => r(null), 1500))]); return k ? toBase64(k.raw.buffer) : undefined; };

const tapped = new Tapped();
/** Somebody has tapped "Pay in" for this much. Said before the server hears of it: its question may be quicker than its answer. */
export const tappedPayIn = (trip: string, cents: number) => tapped.add(trip, cents);
export const tookBack = (trip: string, cents: number) => { tapped.take(trip, cents); };

/** Signs what this person has tapped as soon as the server has it ready: that much, once, into the pot of this trip. */
export function useSigning(view: TripView | null, who: Joined | null): void {
  const seen = useRef(new Set<string>());
  useEffect(() => {
    for (const r of view?.receipts ?? []) if (view && who && r.toSign && r.members?.[0] === who.member && !seen.current.has(r.toSign)) {
      seen.current.add(r.toSign); if (!tapped.take(view.code, r.cents)) continue; // nobody has tapped for that here: it stays unsigned, and the server goes on without
      void own().then(async (k) => {
        const message = toBytes(r.toSign!); if (!k || !paysIn(message, base58(k.raw), r.cents, view.potAddress ?? '')) return;
        const signature = toBase64(await crypto.subtle.sign({ name: 'Ed25519' }, k.pair.privateKey, message));
        // Without a connection it is sent again: the same signature, for as long as the server waits.
        for (let i = 0; i < 10; i++) try { await act(who, { do: 'sign', receipt: r.id, signature }); return; } catch (e) { if (!(e instanceof ApiFailure) || !['OFFLINE', 'HTTP', 'INTERNAL'].includes(e.code)) return; await new Promise((x) => setTimeout(x, 1200)); }
      }).catch(() => { /* the server goes on without it after a while */ });
    }
  }, [view, who]);
}

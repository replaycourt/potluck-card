// A key of one's own for paying in. This browser makes it, keeps it, and gives it to nobody, not even to this page:
// it can only be asked to sign. Where a browser cannot do that, the demo pays in as it does for everyone else.
import { useEffect } from 'preact/hooks';
import type { Joined, TripView } from '../../src/core/protocol.ts';
import { act, ApiFailure } from './api.ts';
import { base58, Signing } from './signing.ts';

const toBase64 = (bytes: ArrayBuffer) => btoa(String.fromCharCode(...new Uint8Array(bytes)));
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

/** What this browser shows of its address: enough to know it again, too little to send anything there. In the real network the same address would lead to money that nobody can move. */
export const ownAddress = async (): Promise<string | null> => { const k = await own(), a = k && base58(k.raw); return a && `${a.slice(0, 4)} … ${a.slice(-4)}`; };

const signing = new Signing(async () => { const k = await own(); return k && base58(k.raw); }, async (message) => toBase64(await crypto.subtle.sign({ name: 'Ed25519' }, (await own())!.pair.privateKey, message)));
export const tappedPayIn = (trip: string, cents: number) => signing.tap(trip, cents);
export const tookBack = (trip: string, cents: number) => { signing.untap(trip, cents); };

/** Signs what this person has tapped as soon as the server has it ready: that much, once, into the pot of this trip. */
export function useSigning(view: TripView | null, who: Joined | null): void {
  useEffect(() => {
    if (view && who) signing.look(view, who.member, async (receipt, signature) => {
      try { await act(who, { do: 'sign', receipt, signature }); return 'done'; } catch (e) { return e instanceof ApiFailure && ['OFFLINE', 'HTTP', 'INTERNAL'].includes(e.code) ? 'again' : 'done'; }
    }).catch(() => { /* the server goes on without it after a while */ });
  }, [view, who]);
}

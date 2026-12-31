// A key of one's own for paying in. This browser makes it, keeps it, and gives it to nobody, not even to this page:
// it can only be asked to sign. Where a browser cannot do that, the demo pays in as it does for everyone else.
import { useEffect, useRef } from 'preact/hooks';
import type { Joined, TripView } from '../../src/core/protocol.ts';
import { act } from './api.ts';
import { paysIn } from './signing.ts';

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

/** Signs what this person pays in as soon as the server has it ready: they have tapped "Pay in" for exactly that. */
export function useSigning(view: TripView | null, who: Joined | null): void {
  const done = useRef(new Set<string>());
  useEffect(() => {
    for (const r of view?.receipts ?? []) if (who && r.toSign && r.members?.[0] === who.member && !done.current.has(r.toSign)) {
      done.current.add(r.toSign);
      void own().then(async (k) => {
        const message = toBytes(r.toSign!); if (!k || !paysIn(message, k.raw, r.cents)) return; // not what was tapped: then it stays unsigned
        await act(who, { do: 'sign', receipt: r.id, signature: toBase64(await crypto.subtle.sign({ name: 'Ed25519' }, k.pair.privateKey, message)) });
      }).catch(() => { /* the server goes on without it after a while */ });
    }
  }, [view, who]);
}

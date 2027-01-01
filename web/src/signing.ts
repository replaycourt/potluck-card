// What a phone looks at before it signs: that this transaction takes from it what was tapped, once, in test USDC,
// into the pot of this trip, and nothing else.
const TOKEN = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA', OPENS_ACCOUNT = 'ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL', USDC = '4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU'; // Circle's, on devnet

const LETTERS = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
/** An address as people read it. */
export function base58(bytes: ArrayLike<number>): string {
  let n = 0n, text = ''; for (const b of Array.from(bytes)) n = n * 256n + BigInt(b);
  for (; n > 0n; n /= 58n) text = LETTERS[Number(n % 58n)] + text;
  for (const b of Array.from(bytes)) { if (b) break; text = '1' + text; }
  return text;
}

/** Does this message (version 0, no address tables) take exactly `units` from `me` into `pot`, in one transfer, and ask nothing else of `me`? */
export function paysIn(message: Uint8Array, me: string, units: number, pot: string): boolean {
  let at = 0; const byte = () => { if (at >= message.length) throw new Error('short'); return message[at++]; }, take = (n: number) => { if (at + n > message.length) throw new Error('short'); return message.subarray(at, at += n); };
  const count = () => { let n = 0; for (let shift = 0; ; shift += 7) { const b = byte(); n |= (b & 127) << shift; if (b < 128) return n; if (shift > 14) throw new Error('long'); } };
  try {
    if (byte() !== 128) return false;
    const signers = byte(); take(2);
    const keys = Array.from({ length: count() }, () => base58(take(32))), mine = keys.indexOf(me);
    if (mine < 1 || mine >= signers) return false; // 0 would pay the fee
    take(32); const into: string[] = [], opened = new Map<string, string>(); // of an account that is opened: whose it is
    for (let n = count(); n > 0; n--) {
      const program = keys[byte()], accounts = Array.from(take(count()), (i) => keys[i]), data = take(count());
      if (!program || accounts.includes(undefined as unknown as string)) return false;
      // Opening an account names whose it is and for which money, and the network refuses it when that is not so.
      if (program === OPENS_ACCOUNT) { if (accounts[0] === me) return false; if (accounts[3] === USDC) opened.set(accounts[1], accounts[2]); continue; }
      if (!accounts.includes(me)) continue;
      if (program !== TOKEN || data[0] !== 12 || data.length !== 10 || accounts.length !== 4 || accounts.indexOf(me) !== 3 || accounts[1] !== USDC) return false;
      if (new DataView(data.buffer, data.byteOffset).getBigUint64(1, true) !== BigInt(units)) return false;
      into.push(accounts[2]);
    }
    return into.length === 1 && opened.get(into[0]) === pot && count() === 0 && at === message.length;
  } catch { return false; }
}

/** What this needs of a trip and of its payments. */
interface Seen { code: string; potAddress: string | null; receipts: { id: string; kind: string; state: string; cents: number; by?: string; members?: string[]; toSign?: string; own?: boolean }[] }

/**
 * Knows what was tapped on this phone and signs for that, once. The server does not get to say how much it was.
 * `sign` gives the signature for a message, or null when this browser has no key; `send` brings it to the server
 * and says whether that worked: 'again' when there was no connection.
 */
export class Signing {
  private taps: { trip: string; cents: number }[] = [];
  private asked = new Set<string>();
  private over = new Set<string>();
  private looked = new Set<string>();
  private me: () => Promise<string | null>;
  private sign: (message: Uint8Array<ArrayBuffer>) => Promise<string>;
  private pause: (ms: number) => Promise<void>;
  constructor(me: () => Promise<string | null>, sign: (message: Uint8Array<ArrayBuffer>) => Promise<string>, pause = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))) { this.me = me; this.sign = sign; this.pause = pause; }

  /** Somebody has tapped "Pay in" for this much. Said before the server hears of it: its question may be quicker than its answer. */
  tap(trip: string, cents: number) { this.taps.push({ trip, cents }); }
  /** One tap is good for one signature. False: nobody has tapped for that. */
  untap(trip: string, cents: number): boolean { const i = this.taps.findIndex((t) => t.trip === trip && t.cents === cents); if (i < 0) return false; this.taps.splice(i, 1); return true; }

  /** Looks at the trip as it is now and signs what is there to sign. */
  async look(v: Seen, member: string, send: (receipt: string, signature: string) => Promise<'done' | 'again'>): Promise<void> {
    const mine = v.receipts.filter((r) => r.kind === 'pay' && !r.by && r.members?.[0] === member), first = !this.looked.has(v.code), work: Promise<void>[] = []; this.looked.add(v.code);
    for (const r of mine) {
      if (r.state !== 'sending' && !this.over.has(r.id)) { this.over.add(r.id); if (!first && !r.own) this.untap(v.code, r.cents); } // paid without this phone: that tap is used up
      if (r.toSign && !this.asked.has(r.toSign)) { this.asked.add(r.toSign); if (this.untap(v.code, r.cents)) work.push(this.answer(v, r.id, r.toSign, r.cents, send)); } // else nobody has tapped for that here: it stays unsigned
    }
    await Promise.all(work);
  }

  private async answer(v: Seen, receipt: string, toSign: string, cents: number, send: (receipt: string, signature: string) => Promise<'done' | 'again'>) {
    const me = await this.me(), message = Uint8Array.from(atob(toSign), (c) => c.charCodeAt(0));
    if (!me || !paysIn(message, me, cents, v.potAddress ?? '')) return;
    const signature = await this.sign(message);
    for (let i = 0; i < 10 && await send(receipt, signature) === 'again'; i++) await this.pause(1200); // the same signature, for as long as the server waits
  }
}

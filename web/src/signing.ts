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

/** What was tapped on this phone and not signed yet. The server does not get to say how much that was. */
export class Tapped {
  private list: { trip: string; cents: number }[] = [];
  add(trip: string, cents: number) { this.list.push({ trip, cents }); }
  /** One tap is good for one signature. False: nobody has tapped for that. */
  take(trip: string, cents: number): boolean { const i = this.list.findIndex((t) => t.trip === trip && t.cents === cents); if (i < 0) return false; this.list.splice(i, 1); return true; }
}

// What a phone looks at before it signs: that this transaction takes from it what was tapped, once, and nothing else.
const TOKEN = [6, 221, 246, 225, 215, 101, 161, 147, 217, 203, 225, 70, 206, 235, 121, 172, 28, 180, 133, 237, 95, 91, 55, 145, 58, 140, 245, 133, 126, 255, 0, 169]; // TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA
const OPENS_ACCOUNT = [140, 151, 37, 143, 78, 36, 137, 241, 187, 61, 16, 41, 20, 142, 13, 131, 11, 90, 19, 153, 218, 255, 16, 132, 4, 142, 123, 216, 219, 233, 248, 89]; // ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL
const same = (a: ArrayLike<number>, b: ArrayLike<number>) => a.length === b.length && Array.from(a).every((x, i) => x === b[i]);

/** Does this message (version 0, no address tables) take exactly `units` from `me`, in one transfer, and ask nothing else of `me`? */
export function paysIn(message: Uint8Array, me: Uint8Array, units: number): boolean {
  let at = 0; const byte = () => { if (at >= message.length) throw new Error('short'); return message[at++]; }, take = (n: number) => { if (at + n > message.length) throw new Error('short'); return message.subarray(at, at += n); };
  const count = () => { let n = 0; for (let shift = 0; ; shift += 7) { const b = byte(); n |= (b & 127) << shift; if (b < 128) return n; if (shift > 14) throw new Error('long'); } };
  try {
    if (byte() !== 128) return false;
    const signers = byte(); take(2);
    const keys = Array.from({ length: count() }, () => take(32)), mine = keys.findIndex((k) => same(k, me));
    if (mine < 1 || mine >= signers) return false; // 0 would pay the fee
    take(32); let transfers = 0;
    for (let n = count(); n > 0; n--) {
      const program = keys[byte()], accounts = Array.from(take(count())), data = take(count());
      if (!program) return false;
      if (!accounts.includes(mine)) continue;
      if (same(program, OPENS_ACCOUNT)) { if (accounts[0] === mine) return false; continue; } // somebody else pays for it
      if (!same(program, TOKEN) || data[0] !== 12 || data.length !== 10 || accounts.length !== 4 || accounts.indexOf(mine) !== 3) return false;
      if (new DataView(data.buffer, data.byteOffset).getBigUint64(1, true) !== BigInt(units)) return false;
      transfers++;
    }
    return transfers === 1 && count() === 0 && at === message.length;
  } catch { return false; }
}

// Looks up a payment in the public ledger itself, the test version of Solana. The browser of whoever reads the page asks it
// directly, and not our server: so nobody has to believe us.
export const DOORS = ['https://api.devnet.solana.com', 'https://rpc.magicblock.app/devnet'];

/** Circle's USDC there. Anybody can make a coin that looks like it. */
const USDC = '4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU';
/** What stands there. `moved`: into the pot, or out of it when below zero, in millionths of a USDC, so that one cent of the demo is one. */
export interface Found { moved: number; /** What we wrote beside it. */ note: string; at: number | null; /** For good: nothing can take its place any more. */ final: boolean }
interface Balance { accountIndex: number; mint?: string; owner?: string; uiTokenAmount?: { amount?: string } }
interface Entry { blockTime?: number | null; meta?: { err: unknown; preTokenBalances?: Balance[]; postTokenBalances?: Balance[] } | null; transaction?: { message?: { instructions?: { program?: string; parsed?: unknown }[] } } }

/** Our mark before the note: it keeps two equal payments apart, and says nothing to anybody. */
const plainly = (note: string) => note.replace(/^Potluck Card \S+: /, '');
/** What an answer of the network says about this pot, or null when it is no payment of it. */
export function read(x: Entry | null, pot: string, final: boolean): Found | null {
  if (!x?.meta || x.meta.err) return null; const of = (list?: Balance[]) => (list ?? []).filter((b) => b.owner === pot && b.mint === USDC).reduce((s, b) => s + Number(b.uiTokenAmount?.amount ?? NaN), 0), moved = of(x.meta.postTokenBalances) - of(x.meta.preTokenBalances);
  if (!Number.isSafeInteger(moved) || !moved) return null; const note = x.transaction?.message?.instructions?.find((s) => s.program === 'spl-memo')?.parsed;
  return { moved, note: typeof note === 'string' ? plainly(note) : '', at: x.blockTime ? x.blockTime * 1000 : null, final };
}

/** 'missing': it answers, and knows nothing of it. 'away': nobody answers. */
export async function lookUp(signature: string, pot: string, ask: typeof fetch = (...a) => fetch(...a)): Promise<Found | 'missing' | 'away'> {
  let heard = false; for (const door of DOORS) for (const commitment of ['finalized', 'confirmed']) try {
    const res = await ask(door, { method: 'POST', signal: AbortSignal.timeout(8000), headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'getTransaction', params: [signature, { encoding: 'jsonParsed', commitment, maxSupportedTransactionVersion: 0 }] }) }), json = await res.json() as { result?: Entry | null };
    if (!res.ok || json.result === undefined) break; heard = true; const found = read(json.result, pot, commitment === 'finalized'); if (found) return found;
  } catch { break; } // the other one may answer
  return heard ? 'missing' : 'away';
}

/** What is shown while it is looked for, again and again until it is there for good. `again`: ask once more in a moment. */
export interface Look { seen: Found | 'looking' | 'missing' | 'away'; rounds: number; again: boolean }
export const FIRST: Look = { seen: 'looking', rounds: 0, again: true };
const ROUNDS = 8;
/** What was found once stays found, whoever is silent afterwards. A payment of this moment may not have got around to every door yet: it is only called missing after a few seconds. */
export function after(p: Look, x: Found | 'missing' | 'away'): Look {
  const rounds = p.rounds + 1, seen = typeof x === 'object' ? x : typeof p.seen === 'object' ? p.seen : x === 'missing' && rounds <= 2 ? 'looking' : x; return { seen, rounds, again: rounds < ROUNDS && (typeof seen === 'object' ? !seen.final : x === 'missing') };
}

// What the page works out from what the server tells it. Pure functions, no text.
import { CARD_PRICE, loadFee, MAX_MEMBERS, MAX_PAY, mostToLoad, takes } from '../../src/core/ledger.ts';
import { mayUnfreeze, type PublicCard, type TripView, type Receipt } from '../../src/core/protocol.ts';

/**
 * On which amount the fee of each entry was taken, or null when that cannot be told. The fee
 * stands with the bill the money was fetched for, and that is not always as much as the bill:
 * there is a least amount to fetch, and something may still have been on the card.
 */
export const feeBases = (v: Pick<TripView, 'cards' | 'receipts' | 'entries'>): (number | null)[] => fetchedFor(v).map((x) => x.base);

/** The same, with the receipts of what was fetched for each entry. Where it cannot be told which those were: all of that card. */
function fetchedFor(v: Pick<TripView, 'cards' | 'receipts' | 'entries'>): { base: number | null; loads: Receipt[] }[] {
  const found: { base: number | null; loads: Receipt[] }[] = v.entries.map(() => ({ base: null, loads: [] }));
  for (const card of v.cards) {
    // Every load has a receipt of what it took from the pot, the first one together with the price of the card.
    const all = v.receipts.filter((r) => r.kind === 'load' && r.card === card.id), loads: { cents: number; receipt?: Receipt }[] = all.map((receipt, i) => ({ cents: mostToLoad(receipt.cents - (i ? 0 : CARD_PRICE)), receipt }));
    if (card.loading) loads.push({ cents: card.loading });
    const mine = v.entries.flatMap((e, i) => (e.card === card.id && e.fee ? [i] : []));
    for (const i of [...mine.filter((i) => v.entries[i].kind === 'bill'), ...mine.filter((i) => v.entries[i].kind !== 'bill')]) {
      let base = 0, fee = 0; const these: Receipt[] = [];
      while (loads.length && fee < -v.entries[i].fee) { const { cents, receipt } = loads.shift()!; base += cents; fee += loadFee(cents); if (receipt) these.push(receipt); }
      if (fee !== -v.entries[i].fee) { for (const k of mine) if (found[k].base === null) found[k].loads = all; break; } // something is missing: better no amount than a wrong one
      found[i] = { base, loads: these };
    }
  }
  return found;
}

/** The one transfer from the pot for all that goes back to bank cards and accounts. */
export const toBanks = (r: Receipt) => r.kind === 'back' && !r.by && !r.members?.length;

/**
 * What shows that the payment of this entry was made. `moved`: the transfers in the public ledger, or those that should be there.
 * `purchase`: what the card service told about the till. `bank`: what went on from there to bank cards and accounts, all in one
 * transfer that belongs to nobody alone. `none`: why there is no transfer of its own. `first`, the card is not paid before money
 * goes onto it; `unused`, none ever will; `coming`, that is happening; `never`, it was, and the pot or the card was closed before it arrived; `rest`, it came
 * with the money for an earlier bill; `there`, this bill was paid with such a rest. Null: this is no payment out of the pot or into it.
 */
export interface Proof { moved: Receipt[]; bank?: Receipt[]; purchase?: TripView['purchases'][number]; none?: 'first' | 'unused' | 'coming' | 'never' | 'rest' | 'there' }
export function proofOf(v: Pick<TripView, 'cards' | 'receipts' | 'entries' | 'purchases' | 'settled'>, i: number): Proof | null {
  const e = v.entries[i], of = (kind: Receipt['kind']) => v.receipts.filter((r) => r.kind === kind), card = v.cards.find((c) => c.id === e.card);
  if (e.kind === 'in') return { moved: of('pay').filter((r) => r.state === 'confirmed' || r.state === 'offline') };
  if (e.kind === 'back') return { moved: of('back').filter((r) => !r.by), bank: of('back').filter((r) => r.by) };
  if (!card) return null;
  const all = of('load').filter((r) => r.card === e.card), open = v.settled || card.closed ? 'never' as const : 'coming' as const; // what was on its way then stays so in the books, and nothing comes any more
  if (e.kind === 'card') { const moved = all.slice(0, 1); return moved.length ? { moved } : card.loading ? { moved, none: open } : card.status === 'taken' ? { moved, none: open === 'never' ? 'unused' : 'first' } : null; }
  const { loads: moved } = fetchedFor(v)[i]; if (e.kind === 'over' || e.kind === 'lost') return moved.length ? { moved } : null; // what is lost had left the pot, unless it never arrived
  if (e.kind === 'load') return moved.length ? { moved } : { moved, none: card.loading && (open === 'coming' || !all.length) ? open : 'rest' };
  const nth = v.entries.slice(0, i).filter((x) => x.kind === 'bill' && x.card === e.card).length, purchase = v.purchases.filter((p) => p.card === e.card && p.approved)[nth]; return { moved, purchase, ...(moved.length ? {} : { none: 'there' as const }) };
}

/** A page may show an earlier moment. What was still to come then may be there by `now`. */
export function caughtUp(p: Proof, e: TripView['entries'][number], then: Pick<TripView, 'receipts'>, now: Pick<TripView, 'receipts'>): Proof {
  if (p.none !== 'first' && p.none !== 'coming') return p; const since = now.receipts.filter((r) => r.kind === 'load' && r.card === e.card && !then.receipts.some((x) => x.id === r.id)), moved = since.slice(0, 1) /* only one is ever on its way to a card */; return moved.length ? { ...p, moved, none: undefined } : p;
}

export interface Taken { id: string; holder: string }
/** Cards that were there before the end and are not after it: they were never made, and their price has come back. */
export const unusedCards = (before: Taken[], v: Pick<TripView, 'settled' | 'cards'>): Taken[] => (v.settled ? before.filter((b) => !v.cards.some((c) => c.id === b.id)) : []);

/**
 * What becomes of the money on an open card when the trip ends now, or has ended. `coming`: not there
 * yet, so lost for everyone. The rest stays on the card: `others` belongs to the others, `own` counts as
 * the holder's part, and `back` is what they get from the pot.
 */
export function onCardAtEnd(v: Pick<TripView, 'members'>, card: Pick<PublicCard, 'holder' | 'left' | 'owes'>): { coming: number; held: number; own: number; others: number; back: number } {
  const { keeps: held, back } = v.members.find((m) => m.id === card.holder)!, own = held - card.owes; // nobody has two open cards, and nothing is left on a closed one
  return { coming: card.left - held, held, own, others: card.owes, back };
}

/** The frozen cards that hold up the end of the trip because of the money on them or on its way to them, and what this person can do about each right now. */
export const heldUp = (v: Pick<TripView, 'cards'>, id: string): { card: PublicCard; way: 'unfreeze' | 'ask the others' | 'unfreeze or lost' }[] =>
  v.cards.filter((c) => c.frozen && !c.closed && c.left).map((card) => ({ card, way: !mayUnfreeze(card, id) ? 'ask the others' : card.holder !== id && card.can.lose ? 'unfreeze or lost' : 'unfreeze' }));

/** Only in the class trip of the demo those who paid in are families, and only while nobody who pays the bills has paid in too. In a pot of one's own they are people: it may be a club or a wedding. */
export const areFamilies = (v: { demo: boolean; everyonePays: boolean; members: { paid: number; goes: boolean }[] }) => v.demo && !v.everyonePays && !v.members.some((m) => m.paid && m.goes);

/**
 * Cards that were taken and never made: what they cost comes back at the end. `included`: how much of
 * that is in the sum for everyone, or in what `member` gets: all of it, a part, or nothing to speak of.
 */
export function neverUsed(v: { cards: { status: string; holder: string }[]; members: { id: string; back: number }[] }, member?: string): { holders: string[]; cents: number; included: 'all' | 'part' | 'nothing' } {
  const holders = v.cards.filter((c) => c.status === 'taken').map((c) => c.holder), gets = v.members.find((m) => m.id === member)?.back;
  return { holders, cents: holders.length * CARD_PRICE, included: !holders.length || gets === 0 ? 'nothing' : member !== undefined && v.members.filter((m) => m.back).length > 1 ? 'part' : 'all' };
}

/**
 * Where more money can come from when the pot is not enough: from those who pay in, or else from
 * somebody who joins to pay in, as long as there is room. Nobody is behind the example families, and
 * somebody who goes along is no family, even if they have paid in something.
 */
export function moreFrom(v: { everyonePays: boolean; members: { example?: boolean; goes: boolean; paid: number }[] }): 'them' | 'somebody new' | 'nobody' {
  const payers = v.members.filter((m) => !m.example && (v.everyonePays || !m.goes));
  return payers.some((m) => MAX_PAY - m.paid >= 100) ? 'them' : v.members.length < MAX_MEMBERS ? 'somebody new' : 'nobody';
}

/** What went back onto the bank card of this person, by how it went, and what the payment service took and could not give back. In cents. */
export function ontoCard(v: { receipts: { kind: string; by?: string; state: string; cents: number; members?: string[] }[] }, id: string): Record<'confirmed' | 'sending' | 'offline' | 'stuck', number> & { any: boolean } {
  const mine = v.receipts.filter((r) => r.by === 'card' && r.members?.includes(id)), sum = (kind: string, state: string) => mine.filter((r) => r.kind === kind && r.state === state).reduce((s, r) => s + r.cents, 0);
  return { confirmed: sum('back', 'confirmed'), sending: sum('back', 'sending'), offline: sum('back', 'offline'), stuck: sum('pay', 'stuck'), any: mine.some((r) => r.kind === 'back') };
}

/**
 * What this person paid with USDC, or in test money without the network. `last`: whose wallet the last payment that arrived came from.
 * `back`: what came back into the wallet of their own phone.
 */
export function usdcOf(v: { receipts: { kind: string; by?: string; state: string; cents: number; members?: string[]; own?: boolean; signature?: string }[] }, id: string): { last: 'own' | 'demo' | null; back: number } {
  const mine = v.receipts.filter((r) => r.members?.includes(id)), last = mine.filter((r) => r.kind === 'pay').at(-1), home = mine.find((r) => r.kind === 'back' && !r.by && r.state === 'confirmed');
  return { last: !last || last.by || last.state !== 'confirmed' || !last.signature ? null : last.own ? 'own' : 'demo', back: home?.members?.length === 1 && mine.some((r) => r.kind === 'pay' && r.own) ? home.cents : 0 };
}

/** What has arrived of this bank transfer and does not count: too much, or after it was given up or the pot was closed. */
export const notCounted = (r: Receipt): number => (!r.transfer || r.state === 'waiting' ? 0 : r.state === 'withdrawn' ? r.transfer.came : r.transfer.came - r.cents);

/** The transfer this person still has to make, the last one they gave up or that came too late, what arrived of their transfers beyond what was announced (`over`) or too late, and what goes back to the bank at the end. In cents. */
export function transfersOf(v: { receipts: Receipt[] }, id: string): { waiting?: Receipt; missed?: Receipt; over: number; late: number; back: number } {
  const mine = v.receipts.filter((r) => r.by === 'transfer' && r.members?.includes(id)), pays = mine.filter((r) => r.kind === 'pay' && r.transfer);
  const sum = (late: boolean) => pays.reduce((s, r) => s + ((r.state === 'withdrawn') === late ? notCounted(r) : 0), 0);
  return { waiting: pays.find((r) => r.state === 'waiting'), missed: pays.findLast((r) => r.state === 'withdrawn'), over: sum(false), late: sum(true), back: mine.reduce((s, r) => s + (r.kind === 'back' ? r.cents : 0), 0) };
}

/** How much of what goes back was not really sent, because the test network did not answer. Every packet stands for itself. */
export function unsentBack(v: { chain: string; receipts: { kind: string; by?: string; state: string }[] }): 'all' | 'some' | 'none' {
  const back = v.receipts.filter((r) => r.kind === 'back' && !r.by), lost = back.filter((r) => r.state === 'offline').length;
  return v.chain === 'off' || !lost ? 'none' : lost === back.length ? 'all' : 'some';
}

/** What somebody has typed about a bill. `paid`: how many payments the card had made then. */
export interface Typed { sum: string; what: string; typed: boolean; paid: number; /** Who is not part of it. */ out?: string[] }
/** What is kept of a bill when the page is loaded again: nothing once another payment was made, that was this bill. */
export const billAgain = (kept: Typed | null, paid: number): Typed | null => (kept?.paid === paid ? kept : null);
/** The code in a link to a trip, also when it is torn or has something at its end; null for every other address. */
export const tripIn = (path: string): string | null => { const m = path.match(/^\/t\/([A-Za-z0-9]*)/); return m && (m[1].toUpperCase() || '0'); };

/** Has somebody real joined the trip of the demo? The first two are its own companions. From then on every list says who is only an example. */
export const realJoined = (v: Pick<TripView, 'members'>) => v.members.some((m) => !m.example && m.seat > 1);

/** Who can be left out of a bill: whoever has paid in, or can still do so. Alone nobody can leave anybody out. */
export const mayStayOut = (v: Pick<TripView, 'members' | 'everyonePays'>) => { const all = v.members.filter((m) => m.paid > 0 || (!m.goes && !v.everyonePays)); return all.filter((m) => m.paid > 0).length > 1 ? all : []; };
/**
 * How many share a bill, and from `least` to `most` how much that is for each: the bill, the fee for what still has to be
 * fetched for it, and the one for what was fetched already and stands with no bill yet. `rest`: what they do not have any
 * more, so that who is not part of it pays that.
 */
export function sharedBy(v: Pick<TripView, 'members' | 'entries'>, card: string, out: string[], cents: number, fetch: number): { n: number; least: number; most: number; rest: number } {
  const waits = -(v.entries.find((e) => e.kind === 'load' && e.card === card)?.fee ?? 0), has = v.members.reduce((s, m) => s + m.left, 0);
  const parts = takes(v, has, { cents, fee: loadFee(fetch), waits, without: out }), of = (some: boolean) => parts.filter((_, i) => v.members[i].paid > 0 && out.includes(v.members[i].id) !== some), mine = of(true);
  return { n: mine.length, least: mine.length ? Math.min(...mine) : 0, most: Math.max(0, ...mine), rest: Math.max(0, of(false).reduce((s, x) => s + x, 0)) };
}
/** So many cents apart is still the same: every bill that somebody is not part of is rounded for itself, and the odd cent goes to the same people each time. */
export const rounding = (v: Pick<TripView, 'entries'>) => 3 + v.entries.filter((e) => e.without?.length).length;

/** What comes back, told in groups: who gets the same, but for a few cents of rounding, stands together. The largest group first. `cents`: the least of it. */
export function backGroups(v: Pick<TripView, 'members' | 'entries'>): { cents: number; who: TripView['members'] }[] {
  const groups: { cents: number; who: TripView['members'] }[] = [], same = rounding(v);
  for (const m of v.members.filter((m) => m.paid > 0).sort((a, b) => a.back - b.back)) { const g = groups.at(-1); if (g && m.back - g.cents <= same) g.who.push(m); else groups.push({ cents: m.back, who: [m] }); }
  for (const g of groups) g.who.sort((a, b) => a.seat - b.seat);
  return groups.sort((a, b) => b.who.length - a.who.length || b.cents - a.cents);
}

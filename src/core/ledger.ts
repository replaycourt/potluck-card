// The money rules of a trip. Pure functions on whole cents, no clock, no network.
//
// The pot is ours and is counted here. The card is the issuer's: its balance, its purchases
// and whether it is frozen only ever come from what the issuer reports (see `observe`).

export const CARD_PRICE = 2010; // a new virtual card, once
export const LOAD_FEE_PERCENT = 3; // on top of every load
export const MIN_FIRST_LOAD = 1000;
export const MIN_LOAD = 900;
export const MAX_MEMBERS = 12;
export const MAX_PAY = 50_000;

export type Scope = 'everyone' | 'self';

export interface Member { id: string; name: string; paid: number }

export interface Purchase {
  id: string;
  merchant: string;
  cents: number;
  approved: boolean;
  reason?: 'frozen' | 'limit' | 'declined';
  claimedBy?: string;
  scope?: Scope;
}

export interface Card {
  status: 'none' | 'issuing' | 'active';
  frozen: boolean;
  frozenBy?: string;
  balance: number;
  /** Money that left the pot for the card but has not landed yet. */
  loading: number;
  last4?: string;
}

export interface Ledger {
  limit: number; // what the card is filled up to by itself; more only when someone asks for it, see `missing`
  members: Member[];
  pot: number;
  fees: number;
  /** Everything that went to the card so far, landed or not. */
  sent: number;
  card: Card;
  purchases: Purchase[];
  /** Who said "it was me". Kept apart, so nothing the issuer reports can lose it. */
  claims: Record<string, { claimedBy: string; scope: Scope }>;
  /** Last day: the card is no longer refilled, so little is left on it at the end. */
  lastDay: boolean;
  settled: boolean;
}

export class RuleError extends Error {
  code: string;
  constructor(code: string, message: string) { super(message); this.code = code; }
}

export const newLedger = (limit: number): Ledger => {
  if (!Number.isInteger(limit) || limit < MIN_FIRST_LOAD || limit > 50_000) throw new RuleError('BAD_LIMIT', 'The card can carry between $10 and $500.');
  return { limit, members: [], pot: 0, fees: 0, sent: 0, card: { status: 'none', frozen: false, balance: 0, loading: 0 }, purchases: [], claims: {}, lastDay: false, settled: false };
};

export const loadFee = (cents: number) => Math.round((cents * LOAD_FEE_PERCENT) / 100);
export const loadCost = (cents: number) => cents + loadFee(cents);
/** What the pot needs before the card can be made. */
export const startCost = (limit: number) => CARD_PRICE + loadCost(limit);
export const totalPaid = (l: { members: { paid: number }[] }) => l.members.reduce((s, m) => s + m.paid, 0);

const open = (l: Ledger) => { if (l.settled) throw new RuleError('SETTLED', 'This trip is settled.'); };
export const memberOf = <M extends { id: string }>(l: { members: M[] }, id: string): M => {
  const m = l.members.find((x) => x.id === id);
  if (!m) throw new RuleError('NO_MEMBER', 'You are not part of this trip.');
  return m;
};

export function addMember(l: Ledger, id: string, name: string): void {
  open(l);
  if (l.members.length >= MAX_MEMBERS) throw new RuleError('FULL', `A trip has at most ${MAX_MEMBERS} people.`);
  l.members.push({ id, name, paid: 0 });
}

export function checkPay(l: Ledger, id: string, cents: number): void {
  open(l);
  const m = memberOf(l, id);
  if (!Number.isInteger(cents) || cents < 100) throw new RuleError('BAD_AMOUNT', 'Chip in at least $1.');
  if (m.paid + cents > MAX_PAY) throw new RuleError('BAD_AMOUNT', 'At most $500 per person in this demo.');
}

export function pay(l: Ledger, id: string, cents: number): void {
  checkPay(l, id, cents);
  memberOf(l, id).paid += cents;
  l.pot += cents;
}

/** Takes card price and first load out of the pot, or returns 0 when it is too early. */
export function startCard(l: Ledger): number {
  open(l);
  if (l.card.status !== 'none' || l.pot < startCost(l.limit)) return 0;
  l.card.status = 'issuing';
  l.pot -= CARD_PRICE;
  l.fees += CARD_PRICE;
  return takeLoad(l, l.limit);
}

function takeLoad(l: Ledger, cents: number): number {
  l.pot -= loadCost(cents);
  l.fees += loadFee(cents);
  l.sent += cents;
  l.card.loading += cents;
  return cents;
}

/** The issuer has put the money on the card. The new balance comes with the next `observe`. */
export function landLoad(l: Ledger, cents: number): void { l.card.loading -= cents; }

/** A load the issuer reports as failed: everything goes back into the pot. */
export function failLoad(l: Ledger, cents: number): void {
  l.card.loading -= cents;
  l.fees -= loadFee(cents);
  l.sent -= cents;
  l.pot += loadCost(cents);
}

/** Nothing goes onto the card while it is frozen, while money is on its way, or before everyone knows who paid. */
export const mayLoad = (l: Ledger): boolean =>
  !l.settled && l.card.status === 'active' && !l.card.frozen && !l.card.loading && !l.purchases.some((p) => p.approved && !p.claimedBy);

/** What the next refill would be. 0 when nothing may be loaded, or when it is too small. */
export function refillDue(l: Ledger): number {
  if (l.lastDay || !mayLoad(l)) return 0;
  let want = l.limit - l.card.balance;
  if (loadCost(want) > l.pot) {
    want = Math.floor((l.pot * 100) / (100 + LOAD_FEE_PERCENT));
    while (want > 0 && loadCost(want) > l.pot) want--;
    while (loadCost(want + 1) <= l.pot) want++;
  }
  return want >= MIN_LOAD ? want : 0;
}

export function takeRefill(l: Ledger): number {
  const cents = refillDue(l);
  return cents ? takeLoad(l, cents) : 0;
}

/** What the last purchase needs on top of what is on the card. 0: nothing, or more than the pot can give. */
export function missing(l: Ledger): number {
  const p = l.purchases.at(-1), gap = p && !p.approved && p.reason === 'limit' ? p.cents - l.card.balance - l.card.loading : 0;
  const cents = gap > 0 ? Math.max(gap, MIN_LOAD) : 0;
  return loadCost(cents) <= l.pot ? cents : 0;
}

/** Loads it, because someone asked. Also on the last day: it is exactly what is about to be spent. */
export function takeMissing(l: Ledger, purchase: string): number {
  const cents = mayLoad(l) && l.purchases.at(-1)?.id === purchase ? missing(l) : 0;
  return cents ? takeLoad(l, cents) : 0;
}

export type Observed = Pick<Purchase, 'id' | 'merchant' | 'cents' | 'approved' | 'reason'>;

/** Takes over what the issuer reports, all of it, every time. Only the claims are ours. */
export function observe(l: Ledger, card: { balance: number; frozen: boolean }, purchases: Observed[]): void {
  l.card.balance = card.balance;
  l.card.frozen = card.frozen;
  if (!card.frozen) delete l.card.frozenBy;
  l.purchases = purchases.map((p) => ({ ...p, ...l.claims[p.id] }));
}

export function claim(l: Ledger, purchaseId: string, memberId: string, scope: Scope): void {
  open(l);
  memberOf(l, memberId);
  const p = l.purchases.find((x) => x.id === purchaseId);
  if (!p || !p.approved) throw new RuleError('NO_PURCHASE', 'That purchase does not exist.');
  if (p.claimedBy) throw new RuleError('CLAIMED', 'Someone already said it was them.');
  if (scope === 'self' && p.cents > selfRoom(l, memberId, p.cents)) throw new RuleError('OVER_SHARE', 'That is more than your share has left. Pay in more first.');
  l.claims[p.id] = { claimedBy: memberId, scope };
  Object.assign(p, l.claims[p.id]);
}

/** What a member could still take for themselves, with `cents` of an open purchase no longer shared and `more` paid in first. */
const selfRoom = (l: Shares & Pick<Ledger, 'pot'>, id: string, cents: number, more = 0): number =>
  shares(paidIn(l, id, more), l.pot + more + cents)[l.members.findIndex((m) => m.id === id)] ?? 0;

/** What someone has to pay in, in whole steps, before a purchase can be just for them. 0: their share is enough. */
export function payFirst(l: Shares & Pick<Ledger, 'pot'>, id: string, cents: number, step: number): number {
  let more = 0;
  while (cents > selfRoom(l, id, cents, more)) more += step;
  return more;
}

/** How much of a payment of `cents` goes to what was shared so far, for someone who has nothing left or never paid in. `money`: what the group still has. */
export const partSoFar = (l: Shares, money: number, id: string, cents: number): number =>
  Math.max(0, cents - shares(paidIn(l, id, cents), money + cents)[l.members.findIndex((m) => m.id === id)]);

export const personalOf = (l: Pick<Ledger, 'purchases'>, id: string) =>
  l.purchases.reduce((s, p) => s + (p.approved && p.claimedBy === id && p.scope === 'self' ? p.cents : 0), 0);

/** Even parts that add up exactly; the odd cents go to the last ones. */
export const evenly = (cents: number, n: number): number[] => Array.from({ length: n }, (_, i) => Math.floor((cents + i) / n));

/** What is shared is split evenly between everyone who has paid in. */
function evenPart(l: Shares, id: string, cents: number): number {
  const payers = l.members.filter((m) => m.paid > 0), i = payers.findIndex((m) => m.id === id);
  return i < 0 ? 0 : evenly(cents, payers.length)[i];
}

/** What each member gets back from the pot, in member order. */
export const refunds = (l: Ledger): number[] => shares(l, l.pot);

export const spent = (l: Ledger) => l.purchases.reduce((s, p) => s + (p.approved ? p.cents : 0), 0);
/** Went to the card and was not spent. True no matter whether a load is on its way or has just landed. */
export const onCard = (l: Ledger) => Math.max(0, l.sent - spent(l));

/** The same split of everything the group still has, pot and card. */
export const holdings = (l: Ledger): number[] => shares(l, l.pot + onCard(l));

/** Once everyone got `back`: whose money it is that stayed on the card. */
export const stayed = (l: Ledger, back: number[]): number[] =>
  shares(l, back.reduce((a, b) => a + b, 0) + onCard(l)).map((all, i) => Math.max(0, all - back[i]));

/**
 * Where someone's money went once the trip is over. The three add up to what they paid in and did
 * not get back. `carried`: when someone's money ran out, the others bear the rest; then it is above
 * zero for them and below zero for that person.
 */
export function whereItWent(trip: Pick<Ledger, 'fees' | 'purchases'> & { members: { id: string; paid: number; back: number; left: number }[] }, id: string): { spent: number; carried: number; costs: number } {
  const me = trip.members.find((m) => m.id === id)!;
  const sum = (mine: (p: Purchase) => boolean) => trip.purchases.reduce((s, p) => s + (p.approved && mine(p) ? p.cents : 0), 0);
  const spent = sum((p) => p.scope === 'self' && p.claimedBy === id) + evenPart(trip, id, sum((p) => p.scope !== 'self'));
  const rest = me.paid - me.back - me.left - spent, more = rest - evenPart(trip, id, trip.fees);
  const carried = Math.abs(more) > 2 ? more : 0; // two cents are rounding, and go with the costs
  return { spent, carried, costs: rest - carried };
}

type Shares = Pick<Ledger, 'purchases'> & { members: Pick<Member, 'id' | 'paid'>[] };
const paidIn = <S extends Shares>(l: S, id: string, more: number): S => ({ ...l, members: l.members.map((m) => (m.id === id ? { ...m, paid: m.paid + more } : m)) });

/**
 * What is left of everyone's money while the group still has `money`. A purchase "just for me" is
 * taken from that person alone. Everything else that is gone, costs included, is borne in even
 * parts by all who have paid in. Whoever has less than such a part gives what they have, and the
 * others bear the rest: nobody ever owes anything.
 */
function shares(l: Shares, money: number): number[] {
  // Below zero only when the card service raises an amount afterwards. Then the others bear that too.
  const left = l.members.map((m) => Math.max(0, m.paid - personalOf(l, m.id)));
  let gone = left.reduce((a, b) => a + b, 0) - money;
  let bear = left.map((_, i) => i).filter((i) => left[i] > 0);
  // Nobody has anything left, but the pot has: an amount was raised above what was on the card.
  if (!bear.length) bear = left.map((_, i) => i).filter((i) => l.members[i].paid > 0);
  while (bear.length) {
    const parts = evenly(gone, bear.length), short = bear.filter((i, k) => left[i] < parts[k]);
    if (!short.length) { bear.forEach((i, k) => { left[i] -= parts[k]; }); break; }
    for (const i of short) { gone -= left[i]; left[i] = 0; }
    bear = bear.filter((i) => !short.includes(i));
  }
  return left;
}

/**
 * Ends the trip and empties the pot. Money still on its way to the card is not in the pot and
 * so not part of it; the caller decides whether to wait for it.
 */
export function settle(l: Ledger): number[] {
  open(l);
  if (!totalPaid(l)) throw new RuleError('EMPTY', 'Nobody has paid in yet.');
  const parts = refunds(l);
  l.pot -= parts.reduce((a, b) => a + b, 0);
  l.settled = true;
  return parts;
}

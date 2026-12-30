// The money rules of a trip. Pure functions on whole cents, no clock, no network.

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
  balance: number;
  /** Money that left the pot for the card but has not landed yet. */
  loading: number;
  last4?: string;
}

export interface Ledger {
  limit: number; // the most that is ever on the card
  members: Member[];
  pot: number;
  fees: number;
  loaded: number;
  card: Card;
  purchases: Purchase[];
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
  return { limit, members: [], pot: 0, fees: 0, loaded: 0, card: { status: 'none', frozen: false, balance: 0, loading: 0 }, purchases: [], lastDay: false, settled: false };
};

export const loadFee = (cents: number) => Math.round((cents * LOAD_FEE_PERCENT) / 100);
export const loadCost = (cents: number) => cents + loadFee(cents);
/** What the pot needs before the card can be made. */
export const startCost = (limit: number) => CARD_PRICE + loadCost(limit);
export const totalPaid = (l: Ledger) => l.members.reduce((s, m) => s + m.paid, 0);

const open = (l: Ledger) => { if (l.settled) throw new RuleError('SETTLED', 'This trip is settled.'); };
export const memberOf = (l: Ledger, id: string): Member => {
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
  l.loaded += cents;
  l.card.loading += cents;
  return cents;
}

export function landLoad(l: Ledger, cents: number): void {
  l.card.loading -= cents;
  l.card.balance += cents;
}

/** A load the issuer refused: everything goes back into the pot. */
export function failLoad(l: Ledger, cents: number): void {
  l.card.loading -= cents;
  l.loaded -= cents;
  l.fees -= loadFee(cents);
  l.pot += loadCost(cents);
}

/** What the next refill would be. 0 while a purchase is unclaimed, or when it is too small. */
export function refillDue(l: Ledger): number {
  if (l.settled || l.lastDay || l.card.status !== 'active' || l.card.frozen || l.card.loading > 0) return 0;
  if (l.purchases.some((p) => p.approved && !p.claimedBy)) return 0;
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

export function declineReason(l: Ledger, cents: number): Purchase['reason'] | undefined {
  if (l.card.frozen) return 'frozen';
  if (cents > l.card.balance) return 'limit';
  return undefined;
}

export function recordPurchase(l: Ledger, p: Pick<Purchase, 'id' | 'merchant' | 'cents' | 'approved' | 'reason'>): void {
  if (l.purchases.some((x) => x.id === p.id)) return;
  if (p.approved) l.card.balance -= p.cents;
  l.purchases.push({ ...p });
}

export function claim(l: Ledger, purchaseId: string, memberId: string, scope: Scope): void {
  open(l);
  memberOf(l, memberId);
  const p = l.purchases.find((x) => x.id === purchaseId);
  if (!p || !p.approved) throw new RuleError('NO_PURCHASE', 'That purchase does not exist.');
  if (p.claimedBy) throw new RuleError('CLAIMED', 'Someone already said it was them.');
  if (scope === 'self' && p.cents > selfRoom(l, memberId, p.cents)) throw new RuleError('OVER_SHARE', 'That is more than your share has left. Take it for everyone instead.');
  p.claimedBy = memberId;
  p.scope = scope;
}

/** What a member could still take for themselves, with `cents` of an open purchase no longer shared. */
function selfRoom(l: Ledger, memberId: string, cents: number): number {
  const paid = memberOf(l, memberId).paid;
  const total = totalPaid(l);
  if (!total) return 0;
  return Math.floor(((l.pot + personalTotal(l) + cents) * paid) / total) - personalOf(l, memberId);
}

export const personalOf = (l: Ledger, id: string) =>
  l.purchases.reduce((s, p) => s + (p.approved && p.claimedBy === id && p.scope === 'self' ? p.cents : 0), 0);
const personalTotal = (l: Ledger) => l.members.reduce((s, m) => s + personalOf(l, m.id), 0);

/** Splits `cents` by weight; the parts always add up exactly (largest remainder, earlier first). */
export function split(cents: number, weights: number[]): number[] {
  const total = weights.reduce((a, b) => a + b, 0);
  if (!total) return weights.map(() => 0);
  const exact = weights.map((w) => (cents * w) / total);
  const parts = exact.map(Math.floor);
  let rest = cents - parts.reduce((a, b) => a + b, 0);
  const order = exact.map((e, i) => [e - Math.floor(e), i] as const).sort((a, b) => b[0] - a[0] || a[1] - b[1]);
  for (const [, i] of order) { if (rest <= 0) break; parts[i]++; rest--; }
  return parts;
}

/**
 * What each member gets back from the pot, in member order. Shared costs weigh by what
 * everyone paid in; a purchase "just for me" is taken from that person's part alone.
 */
export function refunds(l: Ledger): number[] {
  const n = l.members.length;
  const out = new Array<number>(n).fill(0);
  const own = l.members.map((m) => personalOf(l, m.id));
  let active = l.members.map((_, i) => i).filter((i) => l.members[i].paid > 0);
  while (active.length) {
    const pool = l.pot + active.reduce((s, i) => s + own[i], 0);
    const parts = split(pool, active.map((i) => l.members[i].paid));
    const over = active.filter((i, k) => parts[k] < own[i]);
    if (!over.length) { active.forEach((i, k) => { out[i] = parts[k] - own[i]; }); break; }
    active = active.filter((i) => !over.includes(i));
  }
  return out;
}

export interface Settlement { paidIn: number; spent: number; fees: number; onCard: number; back: number; parts: number[] }

export function settlement(l: Ledger): Settlement {
  const parts = refunds(l);
  return {
    paidIn: totalPaid(l),
    spent: l.purchases.reduce((s, p) => s + (p.approved ? p.cents : 0), 0),
    fees: l.fees,
    onCard: l.card.balance,
    back: parts.reduce((a, b) => a + b, 0),
    parts,
  };
}

export function settle(l: Ledger): Settlement {
  open(l);
  if (l.card.status === 'issuing' || l.card.loading > 0) throw new RuleError('LOADING', 'Money is still on its way to the card. Try again in a moment.');
  const s = settlement(l);
  if (s.back <= 0) throw new RuleError('EMPTY', 'There is nothing left in the pot.');
  l.pot -= s.back;
  l.settled = true;
  return s;
}

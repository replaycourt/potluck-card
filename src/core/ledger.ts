// The money rules of a trip. Pure functions on whole cents, no clock, no network.
//
// Everyone who pays in fills the pot, and the pot is only for what the group shares. The people
// who go along, the companions, pay the bills: each of them takes a card, and for each bill they
// fetch the money from the pot onto it. Everyone sees every amount.
//
// The pot is ours and is counted here. The cards are the issuer's: balance, purchases and
// whether one is frozen only ever come from what the issuer reports (see `observe`).

export const CARD_PRICE = 2010; // a new virtual card, once
export const LOAD_FEE_PERCENT = 3; // on top of every load
export const MIN_FIRST_LOAD = 1000;
export const MIN_LOAD = 900;
export const MAX_MEMBERS = 40;
export const MAX_CARDS = 3; // per trip, one per companion: the sandbox holds 50 for all visitors together
export const MAX_PAY = 50_000;
export const MAX_PAYMENTS = 20; // per person: every one of them is a transfer that everyone sees
export const MIN_BILL = 50;
export const MAX_BILL = 500_000;

export interface Member {
  id: string;
  name: string;
  paid: number;
  /** A companion: goes along and pays the bills, also without having paid in. */
  goes: boolean;
  /** An example family of the demo: nobody is behind it. */
  example?: boolean;
}

export interface Purchase {
  id: string;
  card: string;
  merchant: string;
  cents: number;
  approved: boolean;
  reason?: 'frozen' | 'limit' | 'declined';
  /** Who is not part of this bill, said before it was paid. The others share it, with its fee. */
  without?: string[];
  /** When the card service told us. */
  at?: number;
}

export interface Card {
  id: string;
  /** The companion who has it on their phone. */
  holder: string;
  /** taken: it is made together with the first money. issuing: that is on its way. */
  status: 'taken' | 'issuing' | 'active';
  frozen: boolean;
  frozenBy?: string;
  balance: number;
  /** Money that left the pot for the card but has not landed yet. */
  loading: number;
  last4?: string;
  /** For ever. lost: a companion said so. gone: the issuer does not know it any more, or answered strangely. */
  closed?: 'lost' | 'gone';
  lostBy?: string;
  at: number;
  closedAt?: number;
}

/** Money that went from the pot to a card, landed or not. */
export interface Load { card: string; cents: number; fee: number; at: number }

export interface Ledger {
  /** Friends instead of a class: whoever pays in may do what companions do. */
  everyonePays: boolean;
  members: Member[];
  pot: number;
  fees: number;
  cards: Card[];
  loads: Load[];
  purchases: Purchase[];
  /** Counts what happens, so that everything keeps its place in the list of the families. */
  n: number;
  /** When each purchase was first reported. Kept, in case one is missing in a report and comes back. */
  seen: Record<string, number>;
  /** How it ended, as it was paid out. */
  end?: Outcome;
}

export class RuleError extends Error {
  code: string;
  constructor(code: string, message: string) { super(message); this.code = code; }
}

export const newLedger = (everyonePays = false): Ledger => ({ everyonePays, members: [], pot: 0, fees: 0, cards: [], loads: [], purchases: [], n: 0, seen: {} });

export const loadFee = (cents: number) => Math.round((cents * LOAD_FEE_PERCENT) / 100);
export const loadCost = (cents: number) => cents + loadFee(cents);
/** What has to be in the pot before somebody can take a card: its price and the smallest first load. */
export const TAKE_COST = CARD_PRICE + loadCost(MIN_FIRST_LOAD);
export const totalPaid = (l: { members: { paid: number }[] }) => l.members.reduce((s, m) => s + m.paid, 0);
const sum = (list: number[]) => list.reduce((a, b) => a + b, 0);

const open = (l: Ledger) => { if (l.end) throw new RuleError('SETTLED', 'This pot is settled.'); };
export const memberOf = <M extends { id: string }>(l: { members: M[] }, id: string): M => {
  const m = l.members.find((x) => x.id === id);
  if (!m) throw new RuleError('NO_MEMBER', 'You are not part of this pot.');
  return m;
};
export const cardOf = (l: Ledger, id: unknown): Card => {
  const c = l.cards.find((x) => x.id === id);
  if (!c) throw new RuleError('NO_CARD', 'There is no such card.');
  return c;
};

/** May this person pay bills, freeze cards and settle? The others see everything. Among friends whoever has paid in may, so a stranger with the link may not. */
export const mayAct = (l: Pick<Ledger, 'everyonePays'>, m: Pick<Member, 'goes' | 'paid'>) => m.goes || (l.everyonePays && m.paid > 0);
export function mustAct(l: Ledger, id: string): void {
  if (mayAct(l, memberOf(l, id))) return;
  throw l.everyonePays ? new RuleError('NOT_PAID', 'Pay in first, then you can do that.') : new RuleError('NOT_COMPANION', 'Only the people who pay the bills can do that.');
}

// ---- paying in ---------------------------------------------------------------------

export function checkRoom(l: Ledger, people: number): void {
  if (!Number.isInteger(people) || people < 1 || l.members.length + people > MAX_MEMBERS) throw new RuleError('FULL', `A pot can be shared by at most ${MAX_MEMBERS} people.`);
}

export function addMember(l: Ledger, id: string, name: string, how: { goes?: boolean; example?: boolean } = {}): void {
  open(l);
  checkRoom(l, 1);
  l.members.push({ id, name, paid: 0, goes: how.goes === true, ...(how.example ? { example: true } : {}) });
}

/** `paid`: what this person has paid in before. */
export function checkAmount(cents: number, paid = 0): void {
  if (!Number.isInteger(cents) || cents < 100) throw new RuleError('BAD_AMOUNT', 'Chip in at least $1.');
  if (paid + cents > MAX_PAY) throw new RuleError('BAD_AMOUNT', 'At most $500 per person in this demo.');
}

export function pay(l: Ledger, id: string, cents: number): void {
  open(l);
  const m = memberOf(l, id);
  checkAmount(cents, m.paid);
  m.paid += cents;
  l.pot += cents;
}

// ---- the cards ---------------------------------------------------------------------

/** The card somebody pays with. A closed one is none: they may take another. */
export const ownCard = <C extends Pick<Card, 'holder' | 'closed'>>(l: { cards: C[] }, id: string): C | undefined => l.cards.find((c) => c.holder === id && !c.closed);

/** Why nobody can take a card right now, or null. */
export const noTake = (l: { pot: number; cards: unknown[] }): RuleError | null =>
  l.cards.length >= MAX_CARDS ? new RuleError('CARDS', `A pot has at most ${MAX_CARDS} cards.`)
    : l.pot < TAKE_COST ? new RuleError('POOR', 'There is not enough in the pot for a card yet.') : null;

/** Somebody takes a card. Its price leaves the pot at once, so nobody spends it on something else. */
export function take(l: Ledger, id: string, card: string): void {
  open(l);
  mustAct(l, id);
  if (ownCard(l, id)) throw new RuleError('HAS_CARD', 'You already have a card.');
  const no = noTake(l);
  if (no) throw no;
  l.cards.push({ id: card, holder: id, status: 'taken', frozen: false, balance: 0, loading: 0, at: ++l.n });
  l.pot -= CARD_PRICE;
  l.fees += CARD_PRICE;
}

export function checkBill(cents: number): void {
  if (!Number.isInteger(cents) || cents < MIN_BILL || cents > MAX_BILL) throw new RuleError('BAD_AMOUNT', 'Pick an amount between $0.50 and $5,000.');
}

/** What has to be loaded so that a bill can be paid. What is on the card counts first; the issuer takes no small loads. */
export function toLoad(card: Pick<Card, 'status' | 'balance' | 'loading'>, bill: number): number {
  const gap = bill - card.balance - card.loading;
  return gap > 0 ? Math.max(gap, card.status === 'active' ? MIN_LOAD : MIN_FIRST_LOAD) : 0;
}

/** The most that a pot can put on a card, its fee included. */
export function mostToLoad(pot: number): number {
  let cents = Math.floor((pot * 100) / (100 + LOAD_FEE_PERCENT));
  while (loadCost(cents + 1) <= pot) cents++;
  while (cents > 0 && loadCost(cents) > pot) cents--;
  return cents;
}

/** Fetches the money for a bill onto a card. Returns what goes there: 0 when there is enough on it. One load at a time, and none onto a card that cannot pay. */
export function load(l: Ledger, card: string, bill: number): number {
  open(l);
  const c = cardOf(l, card);
  checkBill(bill);
  if (c.closed) throw new RuleError('CLOSED', 'This card is closed for good.');
  if (c.frozen) throw new RuleError('FROZEN', 'The card is frozen. Unfreeze it first.');
  if (c.loading) throw new RuleError('LOADING', 'Money is still on its way to a card. Try again in a moment.');
  const cents = toLoad(c, bill);
  if (!cents) return 0;
  if (loadCost(cents) > l.pot) throw new RuleError('POOR', 'There is not enough in the pot for that.');
  if (c.status === 'taken') c.status = 'issuing';
  l.pot -= loadCost(cents);
  l.fees += loadFee(cents);
  c.loading += cents;
  l.loads.push({ card, cents, fee: loadFee(cents), at: ++l.n });
  return cents;
}

/** The issuer has put the money on the card. The new balance comes with the next `observe`. Once the trip is over its outcome stands, and nothing changes it. */
export function landLoad(l: Ledger, card: string): void {
  const c = cardOf(l, card);
  if (l.end || !c.loading) return;
  c.loading = 0;
  c.status = 'active';
}

/** The load on its way failed, or never went out: everything goes back into the pot. The card stays theirs. */
export function failLoad(l: Ledger, card: string): void {
  const c = cardOf(l, card);
  if (l.end || !c.loading) return;
  const [x] = l.loads.splice(l.loads.findLastIndex((y) => y.card === card), 1);
  c.loading = 0;
  l.fees -= x.fee;
  l.pot += x.cents + x.fee;
  if (c.status === 'issuing') c.status = 'taken';
}

/** Takes over what the issuer reports about one card, all of it, every time. Not any more once the card is closed or the trip is over. */
export function observe(l: Ledger, card: string, now: { balance: number; frozen: boolean }, purchases?: Omit<Purchase, 'card'>[]): void {
  const c = cardOf(l, card);
  if (c.closed || l.end) return;
  c.balance = now.balance;
  c.frozen = now.frozen;
  if (!now.frozen) delete c.frozenBy;
  if (!purchases) return;
  for (const p of purchases) l.seen[p.id] ??= ++l.n;
  l.purchases = [...l.purchases.filter((p) => p.card !== card), ...purchases.map((p) => ({ ...p, card }))].sort((a, b) => l.seen[a.id] - l.seen[b.id]);
}

/** Closed for ever, whatever the issuer reports later. What was on it is everyone's loss. */
export function close(l: Ledger, card: string, why: 'lost' | 'gone', by?: string): void {
  open(l);
  const c = cardOf(l, card);
  if (c.closed) throw new RuleError('CLOSED', 'This card is closed for good.');
  c.closed = why;
  c.closedAt = ++l.n;
  if (by) c.lostBy = by;
}

export const spent = (l: Pick<Ledger, 'purchases'>, card?: string) => sum(l.purchases.map((p) => (p.approved && (!card || p.card === card) ? p.cents : 0)));
/** Went to the card and was not spent. True no matter whether a load is on its way or has just landed. */
export const onCard = (l: Pick<Ledger, 'loads' | 'purchases'>, card: string) => Math.max(0, sum(l.loads.map((x) => (x.card === card ? x.cents : 0))) - spent(l, card));

/** What of it can still be spent, and what is lost if the trip ends now: all of a closed card, and money that has not arrived. */
function money(l: Ledger, c: Card): { held: number; lost: number } {
  const all = onCard(l, c.id), lost = c.closed ? all : Math.min(c.loading, all);
  return { held: all - lost, lost };
}

// ---- who has what ------------------------------------------------------------------

type Payer = Pick<Member, 'id' | 'paid'>;
type Shares = { members: Payer[] };
/** A bill that not everybody is part of. */
interface Apart { cents: number; fee: number; without: string[] }
const apart = (list: Pick<Entry, 'cents' | 'fee' | 'without'>[]): Apart[] => list.flatMap((e) => (e.without?.length ? [{ cents: -e.cents, fee: -e.fee, without: e.without }] : []));
/** Those bills of a trip: the page has the list already, here it is made. */
const apartOf = (l: Ledger | { entries: Entry[] }): Apart[] => apart('entries' in l ? l.entries : entries(l));

/** Even parts that add up exactly; the odd cents go to the last ones. */
export const evenly = (cents: number, n: number): number[] => Array.from({ length: n }, (_, i) => Math.floor((cents + i) / n));

/** What is shared is split evenly between everyone who has paid in, but for who is not part of it. */
function evenPart(l: Shares, id: string, cents: number, without: string[] = []): number {
  const payers = l.members.filter((m) => m.paid > 0 && !without.includes(m.id)), i = payers.findIndex((m) => m.id === id);
  return i < 0 ? 0 : evenly(cents, payers.length)[i];
}

/** Takes `gone` from what they have, in even parts. Whoever has less gives that, and the others bear the rest. `over`: what nobody of them could bear. */
function bearBy(has: number[], gone: number, part: (i: number) => boolean): { left: number[]; over: number } {
  const left = [...has];
  let who = left.map((_, i) => i).filter((i) => left[i] > 0 && part(i));
  while (who.length) {
    const parts = evenly(gone, who.length), short = who.filter((i, k) => left[i] < parts[k]);
    if (!short.length) { who.forEach((i, k) => { left[i] -= parts[k]; }); gone = 0; break; }
    for (const i of short) { gone -= left[i]; left[i] = 0; }
    who = who.filter((i) => !short.includes(i));
  }
  return { left, over: gone };
}
const bear = (has: number[], gone: number): number[] => bearBy(has, gone, () => true).left;

/**
 * What is left of everyone's money while the group still has `has`. All that is gone, costs
 * included, is borne in even parts by all who have paid in: nobody ever owes anything. A bill
 * that somebody is not part of is borne by the others, and only what they do not have any more
 * by everyone.
 */
function shares(l: Shares, has: number, own: Apart[]): number[] {
  const gone = totalPaid(l) - has;
  let ofSome = Math.max(0, Math.min(gone, sum(own.map((b) => b.cents + b.fee)))), over = 0; // more than ever left the pot can be reported as spent
  let left = bear(l.members.map((m) => m.paid), gone - ofSome);
  for (const b of own) {
    const cents = Math.min(ofSome, b.cents + b.fee), now = bearBy(left, cents, (i) => !b.without.includes(l.members[i].id));
    ofSome -= cents; left = now.left; over += now.over;
  }
  return over ? bear(left, over) : left;
}

/** Everyone's part of what the group still has, in the pot and on the cards. */
export const holdings = (l: Ledger): number[] => shares(l, l.pot + sum(l.cards.map((c) => (c.closed ? 0 : onCard(l, c.id)))), apartOf(l));

/** How much of a payment of `cents` goes to what was shared so far, for someone who has nothing left or never paid in. `has`: what the group still has. */
export function partSoFar(l: Ledger | (Shares & { entries: Entry[] }), has: number, id: string, cents: number): number {
  const i = l.members.findIndex((m) => m.id === id);
  return Math.max(0, cents - shares({ members: l.members.map((m, k) => (k === i ? { ...m, paid: m.paid + cents } : m)) }, has + cents, apartOf(l))[i]);
}

/**
 * What a bill would take from each if it were paid now, in member order. `fee`: for what still has
 * to be fetched for it. `waits`: the one paid already for what is on the card and has no bill yet.
 */
export function takes(l: Ledger | (Shares & { entries: Entry[] }), has: number, bill: { cents: number; fee: number; waits: number; without: string[] }): number[] {
  const own = apartOf(l), before = shares(l, has + bill.waits, own), after = shares(l, has - bill.cents - bill.fee, [...own, { cents: bill.cents, fee: bill.fee + bill.waits, without: bill.without }]);
  return before.map((x, i) => x - after[i]);
}

export interface Outcome {
  /** From the pot, in member order. Adds up to the whole pot. */
  back: number[];
  /** What the holders keep on their cards, in member order. */
  keeps: number[];
  /** Everyone's part of what is lost with cards. */
  lost: number[];
  /** By card: how much of what is left on it belongs to the others. */
  owes: Record<string, number>;
}

/**
 * How the trip ends if it ends now. What is left on a card stays with its holder and counts
 * towards their part. Is it more than that, or have they not paid in, they get nothing from the
 * pot, and what is missing there is borne evenly by the others.
 */
export function outcome(l: Ledger): Outcome {
  const pot = l.pot + CARD_PRICE * l.cards.filter((c) => c.status === 'taken').length; // those were never made, so they cost nothing
  const cards = l.cards.map((c) => ({ ...money(l, c), id: c.id, who: l.members.findIndex((m) => m.id === c.holder) }));
  const held = sum(cards.map((c) => c.held)), own = apartOf(l), part = shares(l, pot + held, own), whole = shares(l, pot + held + sum(cards.map((c) => c.lost)), own);
  const lost = whole.map((x, i) => Math.max(0, x - part[i])), keeps = part.map(() => 0), owes: Record<string, number> = {};
  for (const c of cards) {
    const own = Math.min(c.held, part[c.who]);
    part[c.who] -= own;
    keeps[c.who] += c.held;
    if (c.held > own) owes[c.id] = c.held - own;
  }
  return { back: bear(part, sum(Object.values(owes))), keeps, lost, owes };
}

/** Why the trip cannot be settled as the cards are, or null. */
export const noSettle = (l: Ledger): RuleError | null =>
  !totalPaid(l) ? new RuleError('EMPTY', 'Nobody has paid in yet.')
    // The holder could never spend it again, and nobody has said that it is lost.
    : l.cards.some((c) => c.frozen && !c.closed && onCard(l, c.id)) ? new RuleError('FROZEN', 'There is money on a frozen card. Unfreeze it, or say that the card is lost.') : null;

/** Ends the trip and empties the pot. Whether to wait for money still on its way to a card is the caller's decision. */
export function settle(l: Ledger): Outcome {
  open(l);
  const no = noSettle(l);
  if (no) throw no;
  const end = outcome(l), made = l.cards.filter((c) => c.status !== 'taken'), back = CARD_PRICE * (l.cards.length - made.length);
  l.cards = made;
  l.fees -= back;
  l.pot += back - sum(end.back);
  return (l.end = end);
}

// ---- telling it --------------------------------------------------------------------

/**
 * One line of the list everyone reads. `cents` and `fee` are what it changed in the pot, below
 * zero when money went out. All lines together are what is in the pot.
 */
export interface Entry {
  /** in: paid in. card: its price. bill: a purchase. load: fetched and not spent. lost: with a card. over: a bill beyond what was fetched. back: paid out at the end. */
  kind: 'in' | 'card' | 'bill' | 'load' | 'lost' | 'over' | 'back';
  cents: number;
  fee: number;
  card?: string;
  merchant?: string;
  /** bill: who is not part of it. */
  without?: string[];
  /** in, back: how many people. */
  people?: number;
  /** in, back: how much each, if it is the same for all. */
  each?: number;
}

export function entries(l: Ledger): Entry[] {
  const list: (Entry & { at: number })[] = [], group = (amounts: number[]) => { const real = amounts.filter((x) => x > 0); return { people: real.length, ...(new Set(real).size === 1 ? { each: real[0] } : {}) }; };
  if (totalPaid(l)) list.push({ kind: 'in', cents: totalPaid(l), fee: 0, ...group(l.members.map((m) => m.paid)), at: 0 });
  for (const c of l.cards) {
    list.push({ kind: 'card', card: c.id, cents: -CARD_PRICE, fee: 0, at: c.at });
    const loads = l.loads.filter((x) => x.card === c.id), bills = l.purchases.filter((p) => p.card === c.id && p.approved);
    let told = 0; // the fees of these loads stand somewhere already
    const fee = (until: number) => { let f = 0; while (told < loads.length && loads[told].at < until) f += loads[told++].fee; return -f || 0; };
    // The fee stands with the bill the money was fetched for: the next one on this card.
    for (const p of bills) list.push({ kind: 'bill', card: c.id, merchant: p.merchant, cents: -p.cents, fee: fee(l.seen[p.id]), ...(p.without?.length ? { without: p.without } : {}), at: l.seen[p.id] });
    const rest = sum(loads.map((x) => x.cents)) - spent(l, c.id), last = loads.at(-1)?.at ?? c.at, open = fee(Infinity);
    const lost = c.closed ? Math.max(0, rest) : l.end ? Math.min(c.loading, Math.max(0, rest)) : 0;
    if (rest < 0) list.push({ kind: 'over', card: c.id, cents: -rest, fee: open, at: last });
    else if (rest > lost || (open && !lost)) list.push({ kind: 'load', card: c.id, cents: lost - rest || 0, fee: open, at: last });
    if (lost) list.push({ kind: 'lost', card: c.id, cents: -lost, fee: rest > lost ? 0 : open, at: c.closedAt ?? Infinity });
  }
  list.sort((a, b) => a.at - b.at);
  const back = l.end && sum(l.end.back);
  if (back) {
    const { each, people } = group(l.end!.back), all = people === l.members.filter((m) => m.paid).length; // the same for all only when nobody who paid in gets nothing
    list.push({ kind: 'back', cents: -back, fee: 0, people, ...(all && each ? { each } : {}), at: 0 });
  }
  return list.map(({ at: _, ...e }) => e);
}

/**
 * Where someone's money went once the trip is over. The three add up to what they paid in and
 * neither got back, keep on a card nor lost with one. `carried`: when someone's money ran out, or
 * a holder has more on the card than their part, the others bear that; then it is above zero for
 * them and below zero for that person.
 */
export function whereItWent(trip: Pick<Ledger, 'fees' | 'purchases'> & { entries: Entry[]; cards: { holder: string; owes: number }[]; members: { id: string; paid: number; back: number; keeps: number; lost: number }[] }, id: string): { spent: number; carried: number; costs: number } {
  const used = (m: { paid: number; back: number; keeps: number; lost: number }) => m.paid - m.back - m.keeps - m.lost, own = apart(trip.entries);
  // More than ever went to the cards can be reported as spent, but not from this pot.
  let bought = Math.min(spent(trip), sum(trip.members.map(used)) - trip.fees), fees = trip.fees, mine = 0, even = 0;
  for (const b of own) { const cents = Math.min(bought, b.cents); bought -= cents; fees -= b.fee; mine += evenPart(trip, id, cents, b.without); even += evenPart(trip, id, b.fee, b.without); }
  mine += evenPart(trip, id, bought); even += evenPart(trip, id, fees);
  // A few cents are rounding and go with the costs, so that the amounts are the ones named elsewhere.
  const rest = used(memberOf(trip, id)) - mine, more = rest - even, owes = sum(trip.cards.map((c) => (c.holder === id ? c.owes : 0))), carried = Math.abs(more + owes) > ROUNDING + own.length ? more : -owes || 0;
  return { spent: mine, carried, costs: rest - carried };
}
const ROUNDING = 4;

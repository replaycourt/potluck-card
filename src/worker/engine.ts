// One trip: applies actions to the ledger and works off what has to happen at Vibed and on
// Solana. Knows nothing about Cloudflare, so the tests can drive it directly.
//
// Three rules keep the money right when an answer gets lost or the server restarts:
// 1. What the card service knows, we take from it and never work out ourselves: balance,
//    purchases, frozen. Its answer to a command says so. Is the answer lost, we look, and
//    until we could look, nobody can pay with that card.
// 2. Money that may have reached the card service only comes back when the service says that
//    it failed. Time passing or an error on our side is no proof.
// 3. There are no loops and no flags in memory. step() does what is due once and says when the
//    next thing is due. Everything it needs is in TripState, so a restart changes nothing.
// Every card has its own work, and what goes wrong with one leaves the others alone.
import * as L from '../core/ledger.ts';
import { freeName } from '../core/names.ts';
import { cleanName, mayUnfreeze, NAME_MAX, TRIP_MAX, type Action, type Created, type Joined, type PublicCard, type Receipt, type TripView } from '../core/protocol.ts';
import { cents as toCents, LiveModeError, VibedError, type Vibed, type VibedCard, type VibedTx, went, type News } from './vibed.ts';
import { BankError, type Bank } from './bank.ts';
import { emptyFake, FakeVibed, type FakeState } from './fake-vibed.ts';
import { MAX_CALL, MAX_WAIT } from './line.ts';
import type { Move, Party, Prepared, Wallets } from './solana.ts';

export type CardApi = Pick<Vibed, 'payForCard' | 'payForLoad' | 'payment' | 'card' | 'transactions' | 'freeze' | 'simulatePaid' | 'simulateActivate' | 'simulatePurchase'>;
export interface Chain {
  addressOf(trip: string, party: Party): Promise<string>;
  prepare(trip: string, moves: Move[], memo: string, create: boolean, wallets?: Wallets): Promise<Prepared>;
  /** Adds the signature of somebody who keeps their own key. Throws when it does not fit. */
  complete(wire: string, owner: string, signature: string): Promise<string>;
  /** An error with `empty`: the sender does not have that much. */
  send(wire: string): Promise<void>;
  status(signature: string): Promise<'confirmed' | 'failed' | 'waiting'>;
}

/** `since`: when it began. `next`: when to look at it again. */
interface Timed { since: number; next: number }
interface ChainJob { next: number; /** When it was first tried: it may have waited for its turn before. */ since?: number; id: string; kind: Receipt['kind']; cents: number; members?: string[]; card?: string; moves: Move[]; memo: string; /** Pays from the address of their own phone. */ wallet?: string; toSign?: string; /** It may have reached the network: from here on only the network says what became of it. */ out?: boolean; signed?: { signature: string; wire: string }; sentAt?: number; /** When this signed transaction first went out. */ outSince?: number; /** Tries in a row that got no answer. */ misses?: number }
interface CardJob extends Timed {
  id: string; kind: 'issue' | 'load'; cents: number;
  payment?: string;
  asked?: boolean; // the money may be at the card service from here on
  told?: boolean; // everyone was told that this takes long
}
/** What we know about the card may be out of date. Closed by a look that began late enough. */
interface Question extends Timed {
  readFrom: number;
  /** A purchase whose result we have not seen. It is given up when it can no longer arrive. */
  purchase?: { merchant: string; cents: number; without?: string[]; until: number };
  /** Froze it, and the answer never came: theirs, should it turn out to be frozen. */
  by?: string;
  told?: boolean;
}

/**
 * A payment by bank card. It is asked for until there is a clear yes or no. Nobody waits for that longer than BANK_PATIENCE: then
 * the trip goes on without it (`late`), and should it turn out to be paid after all, all of it goes back onto the card.
 */
interface Charge {
  id: string; member: string; cents: number; // the id is that of its receipt
  since: number; next?: number; // as in Timed; without `next` there is nothing to ask
  payment?: string; // at the payment service, once it is surely paid
  late?: boolean;
  /** On record before anything is asked: it may have worked, until an answer says something else. */
  maybe?: boolean;
  turn?: number; // see bank.ts
  counted?: boolean; // among the payments of today
  /** So much of it goes back onto the card. */
  back?: number;
}

/** A bank transfer: first an account for it is opened, then the money is waited for. What counts is said at `Transfer` in protocol.ts. */
interface Wire {
  id: string; member: string; cents: number; // the id is that of its receipt
  since: number; next?: number; // as in Timed; without `next` there is nothing to ask
  counted?: boolean; turn?: number;
  who?: string; payment?: string; // at the payment service, once there is an account
  came: number;
  /** What is played as arriving, one after the other. `maybe`: on record before it is asked, see Charge. */
  asks: { name: string; cents: number; since: number; counted?: boolean; turn?: number; maybe?: boolean }[];
  asked: number;
  over?: 'in' | 'off'; // it counted, or it was given up
  closed?: boolean; // there too, or that was tried
}

/** What is going on with one card of the ledger. */
interface Work {
  id: string; // of the card in the ledger
  cardId?: string; // the same card at the card service
  job?: CardJob;
  question?: Question;
  plan?: { cents: number; what: string; without: string[]; paid: number }; // `paid`: how many payments the card had made by then
  /** The stand-in for the card service with all it knows. Once there, for as long as the card is. */
  standIn?: FakeState;
  /** Lost, but the card service has not confirmed yet that it is frozen. */
  locking?: Timed;
  /** The payments and loads that news has been about. */
  heard?: string[];
  notice: string | null;
}

/** An address whose key only the phone of this person has. `used`: a payment came from it, so it can also be paid back to. */
interface Wallet { address: string; used?: boolean; /** It did not sign, or something was wrong with it: it is not asked again. */ silent?: boolean; /** One of the few that may pay in this way. */ counts?: boolean }

export interface TripState {
  wallets?: Record<string, Wallet>; // by member
  code: string; name: string; suggested: number; demo: boolean; createdAt: number; settledAt?: number;
  /** Stands for the trip in public, on Solana. The code opens the trip, so it never leaves here. */
  ref: string;
  /** sha-256 of what makes somebody a companion. */
  key: string;
  ledger: L.Ledger;
  tokens: Record<string, string>; // sha-256 of the token -> member id
  receipts: Receipt[]; chain: ChainJob[]; charges?: Charge[]; wires?: Wire[]; /** Since when the payments by bank card of the day are used up, as far as this trip knows. */ bankFull?: number; /** Since when the payment service does not accept our key. */ bankShut?: number; cards: Work[]; potAddress: string | null;
  chainOff: boolean; // no key, or the test network failed once: the rest of the trip stays off chain
  halted?: boolean; // an answer looked like real money: no more card work on this trip
  notice: string | null;
  names: Record<string, string>; // what a phone called the shop, by purchase
  times?: Record<string, number>; // when we first heard of it, by purchase
  without?: Record<string, string[]>; // who is not part of it, by purchase
  n: number;
}

export interface Deps {
  /** Null: no key, every card uses the stand-in. */
  vibed: CardApi | null; chain: Chain | null;
  /** Left out: nobody can pay in by bank card. */
  bank?: Bank | null;
  /** Whether the server may make one more such payment today. `take`: and now it does. */
  bankRoom?(take: boolean, places: number): Promise<boolean>;
  /** There is something to do again. With it nobody waits for the payment service: step() goes on without its answer. */
  wake?(): void;
  save(state: TripState): Promise<void> | void;
  changed(view: TripView): void;
  now(): number;
  log?(text: string): void;
}

/** The example number from Vibed's own documentation. No visitor is ever asked for theirs. */
const SAMPLE_PHONE = '+14155550123';
const HOUR = 3_600_000;
const KEEP_OPEN = 48 * HOUR; // an unsettled trip
const KEEP_DEMO = 4 * HOUR; // one of the story: most are left half way, and hold test money until they end
const KEEP_SETTLED = 6 * HOUR;
const CHAIN_PATIENCE = 25_000;
const SIGN_PATIENCE = 15_000; // how long a phone has to sign its payment
const KEY_PATIENCE = 6_000; // how long a payment with such a key may fail before it goes on without
const MAX_WALLETS = 6; // per trip: the account of a key we do not have stays open, and what it cost does not come back
const LANDS_WITHIN = 12_000; // what went out late still gets this long to land
const BANK_PATIENCE = 30_000; // how long a payment by bank card may stay unclear before the trip goes on without it
const BANK_SURE = 10 * 60_000; // what has not turned up at the payment service by then was never made
const MAX_CHARGES = 10; // per trip, cards and transfers together: what a sandbox of the payment service takes is limited
const MAX_ARRIVALS = 5; // for one transfer
const CARD_PATIENCE = 90_000; // after that the pot may go home without waiting for the card
const NOW_AND_THEN = 15_000;
/** A lost card that the card service does not freeze: asked less and less often, but never less than that. */
const AT_LEAST_EVERY = 10 * 60_000;
const CARD_GONE = 'This card is gone, and what was on it too. The pot is still there.';
/** Longer than a request lives after it was given up: what has not shown up by then never arrived. */
const ARRIVES_WITHIN = 15_000;
/** The same, counted from when it was asked: it may have waited in line first. */
const DONE_WITHIN = MAX_WAIT + MAX_CALL + ARRIVES_WITHIN;
const PACKET = 10; // people in one refund: 900 of the 1232 bytes of a transaction, sixteen would be 1194
const PAYMENTS_AT_ONCE = 8;
const MAX_PURCHASES = 100;
const MAX_ACTIONS = 20; // per person in ten seconds

const sha256 = async (text: string) => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))), (b) => b.toString(16).padStart(2, '0')).join('');
const randomHex = (bytes: number) => Array.from(crypto.getRandomValues(new Uint8Array(bytes)), (b) => b.toString(16).padStart(2, '0')).join('');
const dollars = (c: number) => `$${(c / 100).toFixed(2)}`;
const lost = (e: unknown) => e instanceof VibedError && e.temporary;

/** What some data looks like, without what it says: names of fields, and only the short words that name a kind. */
export const shape = (x: unknown, depth = 0): string => (Array.isArray(x) ? `[${x.length}]` : x && typeof x === 'object' && depth < 3
  ? `{${Object.entries(x).slice(0, 20).map(([k, v]) => `${k.slice(0, 18)}:${(k === 'type' || k === 'status' || k === 'kind') && typeof v === 'string' ? v.slice(0, 20) : shape(v, depth + 1)}`).join(',')}}`
  : x === null ? 'null' : typeof x === 'number' && x < 0 ? 'negative' : typeof x);

export class Engine {
  s: TripState;
  private d: Deps;
  private tails = new Map<string, Promise<unknown>>(); // by card, while a command runs
  private recent = new Map<string, number[]>();
  private asking = new Map<string, Promise<void>>(); // by charge, while the payment service is asked
  private ended = false;

  constructor(state: TripState, deps: Deps) { this.s = state; this.d = deps; }

  /** The key is given out here and never again: only its hash is kept. */
  static async create(code: string, input: { name?: unknown; suggested?: unknown; everyonePays?: unknown; demo?: unknown }, deps: Deps): Promise<{ engine: Engine; created: Created }> {
    const suggested = Number.isInteger(input.suggested) && (input.suggested as number) >= 100 && (input.suggested as number) <= L.MAX_PAY ? (input.suggested as number) : 10_000;
    const key = randomHex(24);
    const engine = new Engine({
      code, name: cleanName(input.name, TRIP_MAX) || 'Our pot', suggested, demo: input.demo === true, createdAt: deps.now(), ref: randomHex(4), key: await sha256(key),
      ledger: L.newLedger(input.everyonePays === true), tokens: {}, receipts: [], chain: [], cards: [],
      potAddress: deps.chain ? await deps.chain.addressOf(code, 'pot') : null, chainOff: !deps.chain, notice: null, names: {}, n: 0,
    }, deps);
    await engine.commit();
    return { engine, created: { code, key } };
  }

  view(): TripView {
    const { ledger: l, receipts } = this.s;
    const now = l.end ?? L.outcome(l), left = l.end ? null : L.holdings(l);
    const can = (what: Action['do'], card?: L.Card) => !this.blocked(what, card);
    return {
      code: this.s.code, name: this.s.name, suggested: this.s.suggested, everyonePays: l.everyonePays, demo: this.s.demo,
      members: l.members.map((m, i) => ({ ...m, seat: i, left: left?.[i] ?? 0, back: now.back[i], keeps: now.keeps[i], lost: now.lost[i], ...(this.ownWallet(m.id) ? { wallet: true } : {}) })),
      pot: l.pot, fees: l.fees,
      cards: l.cards.map((c): PublicCard => {
        const { at: _, closedAt: __, ...card } = c, w = this.workOf(c.id);
        return { ...card, left: L.onCard(l, c.id), owes: now.owes[c.id] ?? 0, checking: !!w.question, notice: w.notice, standIn: !!w.standIn, ...(w.plan?.cents && w.plan.paid === this.paidWith(c.id) ? { plan: { cents: w.plan.cents, what: w.plan.what, without: w.plan.without } } : {}), can: { load: can('load', c), shop: can('shop', c), freeze: can('freeze', c), lose: can('lose', c) } };
      }),
      purchases: l.purchases, entries: L.entries(l), receipts,
      settled: !!l.end, settling: receipts.some((r) => r.kind === 'back' && r.state === 'sending'),
      notice: this.s.notice, can: { pay: can('pay'), take: can('take'), settle: can('settle'), seed: can('seed') },
      needed: l.end || l.cards.length >= L.MAX_CARDS ? 0 : Math.max(0, L.TAKE_COST - l.pot),
      back: now.back.reduce((a, b) => a + b, 0),
      bank: this.hasBank, potAddress: this.s.potAddress, engine: !this.d.vibed || this.s.cards.some((w) => w.standIn) ? 'local' : 'sandbox', chain: this.s.chainOff ? 'off' : 'devnet',
    };
  }

  /** The key of this person's phone, when the next payment may come from it. */
  private ownWallet(member: string) {
    const all = this.s.wallets ?? {}, phone = all[member];
    return !this.s.chainOff && phone && !phone.silent && (phone.counts || Object.values(all).filter((w) => w.counts).length < MAX_WALLETS) ? phone : undefined;
  }
  private get charges(): Charge[] { return this.s.charges ??= []; }
  private get wires(): Wire[] { return this.s.wires ??= []; }
  private get hasBank() { const lately = (t?: number) => t !== undefined && this.d.now() - t < HOUR; return !!this.d.bank && !lately(this.s.bankFull) && !lately(this.s.bankShut) && (this.s.charges?.length ?? 0) + (this.s.wires?.length ?? 0) < MAX_CHARGES; }
  private workOf(card: string): Work { return this.s.cards.find((w) => w.id === card)!; }
  private cardOf(w: Work): L.Card { return L.cardOf(this.s.ledger, w.id); }
  private id(prefix: string) { return `${prefix}${++this.s.n}`; }
  private async save() { if (!this.ended) await this.d.save(this.s); }
  private async commit() { await this.save(); if (!this.ended) this.d.changed(this.view()); }
  /** The trip is over: whatever still runs stops and never writes again. */
  end() { this.ended = true; }

  /** When this trip is deleted, whatever is still open then. */
  get endsAt() { return this.s.settledAt ? this.s.settledAt + KEEP_SETTLED : this.s.createdAt + (this.s.demo ? KEEP_DEMO : KEEP_OPEN); }

  // ---- people ----------------------------------------------------------------------

  /** With the key of the companions somebody joins as one of them. A wrong key is said to be wrong, and lets nobody in. */
  async join(raw: unknown, key?: unknown, wallet?: string | null): Promise<Joined> {
    const goes = key !== undefined && key !== null;
    if (goes && (typeof key !== 'string' || await sha256(key) !== this.s.key)) throw new L.RuleError('BAD_KEY', 'This link for the people who pay the bills is not right. Ask for it again.');
    const name = cleanName(raw, NAME_MAX);
    if (!name) throw new L.RuleError('BAD_NAME', 'Pick a nickname first.');
    const token = randomHex(24), hash = await sha256(token), chain = this.d.chain;
    // An address of the demo itself is nobody's phone. Without the network there are no keys at all.
    const full = !!this.d.bank && !await this.bankRoom(false);
    const ours = chain ? await Promise.all((['bank', 'pot'] as Party[]).map((p) => chain.addressOf(this.s.code, p))) : [wallet];
    // From here to addMember nothing waits, so two people cannot take the same name. An example family is nobody: it takes another one.
    const members = this.s.ledger.members, same = members.find((m) => m.name.toLowerCase() === name.toLowerCase());
    if (same && !same.example) throw new L.RuleError('NAME_TAKEN', 'That nickname is taken here.');
    const member = this.id('m');
    this.s.bankFull = full ? this.d.now() : undefined;
    L.addMember(this.s.ledger, member, name, { goes });
    if (same) same.name = freeName(members);
    this.s.tokens[hash] = member;
    const wallets = this.s.wallets ??= {};
    if (wallet && !ours.includes(wallet)) wallets[member] = { address: wallet };
    await this.commit();
    return { code: this.s.code, member, token, goes, ...(goes ? { key: key as string } : {}) };
  }

  async who(token: string | null): Promise<string> {
    const id = token ? this.s.tokens[await sha256(token)] : undefined;
    if (!id) throw new L.RuleError('NO_MEMBER', 'You are not part of this pot.');
    return id;
  }

  async act(member: string, a: Action): Promise<void> {
    const now = this.d.now(), recent = (this.recent.get(member) ?? []).filter((t) => t > now - 10_000);
    if (recent.length >= MAX_ACTIONS) throw new L.RuleError('BUSY', 'That was a lot at once. Wait a few seconds.');
    this.recent.set(member, [...recent, now]);
    // The one gate: whatever is not paying in is for companions, also what is added later.
    if (!['pay', 'sign', 'arrive', 'withdraw'].includes(a?.do)) L.mustAct(this.s.ledger, member);
    const card = a?.do === 'freeze' || a?.do === 'lose' ? L.cardOf(this.s.ledger, a.card) : L.ownCard(this.s.ledger, member);
    const no = this.blocked(a?.do, card);
    if (no) throw no; // nothing has changed
    // Saved and told in every case: an action that fails may have changed or learned something too.
    try { await this.perform(member, a, card); } finally { await this.commit(); }
  }

  private async perform(member: string, a: Action, card?: L.Card): Promise<void> {
    const l = this.s.ledger, w = card && this.workOf(card.id);
    switch (a.do) {
      case 'pay': {
        L.checkAmount(a.cents, L.memberOf(l, member).paid);
        const own: Party = `member:${member}`, mine = this.s.receipts.filter((r) => r.kind === 'pay' && r.members?.[0] === member);
        if (mine.some((r) => r.state === 'sending')) throw new L.RuleError('PAYING', 'Your last payment is still on its way. Try again in a moment.');
        if (mine.some((r) => r.state === 'waiting')) throw new L.RuleError('WAITING', 'We are still waiting for your bank transfer. If you want to pay another way, give it up first.');
        if (mine.length >= L.MAX_PAYMENTS) throw new L.RuleError('FULL', `At most ${L.MAX_PAYMENTS} payments per person in this demo.`);
        if (a.by === 'card') {
          if (!this.hasBank) throw new L.RuleError('NO_BANK', 'Paying by bank card does not work right now. Try another way.');
          const id = this.id('r'), now = this.d.now();
          this.charges.push({ id, member, cents: a.cents, since: now, next: now });
          this.s.receipts.push({ id, kind: 'pay', by: 'card', state: 'sending', cents: a.cents, members: [member] });
          break;
        }
        if (a.by === 'transfer') {
          if (!this.hasBank) throw new L.RuleError('NO_BANK', 'Bank transfers do not work right now. Try another way.');
          const id = this.id('r'), now = this.d.now();
          this.wires.push({ id, member, cents: a.cents, since: now, next: now, came: 0, asks: [], asked: 0 });
          this.s.receipts.push({ id, kind: 'pay', by: 'transfer', state: 'sending', cents: a.cents, members: [member] });
          break;
        }
        // The demo hands out the test money and passes it on in the same transaction.
        const phone = this.ownWallet(member);
        if (phone) phone.counts = true;
        this.queueChain({ kind: 'pay', cents: a.cents, members: [member], moves: [{ from: 'bank', to: own, cents: a.cents }, { from: own, to: 'pot', cents: a.cents }], memo: `chip in ${dollars(a.cents)}`, ...(phone ? { wallet: phone.address } : {}) });
        break;
      }
      case 'arrive': {
        const t = this.wireOf(member, a.receipt);
        if (!Number.isInteger(a.cents) || a.cents < 1 || a.cents > 2 * L.MAX_PAY) throw new L.RuleError('BAD_AMOUNT', 'Please type an amount, such as 25 or 25.50.');
        if (t.asks.length) throw new L.RuleError('PAYING', 'That is still on its way. Try again in a moment.');
        if (t.asked >= MAX_ARRIVALS) throw new L.RuleError('FULL', 'That is enough for one transfer.');
        t.asks.push({ name: `in-${++t.asked}`, cents: a.cents, since: this.d.now() }); t.next = this.d.now(); delete this.receipt(t.id).transfer!.trouble;
        break;
      }
      case 'withdraw': {
        const t = this.wireOf(member, a.receipt);
        if (t.over || t.came >= t.cents) throw new L.RuleError('ARRIVED', 'This transfer is settled already.');
        this.giveUp(t);
        break;
      }
      case 'sign': {
        const job = this.s.chain.find((j) => j.id === a.receipt && j.toSign && j.members?.[0] === member);
        if (!job || typeof a.signature !== 'string') throw new L.RuleError('NOTHING_TO_SIGN', 'There is nothing to sign any more.');
        let wire: string;
        try { wire = await this.d.chain!.complete(job.signed!.wire, job.wallet!, a.signature); } catch { throw new L.RuleError('BAD_SIGNATURE', 'This signature does not fit.'); }
        if (!job.toSign) break; // meanwhile it was given up
        job.signed!.wire = wire; job.toSign = undefined; job.since = job.next = this.d.now();
        const receipt = this.s.receipts.find((r) => r.id === job.id)!; delete receipt.toSign; receipt.own = true;
        break;
      }
      case 'take': {
        const id = this.id('c');
        L.take(l, member, id);
        this.s.cards.push({ id, notice: null, ...(this.d.vibed ? {} : { standIn: emptyFake(id) }) });
        break;
      }
      case 'load': {
        if (l.loads.length >= MAX_PURCHASES) throw this.full();
        const kind = card!.status === 'taken' ? 'issue' : 'load', cents = L.load(l, card!.id, a.cents);
        const { what, without } = a, people = Array.isArray(without) ? l.members.filter((m) => without.includes(m.id)).map((m) => m.id) : [];
        w!.plan = { cents: a.cents, what: cleanName(what, 24), without: people, paid: this.paidWith(card!.id) };
        // The money has left the pot: from here on step() brings it to the card, or back.
        if (cents) { w!.job = { id: this.id('j'), kind, cents, since: this.d.now(), next: this.d.now() }; w!.notice = null; }
        break;
      }
      case 'shop': await this.serial(w!, () => this.shop(w!, a.merchant, a.cents, a.without)); break;
      case 'freeze': await this.serial(w!, () => this.freeze(w!, member, a.on === true)); break;
      case 'lose': await this.serial(w!, () => this.lose(w!, member)); break;
      case 'settle': this.settle(); break;
      case 'seed': this.seed(a.families, a.cents); break;
    }
  }

  private receipt(id: string): Receipt { return this.s.receipts.find((r) => r.id === id)!; }
  /** One's own bank transfer that has an account. */
  private wireOf(member: string, receipt: unknown): Wire {
    const t = this.wires.find((w) => w.id === receipt && w.member === member && w.who);
    if (!t) throw new L.RuleError('NO_TRANSFER', 'There is no such bank transfer.');
    return t;
  }
  /** Nobody waits for it any more. What comes all the same goes back. */
  private giveUp(t: Wire) { t.over = 'off'; t.next = this.d.now(); this.receipt(t.id).state = 'withdrawn'; }

  private paidWith(card: string) { return this.s.ledger.purchases.filter((p) => p.card === card && p.approved).length; }
  private full() { return new L.RuleError('FULL', `This demo stops at ${MAX_PURCHASES} purchases.`); }
  private payments() { return this.s.chain.filter((j) => j.kind === 'pay'); }

  /**
   * Why something is not possible right now, or null, whoever asks for it. The one place that
   * decides it: the page is told the answer for every action, so it never offers less or more
   * than what works.
   */
  private blocked(what: Action['do'], c?: L.Card): L.RuleError | null {
    const { ledger: l, cards } = this.s;
    // Waiting has an end: once the card service is late, the pot goes home without it.
    const waiting = (t?: Timed) => !!t && this.d.now() - t.since < CARD_PATIENCE;
    const no = (code: string, text: string) => new L.RuleError(code, text);
    const loading = () => no('LOADING', 'Money is still on its way to a card. Try again in a moment.');
    const checking = () => no('CHECKING', 'We are still checking the last purchase. Try again in a moment.');
    if (l.end && what !== 'arrive') return no('SETTLED', 'This pot is settled.'); // a transfer can come too late
    switch (what) {
      case 'pay': case 'sign': case 'arrive': case 'withdraw': return null;
      case 'seed': return !this.s.demo ? no('NO_DEMO', 'Only the trip of the demo has example families.') : l.members.some((m) => m.example) ? no('SEEDED', 'The example families are here already.') : null;
      case 'take': return this.s.halted ? no('NO_CARD', 'Cards are switched off for this pot.') : L.noTake(l);
      case 'settle':
        if (this.s.receipts.some((r) => r.kind === 'pay' && r.state === 'sending')) return no('PAYING', 'A payment is still on its way into the pot. Try again in a moment.');
        return cards.some((w) => waiting(w.job)) ? loading() : cards.some((w) => waiting(w.question)) ? checking() : L.noSettle(l);
      case 'load': case 'shop': case 'freeze': case 'lose': break;
      default: return no('BAD_ACTION', 'Unknown action.');
    }
    if (!c) return no('NO_CARD', 'You do not have a card.');
    if (c.closed) return no('CLOSED', 'This card is closed for good.');
    const { job, question } = this.workOf(c.id);
    // Whether the pot has enough depends on the bill, so that is not decided here.
    if (what === 'load') return job ? loading() : question ? checking() : c.frozen ? no('FROZEN', 'The card is frozen. Unfreeze it first.') : null;
    if (c.status !== 'active') return no('NO_CARD', 'The card is not ready yet.');
    if (what === 'shop') return question ? checking() : null;
    // It can be frozen at once. What is still open is settled first, so that it is clear how much is lost.
    if (what === 'lose') return waiting(job) ? loading() : waiting(question) ? checking() : null;
    return null;
  }

  private settle() {
    const l = this.s.ledger;
    for (const w of this.s.cards) if (w.job && !w.job.asked) this.undo(w); // that money never left
    for (const t of this.wires) if (!t.over) this.giveUp(t);
    const { back } = L.settle(l);
    this.s.settledAt = this.d.now();
    for (const w of this.s.cards) { w.job = w.question = undefined; if (!w.locking) w.notice = null; }
    this.s.notice = null;
    const due = l.members.map((m, i) => ({ id: m.id, example: m.example, cents: back[i] })).filter((m) => m.cents > 0);
    const send = (to: typeof due, moves?: Move[], members = to.map((m) => m.id), whom = to.length === 1 ? '1 person' : `${to.length} people`) => {
      const cents = to.reduce((s, m) => s + m.cents, 0);
      if (cents) this.queueChain({ kind: 'back', cents, members, moves: moves ?? to.map((m) => ({ from: 'pot', to: `member:${m.id}`, cents: m.cents })), memo: `${dollars(cents)} back to ${whom}` });
    };
    // What was paid by bank card goes back onto that card first. In the pot it is one transfer for all of them, to where the payment service gets its money.
    let onCards = 0;
    for (const m of due) for (const c of this.charges) if (c.member === m.id && c.payment && !c.late && m.cents) {
      const back = Math.min(m.cents, c.cents); m.cents -= back; onCards += back;
      Object.assign(c, { back, since: this.d.now(), next: this.d.now() } satisfies Partial<Charge>);
      this.s.receipts.push({ id: `${c.id}b`, kind: 'back', by: 'card', state: 'sending', cents: back, members: [m.id] });
    }
    // Then to the bank account it came from. In test mode a bank sends nothing, so that is only acted out.
    for (const m of due) for (const t of this.wires) if (t.member === m.id && t.over === 'in' && m.cents) {
      const back = Math.min(m.cents, t.cents); m.cents -= back; onCards += back;
      this.s.receipts.push({ id: `${t.id}b`, kind: 'back', by: 'transfer', state: 'played', cents: back, members: [m.id] });
    }
    send([{ id: '', example: false, cents: onCards }], [{ from: 'pot', to: 'bank', cents: onCards }], [], 'bank cards and accounts');
    const rest = due.filter((m) => m.cents), own = rest.filter((m) => this.s.wallets?.[m.id]?.used), people = rest.filter((m) => !m.example && !own.includes(m)), examples = rest.filter((m) => m.example);
    for (let i = 0; i < people.length; i += PACKET) send(people.slice(i, i + PACKET));
    for (const m of own) send([m]); // what somebody does with an address of their own holds up nobody else
    send(examples, [{ from: 'pot', to: 'bank', cents: examples.reduce((s, m) => s + m.cents, 0) }], undefined, `${examples.length} example families`);
  }

  /**
   * Example families for the demo: people of the trip in every sum, but with nobody behind them.
   * An account of its own on Solana holds 0.00204 SOL for as long as it exists, and every
   * signature costs 0.000005 SOL. For 24 families that would be 0.049 SOL held and 54 signatures.
   * So all of them together are one transfer into the pot and one out of it: 3 signatures.
   */
  private seed(families: number, cents: number) {
    const l = this.s.ledger, members: string[] = [];
    L.checkRoom(l, families);
    L.checkAmount(cents);
    while (members.length < families) {
      members.push(this.id('m'));
      L.addMember(l, members.at(-1)!, freeName(l.members), { example: true });
    }
    this.queueChain({ kind: 'pay', cents: families * cents, members, moves: [{ from: 'bank', to: 'pot', cents: families * cents }], memo: `${families} example families chip in ${dollars(families * cents)}` });
  }

  // ---- the cards -------------------------------------------------------------------

  /** Every call to the card service goes through here. An answer nobody can trust ends the work with that card, a live one all of it. */
  private async ask<T>(w: Work, call: (v: CardApi) => Promise<T>, closed = false): Promise<T> {
    if (this.cardOf(w).closed && !closed) throw new L.RuleError('CLOSED', 'This card is closed for good.');
    const api = w.standIn ? new FakeVibed(w.standIn) : this.d.vibed;
    if (!api) throw new VibedError(0, 'NO_KEY', 'The key is missing right now');
    try { return await call(api); } catch (e) {
      if (e instanceof LiveModeError) {
        this.s.halted = true;
        this.s.notice = 'The card service gave an answer we do not accept. The cards of this pot are off.';
        for (const x of this.s.cards) { this.shut(x, 'gone'); if (x.locking) this.locked(x); }
      } else if (!(e instanceof VibedError)) this.shut(w, 'gone', 'The card service gave an answer we do not accept. This card is off.');
      else if (e.code === 'CARD_NOT_FOUND' && w.cardId) {
        this.shut(w, 'gone', CARD_GONE);
        await this.commit();
        throw new L.RuleError('CLOSED', CARD_GONE);
      } else throw e;
      await this.commit();
      throw e;
    }
  }

  /** Nothing is asked about this card any more, and nothing about it is believed. */
  private shut(w: Work, why: 'lost' | 'gone', notice: string | null = null, by?: string) {
    if (this.s.ledger.end || this.cardOf(w).closed) return;
    if (w.job && !w.job.asked) this.undo(w); // that money never left
    w.job = w.question = undefined;
    w.notice = notice;
    L.close(this.s.ledger, w.id, why, by);
  }

  /** Commands for one card one after the other, so a freeze and a purchase never cross. */
  private serial<T>(w: Work, fn: () => Promise<T>): Promise<T> {
    const next = (this.tails.get(w.id) ?? Promise.resolve()).then(fn), tail = next.then(() => {}, () => {}).then(() => { if (this.tails.get(w.id) === tail) this.tails.delete(w.id); });
    this.tails.set(w.id, tail);
    return next;
  }

  /** From now on the card counts as unknown, until a look that begins at `readFrom` or later. */
  private doubt(w: Work, readFrom: number, purchase?: Question['purchase']) {
    const q = w.question ??= { since: this.d.now(), next: this.d.now(), readFrom };
    q.readFrom = Math.max(q.readFrom, readFrom);
    if (purchase) q.purchase = purchase;
  }

  /** The one place where card state enters the ledger. */
  private async look(w: Work): Promise<void> {
    const id = w.cardId;
    if (!id) return;
    const began = this.d.now(), q = w.question, before = new Set(this.s.ledger.purchases.map((p) => p.id));
    const [card, all] = await this.ask(w, (v) => Promise.all([v.card(id), v.transactions(id)]));
    if (typeof card.balance_usd !== 'number') throw new VibedError(503, 'NO_BALANCE', 'The answer has no balance');
    if (!Array.isArray(all)) throw new VibedError(503, 'NO_LIST', 'The answer has no list of payments');
    const txs = all.filter((t) => t.type === 'purchase').reverse();
    // Our own purchase among the new ones: it gets the name the phone gave it.
    const want = q?.purchase;
    const mine = want && txs.find((t) => !before.has(t.id) && Math.abs(toCents(t.amount_usd)) === want.cents && t.description.toUpperCase() === want.merchant.toUpperCase());
    if (mine) this.called(mine.id, want);
    L.observe(this.s.ledger, w.id, { balance: toCents(card.balance_usd), frozen: card.frozen === true }, txs.map((t) => this.purchase(t)));
    if (q?.by && this.cardOf(w).frozen) this.cardOf(w).frozenBy ??= q.by;
    if (!q || q !== w.question) return;
    if (q.purchase && (mine || began >= q.purchase.until)) delete q.purchase;
    if (!q.purchase && began >= q.readFrom) w.question = undefined;
  }

  /** What the phone said about a payment that the card service cannot know. */
  private called(id: string, { merchant, without }: { merchant: string; without?: string[] }) { this.s.names[id] = merchant; if (without?.length) (this.s.without ??= {})[id] = without; }

  private purchase(t: VibedTx): Omit<L.Purchase, 'card'> {
    const why = (t.decline_reason ?? '').toLowerCase(), times = (this.s.times ??= {}); if (this.s.ledger.seen[t.id] === undefined) times[t.id] ??= this.d.now(); // of one from before we do not know it
    const approved = went(t.status);
    return {
      id: t.id, cents: Math.abs(toCents(t.amount_usd)), approved,
      merchant: this.s.names[t.id] ?? (cleanName(t.description, 24).toLowerCase().replace(/^./, (c) => c.toUpperCase()) || 'Shop'),
      ...(this.s.without?.[t.id] ? { without: this.s.without[t.id] } : {}),
      ...(times[t.id] !== undefined ? { at: times[t.id] } : {}),
      ...(approved ? {} : { reason: why.includes('frozen') ? 'frozen' as const : why.includes('insufficient') ? 'limit' as const : 'declined' as const }),
    };
  }

  /** Looks, and leaves the open question standing when that does not work: step() asks again. */
  private async tryLook(w: Work): Promise<void> {
    if (this.cardOf(w).closed) return;
    try { await this.look(w); } catch (e) { if (!(e instanceof VibedError || e instanceof L.RuleError)) throw e; this.d.log?.(`look: ${e.code}`); }
  }

  /** Who is not part of a bill: people of this trip, each once. Somebody who has paid in has to be left to bear it. */
  private notPart(raw: unknown): string[] {
    const l = this.s.ledger, out = Array.isArray(raw) ? [...new Set(raw.slice(0, L.MAX_MEMBERS))].filter((id): id is string => l.members.some((m) => m.id === id)) : [];
    if (out.length && !l.members.some((m) => m.paid > 0 && !out.includes(m.id))) throw new L.RuleError('NOBODY', 'Somebody who has paid in has to be part of it.');
    return out;
  }

  private async shop(w: Work, rawMerchant: unknown, cents: number, rawWithout?: unknown) {
    const l = this.s.ledger, c = this.cardOf(w);
    if (w.question) await this.tryLook(w);
    const no = this.blocked('shop', c);
    if (no) throw no;
    const merchant = cleanName(rawMerchant, 24) || 'Shop';
    L.checkBill(cents);
    const without = this.notPart(rawWithout);
    if (l.purchases.length >= MAX_PURCHASES) throw this.full();
    this.doubt(w, this.d.now(), { merchant, cents, without, until: this.d.now() + DONE_WITHIN });
    await this.commit(); // on record before it is sent
    try {
      const { transaction: t, balance_usd } = await this.ask(w, (v) => v.simulatePurchase(w.cardId!, cents, merchant));
      this.called(t.id, { merchant, without });
      L.observe(l, w.id, { balance: toCents(balance_usd), frozen: c.frozen }, [...l.purchases.filter((p) => p.card === w.id && p.id !== t.id), this.purchase(t)]);
      w.question = undefined;
    } catch (e) {
      // Refused for good: nothing was bought. A lost answer proves nothing, only looking does.
      if (!lost(e)) { w.question = undefined; throw e; }
      if (this.over(w)) return;
      this.doubt(w, this.d.now(), { merchant, cents, without, until: this.d.now() + ARRIVES_WITHIN });
      await this.tryLook(w);
    }
  }

  /** Settled or closed while we waited for an answer: nobody needs to know any more. */
  private over(w: Work) { return this.ended || !!this.s.ledger.end || !!this.cardOf(w).closed; }

  /** Works also while a purchase is unclear: that is when someone may want it most. */
  private async freeze(w: Work, member: string, on: boolean) {
    const c = this.cardOf(w), no = this.blocked('freeze', c);
    if (no) throw no;
    // Also while nobody knows yet whether freezing it has worked.
    const by = c.frozenBy ?? w.question?.by;
    if (!on && !mayUnfreeze({ holder: c.holder, frozen: c.frozen || !!by, frozenBy: by }, member)) throw new L.RuleError('NOT_YOURS', 'Only the others can unfreeze it, or report it as lost.');
    // While a question is open, what we have on record proves nothing: it may be frozen here and open there.
    if (c.frozen !== on || w.question) {
      const open = w.question;
      this.doubt(w, this.d.now());
      await this.commit();
      try {
        const { status } = await this.ask(w, (v) => v.freeze(w.cardId!, on, `${this.s.code}-${this.id('z')}`));
        if (this.over(w)) return;
        c.frozen = status === 'frozen';
        if (!open) w.question = undefined;
      } catch (e) {
        if (!lost(e)) { if (!open) w.question = undefined; throw e; }
        if (this.over(w)) return;
        this.doubt(w, this.d.now() + ARRIVES_WITHIN); // it may still arrive: look once more when it cannot any longer
        if (on) w.question!.by ??= member;
        await this.tryLook(w);
      }
      if (!w.question && c.frozen !== on) throw new L.RuleError('CARD_SERVICE', 'The card did not change. Try again.');
    }
    if (!c.frozen) delete c.frozenBy; else if (on) c.frozenBy ??= member;
  }

  /**
   * A companion says that a card is lost. It is frozen and looked at once more, so that everyone
   * hears the right amount. Does the card service not answer, it is closed here all the same, and
   * freezing it there goes on until it is confirmed.
   */
  private async lose(w: Work, member: string) {
    const no = this.blocked('lose', this.cardOf(w));
    if (no) throw no;
    try {
      await this.freeze(w, member, true);
      await this.look(w);
    } catch (e) { if (!(e instanceof VibedError || e instanceof L.RuleError)) throw e; this.d.log?.(`lose: ${e.code}`); }
    // Also when the trip was settled while we waited for the answer: then nothing is closed here any more, but frozen it has to be.
    const c = this.cardOf(w), sure = c.frozen && !w.question && !this.s.ledger.end;
    this.shut(w, 'lost', null, member);
    if (c.closed === 'gone' || sure) return;
    w.locking = { since: this.d.now(), next: this.d.now() + NOW_AND_THEN };
    w.notice = 'The card service has not confirmed yet that this card is frozen. We keep trying.';
  }

  /** Frozen there too, or nobody can do that any more. */
  private locked(w: Work) { w.locking = undefined; w.notice = null; }

  private async lock(w: Work, t: Timed) {
    let done = false;
    // A key of its own for every try: freezing twice does no harm, and the old key could bring back the old answer.
    try { done = (await this.ask(w, (v) => v.freeze(w.cardId!, true, `${this.s.code}-${this.id('z')}`), true)).status === 'frozen'; } catch (e) {
      if (!(e instanceof VibedError)) done = true; // the card is gone, or all card work is over
      this.d.log?.(`lock: ${e instanceof VibedError ? e.code : e}`);
    }
    if (done) this.locked(w); else t.next = this.d.now() + Math.min(Math.max(NOW_AND_THEN, this.d.now() - t.since), AT_LEAST_EVERY);
    await this.commit();
  }

  /** News names no payment, only the card, the amount, the shop (of a load: nothing) and how it went. Is there one like that, and no earlier news was about it? */
  private expected(w: Work, d: Partial<News>): boolean {
    if (d.card_id !== w.cardId || typeof d.amount_usd !== 'number' || typeof d.status !== 'string') return false;
    const l = this.s.ledger, cents = Math.abs(toCents(d.amount_usd)), shop = cleanName(d.merchant, 24).toUpperCase(), heard = w.heard ??= [];
    const like = d.is_credit === true ? l.loads.filter((x) => x.card === w.id && x.cents === cents && went(d.status!)).map((x) => `load${x.at}`)
      : l.purchases.filter((p) => p.card === w.id && p.cents === cents && p.approved === went(d.status!) && p.merchant.toUpperCase() === shop).map((p) => p.id);
    const id = like.find((x) => !heard.includes(x));
    if (id) heard.push(id);
    return !!id;
  }

  /**
   * Called when the card service sends news about a card. Only news of what we already know is
   * none; everything else, also what we cannot read, is looked up.
   */
  async sync(data?: unknown): Promise<void> {
    const d = (data && typeof data === 'object' ? data : {}) as Partial<News>;
    // The card of a stand-in is not theirs.
    const theirs = this.s.cards.filter((w) => w.cardId && !w.standIn), about = theirs.filter((w) => w.cardId === d.card_id), named = (about.length ? about : theirs).filter((w) => !this.over(w));
    // A card that is still being made: its first load is news before we know the card. Its job looks for itself, and the other cards have nothing to do with it.
    const making = !about.length && typeof d.card_id === 'string' ? this.s.cards.filter((w) => !w.cardId && !w.standIn && w.job) : [];
    if (making.length) {
      making.some((w) => this.expected(w, { ...d, card_id: w.cardId })); // with two at once, the one whose load it is
      return this.commit();
    }
    if (!named.length) return;
    let said = data === undefined;
    // After a running command, so its answer is known by then, and cannot close our question.
    await Promise.all(named.map((w) => this.serial(w, async () => {
      if (this.over(w)) return; // while we waited for our turn
      if (this.expected(w, d)) return;
      if (!said) { said = true; this.d.log?.(`news not known yet: ${shape(data)}`); }
      this.doubt(w, this.d.now());
      await this.tryLook(w);
      this.expected(w, d); // what the look has found is what this news was about
    })));
    await this.commit();
  }

  // ---- step by step ----------------------------------------------------------------

  /** Does once what is due now, and says when the next thing is due. Infinity: nothing is open. */
  async step(): Promise<number> {
    // All of it comes to its end before anything else happens, also when a part of it fails.
    for (const r of await Promise.allSettled([this.chainStep(), this.askBank(), ...this.s.cards.map((w) => this.cardStep(w))])) if (r.status === 'rejected') throw r.reason;
    return Math.min(...this.chainBatch().map((j) => j.next), ...[...this.charges, ...this.wires].map((c) => (this.asking.has(c.id) ? this.d.now() + NOW_AND_THEN : c.next ?? Infinity)), ...this.s.cards.flatMap((w) => [w.question, w.job, w.locking]).map((t) => t?.next ?? Infinity), Infinity);
  }

  /** When to look again: soon at first, now and then once it takes long. Says so to everyone, once. */
  private async postpone(w: Work, t: CardJob | Question, soon: number, notice?: string) {
    const late = this.d.now() - t.since >= CARD_PATIENCE;
    // Not later than the moment from which the pot may go home, so that everyone hears of it.
    t.next = late ? this.d.now() + Math.max(soon, NOW_AND_THEN) : Math.min(this.d.now() + soon, t.since + CARD_PATIENCE);
    if (late && !t.told) { t.told = true; if (notice) w.notice = notice; }
    await this.commit();
  }

  private async cardStep(w: Work): Promise<void> {
    if (w.locking && w.locking.next <= this.d.now()) await this.lock(w, w.locking);
    const q = w.question;
    if (q && q.next <= this.d.now()) {
      // While a command runs its answer is on the way: waiting for it here would hold up everything else.
      if (!this.tails.has(w.id)) await this.serial(w, () => this.tryLook(w));
      if (w.question === q) await this.postpone(w, q, 1000);
      else await this.commit();
    }
    const job = w.job;
    if (job && job.next <= this.d.now()) await this.cardJobStep(w, job);
  }

  /** One load, the first one with the card itself, from payment to balance: as far as it goes in one go. */
  private async cardJobStep(w: Work, job: CardJob): Promise<void> {
    const key = `${this.s.code}-${job.id}`;
    const gone = () => this.ended || w.job !== job; // over, or settled or closed meanwhile
    let soon = 700;
    try {
      if (!job.payment) {
        // Only asks for a payment link; the key makes sure it is always the same one.
        const made = await this.ask(w, (v) => job.kind === 'issue'
          ? v.payForCard(job.cents, this.s.code, this.s.name, SAMPLE_PHONE, key)
          : v.payForLoad(w.cardId!, job.cents, this.s.code, key));
        job.payment = made.id;
        await this.save();
      }
      let p = job.asked ? await this.ask(w, (v) => v.payment(job.payment!)) : null;
      if (gone()) return; // settled meanwhile: then nothing may go out any more
      if (!p || p.status === 'waiting') {
        job.asked = true;
        await this.save();
        p = await this.ask(w, (v) => v.simulatePaid(job.payment!, `${key}-paid`));
      }
      if (gone()) return;
      if (['failed', 'expired', 'underpaid'].includes(p.status)) return await this.giveBack(w, job);
      const id = job.kind === 'load' ? w.cardId : p.card_id;
      if (p.status === 'completed' && id) {
        let card = await this.ask(w, (v) => v.card(id));
        if (gone()) return;
        if (job.kind === 'issue' && card.status === 'failed') return await this.giveBack(w, job);
        if (card.activation_pending) card = await this.ask(w, (v) => v.simulateActivate(id, `${key}-on`));
        if (gone()) return;
        // Only with the new balance in hand: it is taken from the card, never added up.
        if (!card.activation_pending && typeof card.balance_usd === 'number') { w.cardId = id; return await this.landed(w, job, card); }
      }
    } catch (e) {
      this.d.log?.(`card ${job.kind} ${job.id}: ${e instanceof VibedError ? e.code : e}`);
      if (gone()) return;
      if (e instanceof VibedError && e.full && (await this.moveToStandIn(w, job) || gone())) return;
      // Before the money went out an error is final. After that only the service itself can say so.
      if (!job.asked && (!lost(e) || this.d.now() - job.since >= CARD_PATIENCE)) return await this.giveBack(w, job);
      if (e instanceof VibedError && e.retryAfter) soon = Math.min(e.retryAfter, 20) * 1000;
    }
    await this.postpone(w, job, soon, 'The card service is slow. We keep asking, the money is on its way to the card.');
  }

  /**
   * No room for another card. When the payment provably still waits, no money went out, and this
   * one card goes on with the stand-in. Anything unclear stays a lost answer.
   */
  private async moveToStandIn(w: Work, job: CardJob): Promise<boolean> {
    if (job.kind !== 'issue' || !job.payment || w.standIn) return false;
    const p = await this.ask(w, (v) => v.payment(job.payment!)).catch(() => null);
    if (p?.status !== 'waiting' || this.ended || w.job !== job) return false;
    w.standIn = emptyFake(w.id);
    Object.assign(job, { payment: undefined, asked: undefined, since: this.d.now(), next: this.d.now() });
    await this.commit();
    return true;
  }

  private async landed(w: Work, job: CardJob, card: VibedCard): Promise<void> {
    const l = this.s.ledger;
    L.landLoad(l, w.id);
    if (job.kind === 'issue') this.cardOf(w).last4 = card.last4;
    L.observe(l, w.id, { balance: toCents(card.balance_usd!), frozen: card.frozen === true });
    const cost = L.loadCost(job.cents) + (job.kind === 'issue' ? L.CARD_PRICE : 0);
    this.queueChain({ kind: 'load', cents: cost, card: w.id, moves: [{ from: 'pot', to: 'bank', cents: cost }], memo: `${dollars(cost)} out of the pot, ${dollars(job.cents)} of it onto a card, the rest for the card service` });
    w.job = undefined;
    w.notice = null;
    await this.commit();
  }

  /** Puts the money of a load back into the pot, as if it had never been asked for. */
  private undo(w: Work) {
    L.failLoad(this.s.ledger, w.id);
    w.job = undefined;
  }

  private async giveBack(w: Work, job: CardJob): Promise<void> {
    this.undo(w);
    w.notice = job.kind === 'issue' ? 'The card could not be made. The money is back in the pot.' : 'The money did not get onto the card. It is back in the pot.';
    await this.commit();
  }

  // ---- Solana ----------------------------------------------------------------------

  private queueChain(job: Omit<ChainJob, 'id' | 'next' | 'since'>, /** Of a receipt that is there already. */ known?: string) {
    const id = known ?? this.id('r');
    // The id keeps two equal payments apart: the same text would be the same transaction.
    this.s.chain.push({ ...job, next: this.d.now(), id, memo: `Potluck Card ${this.s.ref}/${id}: ${job.memo}` });
    if (!known) this.s.receipts.push({ id, kind: job.kind, state: 'sending', cents: job.cents, ...(job.members ? { members: job.members } : {}), ...(job.card ? { card: job.card } : {}) });
  }

  // ---- bank cards and bank transfers --------------------------------------------------

  private async bankRoom(take: boolean, places = 1) { try { return await this.d.bankRoom?.(take, places) ?? true; } catch { return true; } }

  /** Begins what is due there. Its answers come by themselves: a slow payment service holds up nothing else. */
  private async askBank(): Promise<void> {
    for (const [c, step] of [...this.charges.map((c) => [c, () => this.chargeStep(c)] as const), ...this.wires.map((t) => [t, () => this.wireStep(t)] as const)]) {
      if (c.next === undefined || c.next > this.d.now() || this.asking.has(c.id)) continue;
      this.asking.set(c.id, step().catch((e) => { if (c.next !== undefined) c.next = this.d.now() + NOW_AND_THEN; this.d.log?.(`bank ${c.id}: ${e instanceof Error ? e.message : e}`); }).finally(() => { this.asking.delete(c.id); this.d.wake?.(); }));
    }
    if (!this.d.wake) await Promise.all(this.asking.values());
  }

  /** Asks the payment service once: for the money, or to give it back. */
  private async chargeStep(c: Charge): Promise<void> {
    const { bank } = this.d, now = this.d.now(), name = (await sha256(`${this.s.code}/${c.id}`)).slice(0, 40); // the code opens the trip, so it goes nowhere
    const receipt = (id: string) => this.s.receipts.find((r) => r.id === id)!;
    const later = () => this.d.now() + Math.max(now - c.since >= BANK_PATIENCE ? NOW_AND_THEN : 2000, (now - c.since) / 4); // less and less often
    /** This is how it ends. Of a payment that was given up, people only hear when its money could not be given back. */
    const over = (state: Receipt['state']) => { c.next = undefined; if (!c.late) receipt(c.payment ? `${c.id}b` : c.id).state = state; else if (state === 'offline') receipt(c.id).state = 'stuck'; };
    const before = !!c.maybe;
    try {
      if (!bank) throw new BankError(401, 'NO_KEY');
      if (!c.payment) {
        let paid = before ? await bank.find(name, c.cents, c.since) : null;
        if (!paid && c.late) { if (now - c.since >= BANK_SURE) c.next = undefined; else c.next = later(); return await this.commit(); } // it never was, or not yet
        if (!paid) {
          if (!c.counted && !await this.bankRoom(true)) { this.s.bankFull = this.d.now(); over('refused'); return await this.commit(); }
          c.counted = true;
          c.maybe = true; await this.save(); // on record before: an answer can get lost, and so can we
          if (this.ended) return; // nobody could find it again
          paid = await bank.pay(name, c.cents, c.turn ?? 0);
          if (!paid) { over('refused'); return await this.commit(); }
        }
        c.maybe = false; c.turn = 0; c.next = undefined;
        if (c.late) { c.payment = paid; c.back = c.cents; c.next = this.d.now(); } else {
          this.queueChain({ kind: 'pay', cents: c.cents, members: [c.member], moves: [{ from: 'bank', to: 'pot', cents: c.cents }], memo: `${dollars(c.cents)} by bank card` }, c.id);
          c.payment = paid; receipt(c.id).bankAt = this.d.now();
        }
      } else if (c.back) {
        c.maybe = true; await this.save(); if (this.ended) return;
        await bank.refund(`${name}-back`, c.payment, c.back, c.turn ?? 0, before);
        over('confirmed'); if (!c.late) receipt(`${c.id}b`).at = this.d.now();
      }
    } catch (e) {
      const no = e instanceof BankError ? e : new BankError(0, 'UNKNOWN');
      this.d.log?.(`bank card ${c.id}: ${no.status} ${no.code}`);
      c.maybe = before || no.maybe; // an answer that says "nothing happened" is about this try, not about the ones before
      if (no.kept) c.turn = (c.turn ?? 0) + 1;
      if (no.status === 401 || no.status === 403) this.s.bankShut = this.d.now(); // nobody is offered it for a while
      if (no.failed || (!no.temporary && !c.maybe)) over(c.payment ? 'offline' : 'refused'); // it is certain that it did not work
      else if (!c.payment && !c.late && now - c.since >= BANK_PATIENCE) {
        if (c.maybe) { receipt(c.id).state = 'unclear'; c.late = true; c.next = later(); } else over('refused');
      } else c.next = later();
    }
    await this.commit();
  }

  /** Does one thing for a transfer: opens its account, plays an arrival, or closes the account. */
  private async wireStep(t: Wire): Promise<void> {
    const { bank } = this.d, now = this.d.now(), name = (await sha256(`${this.s.code}/${t.id}`)).slice(0, 40), receipt = this.receipt(t.id), ask = t.asks[0];
    const later = (since: number) => this.d.now() + Math.max(now - since >= BANK_PATIENCE ? NOW_AND_THEN : 2000, (now - since) / 4);
    const before = !!ask?.maybe;
    try {
      if (!bank) throw new BankError(401, 'NO_KEY');
      if (!t.who) {
        if (!t.counted && !await this.bankRoom(true, 2)) { this.s.bankFull = this.d.now(); throw new BankError(400, 'NO_ROOM'); }
        t.counted = true; await this.save(); if (this.ended) return;
        const { who, payment, ...to } = await bank.open(name, t.cents, t.turn ?? 0);
        Object.assign(t, { who, payment, next: undefined } satisfies Partial<Wire>);
        receipt.transfer = { ...to, came: 0 }; receipt.state = 'waiting';
      } else if (ask) {
        // What may have come already is looked for, never sent again.
        const came = before ? await bank.came(t.who) : 0;
        if (came <= t.came) {
          if (!ask.counted && ask.name !== 'in-1' && !await this.bankRoom(true)) { this.s.bankFull = this.d.now(); throw new BankError(400, 'NO_ROOM'); }
          ask.counted = ask.maybe = true; await this.save(); if (this.ended) return;
          await bank.arrive(`${name}-${ask.name}`, t.who, ask.cents, ask.turn ?? 0);
        }
        t.asks.shift(); t.came += ask.cents; receipt.transfer!.came = t.came; t.next = t.asks.length || (t.over === 'off' && !t.closed) ? this.d.now() : undefined;
        if (!t.over && t.came >= t.cents) {
          t.over = 'in'; receipt.state = 'sending'; receipt.bankAt = this.d.now();
          this.queueChain({ kind: 'pay', cents: t.cents, members: [t.member], moves: [{ from: 'bank', to: 'pot', cents: t.cents }], memo: `${dollars(t.cents)} by bank transfer` }, t.id);
        }
      } else {
        t.next = undefined; if (t.over !== 'off' || t.closed) return;
        t.closed = true; await bank.close(t.payment!); // once is enough: nothing depends on it
      }
    } catch (e) {
      const no = e instanceof BankError ? e : new BankError(0, 'UNKNOWN');
      this.d.log?.(`bank transfer ${t.id}: ${no.status} ${no.code}`);
      if (no.status === 401 || no.status === 403) this.s.bankShut = this.d.now();
      if (!t.who) {
        if (no.kept) t.turn = (t.turn ?? 0) + 1;
        if (t.over || !no.temporary || now - t.since >= BANK_PATIENCE) { t.next = undefined; if (!t.over) { t.over = 'off'; receipt.state = 'refused'; } } else t.next = later(t.since); // nobody can have paid to an account that nobody was told
      } else if (ask) {
        ask.maybe = before || no.maybe; if (no.kept) ask.turn = (ask.turn ?? 0) + 1;
        if (!no.temporary && !ask.maybe) { t.asks.shift(); receipt.transfer!.trouble = no.code === 'NO_ROOM' ? 'full' : 'again'; t.next = t.over === 'off' && !t.closed ? this.d.now() : undefined; } else t.next = later(ask.since);
      }
    }
    await this.commit();
  }

  /**
   * Everyone pays from an own address, so some payments go out side by side. Then the loads, one
   * after the other, and then all refunds: each on its own, none waits for another.
   */
  private chainBatch() {
    const pays = this.payments(), load = this.s.chain.find((j) => j.kind === 'load');
    return pays.length ? pays.slice(0, PAYMENTS_AT_ONCE) : load ? [load] : this.s.chain;
  }

  private async chainStep(): Promise<void> {
    for (const r of await Promise.allSettled(this.chainBatch().filter((j) => j.next <= this.d.now()).map((j) => this.chainJobStep(j)))) if (r.status === 'rejected') throw r.reason;
  }

  /** This payment goes on without the key of the phone: the demo pays from the address it keeps for this person, as for everyone who has none. Only when what was signed cannot land any more. */
  private async withoutKey(job: ChainJob, /** Nothing is wrong with the key: the next payment may try it again. */ fine = false): Promise<void> {
    job.wallet = job.toSign = job.signed = job.sentAt = job.outSince = job.out = job.misses = undefined; job.since = job.next = this.d.now();
    const wallet = this.s.wallets?.[job.members![0]];
    if (wallet && !fine) wallet.silent = true; // once is enough: everybody waits for it
    if (wallet && !wallet.used) delete wallet.counts; // no account stays open for it, so somebody else may have the place
    const receipt = this.s.receipts.find((r) => r.id === job.id)!; delete receipt.toSign; delete receipt.own;
    await this.commit();
  }

  /** Who of this transfer has a key of their own: who pays in with it, and who gets back to where they paid from. */
  private walletsFor(job: ChainJob): Wallets {
    const all = this.s.wallets ?? {};
    if (job.kind === 'pay') return job.wallet ? { [`member:${job.members![0]}`]: job.wallet } : {};
    return job.kind === 'back' ? Object.fromEntries((job.members ?? []).filter((m) => all[m]?.used).map((m) => [`member:${m}`, all[m].address])) : {};
  }

  /** Signs and sends, or looks whether it landed. */
  private async chainJobStep(job: ChainJob): Promise<void> {
    const { chain } = this.d;
    if (!chain || (this.s.chainOff && !job.signed)) return this.chainDone(job, false);
    const since = job.since ??= this.d.now();
    try {
      if (job.toSign) return await this.withoutKey(job); // the phone stayed silent
      if (job.signed) {
        const state = await chain.status(job.signed.signature);
        if (state === 'failed' && job.wallet) return await this.withoutKey(job); // refused for good, so it cannot land any more
        if (state === 'confirmed' || state === 'failed') return await this.chainDone(job, state === 'confirmed');
      }
      if (!job.signed) {
        const wallets = this.walletsFor(job), { toSign, ...signed } = await chain.prepare(this.s.code, job.moves, job.memo, job.kind === 'pay' || Object.keys(wallets).length > 0, wallets);
        job.signed = signed;
        if (toSign) { job.toSign = this.s.receipts.find((r) => r.id === job.id)!.toSign = toSign; job.next = this.d.now() + SIGN_PATIENCE; return await this.commit(); } // signing looks at it at once
        await this.save(); // the signature is on record before anything is sent
      }
      // The same signed transaction can only land once, so sending it again is safe.
      if (job.sentAt === undefined || this.d.now() - job.sentAt >= 2000) {
        const first = !job.out;
        if (first) { job.out = true; await this.save(); } // on record before: an answer can get lost, and so can we
        try { await chain.send(job.signed.wire); } catch (e) { if (first && (e as { refused?: boolean }).refused) job.out = undefined; throw e; }
        job.sentAt = this.d.now(); job.outSince ??= job.sentAt;
      }
      job.misses = undefined;
    } catch (e) {
      job.misses = (job.misses ?? 0) + 1;
      this.d.log?.(`chain ${job.kind} ${job.id}: ${e instanceof Error ? e.message : e}`);
      // The demo has no test money left. A pot that looks empty is another matter: that node may not know yet what was paid in.
      if ((e as { noRoom?: boolean }).noRoom && job.wallet) return this.withoutKey(job, true);
      if ((e as { empty?: boolean }).empty && job.outSince === undefined && job.moves[0].from === 'bank') return this.chainDone(job, false);
    }
    // With the key of a phone something may be wrong that nobody else has to do with. Surely nothing went out, so it can be begun anew.
    if (job.wallet && !job.out && this.d.now() - since >= KEY_PATIENCE) return this.withoutKey(job);
    const mayLand = job.outSince !== undefined && this.d.now() - job.outSince < LANDS_WITHIN;
    if (!mayLand && this.d.now() - since >= CHAIN_PATIENCE) return this.chainDone(job, false);
    // A network that does not answer, or says we ask too much, is left alone for longer each time.
    job.next = this.d.now() + Math.min(400 * 2 ** (job.misses ?? 0), 5000);
    await this.save();
  }

  private async chainDone(job: ChainJob, landed: boolean): Promise<void> {
    if (!this.s.chain.includes(job)) return;
    const receipt = this.s.receipts.find((r) => r.id === job.id)!;
    if (landed) { receipt.state = 'confirmed'; receipt.at = this.d.now(); receipt.signature = job.signed!.signature; if (receipt.own) this.s.wallets![job.members![0]].used = true; }
    // Without a payment or a load the pot there is not ours any more. A refund stands for itself.
    else { receipt.state = 'offline'; if (job.kind !== 'back') this.s.chainOff = true; }
    this.s.chain = this.s.chain.filter((j) => j !== job);
    if (job.kind === 'pay') for (const m of job.members!) L.pay(this.s.ledger, m, job.cents / job.members!.length);
    await this.commit();
  }
}

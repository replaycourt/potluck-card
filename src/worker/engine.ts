// One trip: applies actions to the ledger and works off what has to happen at Vibed and on
// Solana. Knows nothing about Cloudflare, so the tests can drive it directly.
//
// Three rules keep the money right when an answer gets lost or the server restarts:
// 1. What the card service knows, we take from it and never work out ourselves: balance,
//    purchases, frozen. Its answer to a command says so. Is the answer lost, we look, and
//    until we could look, nobody can pay.
// 2. Money that may have reached the card service only comes back when the service says that
//    it failed. Time passing or an error on our side is no proof.
// 3. There are no loops and no flags in memory. step() does what is due once and says when the
//    next thing is due. Everything it needs is in TripState, so a restart changes nothing.
import * as L from '../core/ledger.ts';
import { cleanName, NAME_MAX, TRIP_MAX, type Action, type Joined, type Receipt, type TripView } from '../core/protocol.ts';
import { cents as toCents, VibedError, type Vibed, type VibedCard, type VibedTx } from './vibed.ts';
import { emptyFake, FakeVibed, type FakeState } from './fake-vibed.ts';
import { MAX_CALL, MAX_WAIT } from './line.ts';
import type { Move, Party } from './solana.ts';

export type CardApi = Pick<Vibed, 'payForCard' | 'payForLoad' | 'payment' | 'card' | 'transactions' | 'freeze' | 'simulatePaid' | 'simulateActivate' | 'simulatePurchase'>;
export interface Chain {
  addressOf(trip: string, party: Party): Promise<string>;
  prepare(trip: string, moves: Move[], memo: string, create: boolean): Promise<{ signature: string; wire: string }>;
  send(wire: string): Promise<void>;
  status(signature: string): Promise<'confirmed' | 'failed' | 'waiting'>;
}

/** `since`: when it began. `next`: when to look at it again. */
interface Timed { since: number; next: number }
interface ChainJob { next: number; /** When it was first tried: it may have waited for its turn before. */ since?: number; id: string; kind: Receipt['kind']; cents: number; member?: string; moves: Move[]; memo: string; signed?: { signature: string; wire: string }; sentAt?: number; /** When this signed transaction first went out. */ outSince?: number; /** Tries in a row that got no answer. */ misses?: number }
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
  purchase?: { merchant: string; cents: number; until: number };
  told?: boolean;
}

export interface TripState {
  code: string; name: string; suggested: number; createdAt: number; settledAt?: number;
  /** Stands for the trip in public, on Solana. The code opens the trip, so it never leaves here. */
  ref: string;
  ledger: L.Ledger;
  tokens: Record<string, string>; // sha-256 of the token -> member id
  receipts: Receipt[]; chain: ChainJob[]; cardJob?: CardJob;
  cardId?: string; potAddress: string | null;
  chainOff: boolean; // no key, or the test network failed once: the rest of the trip stays off chain
  halted?: boolean; // the card is gone, or an answer looked like real money: no more card work here
  /** The stand-in for the card service with all it knows. Once there, for the whole trip. */
  standIn?: FakeState;
  question?: Question;
  notice: string | null;
  names: Record<string, string>; // what a phone called the shop, by purchase
  back?: number[]; // what the settled trip paid out, in member order
  stays?: number; // and what stayed on the card then
  n: number;
}

export interface Deps {
  /** Null: no key, every trip uses the stand-in. */
  vibed: CardApi | null; chain: Chain | null;
  save(state: TripState): Promise<void> | void;
  changed(view: TripView): void;
  now(): number;
  log?(text: string): void;
}

/** The example number from Vibed's own documentation. No visitor is ever asked for theirs. */
const SAMPLE_PHONE = '+14155550123';
const HOUR = 3_600_000;
const KEEP_OPEN = 48 * HOUR; // an unsettled trip
const KEEP_SETTLED = 6 * HOUR;
const CHAIN_PATIENCE = 25_000;
const LANDS_WITHIN = 12_000; // what went out late still gets this long to land
const CARD_PATIENCE = 90_000; // after that the pot may go home without waiting for the card
const NOW_AND_THEN = 15_000;
const CARD_GONE = 'The card is gone. The pot can still be paid back.';
/** Longer than a request lives after it was given up: what has not shown up by then never arrived. */
const ARRIVES_WITHIN = 15_000;
/** The same, counted from when it was asked: it may have waited in line first. */
const DONE_WITHIN = MAX_WAIT + MAX_CALL + ARRIVES_WITHIN;
const MAX_PURCHASES = 100;
const MAX_ACTIONS = 40; // per trip in ten seconds

const sha256 = async (text: string) => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))), (b) => b.toString(16).padStart(2, '0')).join('');
const randomHex = (bytes: number) => Array.from(crypto.getRandomValues(new Uint8Array(bytes)), (b) => b.toString(16).padStart(2, '0')).join('');
const dollars = (c: number) => `$${(c / 100).toFixed(2)}`;
const lost = (e: unknown) => e instanceof VibedError && e.temporary;

export class Engine {
  s: TripState;
  private d: Deps;
  private tail: Promise<unknown> = Promise.resolve();
  private recent: number[] = [];
  private ended = false;

  constructor(state: TripState, deps: Deps) { this.s = state; this.d = deps; }

  static async create(code: string, input: { name?: unknown; limit?: unknown; suggested?: unknown }, deps: Deps): Promise<Engine> {
    const suggested = Number.isInteger(input.suggested) && (input.suggested as number) >= 100 && (input.suggested as number) <= L.MAX_PAY ? (input.suggested as number) : 10_000;
    const e = new Engine({
      code, name: cleanName(input.name, TRIP_MAX) || 'Our trip', suggested, createdAt: deps.now(), ref: randomHex(4),
      ledger: L.newLedger(typeof input.limit === 'number' ? input.limit : 6000), tokens: {}, receipts: [], chain: [],
      potAddress: deps.chain ? await deps.chain.addressOf(code, 'pot') : null, chainOff: !deps.chain, ...(deps.vibed ? {} : { standIn: emptyFake() }), notice: null, names: {}, n: 0,
    }, deps);
    await e.commit();
    return e;
  }

  view(): TripView {
    const { ledger: l, receipts } = this.s;
    const parts = this.s.back ?? L.refunds(l), left = l.settled ? L.stayed(l, parts) : this.s.halted ? L.refunds(l) : L.holdings(l);
    return {
      code: this.s.code, name: this.s.name, limit: l.limit, suggested: this.s.suggested,
      members: l.members.map((m, i) => ({ id: m.id, name: m.name, seat: i, paid: m.paid, back: parts[i] ?? 0, left: left[i] ?? 0 })),
      pot: l.pot, fees: l.fees, card: l.card, purchases: l.purchases, receipts,
      lastDay: l.lastDay, settled: l.settled, settling: receipts.some((r) => r.kind === 'back' && r.state === 'sending'),
      notice: this.s.notice, checking: !!this.s.question, cardGone: !!this.s.halted,
      can: { pay: !this.blocked('pay'), shop: !this.blocked('shop'), claim: !this.blocked('claim'), freeze: !this.blocked('freeze'), load: !this.blocked('load'), lastday: !this.blocked('lastday'), settle: !this.blocked('settle') },
      needed: l.card.status === 'none' ? Math.max(0, L.startCost(l.limit) - l.pot) : 0, missing: this.s.halted ? 0 : L.missing(l),
      onCardAtEnd: this.s.stays ?? L.onCard(l), back: parts.reduce((a, b) => a + b, 0),
      potAddress: this.s.potAddress, engine: this.s.standIn ? 'local' : 'sandbox', chain: this.s.chainOff ? 'off' : 'devnet',
    };
  }

  private id(prefix: string) { return `${prefix}${++this.s.n}`; }
  private async save() { if (!this.ended) await this.d.save(this.s); }
  private async commit() { await this.save(); if (!this.ended) this.d.changed(this.view()); }
  /** The trip is over: whatever still runs stops and never writes again. */
  end() { this.ended = true; }

  /** When this trip is deleted, whatever is still open then. */
  get endsAt() { return this.s.settledAt ? this.s.settledAt + KEEP_SETTLED : this.s.createdAt + KEEP_OPEN; }

  // ---- people ----------------------------------------------------------------------

  async join(raw: unknown): Promise<Joined> {
    const name = cleanName(raw, NAME_MAX);
    if (!name) throw new L.RuleError('BAD_NAME', 'Pick a nickname first.');
    const token = randomHex(24), hash = await sha256(token);
    // From here to addMember nothing waits, so two people cannot take the same name.
    if (this.s.ledger.members.some((m) => m.name.toLowerCase() === name.toLowerCase())) throw new L.RuleError('NAME_TAKEN', 'That nickname is taken on this trip.');
    const member = this.id('m');
    L.addMember(this.s.ledger, member, name);
    this.s.tokens[hash] = member;
    await this.commit();
    return { code: this.s.code, member, token };
  }

  async who(token: string | null): Promise<string> {
    const id = token ? this.s.tokens[await sha256(token)] : undefined;
    if (!id) throw new L.RuleError('NO_MEMBER', 'You are not part of this trip.');
    return id;
  }

  async act(member: string, a: Action): Promise<void> {
    const now = this.d.now();
    this.recent = this.recent.filter((t) => t > now - 10_000);
    if (this.recent.length >= MAX_ACTIONS) throw new L.RuleError('BUSY', 'That was a lot at once. Wait a few seconds.');
    this.recent.push(now);
    const no = this.blocked(a?.do);
    if (no) throw no; // nothing has changed
    // Saved and told in every case: an action that fails may have changed or learned something too.
    // Only what can make a card or refill due starts one: after a refusal not every tap tries again.
    // Freeze is among them, because a frozen card is not refilled: unfreezing makes up for it.
    try { await this.perform(member, a); } finally { if (['shop', 'claim', 'lastday', 'freeze'].includes(a?.do)) this.cardWork(); await this.commit(); }
  }

  private async perform(member: string, a: Action): Promise<void> {
    const l = this.s.ledger;
    switch (a.do) {
      case 'pay': {
        const waiting = this.payments().reduce((s, j) => s + (j.member === member ? j.cents : 0), 0);
        L.checkPay(l, member, a.cents);
        if (waiting) L.checkPay(l, member, a.cents + waiting);
        const own: Party = `member:${member}`;
        // The demo hands out the test money and passes it on in the same transaction.
        this.queueChain({ kind: 'pay', cents: a.cents, member, moves: [{ from: 'bank', to: own, cents: a.cents }, { from: own, to: 'pot', cents: a.cents }], memo: `chip in ${dollars(a.cents)}` });
        break;
      }
      case 'shop': await this.serial(() => this.shop(a.merchant, a.cents)); break;
      case 'freeze': await this.serial(() => this.freeze(member, a.on === true)); break;
      case 'claim': L.claim(l, String(a.purchase), member, a.scope === 'self' ? 'self' : 'everyone'); break;
      case 'load': {
        const cents = L.takeMissing(l, String(a.purchase));
        if (!cents) throw new L.RuleError('NO_LOAD', 'Nothing can be loaded right now.'); // another purchase came in between
        this.load('load', cents);
        break;
      }
      case 'lastday': l.lastDay = a.on === true; break;
      case 'settle': this.settle(); break;
    }
  }

  private payments() { return this.s.chain.filter((j) => j.kind === 'pay'); }

  /**
   * Why something is not possible right now, or null. The one place that decides it: the page is
   * told the answer for every action, so it never offers less or more than what works.
   */
  private blocked(what: Action['do']): L.RuleError | null {
    const { ledger: l, cardJob, question } = this.s;
    const waiting = (t?: Timed) => !!t && !this.s.halted && this.d.now() - t.since < CARD_PATIENCE;
    const no = (code: string, text: string) => new L.RuleError(code, text);
    if (l.settled) return no('SETTLED', 'This trip is settled.');
    const card = !this.s.halted && l.card.status === 'active' && !!this.s.cardId;
    switch (what) {
      case 'pay': return null;
      case 'claim': return null;
      case 'lastday': return null;
      case 'load': return !card ? no('NO_CARD', 'The card is not ready yet.') : question ? no('CHECKING', 'We are still checking the last purchase. Try again in a moment.') : cardJob ? no('LOADING', 'Money is still on its way to the card. Try again in a moment.') : L.mayLoad(l) && L.missing(l) ? null : no('NO_LOAD', 'Nothing can be loaded right now.');
      case 'freeze': return card ? null : no('NO_CARD', 'The card is not ready yet.');
      case 'shop': return !card ? no('NO_CARD', 'The card is not ready yet.') : question ? no('CHECKING', 'We are still checking the last purchase. Try again in a moment.') : null;
      case 'settle':
        if (!L.totalPaid(l)) return no('EMPTY', 'Nobody has paid in yet.');
        if (this.payments().length) return no('PAYING', 'A payment is still on its way into the pot. Try again in a moment.');
        // Waiting has an end: once the card service is late or off, the pot goes home without it.
        if (waiting(cardJob)) return no('LOADING', 'Money is still on its way to the card. Try again in a moment.');
        return waiting(question) ? no('CHECKING', 'We are still checking the last purchase. Try again in a moment.') : null;
      default: return no('BAD_ACTION', 'Unknown action.');
    }
  }

  private settle() {
    const l = this.s.ledger;
    if (this.s.cardJob && !this.s.cardJob.asked) this.undo(this.s.cardJob); // that money never left
    this.s.stays = L.onCard(l);
    const back = this.s.back = L.settle(l);
    this.s.settledAt = this.d.now();
    this.s.cardJob = this.s.question = undefined;
    this.s.notice = null;
    const moves = l.members.map((m, i): Move => ({ from: 'pot', to: `member:${m.id}`, cents: back[i] })).filter((m) => m.cents > 0);
    const sum = moves.reduce((s, m) => s + m.cents, 0);
    if (sum) this.queueChain({ kind: 'back', cents: sum, moves, memo: `${dollars(sum)} back to ${moves.length}` });
  }

  // ---- the card --------------------------------------------------------------------

  /** Every call to the card service goes through here. Anything but its own errors ends the card work. */
  private async ask<T>(call: (v: CardApi) => Promise<T>): Promise<T> {
    if (this.s.halted) throw new L.RuleError('NO_CARD', 'The card is not available.');
    try { return await call(this.s.standIn ? new FakeVibed(this.s.standIn) : this.d.vibed!); } catch (e) {
      if (e instanceof VibedError && e.code === 'CARD_NOT_FOUND' && this.s.cardId) {
        this.s.halted = true;
        this.s.question = undefined; // nothing is left to ask
        this.s.notice = CARD_GONE;
        await this.commit();
        throw new L.RuleError('NO_CARD', CARD_GONE);
      }
      if (!(e instanceof VibedError)) { this.s.halted = true; this.s.notice = 'The card service gave an answer we do not accept. The card is off.'; await this.commit(); }
      throw e;
    }
  }

  /** Card commands one after the other, so a freeze and a purchase never cross. */
  private serial<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.tail.then(fn, fn);
    this.tail = next.catch(() => {});
    return next;
  }

  /** From now on the card counts as unknown, until a look that begins at `readFrom` or later. */
  private doubt(readFrom: number, purchase?: Question['purchase']) {
    const q = this.s.question ??= { since: this.d.now(), next: this.d.now(), readFrom };
    q.readFrom = Math.max(q.readFrom, readFrom);
    if (purchase) q.purchase = purchase;
  }

  /** The one place where card state enters the ledger. */
  private async look(): Promise<void> {
    const id = this.s.cardId;
    if (!id) return;
    const began = this.d.now(), q = this.s.question, before = new Set(this.s.ledger.purchases.map((p) => p.id));
    const [card, all] = await this.ask((v) => Promise.all([v.card(id), v.transactions(id)]));
    if (typeof card.balance_usd !== 'number') throw new VibedError(503, 'NO_BALANCE', 'The answer has no balance');
    const txs = all.filter((t) => t.type === 'purchase').reverse();
    // Our own purchase among the new ones: it gets the name the phone gave it.
    const want = q?.purchase;
    const mine = want && txs.find((t) => !before.has(t.id) && Math.abs(toCents(t.amount_usd)) === want.cents && t.description.toUpperCase() === want.merchant.toUpperCase());
    if (mine) this.s.names[mine.id] = want.merchant;
    L.observe(this.s.ledger, { balance: toCents(card.balance_usd), frozen: card.frozen === true }, txs.map((t) => this.purchase(t)));
    if (!q || q !== this.s.question) return;
    if (q.purchase && (mine || began >= q.purchase.until)) delete q.purchase;
    if (!q.purchase && began >= q.readFrom) this.s.question = undefined;
  }

  private purchase(t: VibedTx): L.Observed {
    const why = (t.decline_reason ?? '').toLowerCase();
    // Anything not declined holds money on the card, also while it is pending.
    const approved = !['declined', 'failed', 'reversed'].includes(t.status);
    return {
      id: t.id, cents: Math.abs(toCents(t.amount_usd)), approved,
      merchant: this.s.names[t.id] ?? (cleanName(t.description, 24).toLowerCase().replace(/^./, (c) => c.toUpperCase()) || 'Shop'),
      ...(approved ? {} : { reason: why.includes('frozen') ? 'frozen' as const : why.includes('insufficient') ? 'limit' as const : 'declined' as const }),
    };
  }

  /** Looks, and leaves the open question standing when that does not work: step() asks again. */
  private async tryLook(): Promise<void> {
    if (this.s.halted) return;
    try { await this.look(); } catch (e) { if (!(e instanceof VibedError || e instanceof L.RuleError)) throw e; this.d.log?.(`look: ${e.code}`); }
  }

  private async shop(rawMerchant: unknown, cents: number) {
    if (this.s.question) await this.tryLook();
    const no = this.blocked('shop');
    if (no) throw no;
    const merchant = cleanName(rawMerchant, 24) || 'Shop';
    if (!Number.isInteger(cents) || cents < 50 || cents > 100_000) throw new L.RuleError('BAD_AMOUNT', 'Pick an amount between $0.50 and $1,000.');
    if (this.s.ledger.purchases.length >= MAX_PURCHASES) throw new L.RuleError('FULL', `This demo stops at ${MAX_PURCHASES} purchases.`);
    this.doubt(this.d.now(), { merchant, cents, until: this.d.now() + DONE_WITHIN });
    await this.commit(); // on record before it is sent
    try {
      const { transaction: t, balance_usd } = await this.ask((v) => v.simulatePurchase(this.s.cardId!, cents, merchant));
      this.s.names[t.id] = merchant;
      const l = this.s.ledger;
      L.observe(l, { balance: toCents(balance_usd), frozen: l.card.frozen }, [...l.purchases.filter((p) => p.id !== t.id), this.purchase(t)]);
      this.s.question = undefined;
    } catch (e) {
      // Refused for good: nothing was bought. A lost answer proves nothing, only looking does.
      if (!lost(e)) { this.s.question = undefined; throw e; }
      this.doubt(this.d.now(), { merchant, cents, until: this.d.now() + ARRIVES_WITHIN });
      await this.tryLook();
    }
  }

  /** Works also while a purchase is unclear: that is when someone may want it most. */
  private async freeze(member: string, on: boolean) {
    const no = this.blocked('freeze');
    if (no) throw no;
    const c = this.s.ledger.card;
    if (c.frozen !== on) {
      const open = this.s.question;
      this.doubt(this.d.now());
      await this.commit();
      try {
        c.frozen = (await this.ask((v) => v.freeze(this.s.cardId!, on, `${this.s.code}-${this.id('z')}`))).status === 'frozen';
        if (!open) this.s.question = undefined;
      } catch (e) {
        if (!lost(e)) { if (!open) this.s.question = undefined; throw e; }
        if (this.ended || this.s.ledger.settled) return; // settled meanwhile: nobody needs to know any more
        this.doubt(this.d.now() + ARRIVES_WITHIN); // it may still arrive: look once more when it cannot any longer
        await this.tryLook();
      }
      if (!this.s.question && c.frozen !== on) throw new L.RuleError('CARD_SERVICE', 'The card did not change. Try again.');
    }
    if (!c.frozen) delete c.frozenBy; else if (on) c.frozenBy ??= member;
  }

  /**
   * Called when the card service sends news about the card. Only news that says exactly what we
   * already have is none; everything else, also what we cannot read, is looked up.
   */
  async sync(data?: unknown): Promise<void> {
    if (this.s.standIn) return; // that card is not theirs
    if (!this.s.cardId || this.s.ledger.settled || this.s.halted) return;
    // After a running command, so its answer is known by then, and cannot close our question.
    await this.serial(async () => {
      if (this.ended || this.s.ledger.settled || this.s.halted) return; // while we waited for our turn
      const d = data as { transaction?: Partial<VibedTx> } & Partial<VibedTx> | undefined, t = d?.transaction ?? d;
      const known = t?.id && this.s.ledger.purchases.find((p) => p.id === t.id);
      if (known && typeof t.status === 'string' && typeof t.amount_usd === 'number') {
        const now = this.purchase({ description: '', type: 'purchase', ...t } as VibedTx);
        if (now.approved === known.approved && now.cents === known.cents) return;
      }
      this.doubt(this.d.now());
      await this.tryLook();
    });
    this.cardWork();
    await this.commit();
  }

  /** Starts the card or a refill when the rules allow it. One at a time. */
  private cardWork() {
    const l = this.s.ledger;
    if (l.settled || this.s.halted || this.s.cardJob || this.s.question) return;
    const issue = L.startCard(l);
    this.load(issue ? 'issue' : 'load', issue || L.takeRefill(l));
  }

  /** The money has left the pot: from here on step() brings it to the card, or back. */
  private load(kind: CardJob['kind'], cents: number) {
    if (cents) { this.s.cardJob = { id: this.id('j'), kind, cents, since: this.d.now(), next: this.d.now() }; this.s.notice = null; }
  }

  // ---- step by step ----------------------------------------------------------------

  /** Does once what is due now, and says when the next thing is due. Infinity: nothing is open. */
  async step(): Promise<number> {
    // Both halves come to their end before anything else happens, also when one of them fails.
    for (const r of await Promise.allSettled([this.chainStep(), this.cardStep()])) if (r.status === 'rejected') throw r.reason;
    return Math.min(...this.chainBatch().map((j) => j.next), ...(this.s.halted ? [] : [this.s.question, this.s.cardJob].map((t) => t?.next ?? Infinity)), Infinity);
  }

  /** When to look again: soon at first, now and then once it takes long. Says so to everyone, once. */
  private async postpone(t: (CardJob | Question), soon: number, notice?: string) {
    const late = this.d.now() - t.since >= CARD_PATIENCE;
    // Not later than the moment from which the pot may go home, so that everyone hears of it.
    t.next = late ? this.d.now() + Math.max(soon, NOW_AND_THEN) : Math.min(this.d.now() + soon, t.since + CARD_PATIENCE);
    if (late && !t.told) { t.told = true; if (notice) this.s.notice = notice; }
    await this.commit();
  }

  private async cardStep(): Promise<void> {
    if (this.s.halted) return;
    const q = this.s.question;
    if (q && q.next <= this.d.now()) {
      await this.serial(() => this.tryLook());
      if (this.s.question === q) await this.postpone(q, 1000);
      else { this.cardWork(); await this.commit(); }
    }
    const job = this.s.cardJob;
    if (job && job.next <= this.d.now()) await this.cardJobStep(job);
  }

  /** One card or one refill, from payment to balance: as far as it goes in one go. */
  private async cardJobStep(job: CardJob): Promise<void> {
    const key = `${this.s.code}-${job.id}`;
    const gone = () => this.ended || this.s.cardJob !== job; // over, or settled meanwhile
    let soon = 700;
    try {
      if (!job.payment) {
        // Only asks for a payment link; the key makes sure it is always the same one.
        const made = await this.ask((v) => job.kind === 'issue'
          ? v.payForCard(job.cents, this.s.code, this.s.name, SAMPLE_PHONE, key)
          : v.payForLoad(this.s.cardId!, job.cents, this.s.code, key));
        job.payment = made.id;
        await this.save();
      }
      let p = job.asked ? await this.ask((v) => v.payment(job.payment!)) : null;
      if (gone()) return; // settled meanwhile: then nothing may go out any more
      if (!p || p.status === 'waiting') {
        job.asked = true;
        await this.save();
        p = await this.ask((v) => v.simulatePaid(job.payment!, `${key}-paid`));
      }
      if (gone()) return;
      if (['failed', 'expired', 'underpaid'].includes(p.status)) return await this.giveBack(job);
      const id = job.kind === 'load' ? this.s.cardId : p.card_id;
      if (p.status === 'completed' && id) {
        let card = await this.ask((v) => v.card(id));
        if (job.kind === 'issue' && card.status === 'failed') return await this.giveBack(job);
        if (card.activation_pending) card = await this.ask((v) => v.simulateActivate(id, `${key}-on`));
        if (gone()) return;
        // Only with the new balance in hand: it is taken from the card, never added up.
        if (!card.activation_pending && typeof card.balance_usd === 'number') { this.s.cardId = id; return await this.landed(job, card); }
      }
    } catch (e) {
      this.d.log?.(`card ${job.kind} ${job.id}: ${e instanceof VibedError ? e.code : e}`);
      if (gone()) return;
      if (e instanceof VibedError && e.full && await this.moveToStandIn(job)) return;
      // Before the money went out an error is final. After that only the service itself can say so.
      if (!job.asked && (!lost(e) || this.d.now() - job.since >= CARD_PATIENCE)) return await this.giveBack(job);
      if (this.s.halted) return;
      if (e instanceof VibedError && e.retryAfter) soon = Math.min(e.retryAfter, 20) * 1000;
    }
    await this.postpone(job, soon, 'The card service is slow. We keep asking, the money is on its way to the card.');
  }

  /**
   * No room for another card. When the payment provably still waits, no money went out, and this
   * one trip goes on with the stand-in. Anything unclear stays a lost answer.
   */
  private async moveToStandIn(job: CardJob): Promise<boolean> {
    if (job.kind !== 'issue' || !job.payment || this.s.standIn) return false;
    const p = await this.ask((v) => v.payment(job.payment!)).catch(() => null);
    if (p?.status !== 'waiting' || this.ended || this.s.cardJob !== job) return false;
    this.s.standIn = emptyFake();
    Object.assign(job, { payment: undefined, asked: undefined, since: this.d.now(), next: this.d.now() });
    await this.commit();
    return true;
  }

  private async landed(job: CardJob, card: VibedCard): Promise<void> {
    const l = this.s.ledger;
    L.landLoad(l, job.cents);
    if (job.kind === 'issue') { l.card.status = 'active'; l.card.last4 = card.last4; }
    L.observe(l, { balance: toCents(card.balance_usd!), frozen: card.frozen === true }, l.purchases);
    const cost = L.loadCost(job.cents) + (job.kind === 'issue' ? L.CARD_PRICE : 0);
    this.queueChain({ kind: 'load', cents: cost, moves: [{ from: 'pot', to: 'bank', cents: cost }], memo: `${dollars(job.cents)} onto the card` });
    this.s.cardJob = undefined;
    this.s.notice = null;
    this.cardWork();
    await this.commit();
  }

  /** Puts the money of a card or refill back into the pot, as if it had never been asked for. */
  private undo(job: CardJob) {
    const l = this.s.ledger;
    L.failLoad(l, job.cents);
    if (job.kind === 'issue') { l.card.status = 'none'; l.pot += L.CARD_PRICE; l.fees -= L.CARD_PRICE; }
    this.s.cardJob = undefined;
  }

  private async giveBack(job: CardJob): Promise<void> {
    this.undo(job);
    if (!this.s.halted) this.s.notice = job.kind === 'issue' ? 'The card could not be made. The money is back in the pot.' : 'The refill did not go through. The money is back in the pot.';
    await this.commit();
  }

  // ---- Solana ----------------------------------------------------------------------

  private queueChain(job: Omit<ChainJob, 'id' | 'next' | 'since'>) {
    const id = this.id('r');
    // The id keeps two equal payments apart: the same text would be the same transaction.
    this.s.chain.push({ ...job, next: this.d.now(), id, memo: `Potluck Card ${this.s.ref}/${id}: ${job.memo}` });
    this.s.receipts.push({ id, kind: job.kind, state: 'sending', cents: job.cents, member: job.member });
  }

  /** Everyone pays from an own address, so payments may go out side by side. The rest waits its turn. */
  private chainBatch() { const pays = this.payments(); return pays.length ? pays : this.s.chain.slice(0, 1); }

  private async chainStep(): Promise<void> {
    for (const r of await Promise.allSettled(this.chainBatch().filter((j) => j.next <= this.d.now()).map((j) => this.chainJobStep(j)))) if (r.status === 'rejected') throw r.reason;
  }

  /** Signs and sends, or looks whether it landed. */
  private async chainJobStep(job: ChainJob): Promise<void> {
    const { chain } = this.d;
    if (!chain || (this.s.chainOff && !job.signed)) return this.chainDone(job, false);
    const since = job.since ??= this.d.now();
    try {
      if (job.signed) {
        const state = await chain.status(job.signed.signature);
        if (state === 'confirmed' || state === 'failed') return await this.chainDone(job, state === 'confirmed');
      }
      if (!job.signed) {
        job.signed = await chain.prepare(this.s.code, job.moves, job.memo, job.kind === 'pay');
        await this.save(); // the signature is on record before anything is sent
      }
      // The same signed transaction can only land once, so sending it again is safe.
      if (job.sentAt === undefined || this.d.now() - job.sentAt >= 2000) { await chain.send(job.signed.wire); job.sentAt = this.d.now(); job.outSince ??= job.sentAt; }
      job.misses = undefined;
    } catch (e) {
      job.misses = (job.misses ?? 0) + 1;
      this.d.log?.(`chain ${job.kind} ${job.id}: ${e instanceof Error ? e.message : e}`);
    }
    const mayLand = job.outSince !== undefined && this.d.now() - job.outSince < LANDS_WITHIN;
    if (!mayLand && this.d.now() - since >= CHAIN_PATIENCE) return this.chainDone(job, false);
    // A network that does not answer, or says we ask too much, is left alone for longer each time.
    job.next = this.d.now() + Math.min(400 * 2 ** (job.misses ?? 0), 5000);
    await this.save();
  }

  private async chainDone(job: ChainJob, landed: boolean): Promise<void> {
    if (!this.s.chain.includes(job)) return;
    const receipt = this.s.receipts.find((r) => r.id === job.id)!;
    if (landed) { receipt.state = 'confirmed'; receipt.signature = job.signed!.signature; }
    else { receipt.state = 'offline'; this.s.chainOff = true; }
    this.s.chain = this.s.chain.filter((j) => j !== job);
    if (job.kind === 'pay') { L.pay(this.s.ledger, job.member!, job.cents); this.cardWork(); }
    await this.commit();
  }
}

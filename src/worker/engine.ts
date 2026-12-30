// One trip: applies actions to the ledger and works off what has to happen at Vibed and on
// Solana. Knows nothing about Cloudflare, so the tests can drive it directly.
//
// Two rules keep the money right when an answer gets lost:
// 1. What the card service knows, we read there and never work out ourselves: balance,
//    purchases, frozen. After every command we look; until we could look, nobody can pay.
// 2. Money that may have reached the card service only comes back when the service says that
//    it failed. Time passing or an error on our side is no proof.
import * as L from '../core/ledger.ts';
import { cleanName, NAME_MAX, TRIP_MAX, type Action, type Joined, type Receipt, type TripView } from '../core/protocol.ts';
import { cents as toCents, VibedError, type Vibed, type VibedTx } from './vibed.ts';
import type { Move, Party } from './solana.ts';

export type CardApi = Pick<Vibed, 'payForCard' | 'payForLoad' | 'payment' | 'card' | 'transactions' | 'freeze' | 'simulatePaid' | 'simulateActivate' | 'simulatePurchase'>;
export interface Chain {
  addressOf(trip: string, party: Party): Promise<string>;
  prepare(trip: string, moves: Move[], memo: string, create: boolean): Promise<{ signature: string; wire: string; lastValidBlockHeight: string }>;
  send(wire: string): Promise<void>;
  status(signature: string, lastValidBlockHeight: string): Promise<'confirmed' | 'failed' | 'expired' | 'waiting'>;
}

interface ChainJob { id: string; kind: Receipt['kind']; cents: number; member?: string; moves: Move[]; memo: string; since?: number; signed?: { signature: string; wire: string; lastValidBlockHeight: string }; sentAt?: number }
interface CardJob {
  id: string; kind: 'issue' | 'load'; cents: number;
  payment?: string;
  asked?: boolean; // the money may be at the card service from here on
  late?: boolean; // took too long once: from then on only a short look now and then
}
/** A command whose result we have not seen yet. */
interface Doubt { since: number; answered: boolean; purchase?: { merchant: string; cents: number } }

export interface TripState {
  code: string; name: string; suggested: number; createdAt: number; settledAt?: number;
  /** Stands for the trip in public, on Solana. The code opens the trip, so it never leaves here. */
  ref: string;
  ledger: L.Ledger;
  tokens: Record<string, string>; // sha-256 of the token -> member id
  receipts: Receipt[]; chain: ChainJob[]; cardJob?: CardJob;
  cardId?: string; potAddress: string | null;
  chainOff: boolean; // no key, or the test network failed once: the rest of the trip stays off chain
  halted?: boolean; // the card service answered as if this were real money: no more card work here
  doubt?: Doubt;
  notice: string | null;
  back?: number[]; // what the settled trip paid out, in member order
  n: number;
}

export interface Deps {
  vibed: CardApi; engine: TripView['engine']; chain: Chain | null;
  save(state: TripState): Promise<void> | void;
  changed(view: TripView): void;
  now(): number;
  sleep(ms: number): Promise<void>;
  log?(text: string): void;
}

/** The example number from Vibed's own documentation. No visitor is ever asked for theirs. */
const SAMPLE_PHONE = '+14155550123';
const HOUR = 3_600_000;
const KEEP_OPEN = 48 * HOUR; // an unsettled trip
const KEEP_SETTLED = 6 * HOUR;
const CHAIN_PATIENCE = 25_000;
const CARD_PATIENCE = 90_000;
/** Longer than any request of ours lives: what has not shown up by then never arrived. */
const DOUBT_ENDS = 15_000;
const MAX_PURCHASES = 100;
const MAX_ACTIONS = 40; // per trip in ten seconds

const sha256 = async (text: string) => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))), (b) => b.toString(16).padStart(2, '0')).join('');
const randomHex = (bytes: number) => Array.from(crypto.getRandomValues(new Uint8Array(bytes)), (b) => b.toString(16).padStart(2, '0')).join('');
const dollars = (c: number) => `$${(c / 100).toFixed(2)}`;
const lost = (e: unknown) => e instanceof VibedError && e.temporary;

export class Engine {
  s: TripState;
  private d: Deps;
  private running: { chain?: Promise<void>; card?: Promise<void> } = {};
  private tail: Promise<unknown> = Promise.resolve();
  private recent: number[] = [];
  /** The card service keeps us waiting: call run() again in a while. */
  stalled = false;

  constructor(state: TripState, deps: Deps) { this.s = state; this.d = deps; }

  static async create(code: string, input: { name?: unknown; limit?: unknown; suggested?: unknown }, deps: Deps): Promise<Engine> {
    const suggested = Number.isInteger(input.suggested) && (input.suggested as number) >= 100 && (input.suggested as number) <= L.MAX_PAY ? (input.suggested as number) : 10_000;
    const e = new Engine({
      code, name: cleanName(input.name, TRIP_MAX) || 'Our trip', suggested, createdAt: deps.now(), ref: randomHex(4),
      ledger: L.newLedger(typeof input.limit === 'number' ? input.limit : 6000), tokens: {}, receipts: [], chain: [],
      potAddress: deps.chain ? await deps.chain.addressOf(code, 'pot') : null, chainOff: !deps.chain, notice: null, n: 0,
    }, deps);
    await e.commit();
    return e;
  }

  view(): TripView {
    const { ledger: l, receipts } = this.s;
    const parts = this.s.back ?? L.refunds(l), left = l.settled ? [] : L.holdings(l);
    return {
      code: this.s.code, name: this.s.name, limit: l.limit, suggested: this.s.suggested,
      members: l.members.map((m, i) => ({ id: m.id, name: m.name, seat: i, paid: m.paid, back: parts[i] ?? 0, left: left[i] ?? 0 })),
      pot: l.pot, fees: l.fees, card: l.card, purchases: l.purchases, receipts,
      lastDay: l.lastDay, settled: l.settled, settling: receipts.some((r) => r.kind === 'back' && r.state === 'sending'),
      notice: this.s.notice, checking: !!this.s.doubt,
      needed: l.card.status === 'none' ? Math.max(0, L.startCost(l.limit) - l.pot) : 0,
      onCardAtEnd: l.card.balance + l.card.loading, back: parts.reduce((a, b) => a + b, 0),
      potAddress: this.s.potAddress, engine: this.d.engine, chain: this.s.chainOff ? 'off' : 'devnet',
    };
  }

  private id(prefix: string) { return `${prefix}${++this.s.n}`; }
  private async commit() { await this.d.save(this.s); this.d.changed(this.view()); }

  /** When this trip is deleted, whatever is still open then. */
  get endsAt() { return this.s.settledAt ? this.s.settledAt + KEEP_SETTLED : this.s.createdAt + KEEP_OPEN; }
  get busy() { return this.s.chain.length > 0 || (!this.s.halted && (!!this.s.cardJob || !!this.s.doubt)); }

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
    const l = this.s.ledger;
    switch (a?.do) {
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
      case 'lastday':
        if (l.settled) throw new L.RuleError('SETTLED', 'This trip is settled.');
        l.lastDay = a.on === true;
        break;
      case 'settle': this.settle(); break;
      default: throw new L.RuleError('BAD_ACTION', 'Unknown action.');
    }
    this.cardWork();
    await this.commit();
    void this.run();
  }

  private payments() { return this.s.chain.filter((j) => j.kind === 'pay'); }

  private settle() {
    const { ledger: l, cardJob, doubt } = this.s;
    if (this.payments().length) throw new L.RuleError('PAYING', 'A payment is still on its way into the pot. Try again in a moment.');
    if (cardJob && !cardJob.late && !this.s.halted) throw new L.RuleError('LOADING', 'Money is still on its way to the card. Try again in a moment.');
    if (doubt && this.d.now() - doubt.since < CARD_PATIENCE) throw new L.RuleError('CHECKING', 'We are still checking the last purchase. Try again in a moment.');
    const back = this.s.back = L.settle(l);
    this.s.settledAt = this.d.now();
    this.s.cardJob = undefined;
    this.s.doubt = undefined;
    this.s.notice = null;
    const moves = l.members.map((m, i): Move => ({ from: 'pot', to: `member:${m.id}`, cents: back[i] })).filter((m) => m.cents > 0);
    const sum = moves.reduce((s, m) => s + m.cents, 0);
    if (sum) this.queueChain({ kind: 'back', cents: sum, moves, memo: `${dollars(sum)} back to ${moves.length}` });
  }

  // ---- the card --------------------------------------------------------------------

  /** Every call to the card service goes through here. Anything but its own errors ends the card work. */
  private async ask<T>(call: (v: CardApi) => Promise<T>): Promise<T> {
    if (this.s.halted) throw new L.RuleError('NO_CARD', 'The card is not available.');
    try { return await call(this.d.vibed); } catch (e) {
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

  /** The one place where card state enters the ledger. */
  private async look(): Promise<void> {
    const id = this.s.cardId;
    if (!id) return;
    const doubt = this.s.doubt, before = new Set(this.s.ledger.purchases.map((p) => p.id));
    const [card, all] = await this.ask((v) => Promise.all([v.card(id), v.transactions(id)]));
    const txs = all.filter((t) => t.type === 'purchase').reverse();
    // Our own purchase among the new ones: it gets the name the phone gave it.
    const mine = doubt?.purchase && txs.find((t) => !before.has(t.id) && Math.abs(toCents(t.amount_usd)) === doubt.purchase!.cents && t.description.toUpperCase() === doubt.purchase!.merchant.toUpperCase());
    L.observe(this.s.ledger, { balance: toCents(card.balance_usd ?? 0), frozen: card.frozen === true }, txs.map((t) => this.purchase(t, t === mine ? doubt!.purchase!.merchant : undefined)));
    if (!doubt || doubt !== this.s.doubt) return;
    const seen = doubt.purchase ? !!mine : doubt.answered;
    if (seen || this.d.now() - doubt.since >= DOUBT_ENDS) this.s.doubt = undefined;
  }

  private purchase(t: VibedTx, merchant?: string): L.Observed {
    const why = (t.decline_reason ?? '').toLowerCase();
    // Anything not declined holds money on the card, also while it is pending.
    const approved = !['declined', 'failed', 'reversed'].includes(t.status);
    return {
      id: t.id, cents: Math.abs(toCents(t.amount_usd)), approved,
      merchant: merchant ?? (cleanName(t.description, 24).toLowerCase().replace(/^./, (c) => c.toUpperCase()) || 'Shop'),
      ...(approved ? {} : { reason: why.includes('frozen') ? 'frozen' as const : why.includes('insufficient') ? 'limit' as const : 'declined' as const }),
    };
  }

  /** Sends a command and then looks what it did. A lost answer changes nothing about that. */
  private async command(doubt: Pick<Doubt, 'purchase'>, call: (v: CardApi) => Promise<unknown>): Promise<void> {
    if (this.s.doubt) await this.look().catch(() => {});
    if (this.s.doubt) throw new L.RuleError('CHECKING', 'We are still checking the last purchase. Try again in a moment.');
    const mine: Doubt = this.s.doubt = { since: this.d.now(), answered: false, ...doubt };
    await this.commit(); // on record before it is sent
    try { await this.ask(call); mine.answered = true; } catch (e) {
      if (!lost(e)) { this.s.doubt = undefined; await this.commit(); throw e; }
      this.d.log?.(`command: ${(e as VibedError).code}`);
    }
    try { await this.look(); } catch (e) { if (!lost(e)) throw e; }
  }

  private readyCard(): string {
    if (this.s.ledger.settled) throw new L.RuleError('SETTLED', 'This trip is settled.');
    if (this.s.halted || this.s.ledger.card.status !== 'active' || !this.s.cardId) throw new L.RuleError('NO_CARD', 'The card is not ready yet.');
    return this.s.cardId;
  }

  private async shop(rawMerchant: unknown, cents: number) {
    const card = this.readyCard();
    const merchant = cleanName(rawMerchant, 24) || 'Shop';
    if (!Number.isInteger(cents) || cents < 50 || cents > 100_000) throw new L.RuleError('BAD_AMOUNT', 'Pick an amount between $0.50 and $1,000.');
    if (this.s.ledger.purchases.length >= MAX_PURCHASES) throw new L.RuleError('FULL', `This demo stops at ${MAX_PURCHASES} purchases.`);
    await this.command({ purchase: { merchant, cents } }, (v) => v.simulatePurchase(card, cents, merchant));
  }

  private async freeze(member: string, on: boolean) {
    const card = this.readyCard();
    const c = this.s.ledger.card;
    if (c.frozen !== on) await this.command({}, (v) => v.freeze(card, on, `${this.s.code}-${this.id('z')}`));
    if (!this.s.doubt && c.frozen !== on) throw new L.RuleError('CARD_SERVICE', 'The card did not change. Try again.');
    if (c.frozen && on) c.frozenBy ??= member;
  }

  /** Called when the card service tells us that something happened on the card. */
  async sync(): Promise<void> {
    if (!this.s.cardId || this.s.ledger.settled || this.s.halted) return;
    await this.serial(() => this.look());
    this.cardWork();
    await this.commit();
    void this.run();
  }

  /** Starts the card or a refill when the rules allow it. One at a time. */
  private cardWork() {
    const l = this.s.ledger;
    if (l.settled || this.s.halted || this.s.cardJob || this.s.doubt) return;
    const issue = L.startCard(l);
    const cents = issue || L.takeRefill(l);
    if (cents) { this.s.cardJob = { id: this.id('j'), kind: issue ? 'issue' : 'load', cents }; this.s.notice = null; }
  }

  // ---- background work -------------------------------------------------------------

  /** Starts both lanes unless they already run. Safe to call at any time, also after a restart. */
  run(): Promise<void> {
    const start = (lane: 'chain' | 'card', work: () => Promise<void>) => {
      this.running[lane] ??= work().catch((e) => { this.stalled = true; this.d.log?.(`${lane} lane stopped: ${e}`); }).finally(() => { this.running[lane] = undefined; });
    };
    start('chain', () => this.chainLane());
    start('card', () => this.cardLane());
    return Promise.all([this.running.chain, this.running.card]).then(() => {});
  }

  private async cardLane() {
    this.stalled = false;
    while (!this.s.halted) {
      if (this.s.doubt) {
        const since = this.d.now();
        while (this.s.doubt && !this.s.halted) {
          await this.d.sleep(1000);
          await this.serial(() => this.look()).catch((e) => { if (!lost(e)) throw e; });
          if (this.s.doubt && this.d.now() - since > CARD_PATIENCE) { this.stalled = true; return; }
        }
        this.cardWork();
        await this.commit();
      } else if (this.s.cardJob) {
        if (!(await this.cardJob(this.s.cardJob))) { this.stalled = true; return; }
      } else return;
    }
  }

  /** One card or one refill, from payment to balance. False: not settled yet, look again later. */
  private async cardJob(job: CardJob): Promise<boolean> {
    const l = this.s.ledger;
    const key = `${this.s.code}-${job.id}`;
    const gone = () => this.s.cardJob !== job; // the trip was settled meanwhile
    const until = this.d.now() + (job.late ? 5_000 : CARD_PATIENCE);
    for (;;) {
      let pause = 700;
      try {
        if (!job.payment) {
          // Only asks for a payment link; the key makes sure it is always the same one.
          const made = await this.ask((v) => job.kind === 'issue'
            ? v.payForCard(job.cents, this.s.code, this.s.name, SAMPLE_PHONE, key)
            : v.payForLoad(this.s.cardId!, job.cents, this.s.code, key));
          job.payment = made.id;
          await this.d.save(this.s);
        }
        let p = job.asked ? await this.ask((v) => v.payment(job.payment!)) : null;
        if (!p || p.status === 'waiting') {
          job.asked = true;
          await this.d.save(this.s);
          p = await this.ask((v) => v.simulatePaid(job.payment!, `${key}-paid`));
        }
        if (gone()) return true;
        if (['failed', 'expired', 'underpaid'].includes(p.status)) return this.giveBack(job);
        if (p.status === 'completed' && job.kind === 'load') return this.landed(job);
        if (p.status === 'completed' && p.card_id) {
          const id = p.card_id, card = await this.ask((v) => v.card(id));
          if (card.status === 'failed') return this.giveBack(job);
          if (!card.activation_pending) { this.s.cardId = id; l.card.last4 = card.last4; return this.landed(job); }
          await this.ask((v) => v.simulateActivate(id, `${key}-on`)); // again on every round until it is on
          pause = 50;
        }
      } catch (e) {
        this.d.log?.(`card ${job.kind} ${job.id}: ${e instanceof VibedError ? e.code : e}`);
        if (gone()) return true;
        // Before the money went out an error is final. After that only the service itself can say so.
        if (!job.asked && !lost(e)) return this.giveBack(job);
        if (this.s.halted) return false;
        if (e instanceof VibedError && e.retryAfter) await this.d.sleep(Math.min(e.retryAfter, 20) * 1000);
      }
      if (this.d.now() > until) {
        if (!job.asked) return this.giveBack(job);
        if (!job.late) { job.late = true; this.s.notice = 'The card service is slow. We keep asking, the money is on its way to the card.'; await this.commit(); }
        return false;
      }
      await this.d.sleep(pause);
      if (gone()) return true;
    }
  }

  private async landed(job: CardJob): Promise<true> {
    const l = this.s.ledger;
    L.landLoad(l, job.cents);
    if (job.kind === 'issue') l.card.status = 'active';
    const cost = L.loadCost(job.cents) + (job.kind === 'issue' ? L.CARD_PRICE : 0);
    this.queueChain({ kind: 'load', cents: cost, moves: [{ from: 'pot', to: 'bank', cents: cost }], memo: `${dollars(job.cents)} onto the card` });
    this.s.cardJob = undefined;
    this.s.notice = null;
    // The new balance is read, not added up. Until then nobody pays and nothing is refilled.
    this.s.doubt ??= { since: this.d.now(), answered: true };
    await this.serial(() => this.look()).catch((e) => { if (!lost(e)) throw e; });
    this.cardWork();
    await this.commit();
    void this.run();
    return true;
  }

  private async giveBack(job: CardJob): Promise<true> {
    const l = this.s.ledger;
    L.failLoad(l, job.cents);
    if (job.kind === 'issue') { l.card.status = 'none'; l.pot += L.CARD_PRICE; l.fees -= L.CARD_PRICE; }
    this.s.notice = job.kind === 'issue' ? 'The card could not be made. The money is back in the pot.' : 'The refill did not go through. The money is back in the pot.';
    this.s.cardJob = undefined;
    await this.commit();
    return true;
  }

  // ---- Solana ----------------------------------------------------------------------

  private queueChain(job: Omit<ChainJob, 'id'>) {
    const id = this.id('r');
    // The id keeps two equal payments apart: the same text would be the same transaction.
    this.s.chain.push({ ...job, id, memo: `Potluck Card ${this.s.ref}/${id}: ${job.memo}` });
    this.s.receipts.push({ id, kind: job.kind, state: 'sending', cents: job.cents, member: job.member });
  }

  private async chainLane() {
    while (this.s.chain.length) {
      // Everyone pays from an own address, so payments may go out side by side.
      const pays = this.payments();
      await Promise.all((pays.length ? pays : [this.s.chain[0]]).map((j) => this.chainJob(j)));
    }
  }

  private async chainJob(job: ChainJob) {
    const receipt = this.s.receipts.find((r) => r.id === job.id)!;
    job.since ??= this.d.now();
    let state = 'waiting';
    // At least one look, also long after a restart: it may have landed in the meantime.
    do {
      const { chain } = this.d;
      if (!chain || (this.s.chainOff && !job.signed)) break;
      try {
        const fresh = !job.signed;
        if (!job.signed) {
          job.signed = await chain.prepare(this.s.code, job.moves, job.memo, job.kind === 'pay');
          await this.d.save(this.s); // the signature is on record before anything is sent
        }
        if (!fresh) state = await chain.status(job.signed.signature, job.signed.lastValidBlockHeight);
        if (state === 'confirmed' || state === 'failed') break;
        if (state === 'expired') { job.signed = undefined; job.sentAt = undefined; state = 'waiting'; continue; }
        // The same signed transaction can only land once, so sending it again is safe.
        if (job.sentAt === undefined || this.d.now() - job.sentAt >= 2000) { await chain.send(job.signed.wire); job.sentAt = this.d.now(); }
      } catch (e) { this.d.log?.(`chain ${job.kind} ${job.id}: ${e instanceof Error ? e.message : e}`); }
      await this.d.sleep(500);
    } while (this.d.now() - job.since < CHAIN_PATIENCE);
    if (state === 'confirmed') { receipt.state = 'confirmed'; receipt.signature = job.signed!.signature; }
    else { receipt.state = 'offline'; this.s.chainOff = true; }
    this.s.chain = this.s.chain.filter((j) => j !== job);
    if (job.kind === 'pay') { L.pay(this.s.ledger, job.member!, job.cents); this.cardWork(); }
    await this.commit();
    void this.run();
  }
}

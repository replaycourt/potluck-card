// One trip: applies actions to the ledger and works off what has to happen at Vibed and
// on Solana. Knows nothing about Cloudflare, so the tests can drive it directly.
import * as L from '../core/ledger.ts';
import { cleanName, NAME_MAX, TRIP_MAX, type Action, type FeedEntry, type Joined, type Receipt, type TripView } from '../core/protocol.ts';
import { cents as toCents, VibedError, type Vibed, type VibedTx } from './vibed.ts';
import type { Move, Party } from './solana.ts';

export type CardApi = Pick<Vibed, 'payForCard' | 'payForLoad' | 'payment' | 'card' | 'freeze' | 'simulatePaid' | 'simulateActivate' | 'simulatePurchase' | 'transactions'>;
export interface Chain {
  addressOf(trip: string, party: Party): Promise<string>;
  prepare(trip: string, moves: Move[], memo: string, create: boolean): Promise<{ signature: string; wire: string; lastValidBlockHeight: string }>;
  send(wire: string): Promise<void>;
  status(signature: string, lastValidBlockHeight: string): Promise<'confirmed' | 'failed' | 'expired' | 'waiting'>;
}

interface ChainJob { lane: 'chain'; id: string; kind: Receipt['kind']; cents: number; member?: string; moves: Move[]; memo: string; signed?: { signature: string; wire: string; lastValidBlockHeight: string }; since?: number; sentAt?: number }
interface CardJob {
  lane: 'card'; id: string; kind: 'issue' | 'load'; cents: number; since?: number;
  payment?: string;
  asked?: boolean; // the payment may have gone out
  paid?: boolean; // the card service has the money: from here on only its own "failed" gives it back
  late?: boolean;
}
type Job = ChainJob | CardJob;

export interface TripState {
  code: string; name: string; suggested: number; createdAt: number; settledAt?: number;
  ledger: L.Ledger;
  tokens: Record<string, string>; // sha-256 of the token -> member id
  feed: FeedEntry[]; receipts: Receipt[]; jobs: Job[];
  cardId?: string; potAddress: string | null;
  chainOff: boolean; // no key, or the test network failed once: the rest of the trip stays off chain
  halted?: boolean; // the card service answered as if this were real money: no more card work here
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
const CHAIN_PATIENCE = 25_000;
const CARD_PATIENCE = 90_000;
const FEED_MAX = 80;

const sha256 = async (text: string) => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))), (b) => b.toString(16).padStart(2, '0')).join('');
const randomHex = (bytes: number) => Array.from(crypto.getRandomValues(new Uint8Array(bytes)), (b) => b.toString(16).padStart(2, '0')).join('');
const dollars = (c: number) => `$${(c / 100).toFixed(2)}`;

export class Engine {
  s: TripState;
  private d: Deps;
  private lanes: Partial<Record<Job['lane'], Promise<void>>> = {};
  private tail: Promise<unknown> = Promise.resolve();
  /** The card service keeps us waiting: call run() again in a while. */
  stalled = false;

  constructor(state: TripState, deps: Deps) { this.s = state; this.d = deps; }

  static async create(code: string, input: { name?: unknown; limit?: unknown; suggested?: unknown }, deps: Deps): Promise<Engine> {
    const name = cleanName(input.name, TRIP_MAX) || 'Our trip';
    const suggested = Number.isInteger(input.suggested) && (input.suggested as number) >= 100 && (input.suggested as number) <= L.MAX_PAY ? (input.suggested as number) : 10_000;
    const ledger = L.newLedger(typeof input.limit === 'number' ? input.limit : 6000);
    const e = new Engine({ code, name, suggested, createdAt: deps.now(), ledger, tokens: {}, feed: [], receipts: [], jobs: [], potAddress: deps.chain ? await deps.chain.addressOf(code, 'pot') : null, chainOff: !deps.chain, n: 0 }, deps);
    await e.commit();
    return e;
  }

  view(): TripView {
    const l = this.s.ledger;
    const back = this.s.receipts.find((r) => r.kind === 'back');
    const set = this.settled ?? L.settlement(l);
    return {
      code: this.s.code, name: this.s.name, limit: l.limit, suggested: this.s.suggested,
      members: l.members.map((m, i) => ({ id: m.id, name: m.name, seat: i, paid: m.paid, back: set.parts[i] ?? 0 })),
      pot: l.pot, fees: l.fees, card: l.card, purchases: l.purchases, feed: this.s.feed, receipts: this.s.receipts,
      lastDay: l.lastDay, settled: l.settled, settling: l.settled && back?.state === 'sending',
      needed: l.card.status === 'none' ? Math.max(0, L.startCost(l.limit) - l.pot) : 0,
      onCardAtEnd: l.card.balance, back: set.back, potAddress: this.s.potAddress, engine: this.d.engine, chain: this.s.chainOff ? 'off' : 'devnet',
    };
  }
  private get settled(): L.Settlement | undefined { return (this.s as TripState & { result?: L.Settlement }).result; }

  private id(prefix: string) { return `${prefix}${++this.s.n}`; }
  private note(e: Omit<FeedEntry, 'id' | 'at'>) { this.s.feed.push({ id: this.id('f'), at: this.d.now(), ...e }); if (this.s.feed.length > FEED_MAX) this.s.feed.shift(); }
  private async commit() { await this.d.save(this.s); this.d.changed(this.view()); }

  async join(raw: unknown): Promise<Joined> {
    const name = cleanName(raw, NAME_MAX);
    if (!name) throw new L.RuleError('BAD_NAME', 'Pick a nickname first.');
    const token = randomHex(24), hash = await sha256(token);
    // From here to addMember nothing waits, so two people cannot take the same name.
    if (this.s.ledger.members.some((m) => m.name.toLowerCase() === name.toLowerCase())) throw new L.RuleError('NAME_TAKEN', 'That nickname is taken on this trip.');
    const member = this.id('m');
    L.addMember(this.s.ledger, member, name);
    this.s.tokens[hash] = member;
    this.note({ kind: 'joined', member });
    await this.commit();
    return { code: this.s.code, member, token };
  }

  async who(token: string | null): Promise<string> {
    const id = token ? this.s.tokens[await sha256(token)] : undefined;
    if (!id) throw new L.RuleError('NO_MEMBER', 'You are not part of this trip.');
    return id;
  }

  async act(member: string, a: Action): Promise<void> {
    const l = this.s.ledger;
    switch (a?.do) {
      case 'pay': {
        const waiting = this.payments().reduce((s, j) => s + (j.member === member ? j.cents : 0), 0);
        L.checkPay(l, member, a.cents);
        if (waiting) L.checkPay(l, member, a.cents + waiting);
        const from: Party = `member:${member}`;
        // The demo hands out the test money and passes it on in the same transaction.
        this.queueChain({ kind: 'pay', cents: a.cents, member, moves: [{ from: 'bank', to: from, cents: a.cents }, { from, to: 'pot', cents: a.cents }], memo: `chip in ${dollars(a.cents)}` });
        break;
      }
      case 'shop': await this.serial(() => this.shop(a.merchant, a.cents)); break;
      case 'claim': {
        const purchase = String(a.purchase), scope = a.scope === 'self' ? 'self' : 'everyone';
        L.claim(l, purchase, member, scope);
        this.note({ kind: 'claimed', member, purchase, text: scope });
        this.refill();
        break;
      }
      case 'freeze': await this.serial(() => this.freeze(member, a.on === true)); break;
      case 'lastday':
        if (l.settled) throw new L.RuleError('SETTLED', 'This trip is settled.');
        l.lastDay = a.on === true;
        this.note({ kind: 'lastday', member, text: l.lastDay ? 'on' : 'off' });
        this.refill();
        break;
      case 'settle': {
        if (this.payments().length) throw new L.RuleError('PAYING', 'A payment is still on its way into the pot. Try again in a moment.');
        const result = L.settle(l);
        (this.s as TripState & { result?: L.Settlement }).result = result;
        this.s.settledAt = this.d.now();
        this.note({ kind: 'settled', member, cents: result.back });
        const moves = l.members.map((m, i): Move => ({ from: 'pot', to: `member:${m.id}`, cents: result.parts[i] })).filter((m) => m.cents > 0);
        if (moves.length) this.queueChain({ kind: 'back', cents: result.back, moves, memo: `${dollars(result.back)} back to ${moves.length}` });
        break;
      }
      default: throw new L.RuleError('BAD_ACTION', 'Unknown action.');
    }
    await this.commit();
    void this.run();
  }

  private payments() { return this.s.jobs.filter((j): j is ChainJob => j.lane === 'chain' && j.kind === 'pay'); }

  /** Card actions one after the other, so a freeze and a purchase never cross. */
  private serial<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.tail.then(fn, fn);
    this.tail = next.catch(() => {});
    return next;
  }

  private activeCard(): string {
    if (this.s.ledger.settled) throw new L.RuleError('SETTLED', 'This trip is settled.');
    if (this.s.halted || this.s.ledger.card.status !== 'active' || !this.s.cardId) throw new L.RuleError('NO_CARD', 'The card is not ready yet.');
    return this.s.cardId;
  }

  private async shop(rawMerchant: unknown, cents: number) {
    const card = this.activeCard();
    const merchant = cleanName(rawMerchant, 24) || 'Shop';
    if (!Number.isInteger(cents) || cents < 50 || cents > 100_000) throw new L.RuleError('BAD_AMOUNT', 'Pick an amount between $0.50 and $1,000.');
    try {
      this.book(await this.d.vibed.simulatePurchase(card, cents, merchant), merchant);
    } catch (e) {
      // The answer got lost, the purchase maybe not. Asking again could buy twice, so look first.
      if (!(e instanceof VibedError) || !e.temporary || !(await this.readPurchases(card, merchant))) throw e;
    }
  }

  /** The card service decides, we write it down. False when we already have it. */
  private book(tx: VibedTx, merchant?: string): boolean {
    const approved = tx.status === 'success';
    const why = (tx.decline_reason ?? '').toLowerCase();
    const reason = approved ? undefined : why.includes('frozen') ? 'frozen' as const : why.includes('insufficient') ? 'limit' as const : 'declined' as const;
    const name = merchant ?? (cleanName(tx.description, 24).toLowerCase().replace(/^./, (c) => c.toUpperCase()) || 'Shop');
    const fresh = L.recordPurchase(this.s.ledger, { id: tx.id, merchant: name, cents: Math.abs(toCents(tx.amount_usd)), approved, reason });
    if (fresh) this.note({ kind: 'purchase', purchase: tx.id });
    return fresh;
  }

  private async readPurchases(card: string, merchant?: string): Promise<number> {
    const list = (await this.d.vibed.transactions(card)).filter((t) => t.type === 'purchase').reverse();
    return list.filter((t) => this.book(t, merchant)).length;
  }

  /** Called when the card service tells us that something happened on the card. */
  async sync(): Promise<void> {
    if (!this.s.cardId || this.s.ledger.settled) return;
    const card = this.s.cardId;
    if (await this.serial(() => this.readPurchases(card))) await this.commit();
  }

  private async freeze(member: string, on: boolean) {
    const card = this.activeCard();
    if (this.s.ledger.card.frozen === on) return;
    await this.d.vibed.freeze(card, on, `${this.s.code}-${this.id('z')}`);
    this.s.ledger.card.frozen = on;
    this.note({ kind: on ? 'frozen' : 'unfrozen', member });
    if (!on) this.refill();
  }

  private refill() {
    if (this.s.halted) return;
    const cents = L.takeRefill(this.s.ledger);
    if (cents) this.s.jobs.push({ lane: 'card', id: this.id('j'), kind: 'load', cents });
  }

  private queueChain(job: Omit<ChainJob, 'lane' | 'id'>) {
    const id = this.id('r');
    // The id keeps two equal payments apart: the same text would be the same transaction.
    job.memo = `Potluck Card ${this.s.code}/${id}: ${job.memo}`;
    this.s.receipts.push({ id, kind: job.kind, state: 'sending', cents: job.cents, member: job.member });
    this.s.jobs.push({ lane: 'chain', id, ...job });
  }

  // ---- background work -------------------------------------------------------------

  /** Starts both lanes unless they already run. Safe to call at any time, also after a restart. */
  run(): Promise<void> {
    for (const lane of ['chain', 'card'] as const) {
      this.lanes[lane] ??= this.drain(lane).catch((e) => { this.stalled = true; this.d.log?.(`${lane} lane stopped: ${e}`); }).finally(() => { this.lanes[lane] = undefined; });
    }
    return Promise.all([this.lanes.chain, this.lanes.card]).then(() => {});
  }
  get busy() { return this.s.jobs.length > 0; }

  private async drain(lane: Job['lane']) {
    for (;;) {
      const mine = this.s.jobs.filter((j) => j.lane === lane);
      if (!mine.length) return;
      if (lane === 'chain') {
        // Everyone pays from an own address, so payments may go out side by side.
        const pays = mine.filter((j) => j.kind === 'pay') as ChainJob[];
        await Promise.all((pays.length ? pays : [mine[0] as ChainJob]).map((j) => this.chainJob(j)));
      } else if (!(await this.cardJob(mine[0] as CardJob))) { this.stalled = true; return; }
      else this.stalled = false;
    }
  }
  private done(job: Job) { this.s.jobs = this.s.jobs.filter((j) => j !== job); }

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
    this.done(job);
    if (job.kind === 'pay') {
      const l = this.s.ledger;
      if (!l.settled) {
        L.pay(l, job.member!, job.cents);
        this.note({ kind: 'paid', member: job.member, cents: job.cents });
        this.start();
        this.refill();
      }
    }
    await this.commit();
    void this.run();
  }

  private start() {
    if (this.s.halted) return;
    const cents = L.startCard(this.s.ledger);
    if (cents) this.s.jobs.push({ lane: 'card', id: this.id('j'), kind: 'issue', cents });
  }

  /** One card or one refill, from payment to balance. False: not there yet, look again later. */
  private async cardJob(job: CardJob): Promise<boolean> {
    const { vibed } = this.d;
    const l = this.s.ledger;
    const key = `${this.s.code}-${job.id}`;
    job.since ??= this.d.now();
    for (;;) {
      let pause = 700;
      try {
        if (!job.payment) {
          const made = job.kind === 'issue'
            ? await vibed.payForCard(job.cents, this.s.code, this.s.name, SAMPLE_PHONE, key)
            : await vibed.payForLoad(this.s.cardId!, job.cents, this.s.code, key);
          job.payment = made.id;
          await this.d.save(this.s);
        }
        let p = job.asked ? await vibed.payment(job.payment) : null;
        if (!p || p.status === 'waiting') {
          job.asked = true;
          await this.d.save(this.s);
          p = await vibed.simulatePaid(job.payment, `${key}-paid`);
        }
        if (['failed', 'expired', 'underpaid'].includes(p.status)) return this.cardJobFailed(job);
        if (!job.paid) { job.paid = p.status !== 'waiting'; await this.d.save(this.s); }
        if (p.status === 'completed') {
          if (job.kind === 'load') break;
          if (p.card_id) {
            const card = await vibed.card(p.card_id);
            if (card.status === 'failed') return this.cardJobFailed(job);
            if (!card.activation_pending) { this.s.cardId = p.card_id; l.card.last4 = card.last4; break; }
            await vibed.simulateActivate(p.card_id, `${key}-on`); // again on every round until it is on
            pause = 50;
          }
        }
      } catch (e) {
        this.d.log?.(`card ${job.kind} ${job.id}: ${e instanceof VibedError ? e.code : e}`);
        // Not from the card service (a live answer, a bug of ours): stop here.
        if (!(e instanceof VibedError)) { this.s.halted = true; return this.cardJobFailed(job); }
        if (!e.temporary && !job.paid) return this.cardJobFailed(job);
        if (e.retryAfter) await this.d.sleep(Math.min(e.retryAfter, 20) * 1000);
      }
      if (this.d.now() - job.since > CARD_PATIENCE) {
        if (!job.paid) return this.cardJobFailed(job);
        if (!job.late) { job.late = true; this.note({ kind: 'trouble', text: 'The card service is slow right now. This goes on by itself.' }); await this.commit(); }
        return false;
      }
      await this.d.sleep(pause);
    }
    L.landLoad(l, job.cents);
    if (job.kind === 'issue') { l.card.status = 'active'; this.note({ kind: 'card', cents: job.cents }); }
    else this.note({ kind: 'refill', cents: job.cents });
    const cost = L.loadCost(job.cents) + (job.kind === 'issue' ? L.CARD_PRICE : 0);
    this.queueChain({ kind: 'load', cents: cost, moves: [{ from: 'pot', to: 'bank', cents: cost }], memo: `${dollars(job.cents)} onto the card` });
    this.done(job);
    this.refill();
    await this.commit();
    void this.run();
    return true;
  }

  private async cardJobFailed(job: CardJob): Promise<true> {
    const l = this.s.ledger;
    L.failLoad(l, job.cents);
    if (job.kind === 'issue') { l.card.status = 'none'; l.pot += L.CARD_PRICE; l.fees -= L.CARD_PRICE; this.s.cardId = undefined; }
    this.note({ kind: 'trouble', text: job.kind === 'issue' ? 'The card could not be made. The money is back in the pot.' : 'The refill did not go through. The money is back in the pot.' });
    this.done(job);
    await this.commit();
    return true;
  }
}

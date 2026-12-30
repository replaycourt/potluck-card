// One trip: applies actions to the ledger and works off what has to happen at Vibed and
// on Solana. Knows nothing about Cloudflare, so the tests can drive it directly.
import * as L from '../core/ledger.ts';
import { cleanName, NAME_MAX, TRIP_MAX, type Action, type FeedEntry, type Joined, type Receipt, type TripView } from '../core/protocol.ts';
import { VibedError, type Vibed } from './vibed.ts';
import type { Move, Party } from './solana.ts';

export type CardApi = Pick<Vibed, 'payForCard' | 'payForLoad' | 'payment' | 'card' | 'freeze' | 'simulatePaid' | 'simulateActivate' | 'simulatePurchase'>;
export interface Chain {
  addressOf(trip: string, party: Party): Promise<string>;
  prepare(trip: string, moves: Move[], memo: string, create: boolean): Promise<{ signature: string; wire: string; lastValidBlockHeight: string }>;
  send(wire: string): Promise<void>;
  status(signature: string, lastValidBlockHeight: string): Promise<'confirmed' | 'failed' | 'expired' | 'waiting'>;
}

interface ChainJob { lane: 'chain'; id: string; kind: Receipt['kind']; cents: number; member?: string; moves: Move[]; memo: string; signed?: { signature: string; wire: string; lastValidBlockHeight: string }; since?: number }
interface CardJob { lane: 'card'; id: string; kind: 'issue' | 'load'; cents: number; payment?: string; paid?: boolean; since?: number }
type Job = ChainJob | CardJob;

export interface TripState {
  code: string; name: string; suggested: number; createdAt: number; settledAt?: number;
  ledger: L.Ledger;
  tokens: Record<string, string>; // sha-256 of the token -> member id
  feed: FeedEntry[]; receipts: Receipt[]; jobs: Job[];
  cardId?: string; potAddress: string | null;
  chainOff: boolean; // no key, or the test network failed once: the rest of the trip stays off chain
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
    if (this.s.ledger.members.some((m) => m.name.toLowerCase() === name.toLowerCase())) throw new L.RuleError('NAME_TAKEN', 'That nickname is taken on this trip.');
    const member = this.id('m'), token = randomHex(24), hash = await sha256(token);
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
        const waiting = this.s.jobs.reduce((s, j) => s + (j.lane === 'chain' && j.kind === 'pay' && j.member === member ? j.cents : 0), 0);
        L.checkPay(l, member, a.cents);
        if (waiting) L.checkPay(l, member, a.cents + waiting);
        const from: Party = `member:${member}`;
        // The demo hands out the test money and passes it on in the same transaction.
        this.queueChain({ kind: 'pay', cents: a.cents, member, moves: [{ from: 'bank', to: from, cents: a.cents }, { from, to: 'pot', cents: a.cents }], memo: `Potluck Card ${this.s.code}: chip in ${dollars(a.cents)}` });
        break;
      }
      case 'shop': await this.serial(() => this.shop(a.merchant, a.cents)); break;
      case 'claim': L.claim(l, String(a.purchase), member, a.scope === 'self' ? 'self' : 'everyone'); this.note({ kind: 'claimed', member, purchase: a.purchase, text: a.scope }); this.refill(); break;
      case 'freeze': await this.serial(() => this.freeze(member, a.on === true)); break;
      case 'lastday': l.lastDay = a.on === true; this.note({ kind: 'lastday', member, text: l.lastDay ? 'on' : 'off' }); this.refill(); break;
      case 'settle': {
        const result = L.settle(l);
        (this.s as TripState & { result?: L.Settlement }).result = result;
        this.s.settledAt = this.d.now();
        this.note({ kind: 'settled', member, cents: result.back });
        const moves = l.members.map((m, i): Move => ({ from: 'pot', to: `member:${m.id}`, cents: result.parts[i] })).filter((m) => m.cents > 0);
        if (moves.length) this.queueChain({ kind: 'back', cents: result.back, moves, memo: `Potluck Card ${this.s.code}: ${dollars(result.back)} back to ${moves.length}` });
        break;
      }
      default: throw new L.RuleError('BAD_ACTION', 'Unknown action.');
    }
    await this.commit();
    this.run();
  }

  /** Card actions one after the other, so a freeze and a purchase never cross. */
  private serial<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.tail.then(fn, fn);
    this.tail = next.catch(() => {});
    return next;
  }

  private activeCard(): string {
    if (this.s.ledger.settled) throw new L.RuleError('SETTLED', 'This trip is settled.');
    if (this.s.ledger.card.status !== 'active' || !this.s.cardId) throw new L.RuleError('NO_CARD', 'The card is not ready yet.');
    return this.s.cardId;
  }

  private async shop(rawMerchant: unknown, cents: number) {
    const card = this.activeCard();
    const merchant = cleanName(rawMerchant, 24) || 'Shop';
    if (!Number.isInteger(cents) || cents < 50 || cents > 100_000) throw new L.RuleError('BAD_AMOUNT', 'Pick an amount between $0.50 and $1,000.');
    const id = this.id('p');
    const reason = L.declineReason(this.s.ledger, cents);
    await this.d.vibed.simulatePurchase(card, cents, merchant, !reason, `${this.s.code}-${id}`);
    L.recordPurchase(this.s.ledger, { id, merchant, cents, approved: !reason, reason });
    this.note({ kind: 'purchase', purchase: id });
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
    const cents = L.takeRefill(this.s.ledger);
    if (cents) this.s.jobs.push({ lane: 'card', id: this.id('j'), kind: 'load', cents });
  }

  private queueChain(job: Omit<ChainJob, 'lane' | 'id'>) {
    const id = this.id('r');
    this.s.receipts.push({ id, kind: job.kind, state: 'sending', cents: job.cents, member: job.member });
    this.s.jobs.push({ lane: 'chain', id, ...job });
  }

  // ---- background work -------------------------------------------------------------

  /** Starts both lanes unless they already run. Safe to call at any time, also after a restart. */
  run(): Promise<void> {
    for (const lane of ['chain', 'card'] as const) {
      this.lanes[lane] ??= this.drain(lane).finally(() => { this.lanes[lane] = undefined; });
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
      } else await this.cardJob(mine[0] as CardJob);
    }
  }
  private done(job: Job) { this.s.jobs = this.s.jobs.filter((j) => j !== job); }

  private async chainJob(job: ChainJob) {
    const receipt = this.s.receipts.find((r) => r.id === job.id)!;
    job.since ??= this.d.now();
    let ok = false;
    while (!this.s.chainOff && this.d.chain && this.d.now() - job.since < CHAIN_PATIENCE) {
      try {
        if (!job.signed) {
          job.signed = await this.d.chain.prepare(this.s.code, job.moves, job.memo, job.kind === 'pay');
          await this.d.save(this.s); // the signature is on record before anything is sent
          await this.d.chain.send(job.signed.wire);
        }
        const state = await this.d.chain.status(job.signed.signature, job.signed.lastValidBlockHeight);
        if (state === 'confirmed') { ok = true; break; }
        if (state === 'failed') break;
        if (state === 'expired') job.signed = undefined;
      } catch (e) { this.d.log?.(`chain ${job.kind} ${job.id}: ${e instanceof Error ? e.message : e}`); }
      await this.d.sleep(500);
    }
    if (ok) { receipt.state = 'confirmed'; receipt.signature = job.signed!.signature; }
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
    const cents = L.startCard(this.s.ledger);
    if (cents) this.s.jobs.push({ lane: 'card', id: this.id('j'), kind: 'issue', cents });
  }

  private async cardJob(job: CardJob) {
    const { vibed } = this.d;
    const l = this.s.ledger;
    const key = `${this.s.code}-${job.id}`;
    job.since ??= this.d.now();
    for (;;) {
      try {
        if (!job.payment) {
          const p = job.kind === 'issue'
            ? await vibed.payForCard(job.cents, this.s.code, this.s.name, SAMPLE_PHONE, key)
            : await vibed.payForLoad(this.s.cardId!, job.cents, this.s.code, key);
          job.payment = p.id;
          await this.d.save(this.s);
        }
        if (!job.paid) { await vibed.simulatePaid(job.payment, `${key}-paid`); job.paid = true; await this.d.save(this.s); }
        const p = await vibed.payment(job.payment);
        if (['failed', 'expired', 'underpaid'].includes(p.status)) throw new VibedError(400, 'PAYMENT_' + p.status.toUpperCase(), p.error ?? 'The payment did not go through.');
        if (p.status === 'completed') {
          if (job.kind === 'load') break;
          if (!p.card_id) throw new VibedError(502, 'NO_CARD', 'No card in the answer');
          if (this.s.cardId !== p.card_id) { this.s.cardId = p.card_id; await vibed.simulateActivate(p.card_id, `${key}-on`); }
          const card = await vibed.card(p.card_id);
          if (card.status === 'failed') throw new VibedError(400, 'CARD_FAILED', 'The card could not be made.');
          if (!card.activation_pending) { l.card.last4 = card.last4; break; }
        }
      } catch (e) {
        const temporary = !(e instanceof VibedError) || e.temporary;
        this.d.log?.(`card ${job.kind} ${job.id}: ${e instanceof VibedError ? e.code : e}`);
        if (!temporary) return this.cardJobFailed(job);
        if (e instanceof VibedError && e.retryAfter) await this.d.sleep(Math.min(e.retryAfter, 20) * 1000);
      }
      if (this.d.now() - job.since > CARD_PATIENCE) return this.cardJobFailed(job);
      await this.d.sleep(700);
    }
    L.landLoad(l, job.cents);
    if (job.kind === 'issue') { l.card.status = 'active'; this.note({ kind: 'card', cents: job.cents }); }
    else this.note({ kind: 'refill', cents: job.cents });
    const cost = L.loadCost(job.cents) + (job.kind === 'issue' ? L.CARD_PRICE : 0);
    this.queueChain({ kind: 'load', cents: cost, moves: [{ from: 'pot', to: 'bank', cents: cost }], memo: `Potluck Card ${this.s.code}: ${dollars(job.cents)} onto the card` });
    this.done(job);
    this.refill();
    await this.commit();
    void this.run();
  }

  private async cardJobFailed(job: CardJob) {
    const l = this.s.ledger;
    L.failLoad(l, job.cents);
    if (job.kind === 'issue') { l.card.status = 'none'; l.pot += L.CARD_PRICE; l.fees -= L.CARD_PRICE; this.s.cardId = undefined; }
    this.note({ kind: 'trouble', text: job.kind === 'issue' ? 'The card could not be made. The money is back in the pot.' : 'The refill did not go through. The money is back in the pot.' });
    this.done(job);
    await this.commit();
  }
}

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BankError, type Bank } from '../src/worker/bank.ts';
import { Driver } from '../src/worker/driver.ts';
import { Engine, type CardApi, type Chain, type Deps, type TripState } from '../src/worker/engine.ts';
import { FakeVibed, emptyFake } from '../src/worker/fake-vibed.ts';
import { LiveModeError, VibedError, type News } from '../src/worker/vibed.ts';
import { CARD_PRICE, MAX_MEMBERS } from '../src/core/ledger.ts';
import { FIRST_NAMES } from '../src/core/names.ts';
import { mayUnfreeze, offered, type Action, type TripView } from '../src/core/protocol.ts';
import type { Move, Wallets } from '../src/worker/solana.ts';

class FakeChain implements Chain {
  balance: Record<string, number> = { bank: 10_000_000 };
  sent: { moves: Move[]; memo: string }[] = [];
  mode: 'ok' | 'down' | 'send-down' | 'send-fails-once' = 'ok';
  /** When set, preparing waits for it: a payment that is still on its way. */
  hold: Promise<void> | null = null;
  /** Transfers that never go through. */
  refuses: (moves: Move[]) => boolean = () => false;
  /** Set: every transfer from here is more than there is, as far as the network knows. */
  empty?: string;
  /** How many looks it takes until a sent transaction shows up as confirmed. */
  looks = 0;
  /** How often the network was asked. */
  calls = 0;
  private wires: Record<string, { moves: Move[]; memo: string; state: 'new' | 'confirmed' | 'failed'; looks?: number }> = {};
  async addressOf(_t: string, p: string) { return `addr-${p}`; }
  async prepare(_t: string, moves: Move[], memo: string, _create?: boolean, wallets: Wallets = {}) {
    this.calls++;
    if (this.hold) await this.hold;
    if (this.mode === 'down') throw new Error('no network');
    const id = `sig${Object.keys(this.wires).length}`;
    this.wires[id] = { moves: moves.map((m) => ({ ...m, from: (wallets[m.from] ?? m.from) as Move['from'], to: (wallets[m.to] ?? m.to) as Move['to'] })), memo, state: 'new' };
    const open = moves.some((m) => wallets[m.from]); if (open) this.unsigned.add(id);
    return { signature: id, wire: id, ...(open ? { toSign: `sign ${id}` } : {}) };
  }
  private unsigned = new Set<string>();
  /** Transactions the network takes and then finds wrong. */
  fails: (moves: Move[]) => boolean = () => false;
  /** It landed, but the answer never came; `took` lets the time pass that this took. */
  loses: (moves: Move[]) => boolean = () => false;
  took = () => {};
  /** Set: looking at a signature waits for it. */
  slow: Promise<void> | null = null;
  async complete(wire: string, owner: string, signature: string) { await this.slow; if (signature !== `${owner}: sign ${wire}`) throw new Error('no'); this.unsigned.delete(wire); return wire; }
  async send(id: string) {
    this.calls++;
    const w = this.wires[id];
    assert.ok(!this.unsigned.has(id), 'nothing goes out that is not signed');
    if (this.refuses(w.moves)) throw Object.assign(new Error('Transaction simulation failed'), { refused: true });
    if (this.mode === 'send-down') throw new Error('no network');
    if (this.empty === w.moves[0].from) throw Object.assign(new Error('The sender does not have that much test money.'), { empty: true });
    if (this.mode === 'send-fails-once') { this.mode = 'ok'; throw new Error('429'); }
    if (w.looks !== undefined) return; // sent again while it is landing
    w.looks = this.looks;
    assert.equal(w.state, 'new', 'a transaction lands once');
    if (this.fails(w.moves)) { w.state = 'failed'; return; }
    for (const m of w.moves) {
      assert.ok((this.balance[m.from] ?? 0) >= m.cents, `${m.from} has too little on chain`);
      this.balance[m.from] -= m.cents; this.balance[m.to] = (this.balance[m.to] ?? 0) + m.cents;
    }
    w.state = 'confirmed'; this.sent.push(w);
    if (this.loses(w.moves)) { this.took(); throw new Error('The operation was aborted due to timeout'); }
  }
  async status(id: string) { const w = this.wires[id]; this.calls++; if (w.looks) { w.looks--; return 'waiting' as const; } const s = w.state; return s === 'new' ? 'waiting' as const : s; }
}

type Asked = 'pay' | 'find' | 'refund' | 'open' | 'arrive' | 'came' | 'close';
/** The payment service: what is asked under the same name and turn happens once. `goes` says what becomes of each question, `hold` lets it take long. */
class FakeBank implements Bank {
  paid = new Map<string, { cents: number; back: number }>(); asked: string[] = []; hold: Promise<void> | null = null;
  goes: (what: Asked, n: number) => 'refused' | 'before' | 'after' | 'fault' | 'faulted' | BankError | undefined = () => undefined;
  private n: Record<string, number> = {}; private kept = new Map<string, unknown>();
  private async once<T>(what: Asked, name: string, key: string | null, work: () => T): Promise<T | null> {
    this.asked.push(`${what} ${name}`); const how = this.goes(what, this.n[what] = (this.n[what] ?? 0) + 1); await this.hold;
    if (how instanceof BankError) throw how; if (how === 'before') throw new BankError(0, 'NO_ANSWER');
    let answer = key === null ? undefined : this.kept.get(key) as T | Error | undefined; // it says again what it said before, also a fault
    if (answer === undefined) { answer = how === 'refused' ? null as T : how === 'fault' ? new BankError(500, 'api_error', true) : work(); if (how === 'faulted') answer = new BankError(500, 'api_error', true); if (key) this.kept.set(key, answer); }
    if (answer instanceof Error) throw answer; if (how === 'after') throw new BankError(0, 'NO_ANSWER'); return answer;
  }
  pay(name: string, cents: number, turn: number) { return this.once('pay', name, `${name}/${turn}`, () => { assert.ok(!this.paid.has(name), 'paid twice'); this.paid.set(name, { cents, back: 0 }); return name; }); }
  find(name: string) { return this.once('find', name, null, () => (this.paid.has(name) ? name : null)); }
  async refund(name: string, payment: string, cents: number, turn: number) { await this.once('refund', name, `${name}/${turn}`, () => { const p = this.paid.get(payment)!; p.back += cents; assert.ok(p.back <= p.cents, 'more back than was paid'); return true; }); }
  /** The accounts that were opened for transfers, and what has arrived there. */
  accounts = new Map<string, { name: string; cents: number; came: number; closed?: boolean }>();
  async open(name: string, cents: number, turn: number) { return (await this.once('open', name, `${name}/${turn}`, () => { const who = `who${this.accounts.size + 1}`; this.accounts.set(who, { name, cents, came: 0 }); return { who, payment: `for ${who}`, bank: 'Test Bank', routing: '999999999', account: '1234567890', reference: 'REF1' }; }))!; }
  async arrive(name: string, who: string, cents: number, turn: number) { await this.once('arrive', name, `${name}/${turn}`, () => { this.accounts.get(who)!.came += cents; return true; }); }
  async came(who: string) { return (await this.once('came', who, null, () => this.accounts.get(who)!.came))!; }
  async close(payment: string) { await this.once('close', payment, null, () => { this.accounts.get(payment.slice(4))!.closed = true; return true; }); }
  /** What it has of each payment that was not given back. */
  get left() { return [...this.paid.values()].map((p) => p.cents - p.back); }
}

const net = () => new VibedError(0, 'NETWORK', 'timeout');
/** The stand-in, with single calls going wrong: `before` the service got it, or `after`. */
function broken(rules: Partial<Record<keyof CardApi, (n: number) => 'before' | 'after' | Error | undefined>>) {
  const vibed = new FakeVibed(emptyFake());
  const calls: Record<string, number> = {};
  for (const [name, rule] of Object.entries(rules)) {
    const real = (vibed as any)[name].bind(vibed);
    (vibed as any)[name] = async (...args: unknown[]) => {
      const what = rule(calls[name] = (calls[name] ?? 0) + 1);
      if (what instanceof Error) throw what;
      if (what === 'before') throw net();
      const answer = await real(...args);
      if (what === 'after') throw net();
      return answer;
    };
  }
  return Object.assign(vibed, { calls });
}

/** The first card of the trip: most tests have only one. */
const card = (e: Engine, i = 0) => e.view().cards[i];
const freeze = (e: Engine, on: boolean, i = 0): Action => ({ do: 'freeze', card: card(e, i)?.id, on });
const lose = (e: Engine, i = 0): Action => ({ do: 'lose', card: card(e, i)?.id });
const kept = (v: TripView) => v.members.reduce((s, m) => s + m.keeps, 0);
const lostWith = (v: TripView) => v.members.reduce((s, m) => s + m.lost, 0);

/**
 * After every single action in every test, whether it worked or was refused: what is saved and
 * what the phones were told is exactly what the server knows, and the list adds up to the pot.
 */
function watched(e: Engine, store: { json: string; fails: boolean }, told: { json: string }): Engine {
  const act = e.act.bind(e);
  e.act = async (...args) => {
    try { return await act(...args); } finally {
      if (!store.fails && store.json) { assert.equal(store.json, JSON.stringify(e.s), `saved after ${args[1]?.do}`); assert.equal(told.json, JSON.stringify(e.view()), `told after ${args[1]?.do}`); assert.equal(e.view().entries.reduce((s, x) => s + x.cents + x.fee, 0), e.view().pot, 'the list adds up to the pot'); }
    }
  };
  return e;
}

/**
 * Everyone pays in, the first one takes a card and fetches $60 onto it, when the pot has that.
 * All of them are companions; `parents` of them, the last ones, only pay in.
 */
async function setup(over: { bank?: Bank; bankRoom?: Deps['bankRoom']; vibed?: FakeVibed | null; chain?: FakeChain | null; pays?: number[]; parents?: number; card?: false | 'taken'; everyonePays?: boolean; demo?: boolean } = {}) {
  const clock = { t: 0, alarm: 0 }, over_ = { removed: 0 };
  const vibed = over.vibed ?? new FakeVibed(emptyFake());
  const pays = over.pays ?? [12000, 12000, 10000, 6000];
  const chain = over.chain === undefined ? new FakeChain() : over.chain;
  const store = { json: '', fails: false }, told = { json: '' }, logs: string[] = [];
  const deps: Deps = { bank: over.bank, bankRoom: over.bankRoom, vibed: over.vibed === null ? null : vibed, chain, save: (s) => { if (store.fails) throw new Error('disk'); store.json = JSON.stringify(s); }, changed: (v) => { told.json = JSON.stringify(v); }, now: () => clock.t, log: (t) => logs.push(t) };
  const { engine, created: { key } } = await Engine.create('TESTTRIP', { name: 'Lisbon', everyonePays: over.everyonePays, demo: over.demo }, deps);
  const e = watched(engine, store, told);
  const who: string[] = [];
  const drivers = new Map<Engine, Driver>();
  /** Lets the background work until the next thing to do is far away. */
  const idle = async (x = e) => {
    if (!drivers.has(x)) drivers.set(x, new Driver(x, { now: () => clock.t, sleep: async (ms) => { clock.t += ms; }, alarm: (at) => { clock.alarm = at; }, log: (l) => logs.push(l) }, async () => { over_.removed++; store.json = ''; }));
    await drivers.get(x)!.wake();
    // Pauses of a network that is left alone for some seconds: the alarm goes on with it.
    while (x.s.chain.length && clock.alarm - clock.t <= 15_000) { clock.t = Math.max(clock.t, clock.alarm); await drivers.get(x)!.wake(); }
  };
  /** Lets the time pass until the alarm rings, and answers it. */
  const ring = async (x = e) => { clock.t = Math.max(clock.t, clock.alarm); await idle(x); };
  /** The same trip after a restart: only what was saved is left. */
  const restart = () => watched(new Engine(JSON.parse(store.json) as TripState, deps), store, told);
  for (const [i, cents] of pays.entries()) {
    const j = await e.join(`P${i}`, i < pays.length - (over.parents ?? 0) ? key : undefined);
    assert.equal(await e.who(j.token), j.member);
    who.push(j.member);
    if (cents) await e.act(j.member, { do: 'pay', cents });
  }
  await idle();
  if (over.card !== false && e.view().pot >= CARD_PRICE + 6180) {
    await e.act(who[0], { do: 'take' });
    if (over.card !== 'taken') await e.act(who[0], { do: 'load', cents: 6000 });
    await idle();
  }
  return { e, who, key, vibed, chain, told, deps, idle, ring, restart, clock, store, logs, over: over_ };
}
/** The news Vibed sends about a payment on a card. */
const newsOf = (card_id: string, t: { description: string; amount_usd: number; status: string; decline_reason?: string | null }): News => ({ card_id, client_ref: 'TESTTRIP', amount_usd: Math.abs(t.amount_usd), currency: 'USD', is_credit: t.amount_usd > 0, status: t.status, decline_reason: t.decline_reason ?? null, merchant: t.description });
const cards = (v: FakeVibed) => Object.values(v.state.cards);
/** The first two have a card each, with $60 and $30 on it. */
async function two(over: Parameters<typeof setup>[0] = {}) {
  const s = await setup(over);
  await s.e.act(s.who[1], { do: 'take' });
  await s.e.act(s.who[1], { do: 'load', cents: 3000 });
  await s.idle();
  return s;
}
/** Page, card service and chain agree, and every cent is somewhere. */
function agree(e: Engine, vibed: FakeVibed, chain?: FakeChain | null) {
  const v = e.view(), all = (list: number[]) => list.reduce((a, b) => a + b, 0), open = v.cards.filter((c) => !c.closed);
  for (const c of open) { const w = e.s.cards.find((x) => x.id === c.id)!; assert.equal(c.balance, Math.round(((w.standIn?.cards ?? vibed.state.cards)[w.cardId!]?.balance_usd ?? 0) * 100)); }
  assert.equal(all(v.members.map((m) => m.paid)), v.pot + all(v.cards.map((c) => c.balance + c.loading)) + all(v.purchases.map((p) => (p.approved ? p.cents : 0))) + v.fees + (v.settled ? v.back : 0));
  assert.equal(all(v.entries.map((x) => x.cents + x.fee)), v.pot);
  if (!v.settled) assert.equal(all(v.members.map((m) => m.left)), v.pot + all(open.map((c) => c.left)));
  // The price of a card that is only taken is put aside here; on the chain it goes out with the first load.
  if (chain) assert.equal(chain.balance.pot ?? 0, v.pot + all(v.cards.map((c) => (c.status === 'taken' ? CARD_PRICE : 0))));
}

test('a whole trip: chip in, take the card, fetch the money for each bill, pay, freeze, settle', async () => {
  const { e, who, vibed, chain, idle } = await setup({ card: false });
  assert.deepEqual([e.view().cards, e.view().needed, e.view().can.take], [[], 0, true]);
  await assert.rejects(e.act(who[2], { do: 'load', cents: 6000 }), /do not have a card/);
  await e.act(who[2], { do: 'take' });
  await idle();
  let v = e.view();
  assert.deepEqual([v.cards[0]?.holder, v.cards[0].status, v.pot, v.fees, v.can.take, v.cards[0].can.load, v.cards[0].can.shop, v.cards[0].can.freeze], [who[2], 'taken', 37990, 2010, true, true, false, false]);
  assert.equal(cards(vibed).length, 0, 'the card is made with the first money');
  agree(e, vibed, chain);
  await assert.rejects(e.act(who[2], { do: 'take' }), /already have a card/);

  await e.act(who[2], { do: 'load', cents: 4820 });
  assert.deepEqual([card(e).status, card(e).loading, card(e).can.load], ['issuing', 4820, false]);
  await idle();
  assert.deepEqual([card(e).status, card(e).balance, card(e).last4], ['active', 4820, '4242']);
  agree(e, vibed, chain);
  await e.act(who[2], { do: 'shop', merchant: 'Tasca Azul', cents: 4820 });
  await idle();
  assert.equal(card(e).balance, 0, 'empty again, and nothing is loaded by itself');
  assert.equal(e.view().purchases[0].merchant, 'Tasca Azul');
  agree(e, vibed, chain);

  await e.act(who[2], { do: 'load', cents: 6000 });
  await idle();
  await e.act(who[3], freeze(e, true));
  assert.equal(cards(vibed)[0].frozen, true);
  assert.equal(card(e).frozenBy, who[3]);
  await e.act(who[2], { do: 'shop', merchant: 'Kiosk', cents: 500 });
  assert.equal(e.view().purchases[1].reason, 'frozen');
  await assert.rejects(e.act(who[2], { do: 'load', cents: 9000 }), /card is frozen/);
  await e.act(who[1], freeze(e, false));
  assert.equal(card(e).frozenBy, undefined);
  await e.act(who[2], { do: 'shop', merchant: 'Boat', cents: 6001 });
  assert.equal(e.view().purchases[2].reason, 'limit');
  assert.equal(card(e).balance, 6000);
  assert.equal(e.view().members.reduce((s, m) => s + m.left, 0), e.view().pot + 6000);

  const before = e.view();
  await e.act(who[0], { do: 'settle' });
  await idle();
  v = e.view();
  assert.ok(v.settled && !v.settling);
  assert.deepEqual(v.members.map((m) => m.back), before.members.map((m) => m.back), 'as shown before');
  assert.deepEqual(v.members.map((m) => [m.keeps, m.lost, m.left]), [[0, 0, 0], [0, 0, 0], [6000, 0, 0], [0, 0, 0]], 'what is on the card stays with its holder');
  assert.deepEqual([kept(v), v.cards[0].owes, v.back], [6000, 0, before.pot]);
  v.members.forEach((m) => assert.equal(chain!.balance[`member:${m.id}`], m.back));
  assert.ok(v.receipts.every((r) => r.state === 'confirmed' && r.signature));
  agree(e, vibed, chain);
  for (const a of [{ do: 'pay', cents: 1000 }, { do: 'take' }, { do: 'load', cents: 1000 }, freeze(e, true), lose(e)] as const) await assert.rejects(e.act(who[2], a), /settled/);
});

test('somebody who only pays in cannot do anything a companion does, and it changes nothing', async () => {
  const { e, who, idle, vibed } = await setup({ pays: [12000, 0, 12000, 0], parents: 2 }); // two companions, one of them has not paid in, and two parents
  await e.act(who[1], { do: 'take' });
  assert.deepEqual(e.view().members.map((m) => m.goes), [true, true, false, false]);
  const before = JSON.stringify(e.s), calls = JSON.stringify(vibed.state), id = card(e).id;
  const all: Action[] = [{ do: 'take' }, { do: 'load', cents: 900 }, { do: 'shop', merchant: 'Bar', cents: 900 }, { do: 'freeze', card: id, on: true }, { do: 'freeze', card: id, on: false }, { do: 'lose', card: id }, { do: 'settle' }, { do: 'seed', families: 2, cents: 1000 }];
  for (const parent of [who[2], who[3]]) {
    assert.deepEqual(Object.entries(offered(e.view(), parent)).filter(([, yes]) => yes), [['pay', true]], 'the page offers nothing else');
    for (const a of [...all, { do: 'nonsense' } as any, null as any]) await assert.rejects(e.act(parent, a), /Only the people who pay the bills/, JSON.stringify(a));
  }
  assert.equal(JSON.stringify(e.s), before);
  assert.equal(JSON.stringify(vibed.state), calls, 'and the card service was not asked');
  await e.act(who[3], { do: 'pay', cents: 5000 });
  await idle();
  assert.equal(e.view().members[3].paid, 5000, 'paying in is what they can do');
  await e.act(who[1], { do: 'settle' });
  assert.equal(e.view().settled, true);
});

test('where everyone pays, all may do it, also without the key; and nobody else may', async () => {
  const { e, who, idle } = await setup({ pays: [12000, 0], parents: 2, everyonePays: true, card: false });
  assert.deepEqual([e.view().everyonePays, e.view().members.map((m) => m.goes)], [true, [false, false]]);
  await assert.rejects(e.act(who[1], { do: 'take' }), /Pay in first/);
  await e.act(who[0], { do: 'take' });
  await e.act(who[0], { do: 'load', cents: 2000 });
  await idle();
  await assert.rejects(e.act(who[1], freeze(e, true)), /Pay in first/);
  await assert.rejects(e.act(who[1], { do: 'settle' }), /Pay in first/);
  await e.act(who[1], { do: 'pay', cents: 1000 });
  await idle();
  await e.act(who[1], freeze(e, true));
  assert.equal(card(e).frozenBy, who[1]);
});

test('every companion pays with their own card only, but may freeze any', async () => {
  const { e, who, vibed, chain, idle } = await setup();
  const pot = e.view().pot;
  for (const a of [{ do: 'load', cents: 9000 }, { do: 'shop', merchant: 'Bar', cents: 900 }] as const) await assert.rejects(e.act(who[1], a), /do not have a card/);
  assert.deepEqual([e.view().pot, e.view().purchases.length, cards(vibed)[0].balance_usd], [pot, 0, 60]);
  await e.act(who[1], { do: 'take' });
  await e.act(who[1], { do: 'load', cents: 3000 });
  await idle();
  await e.act(who[1], freeze(e, true));
  assert.deepEqual([card(e).frozen, card(e).frozenBy, card(e, 1).frozen], [true, who[1], false], 'the other card goes on');
  await e.act(who[1], { do: 'shop', merchant: 'Ice cream', cents: 3000 });
  await e.act(who[0], { do: 'shop', merchant: 'Bar', cents: 900 });
  assert.deepEqual(e.view().purchases.map((p) => [p.card, p.approved]), [[card(e, 1).id, true], [card(e).id, false]]);
  assert.deepEqual([card(e).balance, card(e, 1).balance], [6000, 0]);
  await assert.rejects(e.act(who[2], { do: 'freeze', card: 'c99', on: true }), /no such card/);
  agree(e, vibed, chain);
});

test('the money for a bill: what is on the card counts first, two taps load once, and the smallest load is kept', async () => {
  const { e, who, vibed, chain, idle } = await setup();
  const pot = e.view().pot;
  await e.act(who[0], { do: 'load', cents: 6000 });
  assert.deepEqual([card(e).loading, e.view().pot], [0, pot], 'enough is there: nothing happens, and that is no error');
  const taps = await Promise.allSettled([e.act(who[0], { do: 'load', cents: 8500 }), e.act(who[0], { do: 'load', cents: 8500 })]);
  assert.deepEqual(taps.map((r) => r.status), ['fulfilled', 'rejected']);
  assert.equal(card(e).loading, 2500);
  await idle();
  assert.deepEqual([card(e).balance, e.view().pot], [8500, pot - 2575]);
  await e.act(who[0], { do: 'load', cents: 8700 });
  await idle();
  assert.equal(card(e).balance, 9400, '$2 are missing, $9 is the least');
  agree(e, vibed, chain);
  const before = JSON.stringify(e.s.ledger);
  await assert.rejects(e.act(who[0], { do: 'load', cents: 60_000 }), /not enough in the pot for that/);
  for (const cents of [0, 1.5, 'x']) await assert.rejects(e.act(who[0], { do: 'load', cents } as any), /Pick an amount/);
  assert.equal(JSON.stringify(e.s.ledger), before);
});

test('two take a card at the same moment: each gets one, but not when the pot has only enough for one', async () => {
  const rich = await setup({ card: false, pays: [12000, 0] });
  await Promise.all(rich.who.map((x) => rich.e.act(x, { do: 'take' })));
  assert.deepEqual([rich.e.view().cards.map((c) => c.holder), rich.e.view().fees], [rich.who, 4020]);
  const tight = await setup({ card: false, pays: [5000, 0] });
  const taps = await Promise.allSettled(tight.who.map((x) => tight.e.act(x, { do: 'take' })));
  assert.deepEqual(taps.map((r) => r.status), ['fulfilled', 'rejected']);
  assert.deepEqual([tight.e.view().cards.length, tight.e.view().needed, tight.e.view().can.take], [1, 50, false]);
  const poor = await setup({ card: false, pays: [2000] });
  assert.deepEqual([poor.e.view().needed, poor.e.view().can.take], [1040, false]);
  await assert.rejects(poor.e.act(poor.who[0], { do: 'take' }), /not enough in the pot for a card/);
});

test('three cards at most, and with no key every one of them is a stand-in of its own', async () => {
  const { e, who, idle } = await setup({ vibed: null, pays: [12000, 12000, 12000, 12000] });
  for (const x of who.slice(1, 3)) { await e.act(x, { do: 'take' }); await e.act(x, { do: 'load', cents: 2000 }); }
  assert.equal(e.view().can.take, false);
  await assert.rejects(e.act(who[3], { do: 'take' }), /at most 3 cards/);
  await idle();
  for (const x of who.slice(0, 3)) await e.act(x, { do: 'shop', merchant: 'Bar', cents: 500 });
  await e.sync({});
  assert.deepEqual(e.view().purchases.map((p) => p.card), e.view().cards.map((c) => c.id), 'none takes the place of another');
  assert.equal(new Set(e.view().purchases.map((p) => p.id)).size, 3, 'also not by its number');
  assert.deepEqual(e.view().cards.map((c) => [c.standIn, c.balance]), [[true, 5500], [true, 1500], [true, 1500]]);
  assert.equal(e.view().engine, 'local');
});

test('somebody took the card, but no money ever went onto it: its price goes back too', async () => {
  const { e, who, vibed, chain, idle } = await setup({ card: 'taken' });
  assert.deepEqual(e.view().members.map((m) => m.back), [12000, 12000, 10000, 6000], 'shown before settling');
  assert.equal(e.view().back, 40000);
  await e.act(who[1], { do: 'settle' });
  await idle();
  const v = e.view();
  assert.deepEqual([v.back, v.fees, v.pot, v.cards], [40000, 0, 0, []]);
  assert.equal(chain!.balance.pot, 0);
  assert.equal(cards(vibed).length, 0);
  agree(e, vibed, chain);
});

test('a holder has more on the card than their part: the others share the pot, and everyone is told', async () => {
  const { e, who, vibed, chain, idle } = await setup({ pays: [10000, 10000, 10000, 10000], card: 'taken' });
  const pay = async (cents: number) => { await e.act(who[0], { do: 'load', cents }); await idle(); await e.act(who[0], { do: 'shop', merchant: 'Shop', cents }); };
  await pay(12029);
  await e.act(who[0], { do: 'load', cents: 20000 }); await idle();
  await e.act(who[0], { do: 'shop', merchant: 'Hotel', cents: 20001 }); // declined
  assert.deepEqual([e.view().pot, card(e).balance, card(e).owes], [5000, 20000, 13750]);
  await e.act(who[1], { do: 'settle' });
  await idle();
  const v = e.view();
  assert.deepEqual(v.members.map((m) => m.keeps), [20000, 0, 0, 0]);
  assert.deepEqual([v.members[0].back, v.back, v.cards[0].owes, kept(v)], [0, 5000, 13750, 20000]);
  assert.equal(chain!.balance.pot, 0);
  assert.ok(v.members.slice(1).every((m) => m.back === 1666 || m.back === 1667));
  agree(e, vibed, chain);
});

test('the money does not get onto the card: it is back in the pot, and can be fetched again', async () => {
  let fail = false;
  const vibed = broken({ payForLoad: () => (fail ? new VibedError(400, 'BAD_AMOUNT', 'no') : undefined) });
  const { e, who, chain, idle } = await setup({ vibed });
  const pot = e.view().pot; fail = true;
  await e.act(who[0], { do: 'load', cents: 8500 });
  await idle();
  assert.deepEqual([e.view().pot, card(e).balance, card(e).status, card(e).can.load], [pot, 6000, 'active', true]);
  assert.match(card(e).notice!, /did not get onto the card/);
  agree(e, vibed, chain);
  fail = false;
  await e.act(who[0], { do: 'load', cents: 8500 });
  assert.equal(card(e).notice, null);
  await idle();
  assert.equal(card(e).balance, 8500);
});

test('the card service raises an amount afterwards: the pot pays out exactly what it has', async () => {
  const { e, who, vibed, chain, idle } = await setup({ pays: [10000, 10000, 5000] });
  await e.act(who[0], { do: 'shop', merchant: 'Shop', cents: 1500 });
  const card = cards(vibed)[0], tx = vibed.state.txs[card.id].find((t) => t.type === 'purchase')!;
  tx.amount_usd = -75; card.balance_usd! -= 60;
  await e.sync();
  assert.equal(e.view().purchases[0].cents, 7500, 'more than ever went to the card');
  assert.ok(e.view().members.every((m) => m.back >= 0 && m.left >= 0));
  await idle();
  const before = e.view().pot;
  await e.act(who[0], { do: 'settle' });
  await idle();
  assert.equal(e.view().members.reduce((s, m) => s + (chain!.balance[`member:${m.id}`] ?? 0), 0), before);
  assert.equal(chain!.balance.pot, 0);
  agree(e, vibed, chain);
});

// ---- the card service does not answer

test('the answer to a purchase is lost: it is found, not bought again', async () => {
  const vibed = broken({ simulatePurchase: () => 'after' });
  const { e, who } = await setup({ vibed });
  await e.act(who[0], { do: 'shop', merchant: 'Bar', cents: 900 });
  assert.equal(card(e).checking, false);
  assert.equal(e.view().purchases.length, 1);
  agree(e, vibed);
});

test('answer lost and looking fails too: nobody can pay until we know', async () => {
  let down = false;
  const vibed = broken({ simulatePurchase: () => (down = true, 'after'), transactions: () => (down ? 'before' : undefined) });
  const { e, who, idle } = await setup({ vibed });
  await e.act(who[0], { do: 'shop', merchant: 'Bar', cents: 900 });
  assert.equal(card(e).checking, true);
  await assert.rejects(e.act(who[0], { do: 'shop', merchant: 'Bar', cents: 900 }), /still checking/);
  await assert.rejects(e.act(who[0], { do: 'load', cents: 9000 }), /still checking/);
  await e.act(who[1], freeze(e, true));
  assert.equal(cards(vibed)[0].frozen, true, 'freezing works all the same');
  await e.act(who[1], freeze(e, false)).catch(() => {});
  await assert.rejects(e.act(who[1], { do: 'settle' }), /still checking/);
  assert.equal(vibed.calls.simulatePurchase, 1);
  down = false;
  await idle();
  assert.equal(card(e).checking, false);
  assert.deepEqual(e.view().purchases.map((p) => [p.merchant, p.cents]), [['Bar', 900]]);
  agree(e, vibed);
});

test('a purchase that never arrived is given up after a while, not booked', async () => {
  const vibed = broken({ simulatePurchase: (n) => (n === 1 ? 'before' : undefined) });
  const { e, who, idle, clock } = await setup({ vibed });
  const t = clock.t;
  await e.act(who[0], { do: 'shop', merchant: 'Bar', cents: 900 });
  assert.equal(card(e).checking, true);
  await idle();
  assert.ok(clock.t - t >= 15_000, 'longer than a request can live');
  assert.equal(e.view().purchases.length, 0);
  await e.act(who[0], { do: 'shop', merchant: 'Bar', cents: 900 });
  assert.equal(e.view().purchases.length, 1);
  agree(e, vibed);
});

test('another purchase does not pass for the lost one', async () => {
  const vibed = broken({ simulatePurchase: (n) => (n === 2 ? 'before' : undefined) });
  const { e, who } = await setup({ vibed });
  await vibed.simulatePurchase(cards(vibed)[0].id, 700, 'Tram');
  await e.act(who[0], { do: 'shop', merchant: 'Bar', cents: 900 });
  assert.deepEqual(e.view().purchases.map((p) => p.merchant), ['Tram']);
  assert.equal(card(e).checking, true);
});

test('the answer to freeze or unfreeze is lost: the page shows what the card really is', async () => {
  const vibed = broken({ freeze: () => 'after' });
  const { e, who, idle } = await setup({ vibed });
  for (const on of [true, false]) {
    await e.act(who[0], freeze(e, on));
    await idle();
    assert.equal(card(e).frozen, on);
    assert.equal(cards(vibed)[0].frozen, on);
  }
});

test('a payment with an unknown end is never given back, and there is only one card', async () => {
  let down = false;
  const vibed = broken({ simulatePaid: () => (down = true, 'after'), payment: () => (down ? 'before' : undefined) });
  const { e, restart, ring, clock } = await setup({ vibed, pays: [20000] });
  assert.ok(clock.t >= 90_000 && clock.alarm > clock.t, 'gave up waiting, and asks again later');
  assert.equal(e.view().pot, 20000 - 8190);
  assert.equal(card(e).loading, 6000);
  assert.match(card(e).notice!, /slow/);
  // An error right after a restart, long after the start, must not give it back either.
  const again = restart();
  await ring(again);
  assert.equal(card(again).loading, 6000);
  down = false;
  await ring(again);
  assert.equal(card(again).balance, 6000);
  assert.equal(card(again).notice, null);
  assert.equal(cards(vibed).length, 1);
  agree(again, vibed);
});

/** The first load arrives, of every later one we never hear again. */
const later = () => { let n = 0; return broken({ payForLoad: () => { n++; return undefined; }, simulatePaid: () => (n ? 'after' : undefined), payment: () => (n ? 'before' : undefined) }); };
const forever = () => { let gone = false; return broken({ simulatePaid: () => (gone = true, 'after'), payment: () => (gone ? new VibedError(404, 'PAYMENT_NOT_FOUND', 'no') : undefined) }); };

test('a card that never comes: the pot goes home at once, also right after a restart', async () => {
  const { e, who, restart, idle } = await setup({ vibed: forever(), pays: [20000] });
  assert.equal(e.view().can.settle, true);
  const again = restart();
  assert.equal(again.view().can.settle, true);
  await again.act(who[0], { do: 'settle' });
  await idle(again);
  const v = again.view();
  assert.equal(v.back, 20000 - 8190);
  assert.deepEqual([kept(v), lostWith(v), v.cards[0].left], [0, 6000, 6000], 'said openly, and not charged to the holder');
  assert.equal(await again.step(), Infinity, 'nothing is left to do');
});

test('a trip ends on time, whatever is still open, and writes nothing afterwards', async () => {
  let down = false;
  const open = {
    'card never comes': () => setup({ vibed: forever(), pays: [20000] }),
    'purchase never answered': async () => { const s = await setup({ vibed: broken({ simulatePurchase: () => (down = true, 'after'), card: () => (down ? 'before' : undefined) }) }); await s.e.act(s.who[0], { do: 'shop', merchant: 'Bar', cents: 900 }); await s.idle(); return s; },
    'nothing open': () => setup(),
  };
  for (const [name, make] of Object.entries(open)) {
    down = false;
    const { who, restart, ring, clock, store, over } = await make();
    const again = restart(); // the object slept or moved meanwhile
    let rings = 0;
    while (!over.removed) { assert.ok(++rings < 20_000, `${name}: never ends`); await ring(again); }
    assert.ok(clock.t >= 48 * 3_600_000 && clock.t < 48.1 * 3_600_000, `${name}: ended at ${clock.t / 3_600_000} h`);
    await again.step();
    await again.act(who[0], { do: 'pay', cents: 1000 }); // someone taps at the last moment
    assert.equal(store.json, '', `${name}: wrote after the end`);
  }
});

test('only the service itself can say that a payment failed', async () => {
  const vibed = new FakeVibed(emptyFake());
  const real = vibed.simulatePaid.bind(vibed);
  vibed.simulatePaid = async (id, k) => ({ ...(await real(id, k)), status: 'failed' });
  const { e } = await setup({ vibed, pays: [20000] });
  assert.deepEqual([e.view().pot, e.view().fees, card(e).status, card(e).can.load], [17990, 2010, 'taken', true], 'the card can still be made');
  assert.match(card(e).notice!, /back in the pot/);
});

test('the issuer refuses the card: the money is back in the pot and can go home', async () => {
  const vibed = broken({ payForCard: () => new VibedError(400, 'CARDHOLDER_REJECTED', 'no') });
  const { e, who, chain, idle } = await setup({ vibed });
  assert.equal(e.view().pot, 37990);
  assert.match(card(e).notice!, /could not be made/);
  await e.act(who[0], { do: 'settle' });
  await idle();
  assert.deepEqual(e.view().members.map((m) => m.back), [12000, 12000, 10000, 6000]);
  assert.equal(chain!.balance.pot, 0);
});

test('a busy issuer is asked again with the same key', async () => {
  const keys = new Set<string>();
  const vibed = new FakeVibed(emptyFake());
  const real = vibed.payForCard.bind(vibed); let fails = 3;
  vibed.payForCard = async (...a) => { keys.add(a[4]); if (fails-- > 0) throw new VibedError(503, 'PROVIDER_BUSY', 'busy', 1); return real(...a); };
  const { e } = await setup({ vibed });
  assert.equal(card(e).status, 'active');
  assert.equal(keys.size, 1);
});

test('switching the card on is tried again until it works', async () => {
  const vibed = broken({ simulateActivate: (n) => (n < 3 ? 'before' : undefined) });
  const { e } = await setup({ vibed });
  assert.equal(card(e).status, 'active');
  assert.equal(cards(vibed).length, 1);
});

test('a live answer ends the work with every card of the trip, wherever it comes', async () => {
  const made = broken({ payForCard: () => new LiveModeError('live') });
  const a = await setup({ vibed: made });
  assert.equal(made.calls.payForCard, 1);
  assert.equal(a.e.view().pot, 37990);
  assert.match(a.e.view().notice!, /cards of this pot are off/);
  assert.deepEqual([a.e.view().can.take, card(a.e).closed, card(a.e).can.load, a.e.view().back], [false, 'gone', false, 40000]);
  await assert.rejects(a.e.act(a.who[0], { do: 'load', cents: 1000 }), /do not have a card/);
  await assert.rejects(a.e.act(a.who[0], { do: 'take' }), /switched off/);
  const bought = broken({ simulatePurchase: () => new LiveModeError('live') });
  const b = await two({ vibed: bought });
  await assert.rejects(b.e.act(b.who[0], { do: 'shop', merchant: 'Bar', cents: 900 }), LiveModeError);
  assert.deepEqual(b.e.view().cards.map((c) => c.closed), ['gone', 'gone']);
  for (const i of [0, 1]) {
    await assert.rejects(b.e.act(b.who[i], { do: 'shop', merchant: 'Bar', cents: 900 }), /do not have a card/);
    await assert.rejects(b.e.act(b.who[0], freeze(b.e, true, i)), /closed for good/);
  }
  assert.equal(bought.calls.simulatePurchase, 1);
  assert.equal(b.e.view().can.settle, true);
  await b.e.act(b.who[0], { do: 'settle' });
  assert.equal(b.e.view().settled, true, 'the pot still goes home');
});

test('a purchase the card service reports by itself appears once', async () => {
  const { e, vibed } = await setup();
  const { id } = cards(vibed)[0], { transaction } = await vibed.simulatePurchase(id, 1240, 'Tram tickets'), news = newsOf(id, transaction);
  await Promise.all([e.sync(news), e.sync(news), e.sync({ card_id: 'x' })]);
  assert.deepEqual(e.view().purchases.map((p) => [p.merchant, p.cents, p.approved]), [['Tram tickets', 1240, true]]);
  agree(e, vibed);
});

test('a pending purchase holds money, and what becomes of it is taken over', async () => {
  const { e, vibed } = await setup();
  const id = cards(vibed)[0].id;
  await vibed.simulatePurchase(id, 1000, 'Hotel');
  vibed.state.txs[id][0].status = 'pending';
  await e.sync(newsOf(id, vibed.state.txs[id][0]));
  assert.equal(e.view().purchases[0].approved, true);
  vibed.state.txs[id][0].status = 'declined'; vibed.state.cards[id].balance_usd = 60;
  await e.sync(newsOf(id, vibed.state.txs[id][0]));
  assert.equal(e.view().purchases[0].approved, false);
  agree(e, vibed);
});

test('a freeze and a purchase at the same moment never cross', async () => {
  const { e, who } = await setup();
  await Promise.all([e.act(who[1], freeze(e, true)), e.act(who[0], { do: 'shop', merchant: 'Bar', cents: 900 })]);
  assert.equal(e.view().purchases[0].approved, false);
});

// ---- Solana

test('the test network is down: the trip goes on and says so', async () => {
  for (const mode of ['down', 'send-down'] as const) {
    const chain = new FakeChain(); chain.mode = mode;
    const { e, clock } = await setup({ chain });
    assert.equal(card(e).status, 'active', mode);
    assert.equal(e.view().chain, 'off');
    assert.ok(e.view().receipts.every((r) => r.state === 'offline' && !r.signature));
    assert.ok(clock.t < 60_000, `${mode}: gives up in time`);
  }
});

test('a transaction that could not be sent at first moves the money once', async () => {
  const chain = new FakeChain(); chain.mode = 'send-fails-once';
  const { e } = await setup({ chain, pays: [5000] });
  assert.equal(e.view().receipts[0].state, 'confirmed');
  assert.equal(chain.balance.pot, 5000);
  assert.equal(chain.sent.length, 1);
});

test('long after a restart a payment that landed counts as confirmed', async () => {
  const chain = new FakeChain();
  const { deps, who, store, idle } = await setup({ chain, pays: [0] });
  const state = JSON.parse(store.json) as TripState;
  const signed = await chain.prepare('', [{ from: 'bank', to: 'pot', cents: 5000 }], 'x');
  await chain.send(signed.wire);
  state.receipts.push({ id: 'r99', kind: 'pay', state: 'sending', cents: 5000, members: [who[0]] });
  state.chain.push({ id: 'r99', kind: 'pay', cents: 5000, members: [who[0]], moves: [], memo: 'x', signed, since: -9_000_000, next: 0, sentAt: -9_000_000 });
  const again = new Engine(state, deps);
  await idle(again);
  assert.equal(again.view().receipts[0].state, 'confirmed');
  assert.equal(again.view().pot, 5000);
});

test('what stands on the public chain does not open the trip', async () => {
  const { chain, e, who, idle } = await setup({ pays: [1000] });
  await e.act(who[0], { do: 'pay', cents: 1000 });
  await idle();
  assert.ok(chain!.sent.length === 2 && chain!.sent.every((s) => !s.memo.includes('TESTTRIP')));
  assert.equal(new Set(chain!.sent.map((s) => s.memo)).size, 2, 'two equal payments are two transactions');
});

test('nobody can settle while a payment is on its way', async () => {
  const { e, who, chain, idle } = await setup({ pays: [12000, 0] });
  let release = () => {};
  chain!.hold = new Promise((r) => { release = r; });
  await e.act(who[1], { do: 'pay', cents: 7000 });
  await assert.rejects(e.act(who[0], { do: 'settle' }), /still on its way/);
  release(); chain!.hold = null;
  await idle();
  await e.act(who[0], { do: 'settle' });
  await idle();
  assert.equal(chain!.balance.pot, 0, 'nothing is left behind');
});

// ---- rules and limits

test('after a restart the open work goes on where it stopped', async () => {
  const { e, who, deps, store, idle, vibed } = await setup();
  await e.act(who[0], { do: 'load', cents: 9000 });
  const again = new Engine(JSON.parse(store.json) as TripState, { ...deps, vibed: new FakeVibed(structuredClone(vibed.state)) });
  await idle(again);
  assert.equal(card(again).balance, 9000);
});

test('a trip with an empty pot can still be closed', async () => {
  const { e, who, idle } = await setup({ pays: [10000] });
  await e.act(who[0], { do: 'shop', merchant: 'Tasca Azul', cents: 4820 });
  await e.act(who[0], { do: 'load', cents: 1180 + 1757 });
  await idle();
  assert.equal(e.view().pot, 0);
  await e.act(who[0], { do: 'settle' });
  assert.ok(e.view().settled && !e.view().settling);
  assert.equal(e.view().back, 0);
  assert.deepEqual(e.view().members.map((m) => m.keeps), [2937]);
});

test('only people of the trip, with clean input, and not without end', async () => {
  const { e, who, clock } = await setup();
  await assert.rejects(e.who('nope'), /not part/);
  await assert.rejects(e.who(null), /not part/);
  await assert.rejects(e.join('p0'), /taken/);
  await assert.rejects(e.join('<>'), /nickname/);
  await assert.rejects(e.act(who[0], { do: 'pay', cents: 1.5 } as any), /at least/);
  await assert.rejects(e.act(who[0], { do: 'pay', cents: 50_000 }), /At most/);
  await assert.rejects(e.act(who[0], { do: 'nonsense' } as any), /Unknown/);
  const joined = await e.join('Zoe <b>');
  assert.equal(e.view().members.at(-1)!.name, 'Zoe b');
  assert.ok(!JSON.stringify(e.s).includes(joined.token), 'only the hash is stored');
  const same = await Promise.allSettled([e.join('Zed'), e.join('zed')]);
  assert.deepEqual(same.map((r) => r.status).sort(), ['fulfilled', 'rejected']);
  await e.act(who[0], { do: 'shop', merchant: 'Bar', cents: 900 });
  await assert.rejects(e.act(who[0], { do: 'load', cents: { big: 'x'.repeat(5000) } } as any), /Pick an amount/);
  assert.ok(JSON.stringify(e.view()).length < 8000);
  clock.t += 20_000;
  await assert.rejects(async () => { for (let i = 0; i < 60; i++) await e.act(who[0], freeze(e, false)); }, /a lot at once/);
});

test('a failing store stops the work, not the process', async () => {
  const { e, who, store, logs, idle, ring } = await setup({ chain: null, pays: [0] });
  store.fails = true;
  await assert.rejects(e.act(who[0], { do: 'pay', cents: 1000 }), /disk/);
  await idle();
  assert.ok(logs.some((l) => l.includes('disk')));
  store.fails = false;
  await ring();
  assert.equal(e.view().pot, 1000, 'and goes on once it works again');
});

test('what the page is told matches what the server accepts, in every state and after a restart', async () => {
  type Trip = Awaited<ReturnType<typeof setup>>;
  const silent = async () => { let down = false; const s = await setup({ vibed: broken({ simulatePurchase: () => (down = true, 'after'), card: () => (down ? 'before' : undefined) }) }); await s.e.act(s.who[0], { do: 'shop', merchant: 'Bar', cents: 900 }); return s; };
  const start = async (action: Action, over: Parameters<typeof setup>[0] = {}) => { const s = await setup(over); await s.e.act(s.who[0], action); return s; };
  /** The background has only just begun with it. */
  const early = async (action: Action, over: Parameters<typeof setup>[0], steps: number) => { const s = await start(action, over); for (let i = 0; i < steps; i++) { await s.e.step(); s.clock.t += 500; } return s; };
  const full = 'pay load shop freeze lose settle';
  const states: Record<string, [make: () => Promise<Trip>, can: string]> = {
    'nobody paid': [() => setup({ pays: [0, 0] }), 'pay'],
    'payment on its way': [() => early({ do: 'pay', cents: 20000 }, { pays: [0] }, 1), ''],
    'too little for a card': [() => setup({ pays: [2000, 1000] }), 'pay settle'],
    'nobody has a card': [() => setup({ card: false }), 'pay take settle'],
    'card taken': [() => setup({ card: 'taken' }), 'pay load settle'],
    'card on its way': [() => early({ do: 'load', cents: 6000 }, { card: 'taken', vibed: broken({ payment: () => 'before', simulatePaid: () => 'before' }) }, 3), 'pay'],
    'card running': [() => setup(), full],
    'money on its way': [() => start({ do: 'load', cents: 9000 }), 'pay shop freeze'],
    'frozen with money on it': [async () => { const s = await setup(); await s.e.act(s.who[0], freeze(s.e, true)); return s; }, 'pay shop freeze lose'],
    'frozen and empty': [async () => { const s = await start({ do: 'shop', merchant: 'Bar', cents: 6000 }); await s.e.act(s.who[0], freeze(s.e, true)); return s; }, 'pay shop freeze lose settle'],
    'card lost': [async () => { const s = await setup(); await s.e.act(s.who[0], lose(s.e)); return s; }, 'pay take settle'],
    'purchase made': [() => start({ do: 'shop', merchant: 'Bar', cents: 900 }), full],
    'too little on the card': [() => start({ do: 'shop', merchant: 'Surf lesson', cents: 8500 }), full],
    'card refused': [() => setup({ vibed: broken({ payForCard: () => new VibedError(400, 'NO', 'no') }) }), 'pay load settle'],
    'card never comes': [() => setup({ vibed: forever() }), 'pay settle'],
    'later money never comes': [async () => { const s = await setup({ vibed: later() }); await s.e.act(s.who[0], { do: 'load', cents: 9000 }); await s.idle(); return s; }, 'pay shop freeze lose settle'],
    'live answer after paying': [() => setup({ vibed: broken({ card: () => new LiveModeError('x') }) }), 'pay settle'],
    'purchase being checked': [silent, 'pay freeze'],
    'purchase checked for too long': [async () => { const s = await silent(); await s.idle(); return s; }, 'pay freeze lose settle'],
    'the demo': [() => setup({ demo: true }), `${full} seed`],
    'the demo with its families': [async () => { const s = await start({ do: 'seed', families: 24, cents: 6000 }, { demo: true }); await s.idle(); return s; }, full],
    'the demo, families on their way': [() => start({ do: 'seed', families: 24, cents: 6000 }, { demo: true, card: false }), 'pay take'],
    'settled': [async () => { const s = await start({ do: 'settle' }); await s.idle(); return s; }, ''],
  };
  const actions = (e: Engine): Record<Exclude<Action['do'], 'sign' | 'arrive' | 'withdraw'>, Action> => ({ pay: { do: 'pay', cents: 1000 }, take: { do: 'take' }, load: { do: 'load', cents: 7000 }, shop: { do: 'shop', merchant: 'Bar', cents: 500 }, freeze: freeze(e, true), lose: lose(e), settle: { do: 'settle' }, seed: { do: 'seed', families: 2, cents: 1000 } });
  for (const [name, [make, can]] of Object.entries(states)) {
    for (const restarted of [false, true]) {
      for (const what of Object.keys(actions((await setup()).e)) as Exclude<Action['do'], 'sign' | 'arrive' | 'withdraw'>[]) {
        const s = await make();
        const e = restarted ? s.restart() : s.e;
        const told = offered(e.view(), s.who[0]);
        assert.equal(Object.entries(told).filter(([, yes]) => yes).map(([x]) => x).join(' '), can, name);
        const refused = await e.act(s.who[0], actions(e)[what]).then(() => null, (x) => x as Error);
        assert.equal(refused === null, told[what], `${name}${restarted ? ', restarted' : ''}: ${what} ${refused?.message ?? 'worked'}`);
      }
    }
  }
});

test('an answer without a balance counts as no answer', async () => {
  const { e, vibed, who, idle } = await setup({ vibed: broken({ simulatePurchase: () => 'after' }) });
  const real = vibed.card.bind(vibed); let blank = true;
  vibed.card = async (id) => { const c = await real(id); if (blank) delete (c as any).balance_usd; return c; };
  await e.act(who[0], { do: 'shop', merchant: 'Bar', cents: 900 });
  assert.equal(card(e).balance, 6000, 'not zero');
  assert.equal(card(e).checking, true);
  blank = false;
  await idle();
  agree(e, vibed);
});

test('the answer is lost and looking is refused for good: it is still looked up later', async () => {
  let shut = false;
  const vibed = broken({ simulatePurchase: () => (shut = true, 'after'), transactions: () => (shut ? new VibedError(401, 'UNAUTHORIZED', 'no') : undefined) });
  const { e, who, idle } = await setup({ vibed });
  await e.act(who[0], { do: 'shop', merchant: 'Bar', cents: 900 });
  assert.equal(card(e).checking, true);
  shut = false;
  await idle();
  assert.equal(e.view().purchases.length, 1);
  agree(e, vibed);
});

test('once a trip has ended nothing is written any more', async () => {
  const chain = new FakeChain();
  const { e, who, store } = await setup({ chain, pays: [5000] });
  let release = () => {};
  chain.hold = new Promise((r) => { release = r; });
  await e.act(who[0], { do: 'pay', cents: 1000 });
  const step = e.step();
  e.end();
  store.json = 'deleted';
  release();
  await step;
  assert.equal(store.json, 'deleted');
});

test('an answered command needs one call, and news about it needs none', async () => {
  const count = { n: 0 };
  const vibed = new FakeVibed(emptyFake());
  for (const name of ['payForCard', 'payForLoad', 'payment', 'card', 'transactions', 'freeze', 'simulatePaid', 'simulateActivate', 'simulatePurchase'] as const) {
    const real = (vibed[name] as any).bind(vibed);
    (vibed as any)[name] = (...a: unknown[]) => { count.n++; return real(...a); };
  }
  const { e, who, idle } = await setup({ vibed });
  const calls = async (fn: () => Promise<unknown>) => { const before = count.n; await fn(); return count.n - before; };
  assert.equal(count.n, 4, 'a new card');
  assert.equal(await calls(() => e.act(who[0], { do: 'shop', merchant: 'Bar', cents: 4000 })), 1);
  const { id } = cards(vibed)[0], known = newsOf(id, vibed.state.txs[id][0]);
  assert.equal(await calls(() => e.sync(known)), 0);
  assert.equal(e.view().can.settle, true, 'and it holds up nothing');
  assert.equal(await calls(() => e.sync(known)), 2, 'the same once more may be about another one like it');
  assert.equal(await calls(() => e.sync({ ...known, amount_usd: 60, is_credit: true, merchant: 'Top-up' })), 0, 'the load of the beginning');
  assert.equal(await calls(async () => { await e.act(who[0], { do: 'load', cents: 6000 }); await idle(); }), 3, 'a load');
  assert.equal(await calls(() => e.act(who[0], freeze(e, true))), 1);
  agree(e, vibed);
});

test('a freeze that changes nothing leaves nobody waiting', async () => {
  const vibed = new FakeVibed(emptyFake());
  vibed.freeze = async (id) => ({ id, status: 'active' });
  const { e, who } = await setup({ vibed });
  await assert.rejects(e.act(who[0], freeze(e, true)), /did not change/);
  assert.equal(card(e).checking, false);
  const lostToo = broken({ freeze: () => 'before' });
  const s = await setup({ vibed: lostToo });
  await s.e.act(s.who[0], freeze(s.e, true)).catch(() => {});
  await s.idle();
  assert.equal(card(s.e).checking, false);
  assert.equal(card(s.e).can.shop, true);
});

test('money that never went out comes back when the trip is settled', async () => {
  for (const kind of ['issue', 'load'] as const) {
    const s = await setup({ vibed: broken({ [kind === 'issue' ? 'payForCard' : 'payForLoad']: () => 'before' }), pays: [20000], ...(kind === 'issue' ? { card: 'taken' as const } : {}) });
    const { who, clock, store, restart, idle, vibed } = s;
    await s.e.act(who[0], { do: 'load', cents: 9000 });
    await s.e.step();
    assert.ok(s.e.s.cards[0].job && !s.e.s.cards[0].job.asked, kind);
    // The server was away for a while; the first thing that happens is that someone settles.
    clock.t += 100_000;
    const again = restart();
    await again.act(who[0], { do: 'settle' });
    await idle(again);
    const v = again.view();
    assert.equal(v.fees, kind === 'issue' ? 0 : 2190);
    assert.equal(kept(v), kind === 'issue' ? 0 : 6000);
    assert.equal(v.back + v.fees + kept(v), 20000);
    assert.equal(cards(vibed).length, kind === 'issue' ? 0 : 1);
    assert.ok(store.json);
  }
});

test('settled while a payment link is on its way: nothing is paid any more', async () => {
  const vibed = new FakeVibed(emptyFake());
  let release = () => {}; const real = vibed.payForCard.bind(vibed);
  vibed.payForCard = async (...a) => { await new Promise<void>((r) => { release = r; }); return real(...a); };
  const s = await setup({ vibed, pays: [20000], card: 'taken' });
  await s.e.act(s.who[0], { do: 'load', cents: 6000 });
  const step = s.e.step();
  await new Promise((r) => setImmediate(r));
  s.clock.t += 100_000;
  await s.e.act(s.who[0], { do: 'settle' });
  release();
  await step;
  assert.equal(s.e.view().back, 20000);
  assert.equal(cards(vibed).length, 0);
});

test('an alarm that rings during a long step is set again', async () => {
  const alarms: number[] = [];
  let now = 0, finish = (_: number) => {};
  const d = new Driver({ endsAt: 1e9, step: () => new Promise((r) => { finish = r; }), end() {} }, { now: () => now, sleep: async () => {}, alarm: (at) => { alarms.push(at); } }, async () => {});
  const run = d.wake();
  await new Promise((r) => setImmediate(r));
  now = 20_000; alarms.length = 0; // it rang
  await d.wake();
  assert.ok(alarms.at(-1)! > now);
  finish(1e8); await new Promise((r) => setImmediate(r)); finish(1e8);
  await run;
  assert.equal(alarms.at(-1), 1e8);
});

test('news that cannot be looked up at once is looked up later', async () => {
  let down = false;
  const vibed = broken({ transactions: () => (down ? 'before' : undefined) });
  const { e, idle, ring } = await setup({ vibed });
  await vibed.simulatePurchase(cards(vibed)[0].id, 900, 'Tram');
  down = true; await e.sync({}); await idle();
  assert.equal(e.view().purchases.length, 0);
  assert.equal(card(e).checking, true);
  down = false; await ring();
  assert.equal(e.view().purchases.length, 1);
});

test('news during a purchase is not lost with its answer', async () => {
  const vibed = broken({ transactions: (n) => (n === 1 ? 'before' : undefined) }); // and the first look fails
  const { e, who, idle, store } = await setup({ vibed });
  let news: Promise<void> | undefined;
  const real = vibed.simulatePurchase.bind(vibed);
  vibed.simulatePurchase = async (...a) => { const answer = await real(...a); vibed.simulatePurchase = real; const { transaction } = await real(a[0], 700, 'Tram'); news = e.sync(newsOf(a[0], transaction)); return answer; };
  await Engine.prototype.act.call(e, who[0], { do: 'shop', merchant: 'Bar', cents: 900 }); // both run side by side, so the check comes after both
  await news; await idle();
  assert.equal(store.json, JSON.stringify(e.s));
  assert.deepEqual(e.view().purchases.map((p) => p.merchant), ['Bar', 'Tram']);
  agree(e, vibed);
});

test('a payment that waited while the card took long still gets its full time on Solana', async () => {
  const vibed = new FakeVibed(emptyFake());
  const s = await setup({ vibed, pays: [20000, 0] });
  const real = vibed.payForLoad.bind(vibed);
  let paid: Promise<void> | undefined;
  vibed.payForLoad = async (...a) => { paid = s.e.act(s.who[1], { do: 'pay', cents: 1000 }); await paid; s.clock.t += 40_000; return real(...a); };
  await s.e.act(s.who[0], { do: 'load', cents: 9000 });
  await s.idle();
  assert.ok(paid);
  assert.equal(s.e.view().chain, 'devnet');
  assert.ok(s.e.view().receipts.every((r) => r.state === 'confirmed'));
  agree(s.e, vibed, s.chain);
});

test('after a refusal nothing starts over by itself; fetching the money again does', async () => {
  const vibed = broken({ payForCard: (n) => (n === 1 ? new VibedError(400, 'NO', 'no') : undefined) });
  const { e, who, idle, chain } = await setup({ vibed, pays: [20000, 0] });
  assert.equal(vibed.calls.payForCard, 1);
  await e.act(who[0], freeze(e, true)).catch(() => {});
  await e.act(who[1], { do: 'pay', cents: 1000 });
  await idle();
  assert.equal(vibed.calls.payForCard, 1);
  assert.match(card(e).notice!, /back in the pot/);
  assert.deepEqual([card(e).status, card(e)?.holder, e.view().can.settle], ['taken', who[0], true]);
  agree(e, vibed, chain);
  await e.act(who[0], { do: 'load', cents: 6000 });
  await idle();
  assert.equal(card(e).status, 'active');
  agree(e, vibed, chain);
});

test('no money goes onto the card while it is being frozen', async () => {
  const vibed = new FakeVibed(emptyFake());
  const { e, who, idle } = await setup({ vibed });
  const real = vibed.freeze.bind(vibed);
  let tapped: Promise<unknown> | undefined;
  vibed.freeze = async (...a) => { tapped = assert.rejects(Engine.prototype.act.call(e, who[0], { do: 'load', cents: 9000 }), /still checking/); await tapped; return real(...a); };
  await e.act(who[1], freeze(e, true));
  await idle();
  assert.ok(tapped);
  assert.deepEqual([card(e).frozen, card(e).balance, card(e).can.load], [true, 6000, false]);
  agree(e, vibed);
});

test('a payment sent late in its time still gets a look before it is given up', async () => {
  const chain = new FakeChain();
  const { e, who, clock, idle } = await setup({ chain, pays: [1000] });
  chain.mode = 'send-fails-once'; chain.looks = 8; // some seconds, as on the real network
  await e.act(who[0], { do: 'pay', cents: 1000 });
  await e.step(); // the first try fails
  clock.t += 40_000; // the card took long
  await idle();
  assert.equal(e.view().chain, 'devnet');
  assert.equal(e.view().receipts.at(-1)!.state, 'confirmed');
  assert.equal(chain.balance.pot, 2000);
});

test('news that comes to its turn after the trip was settled asks nothing any more', async () => {
  const vibed = broken({ transactions: () => 'before' });
  const s = await setup({ vibed });
  const real = vibed.card.bind(vibed);
  let waiting = true;
  // The look before keeps the line busy, and meanwhile the trip is settled.
  vibed.card = async (id) => { if (waiting) { waiting = false; second = s.e.sync({}); s.clock.t += 100_000; await s.e.act(s.who[0], { do: 'settle' }); } return real(id); };
  let second: Promise<void> | undefined;
  await s.e.sync({});
  await second;
  await s.idle();
  assert.equal(s.e.view().settled, true);
  assert.equal(card(s.e).checking, false);
  assert.equal(await s.e.step(), Infinity);
});

test('a transaction that never lands is given up in time', async () => {
  const chain = new FakeChain(); chain.looks = 1e9;
  const { e, clock } = await setup({ chain, pays: [1000] });
  assert.equal(e.view().receipts[0].state, 'offline');
  assert.ok(clock.t >= 25_000 && clock.t < 40_000, String(clock.t));
});

test('settled while a freeze is on its way, and its answer is lost: nothing is asked any more', async () => {
  let down = false;
  const vibed = broken({ simulatePurchase: () => (down = true, 'after'), transactions: () => (down ? 'before' : undefined) });
  const s = await setup({ vibed });
  await s.e.act(s.who[0], { do: 'shop', merchant: 'Bar', cents: 900 });
  s.clock.t += 100_000;
  vibed.freeze = async () => { await s.e.act(s.who[1], { do: 'settle' }); throw net(); };
  await s.e.act(s.who[0], freeze(s.e, true));
  assert.equal(s.e.view().settled, true);
  assert.equal(card(s.e).checking, false);
  await s.idle();
  assert.equal(await s.e.step(), Infinity);
});

// ---- a sandbox without room, and a card that is gone

const FULL = () => new VibedError(400, 'BAD_REQUEST', 'The sandbox holds up to 50 open cards. Close some or reset.');

test('no room for another card: this one card goes on with the stand-in, also after a restart', async () => {
  const vibed = broken({ simulatePaid: FULL });
  const s = await setup({ vibed });
  let e = s.e;
  assert.equal(e.view().engine, 'local');
  assert.equal(card(e).status, 'active');
  assert.equal(e.view().pot, 31810);
  assert.equal(cards(vibed).length, 0, 'nothing was made at the real service');
  await e.act(s.who[0], { do: 'shop', merchant: 'Bar', cents: 4000 });
  e = s.restart();
  assert.deepEqual([e.view().engine, card(e).balance, e.view().purchases.map((p) => p.merchant)], ['local', 2000, ['Bar']]);
  const asked = { ...vibed.calls };
  await e.act(s.who[0], { do: 'load', cents: 6000 });
  await s.idle(e);
  assert.equal(card(e).balance, 6000);
  await e.act(s.who[1], freeze(e, true));
  await e.act(s.who[0], { do: 'shop', merchant: 'Bar', cents: 500 });
  assert.equal(e.view().purchases[1].reason, 'frozen');
  const ours = Object.values(e.s.cards[0].standIn!.cards)[0], balance = ours.balance_usd;
  ours.balance_usd = 1; // a look would see this
  await e.sync(newsOf('theirs', { description: 'BAR', status: 'success', amount_usd: -5 }));
  assert.equal(card(e).balance, 6000, 'news from the real service is not about this card');
  ours.balance_usd = balance;
  await e.act(s.who[1], freeze(e, false));
  await e.act(s.who[0], { do: 'settle' });
  await s.idle(e);
  const v = e.view();
  assert.equal(v.back + v.fees + 4000 + kept(v), 40000);
  assert.deepEqual(vibed.calls, asked, 'the real service is not asked again');
});

test('"full" counts only when the payment provably still waits', async () => {
  // Said full, but the money went through: the trip stays with the real card.
  const real = broken({});
  const paid = real.simulatePaid.bind(real); let first = true;
  real.simulatePaid = async (id, k) => { const p = await paid(id, k); if (first) { first = false; throw FULL(); } return p; };
  const a = await setup({ vibed: real });
  assert.equal(a.e.view().engine, 'sandbox');
  assert.equal(cards(real).length, 1);
  assert.equal(card(a.e).balance, 6000);
  // Said full, and then no answer: no change either, and nothing is given back.
  let down = false;
  const b = await setup({ vibed: broken({ simulatePaid: () => (down = true, FULL()), payment: () => (down ? 'before' : undefined) }), pays: [20000] });
  assert.equal(b.e.view().engine, 'sandbox');
  assert.equal(card(b.e).loading, 6000);
  // Any other refusal stays what it is, before and after the payment was asked for.
  const d = await setup({ vibed: broken({ simulatePaid: () => new VibedError(400, 'BAD_REQUEST', 'Check the request body.') }), pays: [20000] });
  assert.equal(d.e.view().engine, 'sandbox');
  assert.equal(card(d.e).loading, 6000);
  const c = await setup({ vibed: broken({ payForCard: () => new VibedError(400, 'BAD_REQUEST', 'Check the request body.') }), pays: [20000] });
  assert.equal(c.e.view().engine, 'sandbox');
  assert.match(card(c.e).notice!, /back in the pot/);
});

test('the card is gone in the middle of a trip: everyone is told, and the pot goes home', async () => {
  for (const what of ['shop', 'freeze', 'load', 'news'] as const) {
    const vibed = new FakeVibed(emptyFake());
    const { e, who, idle } = await setup({ vibed });
    await e.act(who[0], { do: 'shop', merchant: 'Bar', cents: 4000 });
    vibed.state.cards = {}; vibed.state.txs = {}; // somebody has reset the sandbox
    if (what === 'load') { await e.act(who[0], { do: 'load', cents: 6000 }); await idle(); }
    else if (what === 'news') await e.sync({});
    else await assert.rejects(e.act(who[0], what === 'shop' ? { do: 'shop', merchant: 'Bar', cents: 500 } : freeze(e, true)), /card is gone/);
    await idle();
    const v = e.view();
    assert.match(v.cards[0].notice!, /card is gone/, what);
    assert.equal(v.cards[0].checking, false, what);
    assert.equal(v.members.reduce((s, m) => s + m.left, 0), v.pot, 'the lost money is not counted any more');
    assert.deepEqual([v.cards[0].can.load, v.cards[0].can.shop, v.cards[0].can.freeze, v.can.settle, v.pot], [false, false, false, true, 31810], what);
    await e.act(who[0], { do: 'settle' });
    assert.equal(e.view().back, 31810);
    assert.deepEqual([card(e).closed, card(e).lostBy, card(e).left], ['gone', undefined, 2000]);
    assert.deepEqual([e.view().members.map((m) => m.lost), card(e).owes], [[500, 500, 500, 500], 0], 'the loss is everyone\'s');
  }
});

test('a network that says we ask too much is asked less and less, and gets its chance again', async () => {
  const chain = new FakeChain(); chain.mode = 'down';
  const a = await setup({ chain, pays: [1000] });
  assert.equal(a.e.view().chain, 'off');
  assert.ok(chain.calls <= 12, `asked ${chain.calls} times in 25 seconds`);
  // Busy for some seconds, then back: the payment still goes through.
  const busy = new FakeChain();
  const b = await setup({ chain: busy, pays: [0] });
  const real = busy.prepare.bind(busy);
  busy.prepare = async (...x) => { if (b.clock.t < 8000) { busy.calls++; throw new Error('429'); } return real(...x); };
  await b.e.act(b.who[0], { do: 'pay', cents: 1000 });
  await b.idle();
  assert.equal(b.e.view().receipts[0].state, 'confirmed');
});

// ---- several cards

/** Two companions, both without a payment, and a parent who paid $200; each of them has taken a card. */
async function pair(over: Parameters<typeof setup>[0] = {}) {
  const s = await setup({ pays: [0, 0, 20000], parents: 1, card: false, ...over });
  await Promise.all([s.e.act(s.who[0], { do: 'take' }), s.e.act(s.who[1], { do: 'take' })]);
  assert.equal(s.e.view().pot, 15980);
  return s;
}

test('two fetch together more than there is: exactly one gets it, also with lost answers and a restart in between', async () => {
  for (const [name, answers] of Object.entries({ fine: {}, 'link lost': { payForCard: (n: number) => (n < 3 ? 'before' as const : undefined) }, 'payment lost': { simulatePaid: (n: number) => (n < 4 ? 'after' as const : undefined), payment: (n: number) => (n < 5 ? 'before' as const : undefined) } })) {
    for (const [cents, rest] of [[10000, 5680], [15515, 0]]) { // the second one: down to the last cent
      for (const restarted of [false, true]) {
        const s = await pair({ vibed: broken(answers) }), note = `${name}, ${cents}${restarted ? ', restarted' : ''}`;
        const taps = await Promise.allSettled([s.e.act(s.who[1], { do: 'load', cents }), s.e.act(s.who[0], { do: 'load', cents })]);
        assert.deepEqual(taps.map((r) => r.status), ['fulfilled', 'rejected'], note);
        assert.match(String((taps[1] as PromiseRejectedResult).reason), /not enough in the pot for that/);
        assert.equal(s.e.view().pot, rest, 'gone from the pot before anything was asked');
        assert.equal(Object.keys(s.vibed.state.payments).length, 0);
        let e = s.e;
        if (restarted) { await e.step(); e = s.restart(); }
        await assert.rejects(e.act(s.who[0], { do: 'load', cents }), /not enough/, 'and also while the answer is missing');
        await s.idle(e);
        assert.deepEqual(e.view().cards.map((c) => [c.balance, c.loading]), [[0, 0], [cents, 0]], note);
        assert.equal(cards(s.vibed).length, 1);
        agree(e, s.vibed, s.chain);
      }
    }
  }
});

test('the cards do not wait for each other', async () => {
  const s = await two();
  let release = () => {}; const real = s.vibed.simulatePurchase.bind(s.vibed);
  s.vibed.simulatePurchase = async (id, ...a) => { if (id === s.e.s.cards[0].cardId) await new Promise<void>((r) => { release = r; }); return real(id, ...a); };
  const slow = Engine.prototype.act.call(s.e, s.who[0], { do: 'shop', merchant: 'Lunch', cents: 6000 });
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(s.e.view().cards.map((c) => c.checking), [true, false]);
  await Engine.prototype.act.call(s.e, s.who[1], { do: 'shop', merchant: 'Boat', cents: 3000 });
  await Engine.prototype.act.call(s.e, s.who[1], { do: 'load', cents: 1000 });
  await s.idle();
  assert.deepEqual(s.e.view().cards.map((c) => c.balance), [6000, 1000]);
  release(); await slow;
  assert.deepEqual(s.e.view().purchases.map((p) => p.merchant), ['Boat', 'Lunch']);
  agree(s.e, s.vibed, s.chain);
});

test('settling waits for what is open on any card, not only on the first', async () => {
  const s = await two({ vibed: broken({ transactions: (n) => (n < 3 ? 'before' : undefined), simulatePurchase: () => 'after' }) });
  await s.e.act(s.who[1], { do: 'load', cents: 5000 });
  await assert.rejects(s.e.act(s.who[2], { do: 'settle' }), /still on its way to a card/);
  await s.idle();
  await s.e.act(s.who[1], { do: 'shop', merchant: 'Bar', cents: 5000 });
  await assert.rejects(s.e.act(s.who[2], { do: 'settle' }), /still checking/);
  await s.idle();
  await s.e.act(s.who[2], { do: 'settle' });
  assert.equal(kept(s.e.view()), 6000);
});

test('whatever goes out is on record first: a server that dies during the call still knows of it', async () => {
  const vibed = new FakeVibed(emptyFake()), chain = new FakeChain();
  const s = await setup({ vibed, chain, card: 'taken' }), saved = () => JSON.parse(s.store.json) as TripState, seen: string[] = [];
  const before = (o: any, name: string, check: (...a: any[]) => unknown) => { const real = o[name].bind(o); o[name] = (...a: any[]) => { assert.ok(check(...a), name); seen.push(name); return real(...a); }; };
  before(vibed, 'simulatePaid', () => saved().cards[0].job?.asked);
  before(vibed, 'simulatePurchase', (_id, cents) => saved().cards[0].question?.purchase?.cents === cents);
  before(vibed, 'freeze', () => saved().cards[0].question);
  before(chain, 'send', (wire) => saved().chain.some((j) => j.signed?.wire === wire));
  await s.e.act(s.who[0], { do: 'load', cents: 6000 }); await s.idle();
  await s.e.act(s.who[0], { do: 'shop', merchant: 'Bar', cents: 900 });
  await s.e.act(s.who[0], freeze(s.e, true));
  assert.deepEqual([...new Set(seen)].sort(), ['freeze', 'send', 'simulatePaid', 'simulatePurchase']);
});

test('one card never comes, the other one works on', async () => {
  let first = '';
  const vibed = new FakeVibed(emptyFake());
  const paid = vibed.simulatePaid.bind(vibed), payment = vibed.payment.bind(vibed);
  vibed.simulatePaid = async (id, k) => { first ||= id; const p = await paid(id, k); if (id === first) throw net(); return p; };
  vibed.payment = async (id) => { if (id === first) throw net(); return payment(id); };
  const s = await pair({ vibed });
  await s.e.act(s.who[0], { do: 'load', cents: 5000 });
  await s.e.act(s.who[1], { do: 'load', cents: 5000 });
  await s.idle();
  assert.deepEqual(s.e.view().cards.map((c) => [c.status, c.loading, c.balance]), [['issuing', 5000, 0], ['active', 0, 5000]]);
  assert.deepEqual(s.e.view().cards.map((c) => !!c.notice), [true, false]);
  await s.e.act(s.who[1], { do: 'shop', merchant: 'Bar', cents: 5000 });
  await s.e.act(s.who[1], { do: 'settle' });
  assert.deepEqual([lostWith(s.e.view()), s.e.view().back], [5000, 20000 - 4020 - 10300]);
});

test('a card that is gone, or a strange answer about it, closes that card only', async () => {
  for (const [what, error] of [['gone', new VibedError(404, 'CARD_NOT_FOUND', 'no')], ['strange', new TypeError('x is undefined')]] as const) {
    const s = await two();
    const real = s.vibed.card.bind(s.vibed), id = s.e.s.cards[0].cardId;
    s.vibed.card = async (x) => { if (x === id) throw error; return real(x); };
    await s.e.sync({ card_id: s.e.s.cards[1].cardId });
    assert.deepEqual(s.e.view().cards.map((c) => c.closed), [undefined, undefined], 'news about the other one');
    await s.e.sync({ card_id: id }).catch((e) => assert.equal(e, error));
    assert.deepEqual(s.e.view().cards.map((c) => [c.closed, c.left]), [['gone', 6000], [undefined, 3000]], what);
    assert.match(card(s.e).notice!, what === 'gone' ? /This card is gone/ : /do not accept/);
    assert.equal(s.e.view().notice, null);
    await s.e.act(s.who[1], { do: 'shop', merchant: 'Bar', cents: 3000 });
    await s.e.act(s.who[0], { do: 'take' }); // a new one in its place
    await s.e.act(s.who[0], { do: 'load', cents: 1000 });
    await s.idle();
    agree(s.e, s.vibed, s.chain);
    await s.e.act(s.who[2], { do: 'settle' });
    assert.deepEqual([lostWith(s.e.view()), kept(s.e.view())], [6000, 1000]);
  }
});

test('no room for the second and third card: only those are stand-ins', async () => {
  let full = false;
  const s = await setup({ vibed: broken({ simulatePaid: () => (full ? FULL() : undefined) }) });
  full = true;
  for (const i of [1, 2]) { await s.e.act(s.who[i], { do: 'take' }); await s.e.act(s.who[i], { do: 'load', cents: 3000 }); }
  await s.idle();
  full = false;
  assert.deepEqual(s.e.view().cards.map((c) => [c.standIn, c.balance]), [[false, 6000], [true, 3000], [true, 3000]]);
  assert.equal(s.e.view().engine, 'local');
  await s.e.act(s.who[0], { do: 'shop', merchant: 'Bar', cents: 6000 });
  for (const i of [1, 2]) await s.e.act(s.who[i], { do: 'shop', merchant: 'Boat', cents: 3000 });
  assert.equal(new Set(s.e.view().purchases.map((p) => p.id)).size, 3);
  assert.equal(cards(s.vibed).length, 1);
  agree(s.e, s.vibed, s.chain);
});

// ---- a lost card, a frozen card, and money that comes too late

test('a lost card: everyone sees who said so and how much it is, it is closed for good, and late news changes nothing', async () => {
  const s = await two();
  const { e, who, vibed, idle } = s, id = e.s.cards[0].cardId!;
  await vibed.simulatePurchase(id, 1000, 'Thief'); // no news of it has come yet
  await e.act(who[2], lose(e));
  let v = e.view();
  assert.deepEqual([v.cards[0].closed, v.cards[0].lostBy, v.cards[0].left, v.cards[0].checking], ['lost', who[2], 5000, false]);
  assert.deepEqual(v.entries.at(-1), { kind: 'lost', card: v.cards[0].id, cents: -5000, fee: 0 });
  assert.equal(vibed.state.cards[id].frozen, true, 'frozen at the card service first');
  const before = JSON.stringify(e.s);
  // Whatever the card service says from now on.
  vibed.state.cards[id].frozen = false; vibed.state.cards[id].balance_usd = 60; await vibed.simulatePurchase(id, 2000, 'Thief');
  await e.sync(newsOf(id, vibed.state.txs[id][0])); await e.sync({}); await idle();
  assert.equal(JSON.stringify(e.s), before);
  for (const a of [freeze(e, false), lose(e)]) await assert.rejects(e.act(who[0], a), /closed for good/);
  for (const a of [{ do: 'load', cents: 900 }, { do: 'shop', merchant: 'Bar', cents: 900 }] as const) await assert.rejects(e.act(who[0], a), /do not have a card/);
  await e.act(who[1], { do: 'shop', merchant: 'Bar', cents: 3000 });
  const pot = e.view().pot;
  await e.act(who[1], { do: 'settle' });
  await idle();
  v = e.view();
  assert.deepEqual([v.back, lostWith(v), kept(v), v.cards[0].owes], [pot, 5000, 0, 0]);
  assert.equal(s.chain!.balance.pot, 0);
  v.members.forEach((m) => assert.equal(s.chain!.balance[`member:${m.id}`], m.back));
});

test('a card can be declared lost while the card service is silent, and what it says afterwards does not count', async () => {
  let down = false;
  const all = () => (down ? 'before' as const : undefined);
  const s = await setup({ vibed: broken({ freeze: all, card: all, transactions: all }) });
  down = true;
  await s.e.act(s.who[1], lose(s.e));
  assert.deepEqual([card(s.e).closed, card(s.e).left, card(s.e).checking], ['lost', 6000, false]);
  down = false;
  const before = JSON.stringify(s.e.s.ledger);
  await s.idle(); await s.e.sync({}); await s.ring(); // by now it is frozen there too
  assert.deepEqual([JSON.stringify(s.e.s.ledger), cards(s.vibed)[0].frozen, card(s.e).notice], [before, true, null]);
  assert.equal(await s.e.step(), Infinity);
});

test('a lost card is frozen at the card service too, however long that takes, also after a restart and after settling', async () => {
  let silent = true;
  const vibed = broken({ freeze: () => (silent ? 'before' : undefined) });
  const s = await setup({ vibed }), theirs = () => cards(vibed)[0].frozen;
  await s.e.act(s.who[1], lose(s.e));
  assert.deepEqual([card(s.e).closed, theirs()], ['lost', false]);
  assert.match(card(s.e).notice!, /has not confirmed/, 'and everyone is told so');
  await s.e.act(s.who[0], { do: 'settle' });
  await s.idle();
  for (let i = 0; i < 3; i++) await s.ring();
  assert.equal(theirs(), false);
  assert.match(card(s.e).notice!, /has not confirmed/, 'still so after settling');
  const calls = vibed.calls.freeze;
  assert.ok(calls >= 2 && calls < 12, `${calls} tries: again and again, but not in a hurry`);
  await s.e.step();
  assert.equal(vibed.calls.freeze, calls, 'only when it is time');
  silent = false;
  const again = s.restart(), before = again.view();
  await s.idle(again); await s.ring(again);
  assert.equal(theirs(), true);
  assert.equal(card(again).notice, null);
  assert.deepEqual([again.view().pot, again.view().members.map((m) => m.back)], [before.pot, before.members.map((m) => m.back)]);
  const done = vibed.calls.freeze;
  await s.ring(again);
  assert.equal(vibed.calls.freeze, done, 'once is enough');
});

test('lost after an unfreezing whose answer never came: what we have on record is no proof, it is frozen there for sure', async () => {
  let down = false;
  const vibed = broken({ freeze: (n) => (n === 2 ? 'after' : down ? 'before' : undefined), card: () => (down ? 'before' : undefined), transactions: () => (down ? 'before' : undefined) });
  const s = await setup({ vibed }), theirs = () => cards(vibed)[0].frozen;
  await s.e.act(s.who[1], freeze(s.e, true));
  down = true;
  await s.e.act(s.who[1], freeze(s.e, false));
  assert.deepEqual([card(s.e).frozen, card(s.e).checking, theirs()], [true, true, false], 'open there, frozen here');
  const tries = vibed.calls.freeze;
  s.clock.t += 10 * 60_000;
  await s.e.act(s.who[1], lose(s.e));
  assert.equal(card(s.e).closed, 'lost');
  assert.equal(vibed.calls.freeze, tries + 1, 'tried at once, whatever stands on record');
  assert.match(card(s.e).notice!, /has not confirmed/);
  down = false;
  await s.idle(); await s.ring(); await s.ring();
  assert.deepEqual([theirs(), card(s.e).notice, card(s.e).closed], [true, null, 'lost']);
});

test('a lost card: no more tries once all card work is over', async () => {
  let live = false;
  const vibed = broken({ freeze: () => 'before', simulatePurchase: () => (live ? new LiveModeError('live') : undefined) });
  const s = await two({ vibed });
  await s.e.act(s.who[0], lose(s.e));
  await s.idle(); await s.ring();
  const tries = vibed.calls.freeze;
  assert.ok(tries >= 2);
  live = true;
  await assert.rejects(s.e.act(s.who[1], { do: 'shop', merchant: 'Bar', cents: 900 }), LiveModeError);
  await s.idle();
  for (let i = 0; i < 3; i++) await s.ring();
  assert.equal(vibed.calls.freeze, tries);
  assert.deepEqual(s.e.view().cards.map((c) => [c.closed, /keep trying/.test(c.notice ?? '')]), [['lost', false], ['gone', false]]);
  assert.equal(await s.e.step(), Infinity);
});

test('somebody else froze my card because my phone is gone: whoever has it cannot unfreeze it, the others can', async () => {
  const s = await setup({ parents: 1 }), theirs = () => cards(s.vibed)[0].frozen;
  await s.e.act(s.who[1], freeze(s.e, true));
  assert.equal(offered(s.e.view(), s.who[0]).freeze, false);
  await assert.rejects(s.e.act(s.who[0], freeze(s.e, false)), { code: 'NOT_YOURS' });
  await s.e.act(s.who[0], freeze(s.e, true)); // frozen it is already: no harm, and it stays theirs to undo
  assert.deepEqual([card(s.e).frozen, card(s.e).frozenBy, theirs()], [true, s.who[1], true]);
  await s.e.act(s.who[2], freeze(s.e, false));
  assert.deepEqual([card(s.e).frozen, theirs(), offered(s.e.view(), s.who[0]).freeze], [false, false, true]);
  await s.e.act(s.who[0], freeze(s.e, true)); // frozen by oneself: that can be undone
  assert.equal(offered(s.e.view(), s.who[0]).freeze, true);
  await s.e.act(s.who[1], freeze(s.e, true));
  await s.e.act(s.who[0], freeze(s.e, false));
  assert.deepEqual([card(s.e).frozen, theirs()], [false, false]);
  cards(s.vibed)[0].frozen = true; await s.e.sync({}); // frozen by nobody of this trip
  assert.deepEqual([card(s.e).frozen, card(s.e).frozenBy], [true, undefined]);
  await s.e.act(s.who[0], freeze(s.e, false));
  assert.equal(theirs(), false);
});

test('somebody froze my card, the answer got lost, and it turns out to be frozen only later: it is still theirs to undo', async () => {
  let down = false, how: 'after' | 'before' = 'after';
  const vibed = broken({ freeze: () => (down ? how : undefined), card: () => (down ? 'before' : undefined), transactions: () => (down ? 'before' : undefined) });
  const s = await setup({ vibed });
  down = true;
  await s.e.act(s.who[1], freeze(s.e, true));
  assert.deepEqual([card(s.e).frozen, card(s.e).checking], [false, true], 'nobody knows yet');
  await assert.rejects(s.e.act(s.who[0], freeze(s.e, false)), { code: 'NOT_YOURS' });
  down = false;
  const e = s.restart();
  await s.idle(e); for (let i = 0; i < 9 && card(e).checking; i++) await s.ring(e);
  assert.deepEqual([card(e).frozen, card(e).checking, card(e).frozenBy], [true, false, s.who[1]]);
  await assert.rejects(e.act(s.who[0], freeze(e, false)), { code: 'NOT_YOURS' });
  down = true; // and the other way round: unfrozen without an answer, then frozen by nobody we know
  await e.act(s.who[1], freeze(e, false));
  down = false;
  await s.idle(e); for (let i = 0; i < 9 && card(e).checking; i++) await s.ring(e);
  assert.deepEqual([card(e).frozen, card(e).frozenBy], [false, undefined]);
  cards(vibed)[0].frozen = true; await e.sync({});
  assert.deepEqual([card(e).frozen, card(e).frozenBy], [true, undefined]);
  down = true; how = 'before'; // an unfreezing that never arrived makes nobody the one who froze it
  await e.act(s.who[1], freeze(e, false));
  down = false;
  await s.idle(e); for (let i = 0; i < 9 && card(e).checking; i++) await s.ring(e);
  assert.deepEqual([card(e).frozen, card(e).frozenBy], [true, undefined]);
});

test('a lost card that the card service never freezes: asked less and less often, and still found out within minutes', async () => {
  let no = true;
  const vibed = broken({ freeze: () => (no ? new VibedError(400, 'INVALID', 'no') : undefined) });
  const s = await setup({ vibed });
  await s.e.act(s.who[1], lose(s.e));
  await s.idle();
  const from = s.clock.t, at: number[] = [], before = vibed.calls.freeze;
  while (s.clock.t < from + 40 * 3_600_000) { const n = vibed.calls.freeze; await s.ring(); if (vibed.calls.freeze > n) at.push(s.clock.t); }
  assert.ok(vibed.calls.freeze - before < 260, `${vibed.calls.freeze - before} calls in forty hours`);
  assert.ok(at.filter((t) => t < from + 120_000).length >= 3, 'often at first');
  assert.ok(at.every((t, i) => !i || t - at[i - 1] <= 10 * 60_000 + 1000), 'and never less than every ten minutes');
  no = false;
  await s.ring(); await s.ring();
  assert.deepEqual([cards(vibed)[0].frozen, card(s.e).notice], [true, null]);
});

test('no test money left: the trip goes on at once, and says that nothing was really sent', async () => {
  const chain = new FakeChain(); chain.empty = 'bank';
  const s = await setup({ chain, pays: [0, 0], card: false }), from = s.clock.t;
  await s.e.act(s.who[1], { do: 'pay', cents: 12000 });
  await s.idle();
  const v = s.e.view();
  assert.deepEqual([v.pot, v.chain, v.receipts.map((r) => r.state)], [12000, 'off', ['offline']]);
  assert.ok(s.clock.t - from < 1000, `${s.clock.t - from} ms`);
  assert.equal(chain.sent.length, 0);
  await s.e.act(s.who[0], { do: 'settle' }); await s.idle();
  assert.equal(s.e.view().settling, false);
});

test('a network that does not know yet what was paid in: the pot is asked again, not given up', async () => {
  const chain = new FakeChain(), s = await setup({ chain, card: false });
  chain.empty = 'pot';
  await s.e.act(s.who[0], { do: 'settle' });
  await s.e.step(); s.clock.t += 1000; await s.e.step();
  assert.deepEqual(s.e.view().receipts.filter((r) => r.kind === 'back').map((r) => r.state), ['sending']);
  chain.empty = undefined;
  s.clock.t += 5000; await s.idle();
  assert.deepEqual([s.e.view().receipts.at(-1)!.state, chain.balance.pot, s.e.view().chain], ['confirmed', 0, 'devnet']);
});

test('a trip from the start page ends sooner than one that somebody made', async () => {
  const hours = async (demo: boolean) => { const { e } = await setup({ demo, pays: [0] }); return (e.endsAt - e.s.createdAt) / 3_600_000; };
  assert.deepEqual([await hours(true), await hours(false)], [4, 48]);
});

test('a lost card: a refusal or a strange answer does not stand in the way, every try has a key of its own', async () => {
  const s = await setup(), keys: string[] = [], real = s.vibed.freeze.bind(s.vibed);
  const answers = [net(), new VibedError(400, 'INVALID', 'no'), new VibedError(502, 'BAD_ANSWER', 'what?'), 'active', new VibedError(429, 'RATE_LIMITED', 'slow down')];
  s.vibed.freeze = async (id, on, key) => {
    keys.push(key);
    const what = answers.shift();
    if (what instanceof Error) throw what;
    return what ? { status: what } as never : real(id, on, key);
  };
  await s.e.act(s.who[1], lose(s.e));
  await s.idle();
  for (let i = 0; i < 8; i++) await s.ring();
  assert.equal(cards(s.vibed)[0].frozen, true);
  assert.deepEqual([keys.length, new Set(keys).size], [6, 6]);
});

test('declared lost, and settled before the card service answered: frozen it is all the same', async () => {
  for (const onRecord of [false, true]) {
    const s = await setup(), real = s.vibed.freeze.bind(s.vibed), read = s.vibed.card.bind(s.vibed);
    s.vibed.card = async () => { throw net(); };
    if (onRecord) { // spent to the last cent, frozen, and unfreezing it got no answer: open there, frozen here
      await s.e.act(s.who[0], { do: 'shop', merchant: 'Bus', cents: 6000 });
      await s.e.act(s.who[1], freeze(s.e, true));
      s.vibed.freeze = async (id, on, key) => { await real(id, on, key); throw net(); };
      await s.e.act(s.who[1], freeze(s.e, false));
      s.clock.t += 10 * 60_000;
    }
    assert.equal(card(s.e).frozen, onRecord);
    let answer = (_: Error) => {};
    s.vibed.freeze = () => new Promise((_, no) => { answer = no; });
    const waiting = s.e.act(s.who[1], lose(s.e));
    await new Promise((r) => setTimeout(r, 5));
    s.clock.t += 10 * 60_000;
    await s.e.act(s.who[0], { do: 'settle' });
    answer(net());
    await waiting;
    assert.equal(cards(s.vibed)[0].frozen, false);
    assert.match(card(s.e).notice!, /has not confirmed/);
    s.vibed.freeze = real; s.vibed.card = read;
    const before = s.e.view();
    await s.idle(); await s.ring(); await s.ring();
    assert.deepEqual([cards(s.vibed)[0].frozen, card(s.e).notice], [true, null]);
    assert.deepEqual([s.e.view().pot, s.e.view().back, s.e.view().members.map((m) => m.back)], [before.pot, before.back, before.members.map((m) => m.back)]);
  }
});

test('declared lost, and the card service says that there is no such card: nothing to freeze any more', async () => {
  const vibed = broken({ freeze: () => new VibedError(404, 'CARD_NOT_FOUND', 'no') });
  const s = await setup({ vibed });
  await s.e.act(s.who[1], lose(s.e));
  await s.idle(); await s.ring();
  assert.deepEqual([card(s.e).closed, vibed.calls.freeze], ['gone', 1]);
  assert.match(card(s.e).notice!, /This card is gone/);
});

test('news nobody knows is logged by its form, without what it says', async () => {
  const s = await setup();
  await s.e.sync({ card_id: 'secret-1', client_ref: 'TESTTRIP', transaction: { id: 'secret-2', type: 'top_up', status: 'success', amount_usd: -12.5, note: null, list: [1, 2] } });
  const said = s.logs.find((x) => x.startsWith('news'))!;
  assert.equal(said, 'news not known yet: {card_id:string,client_ref:string,transaction:{id:string,type:top_up,status:success,amount_usd:negative,note:null,list:[2]}}');
});

test('news that is not exactly what we know is looked up', async () => {
  for (const other of [{ status: undefined }, { amount_usd: 6 }, { merchant: 'Pub' }, { status: 'declined' }, { is_credit: true }, { card_id: 'another' }, {}]) {
    const s = await setup(), { id } = cards(s.vibed)[0];
    await s.e.act(s.who[0], { do: 'shop', merchant: 'Bar', cents: 500 });
    let looks = 0; const real = s.vibed.card.bind(s.vibed); s.vibed.card = async (x) => { looks++; return real(x); };
    await s.e.sync({ ...newsOf(id, s.vibed.state.txs[id][0]), ...other });
    assert.equal(looks, Object.keys(other).length ? 1 : 0, JSON.stringify(other));
  }
});

test('news about a card that is still being made leaves the other card alone', async () => {
  let hold = false;
  const vibed = broken({ payment: () => (hold ? 'before' : undefined), simulatePaid: () => (hold ? 'after' : undefined) }), s = await setup({ vibed });
  await s.e.act(s.who[1], { do: 'take' }); hold = true; await s.e.act(s.who[1], { do: 'load', cents: 3000 });
  for (let i = 0; i < 4; i++) { await s.e.step(); s.clock.t += 500; }
  assert.equal(s.e.s.cards[1].cardId, undefined, 'we do not know it yet');
  let looks = 0; const real = vibed.card.bind(vibed); vibed.card = async (x) => { looks++; return real(x); };
  await s.e.sync(newsOf('new-card', { description: 'Top-up', amount_usd: 30, status: 'success' }));
  assert.deepEqual([looks, card(s.e).checking, card(s.e).can.shop], [0, false, true]);
  hold = false; await s.idle();
  assert.deepEqual([card(s.e, 1).balance, s.e.s.cards[1].heard?.length], [3000, 1], 'and that load has had its news');
  looks = 0; await s.e.sync(newsOf('a-stranger', { description: 'BAR', amount_usd: -5, status: 'success' }));
  assert.equal(looks, 2, 'with no card in the making, unknown news is looked up as before');
});

test('two cards in the making: news about the first load of one is not taken for that of the other', async () => {
  const vibed = broken({ payment: () => 'before', simulatePaid: () => 'after' }), s = await setup({ vibed, card: false });
  for (const [i, cents] of [[0, 2000], [1, 3000]]) { await s.e.act(s.who[i], { do: 'take' }); await s.e.act(s.who[i], { do: 'load', cents }); }
  for (let i = 0; i < 4; i++) { await s.e.step(); s.clock.t += 500; }
  const heard = () => s.e.s.cards.map((w) => w.heard?.length ?? 0), top = (amount_usd: number) => newsOf('new-card', { description: 'Top-up', amount_usd, status: 'success' });
  await s.e.sync(top(30));
  assert.deepEqual(heard(), [0, 1]);
  await s.e.sync(top(20));
  assert.deepEqual(heard(), [1, 1]);
});

test('two payments nobody here has made, alike: both are found', async () => {
  const s = await setup(), { id } = cards(s.vibed)[0];
  for (const n of [1, 2]) {
    await s.e.sync(newsOf(id, (await s.vibed.simulatePurchase(id, 700, 'Tram')).transaction));
    assert.equal(s.e.view().purchases.length, n);
  }
  agree(s.e, s.vibed);
});

test('two payments alike: news about the first does not hide the second', async () => {
  const s = await setup(), { id } = cards(s.vibed)[0];
  await s.e.act(s.who[0], { do: 'shop', merchant: 'Ice cream', cents: 500 });
  await s.e.sync(newsOf(id, s.vibed.state.txs[id][0]));
  const { transaction } = await s.vibed.simulatePurchase(id, 500, 'Ice cream'); // not by us
  await s.e.sync(newsOf(id, transaction));
  assert.deepEqual(s.e.view().purchases.map((p) => p.cents), [500, 500]);
  agree(s.e, s.vibed);
  assert.equal(s.logs.filter((x) => x.startsWith('news')).length, 1);
  await s.e.sync(5); await s.e.sync(null);
});

test('news about a lost card leaves the other cards alone', async () => {
  const s = await setup({ parents: 2 });
  await s.e.act(s.who[1], { do: 'take' }); await s.e.act(s.who[1], { do: 'load', cents: 3000 }); await s.idle();
  await s.e.act(s.who[1], lose(s.e));
  const looks: string[] = [], real = s.vibed.card.bind(s.vibed);
  s.vibed.card = async (id) => { looks.push(id); return real(id); };
  const [lostOne] = Object.keys(s.vibed.state.cards);
  await s.e.sync(newsOf(lostOne, { description: 'BAR', status: 'declined', amount_usd: -5 }));
  assert.deepEqual(looks, []);
  assert.deepEqual(s.e.view().cards.map((c) => c.checking), [false, false]);
});

test('an answer without the list of payments counts as no answer', async () => {
  const s = await setup(); let blank = true;
  const real = s.vibed.transactions.bind(s.vibed);
  s.vibed.transactions = async (id) => (blank ? undefined as never : real(id));
  await s.e.sync({});
  assert.equal(card(s.e).checking, true);
  await s.e.act(s.who[0], { do: 'pay', cents: 1000 });
  await s.idle(); await s.ring();
  assert.equal(card(s.e).checking, true, 'and it is asked again');
  blank = false;
  await s.ring(); await s.ring();
  assert.equal(card(s.e).checking, false);
});

test('lost while money for it is still open: it waits a while, and then that is lost too, whether it arrives or not', async () => {
  const s = await setup({ vibed: later() });
  await s.e.act(s.who[0], { do: 'load', cents: 9000 });
  await s.e.step();
  await assert.rejects(s.e.act(s.who[1], lose(s.e)), /still on its way to a card/);
  await s.idle();
  await s.e.act(s.who[1], lose(s.e));
  assert.deepEqual([card(s.e).closed, card(s.e).left, s.e.view().pot], ['lost', 9000, 31810 - 3090]);
  const before = JSON.stringify(s.e.s);
  await s.ring(); await s.e.sync({}); await s.idle();
  assert.equal(JSON.stringify(s.e.s), before);
  await s.e.act(s.who[1], { do: 'settle' });
  assert.deepEqual([lostWith(s.e.view()), s.e.view().back], [9000, 28720]);
});

test('money on a frozen card holds up settling: unfreeze it, or say that it is lost', async () => {
  for (const way of ['unfreeze', 'lose'] as const) {
    const s = await two({ pays: [10000, 10000, 10000, 10000] });
    await s.e.act(s.who[3], freeze(s.e, true));
    const pot = s.e.view().pot;
    await assert.rejects(s.e.act(s.who[1], { do: 'settle' }), /money on a frozen card/);
    assert.deepEqual([s.e.view().settled, s.e.view().can.settle, s.e.view().pot], [false, false, pot]);
    await s.e.act(s.who[3], way === 'lose' ? lose(s.e) : freeze(s.e, false));
    await s.e.act(s.who[1], { do: 'settle' });
    await s.idle();
    const v = s.e.view();
    assert.deepEqual(v.members.map((m) => m.keeps), way === 'lose' ? [0, 3000, 0, 0] : [6000, 3000, 0, 0]);
    assert.deepEqual(v.members.map((m) => m.lost), way === 'lose' ? [1500, 1500, 1500, 1500] : [0, 0, 0, 0], way);
    assert.equal(v.back, pot);
    agree(s.e, s.vibed, s.chain);
  }
});

test('later money that never comes: after a while the trip is settled without it, and it is everyone\'s loss', async () => {
  const s = await setup({ vibed: later(), pays: [10000, 10000, 10000, 10000] });
  await s.e.act(s.who[0], { do: 'load', cents: 14000 });
  await s.e.step();
  await assert.rejects(s.e.act(s.who[1], { do: 'settle' }), /still on its way to a card/);
  await s.idle();
  await s.e.act(s.who[1], { do: 'settle' });
  const v = s.e.view();
  assert.deepEqual(v.members.map((m) => [m.keeps, m.lost]), [[6000, 2000], [0, 2000], [0, 2000], [0, 2000]]);
  assert.ok(v.members.every((m) => Math.abs(m.back + m.keeps - v.members[1].back) <= 1), 'the holder bears no more than the others');
  await s.ring();
  assert.deepEqual(s.e.view(), { ...v, receipts: s.e.view().receipts, settling: false }, 'also when it is there one day');
});

test('closed while a freeze is on its way: its answer changes nothing any more', async () => {
  const s = await setup(), real = s.vibed.freeze.bind(s.vibed);
  await s.e.act(s.who[0], { do: 'load', cents: 9000 });
  s.vibed.freeze = async (...a) => { const answer = await real(...a); s.vibed.state.cards = {}; await s.e.step(); assert.equal(card(s.e).closed, 'gone'); return answer; };
  await s.e.act(s.who[1], freeze(s.e, true));
  assert.deepEqual([card(s.e).closed, card(s.e).frozen, card(s.e).frozenBy], ['gone', false, undefined]);
});

// ---- the two links

test('the key makes a companion; without it one only pays in, and a wrong one is said to be wrong', async () => {
  const { e, key } = await setup({ pays: [] });
  assert.match(key, /^[0-9a-f]{48}$/);
  const parent = await e.join('Parent'), teacher = await e.join('Teacher', key);
  assert.deepEqual([parent.goes, 'key' in parent, teacher.goes, teacher.key], [false, false, true, key]);
  assert.deepEqual(e.view().members.map((m) => m.goes), [false, true]);
  for (const wrong of ['', 'x', key.slice(1), key.toUpperCase() + ' ', 5, {}, [key], true]) await assert.rejects(e.join('Mallory', wrong), (x: any) => x.code === 'BAD_KEY' && !JSON.stringify([x.message, x]).includes(key));
  assert.equal(e.view().members.length, 2, 'nobody has joined with a wrong one');
});

test('nothing that is told or saved during a whole trip contains the key', async () => {
  const s = await two({ parents: 2 });
  const heard: string[] = [], tell = s.deps.changed, save = s.deps.save;
  s.deps.changed = (v) => { heard.push(JSON.stringify(v)); return tell(v); };
  s.deps.save = (x) => { heard.push(JSON.stringify(x)); return save(x); };
  heard.push(JSON.stringify(await s.e.join('Late parent')), JSON.stringify(s.e.s), JSON.stringify(s.e.view()), JSON.stringify(s.vibed.state), JSON.stringify(s.chain!.sent), ...s.logs);
  for (const a of [{ do: 'pay', cents: 1000 }, { do: 'load', cents: 7000 }, { do: 'shop', merchant: 'Bar', cents: 500 }, { do: 'settle' }] as const) { await s.e.act(s.who[0], a); await s.idle(); heard.push(JSON.stringify(s.e.view())); }
  for (const a of [{ do: 'take' }, { do: 'settle' }, { do: 'freeze', card: s.key, on: true }] as Action[]) await s.e.act(s.who[2], a).catch((e) => heard.push(e.message));
  assert.ok(heard.length > 20 && heard.every((x) => !x.includes(s.key)));
  assert.ok(!JSON.stringify(s.e.view()).includes(s.e.s.key), 'and its hash stays here');
});

// ---- limits

test('one payment at a time per person, and nobody\'s taps keep the others from anything', async () => {
  const { e, who, idle } = await setup({ pays: [12000, 0], parents: 1, card: false });
  await e.act(who[1], { do: 'pay', cents: 1000 });
  await assert.rejects(e.act(who[1], { do: 'pay', cents: 1000 }), /last payment is still on its way/);
  await e.act(who[0], { do: 'pay', cents: 1000 });
  await idle();
  assert.deepEqual(e.view().members.map((m) => m.paid), [13000, 1000]);
  await assert.rejects(async () => { for (let i = 0; i < 60; i++) await e.act(who[1], { do: 'take' }).catch((x) => { if (x.code !== 'NOT_COMPANION') throw x; }); }, /a lot at once/);
  await e.act(who[0], { do: 'take' });
});

test('twenty payments per person', async () => {
  const { e, who, idle, clock } = await setup({ chain: null, pays: [0] });
  for (let i = 0; i < 20; i++) { await e.act(who[0], { do: 'pay', cents: 100 }); await idle(); clock.t += 1000; }
  assert.equal(offered(e.view(), who[0]).pay, false);
  await assert.rejects(e.act(who[0], { do: 'pay', cents: 100 }), /At most 20 payments/);
  assert.equal(e.view().pot, 2000);
});

// ---- forty people, and example families

const FORTY = [0, 0, ...Array.from({ length: 38 }, (_, i) => 5000 + 100 * (i % 7))];

test('forty people: refunds go out in packets, and one that fails holds up nobody', async () => {
  const chain = new FakeChain();
  const s = await setup({ chain, pays: FORTY, parents: 38, card: false });
  const { e, who, vibed, clock, idle } = s;
  assert.ok(e.view().receipts.every((r) => r.state === 'confirmed'), 'all forty payments');
  await assert.rejects(e.join('One more'), /at most 40/);
  for (const [i, cents] of [54000, 64800].entries()) {
    await e.act(who[i], { do: 'take' });
    await e.act(who[i], { do: 'load', cents });
    await idle();
    await e.act(who[i], { do: 'shop', merchant: 'Shop', cents });
  }
  agree(e, vibed, chain);
  const pot = e.view().pot;
  // The second of four never goes through.
  chain.refuses = (moves) => moves.length > 1 && moves.some((m) => m.to === `member:${who[15]}`);
  chain.looks = 3;
  const began = clock.t;
  await e.act(who[0], { do: 'settle' });
  const back = () => e.view().receipts.filter((r) => r.kind === 'back');
  assert.deepEqual(back().map((r) => r.members!.length), [10, 10, 10, 8]);
  assert.equal(back().reduce((a, r) => a + r.cents, 0), pot);
  while (back().filter((r) => r.state === 'confirmed').length < 3) { assert.ok(clock.t - began < 5000, 'the other three do not wait for it'); await e.step(); clock.t += 400; }
  assert.deepEqual(back().map((r) => r.state), ['confirmed', 'sending', 'confirmed', 'confirmed']);
  assert.equal(e.view().settling, true);
  // It keeps its own time, also over a restart, and only it is said to be missing.
  const again = s.restart();
  await idle(again);
  const v = again.view(), refunds = v.receipts.filter((r) => r.kind === 'back');
  assert.deepEqual(refunds.map((r) => [r.state, !!r.signature]), [['confirmed', true], ['offline', false], ['confirmed', true], ['confirmed', true]]);
  assert.ok(clock.t - began >= 25_000 && clock.t - began < 60_000, String(clock.t - began));
  assert.deepEqual([v.settling, v.chain], [false, 'devnet']);
  v.members.forEach((m) => assert.equal(chain.balance[`member:${m.id}`] ?? 0, refunds[1].members!.includes(m.id) ? 0 : m.back));
  assert.equal(chain.balance.pot, refunds[1].cents, 'its money is still in the pot there, to the cent');
  assert.equal(v.members.reduce((a, m) => a + m.back, 0), pot, 'nobody is told less because of it');
});

test('the time of a refund begins with its first try, not when it was queued', async () => {
  const chain = new FakeChain();
  const s = await setup({ chain, pays: [5000, ...Array(14).fill(1000)] });
  await s.e.act(s.who[0], { do: 'settle' });
  s.clock.t += 60_000; // the server was away
  chain.mode = 'send-fails-once';
  await s.idle(s.restart());
  assert.equal(chain.balance.pot, 0);
});

test('at most eight payments go out side by side', async () => {
  const chain = new FakeChain();
  const s = await setup({ chain, pays: FORTY.map(() => 0), parents: 38, card: false });
  let now = 0, most = 0; const real = chain.prepare.bind(chain);
  chain.prepare = async (...a) => { most = Math.max(most, ++now); await new Promise((r) => setImmediate(r)); try { return await real(...a); } finally { now--; } };
  await Promise.all(s.who.map((x) => Engine.prototype.act.call(s.e, x, { do: 'pay', cents: 1000 })));
  await s.idle();
  assert.deepEqual([most, s.e.view().pot, chain.balance.pot], [8, 40000, 40000]);
});

test('example families: in every sum like anyone else, but one transfer in and one out', async () => {
  const s = await setup({ demo: true, pays: [0, 6000], parents: 1, card: false });
  const { e, who, chain, vibed, idle } = s, before = chain!.sent.length;
  await e.join('emil');
  for (const a of [{ families: 38, cents: 6000 }, { families: 0, cents: 6000 }, { families: 1.5, cents: 6000 }, { families: 'x', cents: 6000 }]) await assert.rejects(e.act(who[0], { do: 'seed', ...a } as any), /at most 40/);
  for (const cents of [99, 50_001, 1.5]) await assert.rejects(e.act(who[0], { do: 'seed', families: 5, cents }), /Chip in|At most/);
  assert.equal(e.view().members.length, 3, 'and nobody was added');
  await e.act(who[0], { do: 'seed', families: 24, cents: 6000 });
  await assert.rejects(e.act(who[0], { do: 'seed', families: 2, cents: 6000 }), /here already/);
  await idle();
  let v = e.view();
  const examples = v.members.filter((m) => m.example);
  assert.deepEqual([examples.length, v.pot, v.members[1].example, new Set(v.members.map((m) => m.name)).size], [24, 25 * 6000, undefined, 27]);
  assert.ok(examples.every((m) => m.paid === 6000 && !m.goes && FIRST_NAMES.includes(m.name) && m.name !== 'Emil'));
  assert.equal(chain!.sent.length, before + 1);
  assert.deepEqual(v.entries, [{ kind: 'in', cents: 150000, fee: 0, people: 25, each: 6000 }]);
  await e.act(who[0], { do: 'take' });
  await e.act(who[0], { do: 'load', cents: 54000 });
  await idle();
  await e.act(who[0], { do: 'shop', merchant: 'Lunch', cents: 54000 });
  const sent = chain!.sent.length;
  await e.act(who[0], { do: 'settle' });
  await idle();
  v = e.view();
  assert.deepEqual(chain!.sent.slice(sent).map((x) => x.moves.map((m) => m.to)), [[`member:${who[1]}`], ['bank']]);
  assert.equal(v.receipts.at(-1)!.cents, v.members.filter((m) => m.example).reduce((a, m) => a + m.back, 0));
  assert.ok(Math.max(...v.members.filter((m) => m.paid).map((m) => m.back)) - Math.min(...v.members.filter((m) => m.paid).map((m) => m.back)) <= 1);
  assert.equal(chain!.balance.pot, 0);
  agree(e, vibed, chain);
  const own = await setup();
  await assert.rejects(own.e.act(own.who[0], { do: 'seed', families: 2, cents: 6000 }), /Only the trip of the demo/);
});

test('somebody who joins with the name of an example family gets it, and the family takes one that is free', async () => {
  const { e, who } = await setup({ demo: true, pays: [0], card: false }); await e.act(who[0], { do: 'seed', families: 24, cents: 6000 });
  const names = () => e.view().members.map((m) => m.name), before = e.view().members.find((m) => m.name === 'Mark')!, all = names(); assert.ok(before.example);
  const me = await e.join('mark'), now = e.view().members; assert.equal(now.find((m) => m.id === me.member)!.name, 'mark'); assert.equal(now.find((m) => m.id === me.member)!.example, undefined);
  const other = now.find((m) => m.id === before.id)!; assert.ok(FIRST_NAMES.includes(other.name) && !all.includes(other.name), other.name); assert.deepEqual({ ...other, name: 'Mark' }, before, 'nothing else of it changes');
  await assert.rejects(e.join('MARK'), /nickname is taken/); assert.equal(e.view().members.length, 26);
  for (let i = 0; names().length < MAX_MEMBERS; i++) await e.join(FIRST_NAMES[i + 1]); assert.equal(new Set(names().map((n) => n.toLowerCase())).size, MAX_MEMBERS, 'also in a full trip everybody has a name of their own');
  const full = names(); await assert.rejects(e.join('Aylin'), /at most 40|taken/); assert.deepEqual(names(), full, 'who cannot join takes no name away');
  assert.ok(new Set(FIRST_NAMES.map((n) => n.toLowerCase())).size === FIRST_NAMES.length && FIRST_NAMES.length >= MAX_MEMBERS);
});

// ---- all of it at random

test('random trips with several cards, lost answers and restarts: everything still adds up', async () => {
  let seed = 11;
  const rnd = (n: number) => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) % n; };
  const seen: Record<string, number> = {}, saw = (what: string) => { seen[what] = (seen[what] ?? 0) + 1; };
  for (let t = 0; t < 150; t++) {
    let bad = 0; // percent
    const flaky = () => { const x = rnd(100); if (x >= bad) return undefined; saw('answers lost'); return x % 2 ? 'before' as const : 'after' as const; };
    const vibed = broken({ payForCard: flaky, payForLoad: flaky, payment: flaky, card: flaky, transactions: flaky, freeze: flaky, simulatePaid: flaky, simulateActivate: flaky, simulatePurchase: flaky });
    const s = await setup({ vibed, card: false, pays: Array.from({ length: 2 + rnd(5) }, (_, i) => (i && !rnd(4) ? 0 : 5000 + rnd(30000))), parents: rnd(2), everyonePays: !rnd(4) });
    bad = rnd(3) * 12;
    let e = s.e;
    for (let i = 0; i < 25; i++) {
      s.clock.t += rnd(4000);
      const some = () => { const c = e.view().cards; return c.length ? c[rnd(c.length)].id : 'none'; };
      const batch = Array.from({ length: 1 + rnd(3) }, (): [string, Action] => [s.who[rnd(s.who.length)], [
        { do: 'take' }, { do: 'load', cents: 100 + rnd(9000) }, { do: 'load', cents: 100 + rnd(30000) }, { do: 'shop', merchant: `Shop ${i}`, cents: 50 + rnd(6000) }, { do: 'shop', merchant: `Shop ${i}`, cents: 50 + rnd(6000) },
        { do: 'freeze', card: some(), on: !rnd(3) }, { do: 'pay', cents: 100 + rnd(4000) }, { do: 'lose', card: some() },
      ][rnd(12) ? rnd(7) : 7] as Action]);
      await Promise.all(batch.map(async ([who, a]) => { try { await Engine.prototype.act.call(e, who, a); saw(a.do); } catch (x: any) { assert.ok(x.code, String(x)); saw(x.code); } }));
      if (!rnd(3)) await e.step();
      if (!rnd(4)) await s.idle(e);
      if (!rnd(6)) { e = new Engine(JSON.parse(s.store.json) as TripState, s.deps); saw('restarts'); }
      const v = e.view();
      assert.equal(v.entries.reduce((a, x) => a + x.cents + x.fee, 0), v.pot);
      assert.equal(s.told.json, JSON.stringify(v), 'told');
      assert.ok(v.pot >= 0 && v.members.every((m) => m.left >= 0 && m.back >= 0));
      assert.equal(v.members.reduce((a, m) => a + m.back, 0), v.pot + v.cards.filter((c) => c.status === 'taken').length * CARD_PRICE);
    }
    bad = 0;
    await s.idle(e); await e.sync({}); await s.idle(e);
    while (s.clock.alarm < s.clock.t + 3_600_000) await s.ring(e); // what is asked now and then
    assert.ok(e.view().cards.every((c) => c.closed || (!c.checking && !c.loading)), 'all of it has come to its end');
    agree(e, vibed, s.chain);
    if (e.view().cards.length > 1) saw('several cards');
    if (!e.view().members.some((m) => m.paid)) continue;
    for (const c of e.view().cards) if (c.frozen && !c.closed && c.left) await e.act(mayUnfreeze(c, s.who[0]) ? s.who[0] : c.frozenBy!, { do: 'freeze', card: c.id, on: false });
    const { pot, cards: open } = e.view(), taken = open.filter((c) => c.status === 'taken').length * CARD_PRICE;
    await e.act(s.who[0], { do: 'settle' });
    await s.idle(e);
    const v = e.view();
    assert.equal(v.back, pot + taken);
    assert.equal(s.chain!.balance.pot, 0);
    v.members.forEach((m) => assert.equal(s.chain!.balance[`member:${m.id}`] ?? 0, m.back));
    assert.equal(kept(v), v.cards.reduce((a, c) => a + (c.closed ? 0 : c.balance), 0));
  }
  for (const what of ['answers lost', 'restarts', 'several cards', 'take', 'load', 'shop', 'freeze', 'lose', 'pay', 'POOR', 'CHECKING', 'LOADING', 'NOT_COMPANION', 'FROZEN']) assert.ok(seen[what] > 10, `${what}: ${JSON.stringify(seen)}`);
});

// ---- a key of one's own: the phone signs what it pays in

/** A trip with one companion and a family whose phone has a key of its own. */
async function withKey(chain = new FakeChain()) {
  const s = await setup({ chain, pays: [10000], card: false }), j = await s.e.join('Kim', undefined, 'KimsPhone'), pay = () => s.e.act(j.member, { do: 'pay', cents: 9000 });
  const asked = () => s.e.view().receipts.find((r) => r.members?.[0] === j.member && r.toSign);
  /** Works on until the phone is asked, as the driver does it. */
  const untilAsked = async () => { for (let i = 0; i < 5 && !asked(); i++) await s.e.step(); return asked()!; };
  return { ...s, chain, kim: j.member, pay, asked, untilAsked, sign: (r: { id: string; toSign?: string }, by = 'KimsPhone') => s.e.act(j.member, { do: 'sign', receipt: r.id, signature: `${by}: ${r.toSign}` }) };
}

test('a phone with a key of its own signs its payment, and gets its money back to its own address', async () => {
  const { e, chain, kim, who, pay, untilAsked, sign, idle } = await withKey();
  await pay(); const r = await untilAsked();
  assert.equal(chain.sent.length, 1, 'only the first payment is out'); assert.equal(e.view().pot, 10000);
  await assert.rejects(sign(r, 'SomebodyElse'), /does not fit/); await assert.rejects(e.act(who[0], { do: 'sign', receipt: r.id, signature: `KimsPhone: ${r.toSign}` }), /nothing to sign/);
  await sign(r); await assert.rejects(sign(r), /nothing to sign/); await idle();
  const done = e.view().receipts.find((x) => x.id === r.id)!; assert.deepEqual([done.state, done.own, done.toSign], ['confirmed', true, undefined]);
  assert.deepEqual(chain.sent.at(-1)!.moves.map((m) => [m.from, m.to]), [['bank', 'KimsPhone'], ['KimsPhone', 'pot']]);
  await e.act(who[0], { do: 'settle' }); await idle();
  const back = e.view().members.find((m) => m.id === kim)!.back; assert.ok(back > 0); assert.equal(chain.balance.KimsPhone, back);
});

test('a phone that does not sign holds nothing up: the demo pays as for everyone else', async () => {
  const { e, chain, kim, who, clock, pay, untilAsked, idle } = await withKey();
  const t0 = clock.t; await pay(); const r = await untilAsked(); await idle();
  const done = e.view().receipts.find((x) => x.id === r.id)!; assert.deepEqual([done.state, done.own, done.toSign], ['confirmed', undefined, undefined]); assert.ok(clock.t - t0 >= 15_000 && clock.t - t0 < 20_000, String(clock.t - t0));
  await assert.rejects(e.act(kim, { do: 'sign', receipt: r.id, signature: `KimsPhone: ${r.toSign}` }), /nothing to sign/);
  await e.act(who[0], { do: 'settle' }); await idle();
  assert.equal(chain.balance.KimsPhone, undefined, 'nothing goes to an address that was never opened'); assert.ok(chain.balance[`member:${kim}`] > 0);
});

test('a restart while the phone is asked changes nothing', async () => {
  const { chain, pay, untilAsked, restart, kim, idle } = await withKey();
  await pay(); const r = await untilAsked(), again = restart();
  await again.act(kim, { do: 'sign', receipt: r.id, signature: `KimsPhone: ${r.toSign}` }); await idle(again);
  assert.equal(again.view().receipts.find((x) => x.id === r.id)!.own, true); assert.equal(chain.balance.pot, 19000);
});

test('at most six people per trip pay in with a key of their own, whoever comes first, and none without the network', async () => {
  const s = await setup({ pays: [0], card: false }), all: Awaited<ReturnType<Engine['join']>>[] = []; for (let i = 0; i < 9; i++) all.push(await s.e.join(`F${i}`, undefined, `Phone${i}`));
  const asked = () => s.e.view().receipts.filter((r) => r.toSign);
  for (const j of all.slice(2)) { await s.e.act(j.member, { do: 'pay', cents: 1000 }); for (let i = 0; i < 3 && !asked().length; i++) await s.e.step(); for (const r of asked()) await s.e.act(r.members![0], { do: 'sign', receipt: r.id, signature: `Phone${all.findIndex((x) => x.member === r.members![0])}: ${r.toSign}` }); await s.idle(); }
  const own = s.e.view().receipts.filter((r) => r.own).map((r) => all.findIndex((x) => x.member === r.members![0])); assert.deepEqual(own, [2, 3, 4, 5, 6, 7], 'the first two never pay in and take nobody\'s place'); assert.ok(s.e.view().receipts.every((r) => r.state === 'confirmed'));
  const off = await setup({ chain: null, pays: [0] }), j = await off.e.join('Kim', undefined, 'KimsPhone'); await off.e.act(j.member, { do: 'pay', cents: 5000 }); await off.idle(); assert.equal(off.e.view().receipts.at(-1)!.state, 'offline');
});

/** Paid from the address the demo keeps, on the network, once, and the trip is still on it. */
function paidWithoutKey(s: Awaited<ReturnType<typeof withKey>>, id: string, e = s.e) {
  const r = e.view().receipts.find((x) => x.id === id)!; assert.deepEqual([r.state, r.own, r.toSign, e.view().chain, e.view().pot], ['confirmed', undefined, undefined, 'devnet', 19000]);
  assert.equal(s.chain.balance.pot, 19000, 'once'); assert.equal(s.chain.balance.KimsPhone ?? 0, 0);
}

test('a key that is trouble costs the trip nothing: refused, not to be prepared, or refused by the network after it was signed', async () => {
  { const s = await withKey(), prepare = s.chain.prepare.bind(s.chain); s.chain.prepare = async (...a) => { if (Object.keys(a[4] ?? {}).length) throw new Error('two signers with one address'); return prepare(...a); };
    await s.pay(); await s.idle(); paidWithoutKey(s, s.e.view().receipts.at(-1)!.id); }
  { const s = await withKey(), prepare = s.chain.prepare.bind(s.chain); s.chain.prepare = async (...a) => { if (Object.keys(a[4] ?? {}).length) throw Object.assign(new Error('low'), { noRoom: true }); return prepare(...a); };
    const t0 = s.clock.t; await s.pay(); await s.idle(); paidWithoutKey(s, s.e.view().receipts.at(-1)!.id); assert.ok(s.clock.t - t0 < 3000, 'at once');
    s.chain.prepare = prepare; await s.pay(); await s.sign(await s.untilAsked()); await s.idle(); assert.equal(s.e.view().receipts.at(-1)!.own, true, 'and with money there again it is asked again'); }
  { const s = await withKey(); s.chain.fails = (m) => m.some((x) => x.from === 'KimsPhone' as Move['from']); await s.pay(); const r = await s.untilAsked(); await s.sign(r); await s.idle(); paidWithoutKey(s, r.id); }
  { const s = await withKey(); s.chain.refuses = (m) => m.some((x) => x.from === 'KimsPhone' as Move['from']); await s.pay(); const r = await s.untilAsked(); await s.sign(r); await s.idle(); paidWithoutKey(s, r.id); }
});

test('a key that was not used in the end gives its place to somebody else', async () => {
  const s = await withKey(), wallet = () => s.e.s.wallets![s.kim]; await s.pay(); await s.untilAsked(); assert.equal(wallet().counts, true); await s.idle(); assert.deepEqual([wallet().counts, wallet().silent], [undefined, true]);
});

test('the page is told whose key the next payment will use: exactly when it will', async () => {
  const s = await withKey(), told = () => !!s.e.view().members.find((m) => m.id === s.kim)!.wallet; assert.equal(told(), true);
  await s.pay(); await s.untilAsked(); await s.idle(); assert.equal(s.e.s.wallets![s.kim].silent, true); assert.equal(told(), false, 'it stayed silent, so the demo pays from now on');
  const t = await withKey(); t.e.s.chainOff = true; assert.equal(!!t.e.view().members.find((m) => m.id === t.kim)!.wallet, false, 'without the network there are no wallets');
  for (const m of s.e.view().members) if (m.id !== s.kim) assert.equal(m.wallet, undefined, m.name);
});

test('the place of a key that was used stays taken, and one that was given back goes to the seventh', async () => {
  { const s = await withKey(), wallet = () => s.e.s.wallets![s.kim]; await s.pay(); await s.sign(await s.untilAsked()); await s.idle(); await s.e.act(s.kim, { do: 'pay', cents: 1000 }); await s.untilAsked(); await s.idle(); assert.deepEqual([wallet().used, wallet().counts, wallet().silent], [true, true, true]); }
  const s = await setup({ pays: [0], card: false }), all: Awaited<ReturnType<Engine['join']>>[] = []; for (let i = 0; i < 7; i++) all.push(await s.e.join(`F${i}`, undefined, `Phone${i}`));
  const asked = () => s.e.view().receipts.find((r) => r.toSign);
  for (const [i, j] of all.entries()) { await s.e.act(j.member, { do: 'pay', cents: 1000 }); for (let k = 0; k < 3 && !asked(); k++) await s.e.step(); const r = asked(); if (r && i !== 2) await s.e.act(j.member, { do: 'sign', receipt: r.id, signature: `Phone${i}: ${r.toSign}` }); await s.idle(); } // the third one stays silent
  assert.deepEqual(s.e.view().receipts.map((r) => r.own === true), [true, true, false, true, true, true, true]);
});

test('an address of the demo itself is nobody\'s phone', async () => {
  const s = await setup({ pays: [0] }); await s.e.join('A', undefined, 'addr-bank'); await s.e.join('B', undefined, 'addr-pot'); assert.deepEqual(s.e.s.wallets, {});
});

test('a signature that is still looked at when the time is up pays nothing twice', async () => {
  const s = await withKey(); await s.pay(); const r = await s.untilAsked(); let go = () => {}; s.chain.slow = new Promise((f) => { go = f; });
  const late = s.sign(r); s.clock.t += 15_000; await s.e.step(); go(); await late.catch(() => {}); await s.idle(); paidWithoutKey(s, r.id);
});

test('a restart, and then the phone stays silent', async () => {
  const s = await withKey(); await s.pay(); const r = await s.untilAsked(), again = s.restart(); s.clock.t += 15_000; await s.idle(again); paidWithoutKey(s, r.id, again);
});

test('a trip saved before there were such keys goes on as it was', async () => {
  const s = await setup({ pays: [10000], card: false }), old = JSON.parse(s.store.json) as TripState; delete old.wallets;
  const e = new Engine(old, s.deps), j = await e.join('Kim', undefined, 'KimsPhone'); delete e.s.wallets; await e.act(j.member, { do: 'pay', cents: 9000 }); await s.idle(e); await e.act(s.who[0], { do: 'settle' }); await s.idle(e);
  assert.ok(e.view().receipts.every((r) => r.state === 'confirmed'));
});

test('an address of somebody\'s own that takes nothing any more keeps nobody else from getting their money back', async () => {
  const s = await withKey(); await s.pay(); await s.sign(await s.untilAsked()); await s.idle(); s.chain.refuses = (m) => m.some((x) => x.to === 'KimsPhone' as Move['to']);
  await s.e.act(s.who[0], { do: 'settle' }); await s.idle(); const back = s.e.view().receipts.filter((r) => r.kind === 'back'); assert.deepEqual(back.map((r) => [r.members, r.state]).sort(), [[[s.who[0]], 'confirmed'], [[s.kim], 'offline']].sort());
});

test('an answer that got lost after a phone had signed: the network says what became of it, and nothing is paid twice', async () => {
  for (const restarted of [false, true]) {
    const s = await withKey(); s.chain.loses = (m) => m.some((x) => x.from === 'KimsPhone' as Move['from']); s.chain.took = () => { s.clock.t += 12_000; }; s.chain.looks = 1;
    await s.pay(); const r = await s.untilAsked(); await s.sign(r); await s.e.step(); const e = restarted ? s.restart() : s.e; await s.idle(e);
    const done = e.view().receipts.find((x) => x.id === r.id)!; assert.deepEqual([done.state, done.own, e.view().chain], ['confirmed', true, 'devnet']); assert.equal(s.chain.balance.pot, 19000, 'once'); assert.equal(s.chain.sent.length, 2);
  }
});

test('a phone that stayed silent once is not waited for again', async () => {
  const s = await withKey(); await s.pay(); await s.untilAsked(); await s.idle(); const t0 = s.clock.t; await s.e.act(s.kim, { do: 'pay', cents: 1000 }); await s.idle();
  assert.ok(s.clock.t - t0 < 3000, String(s.clock.t - t0)); assert.equal(s.e.view().receipts.at(-1)!.state, 'confirmed');
});

// ---- a bill that not everybody is part of

test('the family of an ill child is left out of the museum, before it is paid', async () => {
  const { e, who, vibed, chain, idle, restart } = await setup({ pays: [0, 15000, 15000, 15000], parents: 3 }), [adler, kim, rivera, robin] = who;
  assert.equal(e.view().cards.length, 1); await e.act(adler, { do: 'load', cents: 6000 }); await idle(); const before = e.view().members.map((m) => m.left);
  await assert.rejects(e.act(adler, { do: 'shop', merchant: 'Museum', cents: 6000, without: [kim, rivera, robin] }), /has to be part of it/); await assert.rejects(e.act(kim, { do: 'shop', merchant: 'Museum', cents: 6000, without: [rivera] }), /pay the bills/);
  await e.act(adler, { do: 'shop', merchant: 'Museum', cents: 6000, without: [rivera, rivera, 'nobody', 7 as unknown as string] }); await idle();
  for (const x of [e, restart()]) {
    const v = x.view(), at = (id: string) => v.members.findIndex((m) => m.id === id); assert.deepEqual(v.entries.filter((b) => b.without).map((b) => [b.merchant, b.cents, b.fee, b.without]), [['Museum', -6000, -180, [rivera]]]);
    assert.ok(v.members[at(rivera)].left > before[at(rivera)], 'the fee was everybody\'s until it was clear whom the bill is for'); assert.equal(v.members[at(kim)].left, before[at(kim)] - 3000 - 30); assert.equal(v.members[at(rivera)].left - v.members[at(robin)].left, 3090);
  }
  agree(e, vibed, chain); await e.act(adler, { do: 'settle' }); await idle(); agree(e, vibed, chain); const end = e.view().members; assert.equal(end[2].back - end[1].back, 3090);
});

test('who is left out stays so when the answer of the card service gets lost', async () => {
  const s = await setup({ vibed: broken({ simulatePurchase: () => 'after' }), pays: [15000, 15000] }); await s.e.act(s.who[0], { do: 'shop', merchant: 'Museum', cents: 4000, without: [s.who[1]] }); await s.idle();
  const p = s.e.view().purchases.at(-1)!; assert.deepEqual([p.merchant, p.approved, p.without], ['Museum', true, [s.who[1]]]);
});

// ---- paying in by bank card -----------------------------------------------------------

const byCard = (cents: number): Action => ({ do: 'pay', cents, by: 'card' });
/** Whatever came of it: the trip can end, and everybody gets back what is theirs. */
const ends = async (s: Awaited<ReturnType<typeof setup>>, who = s.who[0]) => { await s.idle(); assert.ok(s.e.view().can.settle, 'the trip can end'); const back = s.e.view().members.map((m) => m.back); await s.e.act(who, { do: 'settle' }); await s.idle(); assert.deepEqual([s.e.view().settled, s.e.view().settling, s.e.view().members.map((m) => m.back), s.e.view().pot], [true, false, back, 0]); };
const mine = (e: Engine, id: string, kind = 'pay') => e.view().receipts.filter((r) => r.kind === kind && r.members?.includes(id)).map((r) => [r.by, r.state, r.cents]);

test('by bank card: paid once, into the pot, and what is left goes back onto the card', async () => {
  const bank = new FakeBank(), { e, who, chain, vibed, idle } = await setup({ bank, pays: [0, 0, 5000], card: false }), [ann, ben] = who;
  assert.equal(e.view().bank, true); await e.act(ben, byCard(15000));
  assert.deepEqual([mine(e, ben), e.view().pot, offered(e.view(), ben).pay, e.view().can.settle], [[['card', 'sending', 15000]], 5000, false, false], 'nobody pays twice meanwhile, and the trip does not end without it');
  await assert.rejects(e.act(ben, { do: 'pay', cents: 100 }), /still on its way/); await assert.rejects(e.act(ann, { do: 'settle' }), /still on its way/);
  await idle(); agree(e, vibed!, chain); assert.deepEqual([mine(e, ben), e.view().pot, bank.left], [[['card', 'confirmed', 15000]], 20000, [15000]]); assert.ok(e.view().receipts.every((r) => r.toSign === undefined));
  await e.act(ann, { do: 'take' }); await e.act(ann, { do: 'load', cents: 4000 }); await idle(); await e.act(ann, { do: 'shop', merchant: 'Bus', cents: 4000 }); await idle();
  const back = e.view().members[1].back; assert.ok(back > 5000); await e.act(ann, { do: 'settle' }); assert.ok(e.view().settling); await idle();
  assert.deepEqual([mine(e, ben, 'back'), bank.left, e.view().settling], [[['card', 'confirmed', back]], [15000 - back], false]);
  assert.deepEqual([chain!.balance.pot, chain!.balance[`member:${ben}`] ?? 0], [0, 0], 'the pot is empty, and nothing of it went anywhere else'); assert.equal(await e.step(), Infinity);
});

test('a bank card that is refused pays nothing, and there are other ways', async () => {
  const bank = new FakeBank(), s = await setup({ bank, pays: [0, 0], card: false }), { e, who, idle } = s; bank.goes = () => 'refused';
  await e.act(who[1], byCard(3000)); await idle(); assert.deepEqual([mine(e, who[1]), e.view().pot, bank.asked.length], [[['card', 'refused', 3000]], 0, 1]);
  await e.act(who[1], { do: 'pay', cents: 3000 }); await idle(); bank.goes = () => undefined; await e.act(who[1], byCard(2000)); await idle(); assert.deepEqual([e.view().pot, bank.left, e.view().members[1].paid], [5000, [2000], 5000]); await ends(s); assert.deepEqual(bank.left, [0]);
});

test('an answer that gets lost is asked for again under the same name: paid once, in the pot once, also after a restart', async () => {
  for (const lost of ['before', 'after', 'faulted'] as const) {
    const bank = new FakeBank(), { e, who, idle, restart } = await setup({ bank, pays: [0, 0], card: false }); bank.goes = (what, n) => (what === 'pay' && n === 1 ? lost : undefined);
    await e.act(who[1], byCard(3000)); await e.step(); assert.deepEqual(mine(e, who[1]), [['card', 'sending', 3000]]);
    const again = restart(); await idle(again); assert.deepEqual([mine(again, who[1]), again.view().pot, bank.left, new Set(bank.asked.map((a) => a.split(' ')[1])).size], [[['card', 'confirmed', 3000]], 3000, [3000], 1], lost);
  }
});

test('nobody waits for a payment service that does not answer, and what turns out to be paid later goes back', async () => {
  const bank = new FakeBank(), { e, who, idle, ring, clock } = await setup({ bank, pays: [0, 0], card: false }); let down = true; bank.goes = (what, n) => (what === 'pay' && n === 1 ? 'after' : down ? 'before' : undefined);
  await e.act(who[1], byCard(3000)); await idle(); while (mine(e, who[1])[0][1] === 'sending') await ring(); assert.ok(clock.t >= 30_000 && clock.t < 50_000, `after ${clock.t} ms`);
  assert.deepEqual([mine(e, who[1]), e.view().pot, e.view().can.settle || e.view().members[1].paid, offered(e.view(), who[1]).pay], [[['card', 'unclear', 3000]], 0, 0, true]);
  await e.act(who[1], { do: 'pay', cents: 3000 }); await idle(); await e.act(who[0], { do: 'settle' }); await idle(); assert.deepEqual([e.view().settled, e.view().settling, bank.left], [true, false, [3000]]);
  const n = bank.asked.length; while (clock.t < 30 * 60_000) await ring(); assert.ok(bank.asked.length - n < 25, `asked ${bank.asked.length - n} times in half an hour`);
  down = false; await ring(); await idle(); assert.deepEqual([bank.left, e.view().pot, mine(e, who[1]), mine(e, who[1], 'back')], [[0], 0, [['card', 'unclear', 3000], [undefined, 'confirmed', 3000]], [[undefined, 'confirmed', 3000]]]); assert.equal(await e.step(), Infinity);
});

test('what was found late and given back is not given back once more at the end', async () => {
  const bank = new FakeBank(), { e, who, chain, idle, ring } = await setup({ bank, pays: [0, 0], card: false }); let down = true; bank.goes = (what, n) => (what === 'pay' && n === 1 ? 'after' : down ? 'before' : undefined);
  await e.act(who[1], byCard(3000)); await idle(); while (mine(e, who[1])[0][1] === 'sending') await ring(); down = false; while (e.s.charges![0].next) await ring(); assert.deepEqual([bank.left, e.view().pot], [[0], 0]);
  await e.act(who[1], { do: 'pay', cents: 3000 }); await idle(); await e.act(who[0], { do: 'settle' }); await idle(); assert.deepEqual([bank.left, chain!.balance[`member:${who[1]}`], mine(e, who[1], 'back')], [[0], 3000, [[undefined, 'confirmed', 3000]]]);
});

test('a payment found late that cannot be given back is said to be lost', async () => {
  for (const no of [new BankError(0, 'FAILED'), new BankError(404, 'resource_missing')]) { const bank = new FakeBank(), { e, who, idle, ring } = await setup({ bank, pays: [0, 0], card: false }); let down = true; bank.goes = (what, n) => (what === 'refund' ? no : what === 'pay' && n === 1 ? 'after' : down ? 'before' : undefined); await e.act(who[1], byCard(3000)); await idle(); while (mine(e, who[1])[0][1] === 'sending') await ring(); down = false; while (e.s.charges![0].next) await ring(); assert.deepEqual([mine(e, who[1]), bank.left, offered(e.view(), who[1]).pay], [[['card', 'stuck', 3000]], [3000], true]); }
});

test('a payment that never reached the payment service is forgotten once that is sure', async () => {
  const bank = new FakeBank(), s = await setup({ bank, pays: [0, 0], card: false }), { e, who, idle, ring, clock } = s; bank.goes = (what) => (what === 'pay' ? 'before' : undefined);
  await e.act(who[1], byCard(3000)); await idle(); while (e.s.charges![0].next) await ring(); assert.ok(clock.t >= 10 * 60_000); assert.deepEqual([mine(e, who[1]), bank.paid.size, await e.step()], [[['card', 'unclear', 3000]], 0, Infinity]); await e.act(who[1], { do: 'pay', cents: 1000 }); await ends(s);
});

test('a key that is not accepted is a clear no, unless an earlier try may have worked', async () => {
  const closed = new BankError(401, 'HTTP'), bank = new FakeBank(), s = await setup({ bank, pays: [0, 0], card: false }), { e, who, idle, ring, clock } = s; bank.goes = () => closed;
  await e.act(who[1], byCard(3000)); await idle(); assert.deepEqual([mine(e, who[1]), bank.asked.length, await e.step()], [[['card', 'refused', 3000]], 1, Infinity]);
  assert.equal(e.view().bank, false, 'it is not offered again at once'); await e.join('Zoe'); assert.equal(e.view().bank, false, 'nor when somebody joins'); clock.t += 3_600_000; assert.equal(e.view().bank, true); bank.goes = (what, n) => (what === 'pay' && n === 2 ? 'after' : closed); await e.act(who[1], byCard(2000)); await idle(); while (mine(e, who[1])[1][1] === 'sending') await ring(); assert.deepEqual(mine(e, who[1])[1], ['card', 'unclear', 2000]);
  bank.goes = () => undefined; while (e.s.charges![1].next) await ring(); assert.deepEqual([bank.left, e.view().pot], [[0], 0]);
  clock.t += 3_600_000; bank.goes = () => new BankError(429, 'rate_limit'); await e.act(who[1], byCard(1000)); await idle(); while (mine(e, who[1])[2][1] === 'sending') await ring(); assert.deepEqual(mine(e, who[1])[2], ['card', 'refused', 1000], 'too many questions: nothing was paid'); bank.goes = () => undefined; await e.act(who[1], { do: 'pay', cents: 1000 }); await ends(s);
});

test('what came by card goes back onto the card first, the rest as it came, each at most once', async () => {
  const bank = new FakeBank(), { e, who, chain, idle, ring } = await setup({ bank, pays: [0, 0, 0], card: false }); await e.act(who[1], byCard(3000)); await idle(); await e.act(who[1], { do: 'pay', cents: 4000 }); await e.act(who[2], byCard(1000)); await idle(); await e.act(who[1], byCard(500)); await idle();
  bank.goes = (what, n) => (what === 'refund' && n === 1 ? 'after' : what === 'refund' && n === 2 ? 'before' : undefined); await e.act(who[0], { do: 'settle' }); await idle(); while (e.view().settling) await ring();
  assert.deepEqual([bank.left, chain!.balance[`member:${who[1]}`], chain!.balance.pot], [[0, 0, 0], 4000, 0]); assert.deepEqual(mine(e, who[1], 'back').map((r) => r.join(' ')).sort(), [' confirmed 4000', 'card confirmed 3000', 'card confirmed 500']);
  const other = new FakeBank(), s = await setup({ bank: other, pays: [0, 0], card: false }); await s.e.act(s.who[1], byCard(3000)); await s.idle(); other.goes = () => new BankError(404, 'resource_missing'); await s.e.act(s.who[0], { do: 'settle' }); await s.idle();
  assert.deepEqual([mine(s.e, s.who[1], 'back'), s.e.view().settling, await s.e.step()], [[['card', 'offline', 3000]], false, Infinity], 'another sandbox by now: nothing came back, and the page says so');
});

test('without a payment service, or after ten such payments on one trip, nobody is offered a bank card', async () => {
  const none = await setup({ pays: [0, 0], card: false }); assert.equal(none.e.view().bank, false); await assert.rejects(none.e.act(none.who[1], byCard(1000)), /does not work right now/);
  const bank = new FakeBank(), { e, who, idle } = await setup({ bank, pays: [0, 0], card: false }); for (let i = 0; i < 10; i++) { assert.equal(e.view().bank, true); await e.act(who[1], byCard(1000)); await idle(); }
  assert.equal(e.view().bank, false); await assert.rejects(e.act(who[1], byCard(1000)), /does not work right now/); assert.equal(e.view().pot, 10_000);
  const off = new FakeBank(), s = await setup({ bank: off, chain: null, pays: [0, 0], card: false }); await s.e.act(s.who[1], byCard(3000)); await s.idle(); assert.deepEqual([s.e.view().pot, mine(s.e, s.who[1]), off.left], [3000, [['card', 'offline', 3000]], [3000]], 'also without the test network');
});

test('a restart while the payment service is asked: what may have worked is looked for, whatever it says next', async () => {
  for (const next of [new BankError(401, 'HTTP'), new BankError(429, 'rate_limit'), undefined]) {
    const bank = new FakeBank(), { e, who, restart, idle, ring } = await setup({ bank, pays: [0, 0], card: false }); await e.act(who[1], byCard(3000));
    let answer!: () => void; bank.hold = new Promise((r) => { answer = r; }); const asking = e.step(); while (!bank.asked.length) await new Promise((r) => setTimeout(r)); const again = restart(); e.end(); answer(); await asking; bank.hold = null; // it was paid, and nobody heard of it
    assert.deepEqual([bank.left, again.view().receipts.map((r) => r.state)], [[3000], ['sending']]); bank.goes = () => next; await idle(again); while (again.view().receipts[0].state === 'sending') await ring(again);
    assert.equal(again.view().receipts[0].state, next ? 'unclear' : 'confirmed'); bank.goes = () => undefined; while (again.s.charges![0].next) await ring(again); assert.deepEqual([bank.left, again.view().pot], next ? [[0], 0] : [[3000], 3000], String(next));
  }
});

test('a fault the payment service keeps repeating is got over, and a way back that failed is said', async () => {
  const bank = new FakeBank(), { e, who, idle } = await setup({ bank, pays: [0, 0], card: false }); bank.goes = (what, n) => (what !== 'find' && n === 1 ? 'fault' : undefined);
  await e.act(who[1], byCard(3000)); await idle(); assert.deepEqual([mine(e, who[1]), bank.left], [[['card', 'confirmed', 3000]], [3000]]); await e.act(who[0], { do: 'settle' }); await idle(); assert.deepEqual([mine(e, who[1], 'back'), bank.left], [[['card', 'confirmed', 3000]], [0]]);
  const other = new FakeBank(), s = await setup({ bank: other, pays: [0, 0], card: false }); await s.e.act(s.who[1], byCard(3000)); await s.idle(); other.goes = (_, n) => (n === 1 ? 'before' : new BankError(0, 'FAILED')); await s.e.act(s.who[0], { do: 'settle' }); await s.idle();
  assert.deepEqual([mine(s.e, s.who[1], 'back'), s.e.view().settling, await s.e.step()], [[['card', 'offline', 3000]], false, Infinity]);
});

test('when the payments of the day are used up nobody is offered a bank card, and a wrong amount uses up none', async () => {
  let left = 1; const bank = new FakeBank(), s = await setup({ bank, bankRoom: async (take) => left > 0 && (!take || left-- > 0), pays: [0, 0], card: false }), { e, who, key, idle, clock } = s;
  for (const cents of [0, 99, 60_000, 1.5]) await assert.rejects(e.act(who[1], byCard(cents))); await idle(); assert.equal(left, 1);
  bank.goes = (_, n) => (n === 1 ? new BankError(429, 'rate_limit') : undefined); await e.act(who[1], byCard(1000)); await idle(); assert.deepEqual([left, bank.left, e.view().bank], [0, [1000], true], 'counted once, also when it was asked twice');
  await e.act(who[1], byCard(1000)); await idle(); assert.deepEqual([mine(e, who[1]).at(-1), bank.left, e.view().bank], [['card', 'refused', 1000], [1000], false]); assert.ok(e.view().can.settle); clock.t += 3_600_000; assert.equal(e.view().bank, true, 'an hour later it may be tried again, also when nobody joins');
  left = 5; await e.join('Zoe'); assert.equal(e.view().bank, true, 'the next day'); left = 0; await e.join('Yann', key); assert.equal(e.view().bank, false, 'who joins is not offered what would not work'); await ends(s);
  const open = await setup({ bank: new FakeBank(), bankRoom: async () => { throw new Error('no storage'); }, pays: [0, 0], card: false }); await open.e.act(open.who[1], byCard(1000)); await open.idle(); assert.equal(open.e.view().pot, 1000, 'not knowing is no reason to refuse');
});

test('a payment service that takes long holds up nothing else', async () => {
  const bank = new FakeBank(), { e, who, chain, deps, clock } = await setup({ bank, pays: [0, 5000], card: false }); let woken = 0, answer!: () => void; deps.wake = () => { woken++; }; bank.hold = new Promise((r) => { answer = r; });
  await e.act(who[0], byCard(3000)); await e.act(who[1], { do: 'pay', cents: 1000 }); for (let i = 0; i < 5; i++) { const next = await e.step(); assert.ok(next > clock.t, 'it does not spin'); clock.t += 500; await new Promise((r) => setTimeout(r)); }
  assert.deepEqual([e.view().pot, chain!.balance.pot, bank.asked.length, woken], [6000, 6000, 1, 0], 'the other payment is in the pot, and the payment service was asked once');
  answer(); await new Promise((r) => setTimeout(r)); assert.equal(woken, 1); for (let i = 0; i < 5; i++) { await e.step(); clock.t += 500; await new Promise((r) => setTimeout(r)); } assert.deepEqual([e.view().pot, bank.left], [9000, [3000]]);
});

test('when a payment by bank card cannot be put on record, it is not asked for, and tried again later', async () => {
  const bank = new FakeBank(), { e, who, store, clock, idle } = await setup({ bank, pays: [0, 0], card: false }); await e.act(who[1], byCard(3000)); store.fails = true;
  assert.ok(await e.step() >= clock.t + 2000, 'it does not spin'); assert.deepEqual([bank.asked, bank.left], [[], []]); store.fails = false; clock.t += 20_000; await idle(); assert.deepEqual([mine(e, who[1]), bank.left], [[['card', 'confirmed', 3000]], [3000]]);
});

test('when saving fails just as the payment comes, it is in the pot once all the same', async () => {
  const bank = new FakeBank(), { e, who, store, clock, idle, chain } = await setup({ bank, pays: [0, 0], card: false }); await e.act(who[1], byCard(3000));
  let answer!: () => void; bank.hold = new Promise((r) => { answer = r; }); const asking = e.step(); await new Promise((r) => setTimeout(r)); store.fails = true; answer(); const next = await asking; assert.equal(e.s.charges![0].next, undefined, 'nothing more to ask'); assert.ok(next <= clock.t, 'the way into the pot is next');
  store.fails = false; bank.hold = null; await idle(); assert.deepEqual([mine(e, who[1]), bank.left, e.view().pot, chain!.balance.pot, bank.asked.length], [[['card', 'confirmed', 3000]], [3000], 3000, 3000, 1]);
});

test('when a trip ends while a payment is about to be asked for, it is not asked for any more', async () => {
  const bank = new FakeBank(); let end = () => {}; const { e, who } = await setup({ bank, bankRoom: async () => { end(); return true; }, pays: [0, 0], card: false }); await e.act(who[1], byCard(3000)); end = () => e.end(); await e.step(); assert.deepEqual([bank.asked, bank.left], [[], []]);
  const other = new FakeBank(), s = await setup({ bank: other, pays: [0, 0], card: false }); await s.e.act(s.who[1], byCard(3000)); await s.idle(); await s.e.act(s.who[0], { do: 'settle' }); const save = s.deps.save; s.deps.save = async (x) => { await save(x); if (s.e.s.charges![0].maybe) s.e.end(); }; await s.e.step(); assert.deepEqual([other.asked.length, other.left], [1, [3000]], 'nor is anything given back that nobody would hear of');
});

test('what the money was fetched for is known again when the page is opened anew, until something is paid', async () => {
  const s = await setup({ pays: [15000, 15000] }), [ann, ben] = s.who, plan = (e = s.e) => card(e).plan; assert.deepEqual(plan(), { cents: 6000, what: '', without: [] });
  await s.e.act(ann, { do: 'load', cents: 9000, what: ' Bus <b> ', without: [ben, 'nobody'] }); assert.deepEqual(plan(), { cents: 9000, what: 'Bus b', without: [ben] }); await s.idle(); assert.deepEqual(plan(s.restart()), { cents: 9000, what: 'Bus b', without: [ben] });
  await s.e.act(ann, { do: 'shop', merchant: 'Bus', cents: 9000 }); await s.idle(); assert.equal(plan(), undefined, 'that bill is paid');
  await s.e.act(ann, { do: 'load', cents: 2000, what: 7 as unknown as string, without: 'x' as unknown as string[] }); assert.deepEqual(plan(), { cents: 2000, what: '', without: [] }, 'nothing was said about this one but the amount'); delete (s.e.s.cards[0].plan as { cents?: number }).cents; assert.equal(plan(), undefined, 'of a pot from before this was kept'); await s.idle();
});

// ---- paying in by bank transfer -------------------------------------------------------

/** Somebody has said that they transfer this much, and the account for it is there. */
async function waiting(cents = 15000, options: Parameters<typeof setup>[0] = {}) {
  const bank = new FakeBank(), s = await setup({ bank, pays: [0, 0, 5000], card: false, ...options }), ben = s.who[1]; await s.e.act(ben, { do: 'pay', cents, by: 'transfer' }); await s.idle();
  const receipt = (e = s.e) => e.view().receipts.find((r) => r.by === 'transfer' && r.kind === 'pay')!, id = receipt().id;
  return { ...s, bank, ben, receipt, id, arrive: async (more: number, e = s.e) => { await e.act(ben, { do: 'arrive', receipt: id, cents: more }); await s.idle(e); }, now: (e = s.e) => [receipt(e).state, receipt(e).transfer!.came, e.view().pot, e.view().members[1].paid] };
}

test('by bank transfer: an account of its own, nothing in the pot before the money is there, then all of it once, and back to the bank at the end', async () => {
  const s = await waiting(), { e, ben, bank, chain } = s;
  assert.deepEqual(s.receipt().transfer, { bank: 'Test Bank', routing: '999999999', account: '1234567890', reference: 'REF1', came: 0 }); assert.deepEqual(s.now(), ['waiting', 0, 5000, 0]);
  assert.equal(offered(e.view(), ben).pay, false); await assert.rejects(e.act(ben, { do: 'pay', cents: 100 }), /still waiting for your bank transfer/); assert.equal(await e.step(), Infinity, 'nobody asks a bank all the time'); assert.equal(e.view().can.settle, true, 'and nobody has to wait for it');
  await s.arrive(15000); assert.deepEqual(s.now(), ['confirmed', 15000, 20000, 15000]); assert.equal(offered(e.view(), ben).pay, true); agree(e, s.vibed!, chain);
  await e.act(s.who[0], { do: 'take' }); await e.act(s.who[0], { do: 'load', cents: 4000 }); await s.idle(); await e.act(s.who[0], { do: 'shop', merchant: 'Bus', cents: 4000 }); await s.idle(); const back = e.view().members[1].back;
  await ends(s); assert.deepEqual(mine(e, ben, 'back'), [['transfer', 'played', back]]); assert.deepEqual([chain!.balance.pot, chain!.balance[`member:${ben}`] ?? 0], [0, 0]); assert.equal([...bank.accounts.values()][0].came, 15000); assert.equal(await e.step(), Infinity);
});

test('one rule for too little, too much and twice: exactly what was said counts, once', async () => {
  for (const [arrivals, ...want] of [
    [[10000], 'waiting', 10000, 5000, 0], [[10000, 4999], 'waiting', 14999, 5000, 0], [[10000, 5000], 'confirmed', 15000, 20000, 15000], [[20000], 'confirmed', 20000, 20000, 15000], [[15000, 15000], 'confirmed', 30000, 20000, 15000], [[1, 14999, 1], 'confirmed', 15001, 20000, 15000],
  ] as [number[], string, number, number, number][]) {
    const s = await waiting(); for (const cents of arrivals) await s.arrive(cents); assert.deepEqual(s.now(), want, arrivals.join(' and ')); assert.equal([...s.bank.accounts.values()][0].came, want[1]);
    await ends(s); assert.equal(s.chain!.balance.pot, 0);
  }
});

test('what comes after the pot was closed, or after the transfer was given up, does not count', async () => {
  const s = await waiting(); await s.arrive(4000); await ends(s); assert.deepEqual(s.now(), ['withdrawn', 4000, 0, 0]); assert.equal([...s.bank.accounts.values()][0].closed, true); await s.arrive(15000); assert.deepEqual(s.now(), ['withdrawn', 19000, 0, 0]); assert.deepEqual(mine(s.e, s.ben, 'back'), []); assert.equal(await s.e.step(), Infinity);
  const t = await waiting(); await t.e.act(t.ben, { do: 'withdraw', receipt: t.id }); await t.idle(); assert.deepEqual([t.now(), offered(t.e.view(), t.ben).pay], [['withdrawn', 0, 5000, 0], true]); await t.e.act(t.ben, { do: 'pay', cents: 15000, by: 'card' }); await t.idle(); await t.arrive(15000); assert.deepEqual(t.now(), ['withdrawn', 15000, 20000, 15000], 'only what was paid by card'); await ends(t);
  await assert.rejects(t.e.act(t.ben, { do: 'withdraw', receipt: t.id }), /settled/);
  // Given up while the money is on its way: whatever the order of the answers, it counts at most once, and never after that.
  const u = await waiting(); await u.e.act(u.ben, { do: 'arrive', receipt: u.id, cents: 15000 }); await u.e.act(u.ben, { do: 'withdraw', receipt: u.id }); await u.idle(); assert.deepEqual(u.now(), ['withdrawn', 15000, 5000, 0]); await ends(u);
  const v = await waiting(); await v.arrive(15000); await assert.rejects(v.e.act(v.ben, { do: 'withdraw', receipt: v.id }), /settled already/); assert.deepEqual(v.now(), ['confirmed', 15000, 20000, 15000]);
});

test('no answer of the bank is lost: one account, and every arrival once, also after a restart', async () => {
  for (const lost of ['before', 'after', 'fault', 'faulted'] as const) {
    const bank = new FakeBank(), s = await setup({ bank, pays: [0, 0], card: false }); bank.goes = (what, n) => (what === 'open' && n === 1 ? lost : undefined);
    await s.e.act(s.who[1], { do: 'pay', cents: 3000, by: 'transfer' }); await s.e.step(); assert.deepEqual(mine(s.e, s.who[1]), [['transfer', 'sending', 3000]]); const again = s.restart(); await s.idle(again); assert.deepEqual(mine(again, s.who[1]), [['transfer', 'waiting', 3000]], lost);
    const t = await waiting(); t.bank.goes = (what, n) => (what === 'arrive' && n === 1 ? lost : what === 'came' && n === 1 ? 'before' : undefined); await t.e.act(t.ben, { do: 'arrive', receipt: t.id, cents: 15000 }); await t.e.step(); assert.equal(t.receipt().state, 'waiting');
    const e = t.restart(); await t.idle(e); assert.deepEqual([t.now(e), [...t.bank.accounts.values()].map((a) => a.came)], [['confirmed', 15000, 20000, 15000], [15000]], lost);
  }
});

test('an arrival that may have worked is not played again because the next answer says nothing about it', async () => {
  const s = await waiting(); s.bank.goes = (what, n) => (what === 'arrive' && n === 1 ? 'faulted' : what === 'came' && n === 1 ? new BankError(429, 'rate_limit') : undefined); await s.e.act(s.ben, { do: 'arrive', receipt: s.id, cents: 15000 }); await s.idle(); while (s.receipt().state === 'waiting') await s.ring(); await s.idle();
  assert.deepEqual([s.now(), [...s.bank.accounts.values()].map((a) => a.came)], [['confirmed', 15000, 20000, 15000], [15000]]);
});

test('while what has arrived is on its way into the pot, nobody pays twice and the pot is not closed', async () => {
  const s = await waiting(); await s.e.act(s.ben, { do: 'arrive', receipt: s.id, cents: 15000 }); while (!s.receipt().transfer!.came) await s.e.step(); if (s.receipt().state === 'confirmed') assert.fail('too late to look');
  assert.deepEqual([s.receipt().state, s.e.view().can.settle, offered(s.e.view(), s.ben).pay, s.e.view().pot], ['sending', false, false, 5000]); await assert.rejects(s.e.act(s.who[0], { do: 'settle' }), /still on its way into the pot/); await s.idle(); assert.deepEqual(s.now(), ['confirmed', 15000, 20000, 15000]);
});

test('where no account can be had nothing is paid, and after a while there are other ways', async () => {
  const shut = async (no: 'before' | BankError) => { const bank = new FakeBank(), s = await setup({ bank, pays: [0, 0], card: false }); bank.goes = () => no; await s.e.act(s.who[1], { do: 'pay', cents: 3000, by: 'transfer' }); await s.idle(); while (mine(s.e, s.who[1])[0][1] === 'sending') await s.ring(); assert.deepEqual([mine(s.e, s.who[1]), await s.e.step()], [[['transfer', 'refused', 3000]], Infinity]); return s; };
  const s = await shut('before'); assert.ok(s.clock.t >= 30_000 && s.clock.t < 50_000, `after ${s.clock.t} ms`); await s.e.act(s.who[1], { do: 'pay', cents: 1000 }); await ends(s);
  const t = await shut(new BankError(401, 'HTTP')); assert.ok(t.clock.t < 5000); assert.equal(t.e.view().bank, false); await assert.rejects(t.e.act(t.who[1], { do: 'pay', cents: 1000, by: 'transfer' }), /do not work right now/);
});

test('an arrival that cannot be played is said, changes nothing, and can be tried again', async () => {
  const s = await waiting(); s.bank.goes = (what) => (what === 'arrive' ? new BankError(400, 'parameter_invalid') : undefined); await s.arrive(15000); assert.deepEqual([s.now(), s.receipt().transfer!.trouble, await s.e.step()], [['waiting', 0, 5000, 0], 'again', Infinity]);
  s.bank.goes = () => undefined; await s.arrive(15000); assert.deepEqual([s.now(), s.receipt().transfer!.trouble], [['confirmed', 15000, 20000, 15000], undefined]);
});

test('a transfer belongs to who pays it: nobody else can play with it, and not without end', async () => {
  const s = await waiting(), other = s.who[0]; for (const what of ['arrive', 'withdraw'] as const) await assert.rejects(s.e.act(other, { do: what, receipt: s.id, cents: 100 } as Action), /no such bank transfer/);
  for (const cents of [0, -5, 1.5, 100_001, NaN, '5' as unknown as number]) await assert.rejects(s.e.act(s.ben, { do: 'arrive', receipt: s.id, cents }), /type an amount/); await assert.rejects(s.e.act(s.ben, { do: 'arrive', receipt: 'r999', cents: 5 }), /no such/);
  await s.e.act(s.ben, { do: 'arrive', receipt: s.id, cents: 5 }); await assert.rejects(s.e.act(s.ben, { do: 'arrive', receipt: s.id, cents: 5 }), /on its way/); await s.idle(); for (let i = 0; i < 4; i++) await s.arrive(5); await assert.rejects(s.e.act(s.ben, { do: 'arrive', receipt: s.id, cents: 5 }), /enough for one transfer/); assert.deepEqual(s.now(), ['waiting', 25, 5000, 0]);
  const early = await setup({ bank: new FakeBank(), pays: [0, 0], card: false }); await early.e.act(early.who[1], { do: 'pay', cents: 100, by: 'transfer' }); await assert.rejects(early.e.act(early.who[1], { do: 'withdraw', receipt: early.e.view().receipts[0].id }), /no such/, 'there is no account yet');
});

test('what somebody paid by card, by transfer and in test USDC goes back the same ways, each at most once', async () => {
  const s = await waiting(3000); await s.arrive(3000); await s.e.act(s.ben, byCard(2000)); await s.idle(); await s.e.act(s.ben, { do: 'pay', cents: 4000 }); await s.idle(); await ends(s);
  assert.deepEqual(mine(s.e, s.ben, 'back').map((r) => r.join(' ')).sort(), [' confirmed 9000', 'card confirmed 2000', 'transfer played 3000'], 'the first is a packet for two'); assert.deepEqual([s.chain!.balance.pot, s.chain!.balance[`member:${s.ben}`]], [0, 4000]);
});

test('transfers and cards share the payments of the day and of the trip', async () => {
  let left = 3; const room = async (take: boolean, places = 1) => { const free = left >= places; if (take && free) left -= places; return free; }, s = await waiting(3000, { bankRoom: room }); assert.equal(left, 1, 'an account are two questions, and closing it is one more'); await s.arrive(1000); assert.equal(left, 1, 'the first arrival is paid for with it'); await s.arrive(500); assert.equal(left, 0);
  await s.arrive(1500); assert.deepEqual([s.now(), s.receipt().transfer!.trouble, s.e.view().bank], [['waiting', 1500, 5000, 0], 'full', false]); await s.e.act(s.ben, { do: 'withdraw', receipt: s.id }); await s.idle(); await ends(s);
  left = 1; const t = await setup({ bank: new FakeBank(), bankRoom: room, pays: [0, 0], card: false }); await t.e.act(t.who[1], { do: 'pay', cents: 100, by: 'transfer' }); await t.idle(); assert.deepEqual([mine(t.e, t.who[1]), t.e.view().bank, left], [[['transfer', 'refused', 100]], false, 1], 'one place is not enough for an account, and it is not used up');
});

test('the time of every payment is kept: when it was on the network, when a service told us, and never for one from before', async () => {
  const bank = new FakeBank(), s = await setup({ bank, pays: [0, 0], card: false }), { e, who, idle, clock } = s, t0 = clock.t; await e.act(who[1], byCard(15_000)); await idle(); const r = e.view().receipts[0]; assert.equal(r.state, 'confirmed'); assert.ok(r.bankAt! >= t0 && r.at! >= r.bankAt! && r.at! <= clock.t);
  await e.act(who[0], { do: 'take' }); await e.act(who[0], { do: 'load', cents: 3000 }); await idle(); await e.act(who[0], { do: 'shop', merchant: 'Museum', cents: 3000 }); await idle(); const p = e.view().purchases[0], load = e.view().receipts.find((x) => x.kind === 'load')!; assert.deepEqual([load.at! >= r.at!, p.at! <= clock.t, p.at! >= load.at!], [true, true, true], JSON.stringify([r, load, p])); const first = p.at; clock.t += 60_000; await idle(); assert.equal(e.view().purchases[0].at, first, 'the first time counts');
  await e.act(who[0], { do: 'settle' }); await idle(); const back = e.view().receipts.filter((x) => x.kind === 'back'); assert.ok(back.length && back.every((x) => x.state !== 'confirmed' || x.at! >= p.at!)); assert.ok(back.some((x) => x.by === 'card' && x.at));
  const old = await setup({ bank: new FakeBank(), pays: [15_000, 0], card: false }); await old.e.act(old.who[0], { do: 'take' }); await old.e.act(old.who[0], { do: 'load', cents: 3000 }); await old.idle(); old.clock.t += 5000; await old.e.act(old.who[0], { do: 'shop', merchant: 'Museum', cents: 1000 }); await old.idle(); const told = old.e.view().purchases[0].at!; assert.ok(told >= 5000); old.clock.t += 60_000; await old.e.sync(); await old.idle(); assert.equal(old.e.view().purchases[0].at, told, 'also when the whole list is read again');
  old.e.s.times = undefined; for (const p of old.e.s.ledger.purchases) delete p.at; old.clock.t += 60_000; /* as a trip from before this was kept */ await old.e.sync(); await old.idle(); assert.equal(old.e.view().purchases[0].at, undefined); await old.e.act(old.who[0], { do: 'shop', merchant: 'Bus', cents: 500 }); await old.idle(); assert.deepEqual(old.e.view().purchases.map((x) => x.at !== undefined), [false, true], 'better no time than a wrong one');
  const wire = await setup({ bank: new FakeBank(), pays: [0, 0], card: false }); await wire.e.act(wire.who[1], { do: 'pay', cents: 4000, by: 'transfer' }); await wire.idle(); const t = wire.e.view().receipts[0]; assert.equal(t.bankAt, undefined); wire.clock.t += 9000; await wire.e.act(wire.who[1], { do: 'arrive', receipt: t.id, cents: 4000 }); await wire.idle(); const there = wire.e.view().receipts[0]; assert.ok(there.bankAt! >= 9000 && there.at! >= there.bankAt!);
});

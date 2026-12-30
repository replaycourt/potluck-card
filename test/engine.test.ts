import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Driver } from '../src/worker/driver.ts';
import { Engine, type CardApi, type Chain, type Deps, type TripState } from '../src/worker/engine.ts';
import { FakeVibed, emptyFake } from '../src/worker/fake-vibed.ts';
import { LiveModeError, VibedError } from '../src/worker/vibed.ts';
import type { Action } from '../src/core/protocol.ts';
import type { Move } from '../src/worker/solana.ts';

class FakeChain implements Chain {
  balance: Record<string, number> = { bank: 10_000_000 };
  sent: { moves: Move[]; memo: string }[] = [];
  mode: 'ok' | 'down' | 'send-down' | 'send-fails-once' = 'ok';
  /** When set, preparing waits for it: a payment that is still on its way. */
  hold: Promise<void> | null = null;
  /** How many looks it takes until a sent transaction shows up as confirmed. */
  looks = 0;
  /** How often the network was asked. */
  calls = 0;
  private wires: Record<string, { moves: Move[]; memo: string; state: 'new' | 'confirmed'; looks?: number }> = {};
  async addressOf(_t: string, p: string) { return `addr-${p}`; }
  async prepare(_t: string, moves: Move[], memo: string, _create?: boolean) {
    this.calls++;
    if (this.hold) await this.hold;
    if (this.mode === 'down') throw new Error('no network');
    const id = `sig${Object.keys(this.wires).length}`;
    this.wires[id] = { moves, memo, state: 'new' };
    return { signature: id, wire: id };
  }
  async send(id: string) {
    this.calls++;
    const w = this.wires[id];
    if (this.mode === 'send-down') throw new Error('no network');
    if (this.mode === 'send-fails-once') { this.mode = 'ok'; throw new Error('429'); }
    if (w.looks !== undefined) return; // sent again while it is landing
    w.looks = this.looks;
    assert.equal(w.state, 'new', 'a transaction lands once');
    for (const m of w.moves) {
      assert.ok((this.balance[m.from] ?? 0) >= m.cents, `${m.from} has too little on chain`);
      this.balance[m.from] -= m.cents; this.balance[m.to] = (this.balance[m.to] ?? 0) + m.cents;
    }
    w.state = 'confirmed'; this.sent.push(w);
  }
  async status(id: string) { const w = this.wires[id]; this.calls++; if (w.looks) { w.looks--; return 'waiting' as const; } const s = w.state; return s === 'confirmed' ? s : 'waiting' as const; }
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

/**
 * After every single action in every test, whether it worked or was refused: what is saved and
 * what the phones were told is exactly what the server knows.
 */
function watched(e: Engine, store: { json: string; fails: boolean }, told: { json: string }): Engine {
  const act = e.act.bind(e);
  e.act = async (...args) => {
    try { return await act(...args); } finally {
      if (!store.fails && store.json) { assert.equal(store.json, JSON.stringify(e.s), `saved after ${args[1]?.do}`); assert.equal(told.json, JSON.stringify(e.view()), `told after ${args[1]?.do}`); }
    }
  };
  return e;
}

async function setup(over: { vibed?: FakeVibed; chain?: FakeChain | null; pays?: number[] } = {}) {
  const clock = { t: 0, alarm: 0 }, over_ = { removed: 0 };
  const vibed = over.vibed ?? new FakeVibed(emptyFake());
  const chain = over.chain === undefined ? new FakeChain() : over.chain;
  const store = { json: '', fails: false }, told = { json: '' }, logs: string[] = [];
  const deps: Deps = { vibed, chain, save: (s) => { if (store.fails) throw new Error('disk'); store.json = JSON.stringify(s); }, changed: (v) => { told.json = JSON.stringify(v); }, now: () => clock.t, log: (t) => logs.push(t) };
  const e = watched(await Engine.create('TESTTRIP', { name: 'Lisbon', limit: 6000 }, deps), store, told);
  const who: string[] = [];
  const drivers = new Map<Engine, Driver>();
  /** Lets the background work until the next thing to do is far away. */
  const idle = async (x = e) => {
    if (!drivers.has(x)) drivers.set(x, new Driver(x, { now: () => clock.t, sleep: async (ms) => { clock.t += ms; }, alarm: (at) => { clock.alarm = at; }, log: (l) => logs.push(l) }, async () => { over_.removed++; store.json = ''; }));
    await drivers.get(x)!.wake();
    // Pauses of a network that is left alone for some seconds: the alarm goes on with it.
    while (x.s.chain.length && clock.alarm - clock.t < 10_000) { clock.t = Math.max(clock.t, clock.alarm); await drivers.get(x)!.wake(); }
  };
  /** Lets the time pass until the alarm rings, and answers it. */
  const ring = async (x = e) => { clock.t = Math.max(clock.t, clock.alarm); await idle(x); };
  /** The same trip after a restart: only what was saved is left. */
  const restart = () => watched(new Engine(JSON.parse(store.json) as TripState, deps), store, told);
  for (const [i, cents] of (over.pays ?? [12000, 12000, 10000, 6000]).entries()) {
    const j = await e.join(`P${i}`);
    assert.equal(await e.who(j.token), j.member);
    who.push(j.member);
    if (cents) await e.act(j.member, { do: 'pay', cents });
  }
  await idle();
  return { e, who, vibed, chain, deps, idle, ring, restart, clock, store, logs, over: over_ };
}
const cards = (v: FakeVibed) => Object.values(v.state.cards);
/** Page, card service and chain agree, and every cent is somewhere. */
function agree(e: Engine, vibed: FakeVibed, chain?: FakeChain | null) {
  const v = e.view(), spent = v.purchases.reduce((s, p) => s + (p.approved ? p.cents : 0), 0);
  assert.equal(v.card.balance, Math.round((cards(vibed)[0]?.balance_usd ?? 0) * 100));
  assert.equal(v.members.reduce((s, m) => s + m.paid, 0), v.pot + v.card.balance + v.card.loading + spent + v.fees + (v.settled ? v.back : 0));
  if (chain) assert.equal(chain.balance.pot ?? 0, v.pot);
}

test('a whole trip: chip in, card, purchase, claim, refill, freeze, settle', async () => {
  const { e, who, vibed, chain, idle } = await setup();
  let v = e.view();
  assert.equal(v.card.status, 'active');
  assert.equal(v.pot, 31810);
  assert.equal(v.card.balance, 6000);
  agree(e, vibed, chain);

  await e.act(who[2], { do: 'shop', merchant: 'Tasca Azul', cents: 4820 });
  await idle();
  assert.equal(e.view().card.balance, 1180, 'no refill before someone claims it');
  assert.equal(e.view().purchases[0].merchant, 'Tasca Azul');
  await e.act(who[2], { do: 'claim', purchase: e.view().purchases[0].id, scope: 'everyone' });
  await idle();
  assert.equal(e.view().card.balance, 6000);
  agree(e, vibed, chain);

  await e.act(who[3], { do: 'freeze', on: true });
  assert.equal(cards(vibed)[0].frozen, true);
  assert.equal(e.view().card.frozenBy, who[3]);
  await e.act(who[0], { do: 'shop', merchant: 'Kiosk', cents: 500 });
  assert.equal(e.view().purchases[1].reason, 'frozen');
  await e.act(who[1], { do: 'freeze', on: false });
  assert.equal(e.view().card.frozenBy, undefined);
  await e.act(who[0], { do: 'shop', merchant: 'Boat', cents: 6001 });
  assert.equal(e.view().purchases[2].reason, 'limit');
  assert.equal(e.view().card.balance, 6000);
  assert.equal(e.view().members.reduce((s, m) => s + m.left, 0), e.view().pot + 6000);

  await e.act(who[0], { do: 'settle' });
  await idle();
  v = e.view();
  assert.ok(v.settled && !v.settling);
  v.members.forEach((m) => assert.equal(chain!.balance[`member:${m.id}`], m.back));
  assert.ok(v.receipts.every((r) => r.state === 'confirmed' && r.signature));
  agree(e, vibed, chain);
  await assert.rejects(e.act(who[0], { do: 'pay', cents: 1000 }), /settled/);
  await assert.rejects(e.act(who[0], { do: 'lastday', on: true }), /settled/);
});

test('too little on the card: one tap loads what is missing, then it can be paid', async () => {
  const { e, who, vibed, chain, idle } = await setup();
  const surf = { do: 'shop', merchant: 'Surf lesson', cents: 8500 } as const;
  assert.equal(e.view().can.load, false);
  await e.act(who[0], surf);
  await idle();
  assert.deepEqual([e.view().purchases[0].reason, e.view().missing, e.view().can.load, e.view().card.balance], ['limit', 2500, true, 6000]);
  const pot = e.view().pot, purchase = e.view().purchases[0].id;
  await assert.rejects(e.act(who[1], { do: 'load', purchase: 'an older one' }), /Nothing can be loaded/);
  assert.equal(e.view().pot, pot);
  // Two phones tap at the same moment: it is loaded once.
  const taps = await Promise.allSettled([e.act(who[1], { do: 'load', purchase }), e.act(who[2], { do: 'load', purchase })]);
  assert.deepEqual(taps.map((r) => r.status).sort(), ['fulfilled', 'rejected']);
  assert.equal(e.view().card.loading, 2500);
  await idle();
  assert.deepEqual([e.view().card.balance, e.view().pot, e.view().missing, e.view().can.load], [8500, pot - 2575, 0, false]);
  await assert.rejects(e.act(who[1], { do: 'load', purchase }), /Nothing can be loaded/);
  agree(e, vibed, chain);
  await e.act(who[0], surf);
  assert.equal(e.view().purchases[1].approved, true);
  await e.act(who[0], { do: 'claim', purchase: e.view().purchases[1].id, scope: 'everyone' });
  await idle();
  assert.equal(e.view().card.balance, 6000, 'back to the usual amount');
  agree(e, vibed, chain);
});

test('what is missing cannot be loaded: the money is back in the pot', async () => {
  let fail = false;
  const vibed = broken({ payForLoad: () => (fail ? new VibedError(400, 'BAD_AMOUNT', 'no') : undefined) });
  const { e, who, chain, idle } = await setup({ vibed });
  await e.act(who[0], { do: 'shop', merchant: 'Surf lesson', cents: 8500 });
  const pot = e.view().pot; fail = true;
  await e.act(who[1], { do: 'load', purchase: e.view().purchases[0].id });
  await idle();
  assert.deepEqual([e.view().pot, e.view().card.balance, e.view().can.load], [pot, 6000, true]);
  assert.match(e.view().notice!, /did not go through/);
  agree(e, vibed, chain);
});

test('the card service raises an amount afterwards: the pot pays out exactly what it has', async () => {
  const { e, who, vibed, chain, idle } = await setup({ pays: [10000, 10000, 5000] });
  await e.act(who[2], { do: 'shop', merchant: 'Shop', cents: 1500 });
  await e.act(who[2], { do: 'claim', purchase: e.view().purchases[0].id, scope: 'self' });
  await idle();
  const card = cards(vibed)[0], tx = vibed.state.txs[card.id].find((t) => t.type === 'purchase')!;
  tx.amount_usd = -55; card.balance_usd! -= 40;
  await e.sync();
  const pot = e.view().pot;
  assert.equal(e.view().purchases[0].cents, 5500, 'more than they ever paid in');
  assert.ok(e.view().members.every((m) => m.back >= 0 && m.left >= 0));
  await idle();
  const before = e.view().pot; assert.ok(before <= pot);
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
  assert.equal(e.view().checking, false);
  assert.equal(e.view().purchases.length, 1);
  agree(e, vibed);
});

test('answer lost and looking fails too: nobody can pay until we know', async () => {
  let down = false;
  const vibed = broken({ simulatePurchase: () => (down = true, 'after'), transactions: () => (down ? 'before' : undefined) });
  const { e, who, idle } = await setup({ vibed });
  await e.act(who[0], { do: 'shop', merchant: 'Bar', cents: 900 });
  assert.equal(e.view().checking, true);
  await assert.rejects(e.act(who[1], { do: 'shop', merchant: 'Bar', cents: 900 }), /still checking/);
  await e.act(who[1], { do: 'freeze', on: true });
  assert.equal(cards(vibed)[0].frozen, true, 'freezing works all the same');
  await e.act(who[1], { do: 'freeze', on: false }).catch(() => {});
  await assert.rejects(e.act(who[1], { do: 'settle' }), /still checking/);
  assert.equal(vibed.calls.simulatePurchase, 1);
  down = false;
  await idle();
  assert.equal(e.view().checking, false);
  assert.deepEqual(e.view().purchases.map((p) => [p.merchant, p.cents]), [['Bar', 900]]);
  agree(e, vibed);
});

test('a purchase that never arrived is given up after a while, not booked', async () => {
  const vibed = broken({ simulatePurchase: (n) => (n === 1 ? 'before' : undefined) });
  const { e, who, idle, clock } = await setup({ vibed });
  const t = clock.t;
  await e.act(who[0], { do: 'shop', merchant: 'Bar', cents: 900 });
  assert.equal(e.view().checking, true);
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
  assert.equal(e.view().checking, true);
});

test('the answer to freeze or unfreeze is lost: the page shows what the card really is', async () => {
  const vibed = broken({ freeze: () => 'after' });
  const { e, who, idle } = await setup({ vibed });
  for (const on of [true, false]) {
    await e.act(who[0], { do: 'freeze', on });
    await idle();
    assert.equal(e.view().card.frozen, on);
    assert.equal(cards(vibed)[0].frozen, on);
  }
});

test('a payment with an unknown end is never given back, and there is only one card', async () => {
  let down = false;
  const vibed = broken({ simulatePaid: () => (down = true, 'after'), payment: () => (down ? 'before' : undefined) });
  const { e, restart, ring, clock } = await setup({ vibed, pays: [20000] });
  assert.ok(clock.t >= 90_000 && clock.alarm > clock.t, 'gave up waiting, and asks again later');
  assert.equal(e.view().pot, 20000 - 8190);
  assert.equal(e.view().card.loading, 6000);
  assert.match(e.view().notice!, /slow/);
  // An error right after a restart, long after the start, must not give it back either.
  const again = restart();
  await ring(again);
  assert.equal(again.view().card.loading, 6000);
  down = false;
  await ring(again);
  assert.equal(again.view().card.balance, 6000);
  assert.equal(again.view().notice, null);
  assert.equal(cards(vibed).length, 1);
  agree(again, vibed);
});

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
  assert.equal(v.onCardAtEnd, 6000, 'said openly');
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
    await again.act(who[0], { do: 'lastday', on: true }); // someone taps at the last moment
    assert.equal(store.json, '', `${name}: wrote after the end`);
  }
});

test('only the service itself can say that a payment failed', async () => {
  const vibed = new FakeVibed(emptyFake());
  const real = vibed.simulatePaid.bind(vibed);
  vibed.simulatePaid = async (id, k) => ({ ...(await real(id, k)), status: 'failed' });
  const { e } = await setup({ vibed, pays: [20000] });
  assert.equal(e.view().pot, 20000); assert.equal(e.view().fees, 0); assert.equal(e.view().card.status, 'none');
  assert.match(e.view().notice!, /back in the pot/);
});

test('the issuer refuses the card: the money is back in the pot and can go home', async () => {
  const vibed = broken({ payForCard: () => new VibedError(400, 'CARDHOLDER_REJECTED', 'no') });
  const { e, who, chain, idle } = await setup({ vibed });
  assert.equal(e.view().pot, 40000);
  assert.match(e.view().notice!, /could not be made/);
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
  assert.equal(e.view().card.status, 'active');
  assert.equal(keys.size, 1);
});

test('switching the card on is tried again until it works', async () => {
  const vibed = broken({ simulateActivate: (n) => (n < 3 ? 'before' : undefined) });
  const { e } = await setup({ vibed });
  assert.equal(e.view().card.status, 'active');
  assert.equal(cards(vibed).length, 1);
});

test('a live answer ends all card work of the trip, wherever it comes', async () => {
  const made = broken({ payForCard: () => new LiveModeError('live') });
  const a = await setup({ vibed: made });
  assert.equal(made.calls.payForCard, 1);
  assert.equal(a.e.view().pot, 40000);
  const bought = broken({ simulatePurchase: () => new LiveModeError('live') });
  const b = await setup({ vibed: bought });
  await assert.rejects(b.e.act(b.who[0], { do: 'shop', merchant: 'Bar', cents: 900 }), LiveModeError);
  await assert.rejects(b.e.act(b.who[0], { do: 'shop', merchant: 'Bar', cents: 900 }), /not ready/);
  await assert.rejects(b.e.act(b.who[0], { do: 'freeze', on: true }), /not ready/);
  assert.equal(bought.calls.simulatePurchase, 1);
  assert.equal(b.e.view().can.settle, true);
  await b.e.act(b.who[0], { do: 'settle' });
  assert.equal(b.e.view().settled, true, 'the pot still goes home');
});

test('a purchase the card service reports by itself appears once', async () => {
  const { e, vibed } = await setup();
  const { transaction } = await vibed.simulatePurchase(cards(vibed)[0].id, 1240, 'Tram tickets');
  await Promise.all([e.sync({ transaction }), e.sync(transaction), e.sync({ card_id: 'x' })]);
  assert.deepEqual(e.view().purchases.map((p) => [p.merchant, p.cents, p.approved]), [['Tram tickets', 1240, true]]);
  agree(e, vibed);
});

test('a pending purchase holds money, and what becomes of it is taken over', async () => {
  const { e, vibed } = await setup();
  const id = cards(vibed)[0].id;
  await vibed.simulatePurchase(id, 1000, 'Hotel');
  vibed.state.txs[id][0].status = 'pending';
  await e.sync({ transaction: vibed.state.txs[id][0] });
  assert.equal(e.view().purchases[0].approved, true);
  vibed.state.txs[id][0].status = 'declined'; vibed.state.cards[id].balance_usd = 60;
  await e.sync({ transaction: { ...vibed.state.txs[id][0], status: 'pending' } });
  assert.equal(e.view().purchases[0].approved, true, 'the same news again is none');
  await e.sync({ transaction: vibed.state.txs[id][0] });
  assert.equal(e.view().purchases[0].approved, false);
  agree(e, vibed);
});

test('a freeze and a purchase at the same moment never cross', async () => {
  const { e, who } = await setup();
  await Promise.all([e.act(who[0], { do: 'freeze', on: true }), e.act(who[1], { do: 'shop', merchant: 'Bar', cents: 900 })]);
  assert.equal(e.view().purchases[0].approved, false);
});

// ---- Solana

test('the test network is down: the trip goes on and says so', async () => {
  for (const mode of ['down', 'send-down'] as const) {
    const chain = new FakeChain(); chain.mode = mode;
    const { e, clock } = await setup({ chain });
    assert.equal(e.view().card.status, 'active', mode);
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
  state.receipts.push({ id: 'r99', kind: 'pay', state: 'sending', cents: 5000, member: who[0] });
  state.chain.push({ id: 'r99', kind: 'pay', cents: 5000, member: who[0], moves: [], memo: 'x', signed, since: -9_000_000, next: 0, sentAt: -9_000_000 });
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
  await e.act(who[0], { do: 'shop', merchant: 'Bar', cents: 3000 });
  await e.act(who[0], { do: 'claim', purchase: e.view().purchases[0].id, scope: 'everyone' });
  const again = new Engine(JSON.parse(store.json) as TripState, { ...deps, vibed: new FakeVibed(structuredClone(vibed.state)) });
  await idle(again);
  assert.equal(again.view().card.balance, 6000);
});

test('a trip with an empty pot can still be closed', async () => {
  const { e, who, idle } = await setup({ pays: [10000] });
  await e.act(who[0], { do: 'shop', merchant: 'Tasca Azul', cents: 4820 });
  await e.act(who[0], { do: 'claim', purchase: e.view().purchases[0].id, scope: 'everyone' });
  await idle();
  assert.equal(e.view().pot, 0);
  await e.act(who[0], { do: 'settle' });
  assert.ok(e.view().settled && !e.view().settling);
  assert.equal(e.view().back, 0);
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
  await e.act(who[0], { do: 'claim', purchase: e.view().purchases[0].id, scope: { big: 'x'.repeat(5000) } } as any);
  assert.equal(e.view().purchases[0].scope, 'everyone');
  assert.ok(JSON.stringify(e.view()).length < 8000);
  clock.t += 20_000;
  await assert.rejects(async () => { for (let i = 0; i < 60; i++) await e.act(who[0], { do: 'lastday', on: true }); }, /a lot at once/);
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
  /** Paid enough, but the background has not worked yet. */
  const early = async (steps: number, vibed?: FakeVibed) => { const s = await setup({ pays: [0], vibed }); await s.e.act(s.who[0], { do: 'pay', cents: 20000 }); for (let i = 0; i < steps; i++) { await s.e.step(); s.clock.t += 500; } return s; };
  const tooMuch = async () => { const s = await setup(); await s.e.act(s.who[0], { do: 'shop', merchant: 'Surf lesson', cents: 8500 }); return s; };
  const states: Record<string, [make: () => Promise<Trip>, settle: boolean]> = {
    'nobody paid': [() => setup({ pays: [0, 0] }), false],
    'payment on its way': [() => early(1), false],
    'card on its way': [() => early(3, broken({ payment: () => 'before', simulatePaid: () => 'before' })), false],
    'too little for a card': [() => setup({ pays: [3000, 2000] }), true],
    'card running': [() => setup(), true],
    'frozen': [async () => { const s = await setup(); await s.e.act(s.who[0], { do: 'freeze', on: true }); return s; }, true],
    'purchase not claimed': [async () => { const s = await setup(); await s.e.act(s.who[0], { do: 'shop', merchant: 'Bar', cents: 900 }); return s; }, true],
    'too little on the card': [tooMuch, true],
    'what was missing is on its way': [async () => { const s = await tooMuch(); await s.e.act(s.who[1], { do: 'load', purchase: s.e.view().purchases[0].id }); return s; }, false],
    'too little on a frozen card': [async () => { const s = await tooMuch(); await s.e.act(s.who[1], { do: 'freeze', on: true }); return s; }, true],
    'card refused': [() => setup({ vibed: broken({ payForCard: () => new VibedError(400, 'NO', 'no') }) }), true],
    'card never comes': [() => setup({ vibed: forever() }), true],
    'live answer after paying': [() => setup({ vibed: broken({ card: () => new LiveModeError('x') }) }), true],
    'purchase being checked': [silent, false],
    'purchase checked for too long': [async () => { const s = await silent(); await s.idle(); return s; }, true],
    'settled': [async () => { const s = await setup(); await s.e.act(s.who[0], { do: 'settle' }); await s.idle(); return s; }, false],
  };
  for (const [name, [make, settle]] of Object.entries(states)) {
    for (const restarted of [false, true]) {
      for (const what of ['pay', 'shop', 'claim', 'load', 'freeze', 'lastday', 'settle'] as const) {
        const s = await make();
        const e = restarted ? s.restart() : s.e;
        const { can, purchases } = e.view();
        assert.equal(can.settle, settle, `${name}: settle`);
        const open = purchases.find((p) => p.approved && !p.claimedBy);
        const action = { pay: { do: 'pay', cents: 1000 }, shop: { do: 'shop', merchant: 'Bar', cents: 500 }, claim: { do: 'claim', purchase: open?.id ?? 'none', scope: 'everyone' }, load: { do: 'load', purchase: purchases.at(-1)?.id ?? 'none' }, freeze: { do: 'freeze', on: true }, lastday: { do: 'lastday', on: true }, settle: { do: 'settle' } }[what] as Action;
        const refused = await e.act(s.who[0], action).then(() => null, (x) => x as Error & { code?: string });
        if (what === 'claim' && !open && can.claim) { assert.equal(refused?.code, 'NO_PURCHASE'); continue; }
        assert.equal(refused === null, can[what], `${name}${restarted ? ', restarted' : ''}: ${what} ${refused?.message ?? 'worked'}`);
      }
    }
  }
});

test('an answer without a balance counts as no answer', async () => {
  const { e, vibed, who, idle } = await setup({ vibed: broken({ simulatePurchase: () => 'after' }) });
  const real = vibed.card.bind(vibed); let blank = true;
  vibed.card = async (id) => { const c = await real(id); if (blank) delete (c as any).balance_usd; return c; };
  await e.act(who[0], { do: 'shop', merchant: 'Bar', cents: 900 });
  assert.equal(e.view().card.balance, 6000, 'not zero');
  assert.equal(e.view().checking, true);
  blank = false;
  await idle();
  agree(e, vibed);
});

test('the answer is lost and looking is refused for good: it is still looked up later', async () => {
  let shut = false;
  const vibed = broken({ simulatePurchase: () => (shut = true, 'after'), transactions: () => (shut ? new VibedError(401, 'UNAUTHORIZED', 'no') : undefined) });
  const { e, who, idle } = await setup({ vibed });
  await e.act(who[0], { do: 'shop', merchant: 'Bar', cents: 900 });
  assert.equal(e.view().checking, true);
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
  const known = Object.values(vibed.state.txs)[0][0];
  assert.equal(await calls(() => e.sync({ card_id: 'c', transaction: known })), 0);
  assert.equal(await calls(() => e.sync({ transaction: { id: known.id } })), 2, 'news without a status is looked up');
  assert.equal(await calls(async () => { await e.act(who[0], { do: 'claim', purchase: e.view().purchases[0].id, scope: 'everyone' }); await idle(); }), 3, 'a refill');
  assert.equal(await calls(() => e.act(who[0], { do: 'freeze', on: true })), 1);
  agree(e, vibed);
});

test('a freeze that changes nothing leaves nobody waiting', async () => {
  const vibed = new FakeVibed(emptyFake());
  vibed.freeze = async (id) => ({ id, status: 'active' });
  const { e, who } = await setup({ vibed });
  await assert.rejects(e.act(who[0], { do: 'freeze', on: true }), /did not change/);
  assert.equal(e.view().checking, false);
  const lostToo = broken({ freeze: () => 'before' });
  const s = await setup({ vibed: lostToo });
  await s.e.act(s.who[0], { do: 'freeze', on: true }).catch(() => {});
  await s.idle();
  assert.equal(s.e.view().checking, false);
  assert.equal(s.e.view().can.shop, true);
});

test('money that never went out comes back when the trip is settled', async () => {
  for (const kind of ['issue', 'load'] as const) {
    const s = await setup({ vibed: broken({ [kind === 'issue' ? 'payForCard' : 'payForLoad']: () => 'before' }), pays: [0] });
    const { who, clock, store, restart, idle, vibed } = s;
    await s.e.act(who[0], { do: 'pay', cents: 20000 });
    while (!s.e.s.cardJob && s.e.view().card.status === 'none') { await s.e.step(); clock.t += 100; }
    if (kind === 'load') {
      await idle();
      await s.e.act(who[0], { do: 'shop', merchant: 'Bar', cents: 3000 });
      await s.e.act(who[0], { do: 'claim', purchase: s.e.view().purchases[0].id, scope: 'everyone' });
    }
    assert.ok(s.e.s.cardJob && !s.e.s.cardJob.asked, kind);
    // The server was away for a while; the first thing that happens is that someone settles.
    clock.t += 100_000;
    const again = restart();
    await again.act(who[0], { do: 'settle' });
    await idle(again);
    const v = again.view(), spent = kind === 'load' ? 3000 : 0;
    assert.equal(v.fees, kind === 'issue' ? 0 : 2190);
    assert.equal(v.onCardAtEnd, kind === 'issue' ? 0 : 3000);
    assert.equal(v.back + v.fees + spent + v.onCardAtEnd, 20000);
    assert.equal(cards(vibed).length, kind === 'issue' ? 0 : 1);
    assert.ok(store.json);
  }
});

test('settled while a payment link is on its way: nothing is paid any more', async () => {
  const vibed = new FakeVibed(emptyFake());
  let release = () => {}; const real = vibed.payForCard.bind(vibed);
  vibed.payForCard = async (...a) => { await new Promise<void>((r) => { release = r; }); return real(...a); };
  const s = await setup({ vibed, pays: [0] });
  await s.e.act(s.who[0], { do: 'pay', cents: 20000 });
  while (!s.e.s.cardJob) { await s.e.step(); s.clock.t += 500; }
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
  assert.equal(e.view().checking, true);
  down = false; await ring();
  assert.equal(e.view().purchases.length, 1);
});

test('news during a purchase is not lost with its answer', async () => {
  const vibed = broken({ transactions: (n) => (n === 1 ? 'before' : undefined) }); // and the first look fails
  const { e, who, idle, store } = await setup({ vibed });
  let news: Promise<void> | undefined;
  const real = vibed.simulatePurchase.bind(vibed);
  vibed.simulatePurchase = async (...a) => { const answer = await real(...a); vibed.simulatePurchase = real; const { transaction } = await real(a[0], 700, 'Tram'); news = e.sync({ transaction }); return answer; };
  await Engine.prototype.act.call(e, who[0], { do: 'shop', merchant: 'Bar', cents: 900 }); // both run side by side, so the check comes after both
  await news; await idle();
  assert.equal(store.json, JSON.stringify(e.s));
  assert.deepEqual(e.view().purchases.map((p) => p.merchant), ['Bar', 'Tram']);
  agree(e, vibed);
});

test('a payment that waited while the card took long still gets its full time on Solana', async () => {
  const vibed = new FakeVibed(emptyFake());
  const s = await setup({ vibed, pays: [20000, 0] });
  await s.e.act(s.who[0], { do: 'shop', merchant: 'Bar', cents: 4000 });
  const real = vibed.payForLoad.bind(vibed);
  let paid: Promise<void> | undefined;
  vibed.payForLoad = async (...a) => { paid = s.e.act(s.who[1], { do: 'pay', cents: 1000 }); await paid; s.clock.t += 40_000; return real(...a); };
  await s.e.act(s.who[0], { do: 'claim', purchase: s.e.view().purchases[0].id, scope: 'everyone' });
  await s.idle();
  assert.ok(paid);
  assert.equal(s.e.view().chain, 'devnet');
  assert.ok(s.e.view().receipts.every((r) => r.state === 'confirmed'));
  agree(s.e, vibed, s.chain);
});

test('after a refusal not every tap starts over; paying in does', async () => {
  const vibed = broken({ payForCard: (n) => (n === 1 ? new VibedError(400, 'NO', 'no') : undefined) });
  const { e, who, idle } = await setup({ vibed, pays: [20000, 0] });
  assert.equal(vibed.calls.payForCard, 1);
  await e.act(who[0], { do: 'freeze', on: true }).catch(() => {});
  await e.act(who[0], { do: 'pay', cents: 1 }).catch(() => {});
  await idle();
  assert.equal(vibed.calls.payForCard, 1);
  assert.match(e.view().notice!, /back in the pot/);
  assert.equal(e.view().can.settle, true);
  await e.act(who[1], { do: 'pay', cents: 1000 });
  await idle();
  assert.equal(e.view().card.status, 'active');
});

test('a purchase claimed while the card is frozen is made up for when it is unfrozen', async () => {
  const { e, who, vibed, idle } = await setup();
  await e.act(who[0], { do: 'shop', merchant: 'Bar', cents: 4000 });
  await e.act(who[1], { do: 'freeze', on: true });
  await e.act(who[0], { do: 'claim', purchase: e.view().purchases[0].id, scope: 'everyone' });
  await idle();
  assert.equal(e.view().card.balance, 2000, 'a frozen card is not refilled');
  await e.act(who[1], { do: 'freeze', on: false });
  await idle();
  assert.equal(e.view().card.balance, 6000);
  agree(e, vibed);
});

test('a purchase claimed during a running freeze or unfreeze is made up for', async () => {
  const vibed = new FakeVibed(emptyFake());
  const { e, who, idle } = await setup({ vibed });
  await e.act(who[0], { do: 'shop', merchant: 'Bar', cents: 4000 });
  await e.act(who[1], { do: 'freeze', on: true });
  const real = vibed.freeze.bind(vibed);
  let claimed: Promise<void> | undefined;
  vibed.freeze = async (...a) => { claimed = e.act(who[0], { do: 'claim', purchase: e.view().purchases[0].id, scope: 'everyone' }); await claimed; return real(...a); };
  await e.act(who[1], { do: 'freeze', on: false });
  await idle();
  assert.ok(claimed);
  assert.equal(e.view().card.balance, 6000);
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
  assert.equal(s.e.view().checking, false);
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
  await s.e.act(s.who[0], { do: 'freeze', on: true });
  assert.equal(s.e.view().settled, true);
  assert.equal(s.e.view().checking, false);
  await s.idle();
  assert.equal(await s.e.step(), Infinity);
});

// ---- a sandbox without room, and a card that is gone

const FULL = () => new VibedError(400, 'BAD_REQUEST', 'The sandbox holds up to 50 open cards. Close some or reset.');

test('no room for another card: this one trip goes on with the stand-in, also after a restart', async () => {
  const vibed = broken({ simulatePaid: FULL });
  const s = await setup({ vibed });
  let e = s.e;
  assert.equal(e.view().engine, 'local');
  assert.equal(e.view().card.status, 'active');
  assert.equal(e.view().pot, 31810);
  assert.equal(cards(vibed).length, 0, 'nothing was made at the real service');
  await e.act(s.who[0], { do: 'shop', merchant: 'Bar', cents: 4000 });
  e = s.restart();
  assert.deepEqual([e.view().engine, e.view().card.balance, e.view().purchases.map((p) => p.merchant)], ['local', 2000, ['Bar']]);
  const asked = { ...vibed.calls };
  await e.act(s.who[0], { do: 'claim', purchase: e.view().purchases[0].id, scope: 'everyone' });
  await s.idle(e);
  assert.equal(e.view().card.balance, 6000);
  await e.act(s.who[1], { do: 'freeze', on: true });
  await e.act(s.who[0], { do: 'shop', merchant: 'Bar', cents: 500 });
  assert.equal(e.view().purchases[1].reason, 'frozen');
  const ours = Object.values(e.s.standIn!.cards)[0], balance = ours.balance_usd;
  ours.balance_usd = 1; // a look would see this
  await e.sync({ transaction: { id: 'theirs', status: 'success', amount_usd: -5 } });
  assert.equal(e.view().card.balance, 6000, 'news from the real service is not about this card');
  ours.balance_usd = balance;
  await e.act(s.who[0], { do: 'settle' });
  await s.idle(e);
  const v = e.view();
  assert.equal(v.back + v.fees + 4000 + v.onCardAtEnd, 40000);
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
  assert.equal(a.e.view().card.balance, 6000);
  // Said full, and then no answer: no change either, and nothing is given back.
  let down = false;
  const b = await setup({ vibed: broken({ simulatePaid: () => (down = true, FULL()), payment: () => (down ? 'before' : undefined) }), pays: [20000] });
  assert.equal(b.e.view().engine, 'sandbox');
  assert.equal(b.e.view().card.loading, 6000);
  // Any other refusal stays what it is, before and after the payment was asked for.
  const d = await setup({ vibed: broken({ simulatePaid: () => new VibedError(400, 'BAD_REQUEST', 'Check the request body.') }), pays: [20000] });
  assert.equal(d.e.view().engine, 'sandbox');
  assert.equal(d.e.view().card.loading, 6000);
  const c = await setup({ vibed: broken({ payForCard: () => new VibedError(400, 'BAD_REQUEST', 'Check the request body.') }), pays: [20000] });
  assert.equal(c.e.view().engine, 'sandbox');
  assert.match(c.e.view().notice!, /back in the pot/);
});

test('the card is gone in the middle of a trip: everyone is told, and the pot goes home', async () => {
  for (const what of ['shop', 'freeze', 'claim', 'news'] as const) {
    const vibed = new FakeVibed(emptyFake());
    const { e, who, idle } = await setup({ vibed });
    await e.act(who[0], { do: 'shop', merchant: 'Bar', cents: 4000 });
    vibed.state.cards = {}; vibed.state.txs = {}; // somebody has reset the sandbox
    if (what === 'claim') { await e.act(who[0], { do: 'claim', purchase: e.view().purchases[0].id, scope: 'everyone' }); await idle(); }
    else if (what === 'news') await e.sync({});
    else await assert.rejects(e.act(who[0], what === 'shop' ? { do: 'shop', merchant: 'Bar', cents: 500 } : { do: 'freeze', on: true }), /card is gone/);
    await idle();
    const v = e.view();
    assert.match(v.notice!, /card is gone/, what);
    assert.equal(v.checking, false, what);
    assert.equal(v.members.reduce((s, m) => s + m.left, 0), v.pot, 'the lost money is not counted any more');
    assert.deepEqual([v.can.shop, v.can.freeze, v.can.settle, v.pot], [false, false, true, 31810], what);
    await e.act(who[0], { do: 'settle' });
    assert.equal(e.view().back, 31810);
    assert.equal(e.view().cardGone, true);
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

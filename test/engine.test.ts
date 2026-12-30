import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Engine, type Chain, type Deps, type TripState } from '../src/worker/engine.ts';
import { FakeVibed, emptyFake } from '../src/worker/fake-vibed.ts';
import { LiveModeError, VibedError } from '../src/worker/vibed.ts';
import type { Move } from '../src/worker/solana.ts';
import { totalPaid } from '../src/core/ledger.ts';

class FakeChain implements Chain {
  balance: Record<string, number> = { bank: 10_000_000 };
  sent: { moves: Move[]; memo: string }[] = [];
  mode: 'ok' | 'down' | 'expire-once' | 'send-fails-once' | 'slow' = 'ok';
  private wires: Record<string, { moves: Move[]; memo: string; state: 'new' | 'confirmed' | 'expired' }> = {};
  async addressOf(_t: string, p: string) { return `addr-${p}`; }
  async prepare(_t: string, moves: Move[], memo: string) {
    if (this.mode === 'down') throw new Error('no network');
    const id = `sig${Object.keys(this.wires).length}`;
    this.wires[id] = { moves, memo, state: 'new' };
    return { signature: id, wire: id, lastValidBlockHeight: '1' };
  }
  async send(id: string) {
    const w = this.wires[id];
    if (this.mode === 'send-fails-once') { this.mode = 'ok'; throw new Error('429'); }
    if (this.mode === 'slow') return;
    if (this.mode === 'expire-once') { w.state = 'expired'; this.mode = 'ok'; return; }
    assert.equal(w.state, 'new', 'a transaction is sent once');
    for (const m of w.moves) {
      assert.ok((this.balance[m.from] ?? 0) >= m.cents, `${m.from} has too little on chain`);
      this.balance[m.from] -= m.cents; this.balance[m.to] = (this.balance[m.to] ?? 0) + m.cents;
    }
    w.state = 'confirmed'; this.sent.push(w);
  }
  land(id: string) { this.mode = 'ok'; return this.send(id); }
  async status(id: string) { const s = this.wires[id].state; return s === 'new' ? 'waiting' as const : s; }
}

async function setup(over: { vibed?: FakeVibed; chain?: FakeChain | null; pays?: number[]; limit?: number } = {}) {
  let clock = 0;
  const vibed = over.vibed ?? new FakeVibed(emptyFake());
  const chain = over.chain === undefined ? new FakeChain() : over.chain;
  let saved = '';
  const deps: Deps = { vibed, engine: 'local', chain, save: (s) => { saved = JSON.stringify(s); }, changed: () => {}, now: () => clock, sleep: async (ms) => { clock += ms; } };
  const e = await Engine.create('TESTTRIP', { name: 'Lisbon', limit: over.limit ?? 6000 }, deps);
  const who: string[] = [];
  for (const [i, cents] of (over.pays ?? [12000, 12000, 10000, 6000]).entries()) {
    const j = await e.join(`P${i}`);
    assert.equal(await e.who(j.token), j.member);
    who.push(j.member);
    if (cents) await e.act(j.member, { do: 'pay', cents });
  }
  const idle = async (x = e) => { while (x.busy) await x.run(); };
  await idle();
  return { e, who, vibed, chain, deps, idle, saved: () => JSON.parse(saved) as TripState };
}
const onlyCard = (v: FakeVibed) => Object.values(v.state.cards)[0];

test('a whole trip: chip in, card, purchase, claim, refill, freeze, settle', async () => {
  const { e, who, vibed, chain, idle } = await setup();
  let v = e.view();
  assert.equal(v.card.status, 'active');
  assert.equal(v.pot, 31810);
  assert.equal(v.card.balance, 6000);
  assert.equal(onlyCard(vibed).balance_usd, 60);
  assert.equal(chain!.balance.pot, v.pot, 'the pot on chain is the pot on the page');

  await e.act(who[2], { do: 'shop', merchant: 'Tasca Azul', cents: 4820 });
  await idle();
  assert.equal(e.view().card.balance, 1180, 'no refill before someone claims it');
  await e.act(who[2], { do: 'claim', purchase: e.view().purchases[0].id, scope: 'everyone' });
  await idle();
  v = e.view();
  assert.equal(v.card.balance, 6000);
  assert.equal(onlyCard(vibed).balance_usd, 60);
  assert.equal(chain!.balance.pot, v.pot);

  await e.act(who[3], { do: 'freeze', on: true });
  assert.equal(onlyCard(vibed).frozen, true);
  await e.act(who[0], { do: 'shop', merchant: 'Kiosk', cents: 500 });
  assert.equal(e.view().purchases[1].reason, 'frozen');
  assert.equal(e.view().card.balance, 6000);
  await e.act(who[1], { do: 'freeze', on: false });
  await e.act(who[0], { do: 'shop', merchant: 'Boat', cents: 6001 });
  assert.equal(e.view().purchases[2].reason, 'limit');

  await e.act(who[0], { do: 'settle' });
  await idle();
  v = e.view();
  assert.equal(v.settled, true);
  assert.equal(chain!.balance.pot, 0);
  v.members.forEach((m) => assert.equal(chain!.balance[`member:${m.id}`], m.back));
  assert.equal(v.members.reduce((s, m) => s + m.back, 0), v.back);
  assert.ok(v.receipts.every((r) => r.state === 'confirmed' && r.signature));
  assert.equal(totalPaid(e.s.ledger), v.back + v.fees + 4820 + v.onCardAtEnd);
  await assert.rejects(e.act(who[0], { do: 'pay', cents: 1000 }), /settled/);
});

test('the test network is down: the trip goes on and says so', async () => {
  const chain = new FakeChain(); chain.mode = 'down';
  const { e } = await setup({ chain });
  const v = e.view();
  assert.equal(v.card.status, 'active');
  assert.equal(v.chain, 'off');
  assert.ok(v.receipts.every((r) => r.state === 'offline' && !r.signature));
});

test('an expired transaction is signed again and moves the money once', async () => {
  const chain = new FakeChain(); chain.mode = 'expire-once';
  const { e } = await setup({ chain, pays: [5000] });
  assert.equal(e.view().pot, 5000);
  assert.equal(chain.balance.pot, 5000);
  assert.equal(chain.sent.length, 1);
});

test('the issuer refuses the card: the money is back in the pot', async () => {
  class Refusing extends FakeVibed { override async payForCard(): Promise<never> { throw new VibedError(400, 'CARDHOLDER_REJECTED', 'no'); } }
  const { e } = await setup({ vibed: new Refusing(emptyFake()) });
  const v = e.view();
  assert.equal(v.pot, 40000); assert.equal(v.fees, 0); assert.equal(v.card.status, 'none');
  assert.ok(v.feed.some((f) => f.kind === 'trouble'));
});

test('a busy issuer is asked again with the same key and never pays twice', async () => {
  let fails = 3; const keys = new Set<string>();
  class Busy extends FakeVibed {
    override async payForCard(c: number, r: string, l: string, p: string, k: string) { keys.add(k); if (fails-- > 0) throw new VibedError(503, 'PROVIDER_BUSY', 'busy', 1); return super.payForCard(c, r, l, p, k); }
  }
  const { e, vibed } = await setup({ vibed: new Busy(emptyFake()) });
  assert.equal(e.view().card.status, 'active');
  assert.equal(keys.size, 1);
  assert.equal(Object.keys(vibed.state.cards).length, 1);
});

test('after a restart the open work goes on where it stopped', async () => {
  const { e, who, deps, saved, vibed } = await setup();
  await e.act(who[0], { do: 'shop', merchant: 'Bar', cents: 3000 });
  await e.act(who[0], { do: 'claim', purchase: e.view().purchases[0].id, scope: 'everyone' });
  const again = new Engine(saved(), { ...deps, vibed: new FakeVibed(structuredClone(vibed.state)) });
  while (again.busy) await again.run();
  assert.equal(again.view().card.balance, 6000);
});

test('rules that protect the group', async () => {
  const { e, who } = await setup();
  await assert.rejects(e.who('nope'), /not part/);
  await assert.rejects(e.who(null), /not part/);
  await assert.rejects(e.join('p0'), /taken/);
  await assert.rejects(e.join('<>'), /nickname/);
  await assert.rejects(e.act(who[0], { do: 'pay', cents: 1.5 } as any), /at least/);
  await assert.rejects(e.act(who[0], { do: 'pay', cents: 50_000 }), /At most/);
  await assert.rejects(e.act(who[0], { do: 'nonsense' } as any), /Unknown/);
  const joined = await e.join('Zoe <b>');
  assert.equal(e.view().members.at(-1)!.name, 'Zoe b');
  assert.ok(!JSON.stringify(e.view()).includes(joined.token));
  assert.ok(!JSON.stringify(e.s).includes(joined.token), 'only the hash is stored');
});

test('a trip with an empty pot can still be closed', async () => {
  const { e, who, idle } = await setup({ pays: [10000] });
  await e.act(who[0], { do: 'shop', merchant: 'Tasca Azul', cents: 4820 });
  await e.act(who[0], { do: 'claim', purchase: e.view().purchases[0].id, scope: 'everyone' });
  await idle();
  assert.equal(e.view().pot, 0);
  await e.act(who[0], { do: 'settle' });
  const v = e.view();
  assert.ok(v.settled && !v.settling);
  assert.equal(v.back, 0);
  assert.ok(!v.receipts.some((r) => r.kind === 'back'));
});

test('a freeze and a purchase at the same moment never cross', async () => {
  const { e, who } = await setup();
  await Promise.all([e.act(who[0], { do: 'freeze', on: true }), e.act(who[1], { do: 'shop', merchant: 'Bar', cents: 900 })]);
  assert.equal(e.view().purchases[0].approved, false);
});

// ---- what the review asked for

/** An engine whose background work is held back until the test lets it run. */
async function paused(over: { vibed?: FakeVibed; chain?: FakeChain } = {}) {
  let clock = 0; const chain = over.chain ?? new FakeChain(); const vibed = over.vibed ?? new FakeVibed(emptyFake());
  const gate = { open: false, wait: [] as (() => void)[] };
  const deps: Deps = { vibed, engine: 'local', chain: { addressOf: (t, p) => chain.addressOf(t, p), prepare: async (t, m, memo) => { if (!gate.open) await new Promise<void>((r) => gate.wait.push(r)); return chain.prepare(t, m, memo); }, send: (w) => chain.send(w), status: (x) => chain.status(x) }, save: () => {}, changed: () => {}, now: () => clock, sleep: async (ms) => { clock += ms; } };
  const e = await Engine.create('TESTTRIP', { limit: 6000 }, deps);
  const release = async () => { gate.open = true; gate.wait.splice(0).forEach((r) => r()); while (e.busy && !e.stalled) await e.run(); };
  return { e, chain, vibed, gate, release };
}

test('nobody can settle while a payment is on its way', async () => {
  const { e, chain, gate, release } = await paused();
  const a = (await e.join('A')).member, b = (await e.join('B')).member;
  await e.act(a, { do: 'pay', cents: 12000 });
  await release();
  gate.open = false;
  await e.act(b, { do: 'pay', cents: 7000 });
  await assert.rejects(e.act(a, { do: 'settle' }), /still on its way/);
  await release();
  await e.act(a, { do: 'settle' });
  await release();
  assert.equal(chain.balance.pot, 0, 'nothing is left behind on chain');
  assert.equal(e.view().members[1].paid, 7000);
});

test('switching the card on is tried again until it works, with one card only', async () => {
  let fails = 2;
  class Shy extends FakeVibed { override async simulateActivate(id: string, k: string) { if (fails-- > 0) throw new VibedError(503, 'PROVIDER_BUSY', 'busy'); return super.simulateActivate(id, k); } }
  const { e, vibed } = await setup({ vibed: new Shy(emptyFake()) });
  assert.equal(e.view().card.status, 'active');
  assert.equal(Object.keys(vibed.state.cards).length, 1);
});

test('a paid load that is slow is never booked twice and lands later', async () => {
  let slow = true;
  class Slow extends FakeVibed { override async payment(id: string) { const p = await super.payment(id); return slow ? { ...p, status: 'processing' } : p; } override async simulatePaid(id: string, k: string) { const p = await super.simulatePaid(id, k); return slow ? { ...p, status: 'processing' } : p; } }
  let clock = 0;
  const vibed = new Slow(emptyFake());
  const e = await Engine.create('TESTTRIP', { limit: 6000 }, { vibed, engine: 'local', chain: null, save: () => {}, changed: () => {}, now: () => clock, sleep: async (ms) => { clock += ms; } });
  const m = (await e.join('A')).member;
  await e.act(m, { do: 'pay', cents: 20000 });
  while (e.busy && !e.stalled) await e.run();
  assert.equal(e.stalled, true);
  assert.equal(e.view().pot, 20000 - 8190, 'the money stays with the card');
  assert.equal(e.view().card.loading, 6000);
  await e.run();
  assert.equal(e.view().feed.filter((f) => f.kind === 'trouble').length, 1, 'said once');
  slow = false;
  while (e.busy) await e.run();
  assert.equal(e.view().card.balance, 6000);
  assert.equal(Object.keys(vibed.state.cards).length, 1);
});

test('a live answer stops the work at once', async () => {
  let asked = 0;
  class Live extends FakeVibed { override async payForCard(): Promise<never> { asked++; throw new LiveModeError('live'); } }
  const { e } = await setup({ vibed: new Live(emptyFake()) });
  assert.equal(asked, 1);
  assert.equal(e.view().pot, 40000);
});

test('a transaction that could not be sent is sent again', async () => {
  const chain = new FakeChain(); chain.mode = 'send-fails-once';
  const { e } = await setup({ chain, pays: [5000] });
  assert.equal(e.view().receipts[0].state, 'confirmed');
  assert.equal(chain.sent.length, 1);
});

test('long after a restart a payment that landed counts as confirmed', async () => {
  const chain = new FakeChain();
  const { e, deps, who, saved } = await setup({ chain, pays: [0] });
  const state = saved();
  const signed = await chain.prepare('', [{ from: 'bank', to: 'pot', cents: 5000 }], 'x');
  await chain.land(signed.wire);
  state.receipts.push({ id: 'r99', kind: 'pay', state: 'sending', cents: 5000, member: who[0] });
  state.jobs.push({ lane: 'chain', id: 'r99', kind: 'pay', cents: 5000, member: who[0], moves: [], memo: 'x', signed, since: -9_000_000, sentAt: -9_000_000 });
  const again = new Engine(state, deps);
  while (again.busy) await again.run();
  assert.equal(again.view().receipts[0].state, 'confirmed');
  assert.equal(again.view().pot, 5000);
  assert.equal(e.view().pot, 0);
});

test('two equal payments are two transactions', async () => {
  const { chain, e, who, idle } = await setup({ pays: [1000] });
  await e.act(who[0], { do: 'pay', cents: 1000 });
  await idle();
  assert.equal(new Set(chain!.sent.map((s) => s.memo)).size, 2);
});

test('a purchase whose answer got lost is found, not bought again', async () => {
  class Lossy extends FakeVibed { override async simulatePurchase(id: string, c: number, m: string): Promise<never> { await super.simulatePurchase(id, c, m); throw new VibedError(0, 'NETWORK', 'timeout'); } }
  const { e, who, vibed } = await setup({ vibed: new Lossy(emptyFake()) });
  await e.act(who[0], { do: 'shop', merchant: 'Bar', cents: 900 });
  assert.equal(e.view().purchases.length, 1);
  assert.equal(e.view().card.balance, 5100);
  assert.equal(onlyCard(vibed).balance_usd, 51);
});

test('a purchase the card service reports by itself appears once', async () => {
  const { e, vibed } = await setup();
  await vibed.simulatePurchase(onlyCard(vibed).id, 1240, 'Tram tickets');
  await Promise.all([e.sync(), e.sync()]);
  assert.deepEqual(e.view().purchases.map((p) => [p.merchant, p.cents, p.approved]), [['Tram tickets', 1240, true]]);
  assert.equal(e.view().card.balance, 4760);
});

test('nothing a phone sends ends up unchecked in the feed', async () => {
  const { e, who } = await setup();
  await e.act(who[0], { do: 'shop', merchant: 'Bar', cents: 900 });
  await e.act(who[0], { do: 'claim', purchase: e.view().purchases[0].id, scope: { big: 'x'.repeat(5000) } } as any);
  assert.equal(e.view().feed.at(-1)!.text ?? e.view().feed.findLast((f) => f.kind === 'claimed')!.text, 'everyone');
  assert.ok(JSON.stringify(e.view()).length < 8000);
  const same = await Promise.allSettled([e.join('Zed'), e.join('zed')]);
  assert.deepEqual(same.map((r) => r.status).sort(), ['fulfilled', 'rejected']);
  await e.act(who[0], { do: 'settle' });
  await assert.rejects(e.act(who[0], { do: 'lastday', on: true }), /settled/);
});

test('a failing store stops the lane, not the process', async () => {
  let broken = false; const logs: string[] = [];
  const e = await Engine.create('TESTTRIP', {}, { vibed: new FakeVibed(emptyFake()), engine: 'local', chain: null, save: () => { if (broken) throw new Error('disk'); }, changed: () => {}, now: () => 0, sleep: async () => {}, log: (t) => logs.push(t) });
  const m = (await e.join('A')).member;
  broken = true;
  await assert.rejects(e.act(m, { do: 'pay', cents: 1000 }));
  await e.run();
  assert.ok(logs.some((l) => l.includes('disk')));
});

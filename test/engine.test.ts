import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Engine, type Chain, type Deps, type TripState } from '../src/worker/engine.ts';
import { FakeVibed, emptyFake } from '../src/worker/fake-vibed.ts';
import { VibedError } from '../src/worker/vibed.ts';
import type { Move } from '../src/worker/solana.ts';
import { totalPaid } from '../src/core/ledger.ts';

class FakeChain implements Chain {
  balance: Record<string, number> = { bank: 10_000_000 };
  sent: { moves: Move[]; memo: string }[] = [];
  mode: 'ok' | 'down' | 'expire-once' = 'ok';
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
    if (this.mode === 'expire-once') { w.state = 'expired'; this.mode = 'ok'; return; }
    assert.equal(w.state, 'new', 'a transaction is sent once');
    for (const m of w.moves) {
      assert.ok((this.balance[m.from] ?? 0) >= m.cents, `${m.from} has too little on chain`);
      this.balance[m.from] -= m.cents; this.balance[m.to] = (this.balance[m.to] ?? 0) + m.cents;
    }
    w.state = 'confirmed'; this.sent.push(w);
  }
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

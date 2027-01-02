import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as L from '../src/core/ledger.ts';
import type { Receipt } from '../src/core/protocol.ts';
import { BUS, HOTEL } from '../src/core/example.ts';
import { ontoCard, areFamilies, backGroups, billAgain, caughtUp, feeBases, heldUp, moreFrom, neverUsed, mayStayOut, onCardAtEnd, proofOf, realJoined, sharedBy, toBanks, tripIn, unusedCards, unsentBack, notCounted, transfersOf, usdcOf } from '../web/src/reading.ts';

/** A trip as the page gets it: every load that landed has a receipt, the first one with the price of the card in it. */
function trip() {
  const l = L.newLedger(), receipts: Receipt[] = [];
  L.addMember(l, 'a', 'Ann', { goes: true }); L.addMember(l, 'b', 'Ben', { goes: true }); L.addMember(l, 'k', 'Kim'); L.pay(l, 'k', 50_000);
  const land = (card: string) => {
    const c = L.cardOf(l, card), first = c.status === 'issuing', { cents } = l.loads.findLast((x) => x.card === card)!;
    L.landLoad(l, card); L.observe(l, card, { balance: c.balance + cents, frozen: false });
    receipts.push({ id: `r${receipts.length}`, kind: 'load', state: 'offline', card, cents: L.loadCost(cents) + (first ? L.CARD_PRICE : 0) });
  };
  let n = 0;
  const buy = (card: string, cents: number) => { const c = L.cardOf(l, card); L.observe(l, card, { balance: c.balance - cents, frozen: false }, [...l.purchases.filter((p) => p.card === card), { id: `p${++n}`, merchant: 'Shop', cents, approved: true }]); };
  return { l, receipts, land, buy, view: () => ({ cards: l.cards as any[], receipts, entries: L.entries(l) }) };
}

test('the fee of a small bill was taken on what had to be fetched, not on the bill', () => {
  const { l, land, buy, view } = trip();
  L.take(l, 'a', 'c1'); L.load(l, 'c1', 600);
  const bases = () => { const v = view(), b = feeBases(v); return v.entries.map((e, i) => [e.kind, e.cents, e.fee, b[i]]).slice(1); };
  assert.deepEqual(bases(), [['card', -2010, 0, null], ['load', -1000, -30, 1000]], 'also while it is on its way');
  land('c1'); buy('c1', 600);
  assert.deepEqual(bases(), [['card', -2010, 0, null], ['load', -400, 0, null], ['bill', -600, -30, 1000]]);
  L.load(l, 'c1', 5000); land('c1'); buy('c1', 5000);
  assert.deepEqual(bases().at(-1), ['bill', -5000, -138, 4600], 'something was still on the card');
  L.load(l, 'c1', 2000); land('c1'); L.close(l, 'c1', 'lost', 'b');
  assert.deepEqual(bases().at(-1), ['lost', -2000, -60, 2000]);
});

test('whatever happens on two cards: each fee names the loads it was taken on', () => {
  let x = 7; const rnd = (n: number) => (x = (x * 48271) % 2147483647) % n;
  let named = 0;
  for (let round = 0; round < 300; round++) {
    const { l, land, buy, view } = trip();
    L.take(l, 'a', 'c1'); L.take(l, 'b', 'c2');
    for (let i = 0; i < 14; i++) {
      const c = l.cards[rnd(2)];
      if (c.loading) land(c.id); else if (c.balance >= 50 && rnd(2)) buy(c.id, 50 + rnd(c.balance - 49));
      else if (L.toLoad(c, 50 + rnd(6000))) try { L.load(l, c.id, 50 + rnd(6000)); } catch { /* the pot is not enough */ }
    }
    if (rnd(3) === 0) L.close(l, 'c1', 'lost', 'b');
    const v = view(), bases = feeBases(v);
    for (const card of ['c1', 'c2']) {
      const bills = l.purchases.filter((p) => p.card === card).map((p) => l.seen[p.id]), loads = l.loads.filter((y) => y.card === card);
      const sum = (from: number, to: number) => loads.reduce((s, y) => s + (y.at > from && y.at < to ? y.cents : 0), 0);
      let from = 0, k = 0;
      v.entries.forEach((e, i) => {
        if (e.card !== card || e.kind === 'card') return;
        if (e.kind === 'bill') { assert.equal(bases[i], sum(from, bills[k]) || null); from = bills[k++]; } else assert.equal(bases[i], e.fee ? sum(bills.at(-1) ?? 0, Infinity) : null);
        if (bases[i]) named++;
      });
    }
  }
  assert.ok(named > 900, String(named));
});

test('a receipt is missing: no amount rather than a wrong one', () => {
  const { l, receipts, land, buy, view } = trip();
  L.take(l, 'a', 'c1'); L.load(l, 'c1', 3000); land('c1'); buy('c1', 3000); L.load(l, 'c1', 5000); land('c1'); buy('c1', 5000);
  receipts.shift();
  assert.deepEqual(feeBases(view()).filter((b) => b !== null), []);
});

test('cards that were never made are known from before the end', () => {
  const { l } = trip();
  L.take(l, 'a', 'c1'); L.take(l, 'b', 'c2'); L.load(l, 'c1', 1000); L.landLoad(l, 'c1');
  const before = l.cards.map(({ id, holder }) => ({ id, holder }));
  assert.deepEqual(unusedCards(before, { settled: false, cards: l.cards as any[] }), []);
  L.settle(l);
  assert.deepEqual(unusedCards(before, { settled: true, cards: l.cards as any[] }), [{ id: 'c2', holder: 'b' }]);
});

/** The members and cards as the server tells them. */
const told = (l: L.Ledger) => { const end = l.end ?? L.outcome(l); return { members: l.members.map((m, i) => ({ ...m, back: end.back[i], keeps: end.keeps[i] })) as any[], cards: l.cards.map((c) => ({ ...c, left: L.onCard(l, c.id), owes: end.owes[c.id] ?? 0, can: { lose: !c.loading } })) as any[] }; };
const atEnd = (l: L.Ledger, card = 0) => { const v = told(l); return onCardAtEnd(v, v.cards[card]); };

test('money on a card at the end: what the holder keeps, what is the others’, and what never arrived', () => {
  const { l, land } = trip(); L.pay(l, 'a', 10_000); // Kim has paid in $500, Ann $100
  L.take(l, 'a', 'c1'); L.load(l, 'c1', 2000);
  const after = L.outcome(l).back[0];
  assert.deepEqual(atEnd(l), { coming: 2000, held: 0, own: 0, others: 0, back: after }, 'on its way: she keeps nothing of it');
  land('c1');
  assert.deepEqual(atEnd(l), { coming: 0, held: 2000, own: 2000, others: 0, back: 10_000 - (2010 + 60) / 2 - 2000 }, 'each of the two bears half of the costs');
  L.load(l, 'c1', 30_000); land('c1');
  const much = atEnd(l);
  const part = 10_000 - (2010 + 60 + 840) / 2; // for the second bill $280 was missing on the card
  assert.deepEqual(much, { coming: 0, held: 30_000, own: part, others: 30_000 - part, back: 0 }, 'more than her part: she gets nothing from the pot');
  L.settle(l);
  assert.deepEqual(atEnd(l), much, 'and the end says the same');
});

test('a holder who has not paid in keeps nothing, whether it has arrived or not', () => {
  const { l, land } = trip(); L.take(l, 'a', 'c1'); L.load(l, 'c1', 22_800);
  assert.deepEqual(atEnd(l), { coming: 22_800, held: 0, own: 0, others: 0, back: 0 });
  land('c1');
  assert.deepEqual(atEnd(l), { coming: 0, held: 22_800, own: 0, others: 22_800, back: 0 });
});

test('money on two cards, more than one of the holders has: together it is still everything there is', () => {
  const l = L.newLedger(); for (const id of ['a', 'b', 'c']) { L.addMember(l, id, id, { goes: true }); L.pay(l, id, 10_000); }
  for (const [card, who, cents] of [['c1', 'a', 3000], ['c2', 'b', 20_000]] as const) { L.take(l, who, card); L.load(l, card, cents); L.landLoad(l, card); L.observe(l, card, { balance: cents, frozen: false }); }
  const [x, y] = [atEnd(l), atEnd(l, 1)];
  const part = 10_000 - (2 * 2010 + 90 + 600) / 3; // $84.30 for each of the three
  assert.deepEqual(x, { coming: 0, held: 3000, own: 3000, others: 0, back: 0 }, 'what is missing in the pot takes the rest of her part');
  assert.deepEqual(y, { coming: 0, held: 20_000, own: part, others: 20_000 - part, back: 0 });
  assert.deepEqual(L.outcome(l).back, [0, 0, l.pot]);
});

test('the way out that somebody really has when a frozen card holds up the end', () => {
  const { l, land, buy } = trip(); L.take(l, 'a', 'c1'); L.take(l, 'b', 'c2'); for (const c of ['c1', 'c2']) { L.load(l, c, 2000); land(c); }
  const ways = (id: string) => heldUp(told(l), id).map((x) => [x.card.id, x.way]);
  assert.deepEqual(ways('a'), []);
  L.observe(l, 'c1', { balance: 2000, frozen: true });
  assert.deepEqual([ways('a'), ways('b')], [[['c1', 'unfreeze']], [['c1', 'unfreeze or lost']]]);
  L.cardOf(l, 'c1').frozenBy = 'b'; buy('c2', 2000); L.cardOf(l, 'c2').frozen = true;
  assert.deepEqual([ways('a'), ways('b')], [[['c1', 'ask the others']], [['c1', 'unfreeze or lost']]], 'an empty card holds up nothing');
  L.close(l, 'c1', 'lost', 'b');
  assert.deepEqual([ways('a'), L.noSettle(l)], [[], null]);
});

test('a frozen card with money still on its way: it cannot be reported as lost yet, so nobody is told to', () => {
  const { l } = trip(); L.take(l, 'a', 'c1'); L.load(l, 'c1', 2000); L.cardOf(l, 'c1').frozen = true;
  assert.deepEqual(['a', 'b'].map((id) => heldUp(told(l), id)[0].way), ['unfreeze', 'unfreeze']);
});

test('families, or people: the same word everywhere', () => {
  const { l } = trip(), v = (everyonePays: boolean, demo = true) => ({ demo, everyonePays, members: l.members });
  assert.deepEqual([areFamilies(v(false)), areFamilies(v(true))], [true, false]);
  assert.equal(areFamilies(v(false, false)), false, 'in a pot of one’s own they are people: it may be a club or a wedding');
  L.pay(l, 'a', 1000);
  assert.equal(areFamilies(v(false)), false, 'a teacher has paid in too');
});

test('what an unused card cost comes back: all of it to one, a part of it to each of several, nothing to who gets nothing', () => {
  const { l, land, buy } = trip(), said = (id?: string) => neverUsed(told(l), id).included; // Kim has paid in $500
  assert.deepEqual([neverUsed(told(l)), said('k')], [{ holders: [], cents: 0, included: 'nothing' }, 'nothing']);
  L.take(l, 'a', 'c1');
  assert.deepEqual([neverUsed(told(l)), said('k'), told(l).members[2].back], [{ holders: ['a'], cents: 2010, included: 'all' }, 'all', 50_000], 'she alone gets all of it');
  L.pay(l, 'b', 1000);
  assert.deepEqual([said(), said('k'), said('b'), told(l).members[1].back], ['all', 'part', 'part', 1000]);
  L.take(l, 'b', 'c2'); L.load(l, 'c1', 20_000); land('c1'); buy('c1', 20_000);
  assert.deepEqual([neverUsed(told(l)).holders, told(l).members[1].back], [['b'], 0], 'a card with money on it was made, and what Ben paid in is used up');
  assert.deepEqual([said(), said('k'), said('b')], ['all', 'all', 'nothing'], 'and all of it goes to Kim');
});

test('the pot is not enough: nobody is told to ask people who cannot pay in more', () => {
  const m = (paid: number, more = {}) => ({ paid, goes: false, ...more }), weber = m(0, { goes: true }), example = m(15_000, { example: true });
  const from = (members: any[], everyonePays = false) => moreFrom({ everyonePays, members });
  assert.deepEqual([from([weber, m(15_000)]), from([weber, m(50_000), m(49_900)])], ['them', 'them']);
  assert.deepEqual([from([weber, m(50_000)]), from([weber, m(50_000), m(49_950)])], ['somebody new', 'somebody new'], 'all families have paid in the most they may');
  assert.deepEqual([from([weber, example]), from([weber, example, m(0)]), from([weber, example, m(50_000)])], ['somebody new', 'them', 'somebody new'], 'nobody is behind the example families');
  assert.deepEqual([from([m(1000, { goes: true }), example]), from([m(1000, { goes: true })], true)], ['somebody new', 'them'], 'somebody who goes along is a family only where everyone pays');
  assert.equal(from([weber, ...Array.from({ length: L.MAX_MEMBERS - 1 }, () => m(50_000))]), 'nobody', 'and nobody else can join');
});

test('what goes back and was not really sent: all of it, a part, or nothing to say about it', () => {
  const v = (chain: string, ...back: string[]) => unsentBack({ chain, receipts: [{ kind: 'pay', state: 'confirmed' }, ...back.map((state) => ({ kind: 'back', state }))] });
  assert.deepEqual([v('devnet'), v('devnet', 'confirmed'), v('devnet', 'sending', 'confirmed')], ['none', 'none', 'none']);
  assert.deepEqual([v('devnet', 'offline'), v('devnet', 'offline', 'offline'), v('devnet', 'offline', 'confirmed'), v('devnet', 'offline', 'sending')], ['all', 'all', 'some', 'some']);
  assert.equal(v('off', 'offline'), 'none', 'the whole trip is off the network, and that is said already');
  const card = { kind: 'back', by: 'card', state: 'offline' }; assert.equal(unsentBack({ chain: 'devnet', receipts: [card, { kind: 'back', state: 'confirmed' }] }), 'none', 'the way back onto a bank card is another matter'); assert.equal(unsentBack({ chain: 'devnet', receipts: [{ ...card, state: 'confirmed' }, { kind: 'back', state: 'offline' }] }), 'all');
});

test('a bill that was paid meanwhile does not come back when the page is loaded again', () => {
  const kept = { sum: '33.10', what: 'Museum', typed: true, paid: 1 };
  assert.equal(billAgain(kept, 1), kept); assert.equal(billAgain(kept, 2), null); assert.equal(billAgain(null, 0), null);
});

test('every link to a trip is known as one, also a torn one', () => {
  for (const [path, code] of [['/t/ABCDEFGH', 'ABCDEFGH'], ['/t/abcdefgh/', 'ABCDEFGH'], ['/t/ABCDEFGH.', 'ABCDEFGH'], ['/t/ABC123', 'ABC123'], ['/t/', '0'], ['/', null], ['/new', null], ['/trips', null], ['/film/', null]] as const) assert.equal(tripIn(path), code, path);
});

test('example families are told apart by name only once somebody real has joined', () => {
  const people = (...some: { example?: boolean; goes?: boolean }[]) => ({ members: some.map((m, seat) => ({ ...m, seat })) }) as never, own = [{ goes: true }, { goes: true }], examples = [{ example: true }, { example: true }];
  assert.equal(realJoined(people(...own)), false); assert.equal(realJoined(people(...own, ...examples)), false, 'only the companions of the demo'); assert.equal(realJoined(people(...own, ...examples, {})), true, 'a family'); assert.equal(realJoined(people(...own, ...examples, { goes: true })), true, 'one more companion');
});

test('who can be left out of a bill, and what is then told is what the rules take', () => {
  const people = (...paid: number[]) => ({ everyonePays: false, members: paid.map((p, i) => ({ id: `m${i}`, paid: p, goes: i === 0 })) }) as never;
  assert.deepEqual((mayStayOut(people(0, 100, 100, 0)) as { id: string }[]).map((m) => m.id), ['m1', 'm2', 'm3'], 'also who has not paid in yet, but not the companion who does not'); assert.deepEqual(mayStayOut(people(0, 100, 0)), [], 'alone nobody can');
  const l = L.newLedger(); L.addMember(l, 'g', 'G', { goes: true }); for (const f of ['a', 'b', 'c']) { L.addMember(l, f, f); L.pay(l, f, 15000); } L.take(l, 'g', 'c0');
  const see = () => ({ members: l.members.map((m, i) => ({ ...m, left: L.holdings(l)[i] })), entries: L.entries(l) }) as never, out = ['c'], told = sharedBy(see(), 'c0', out, 6000, L.toLoad(L.cardOf(l, 'c0'), 6000)); assert.deepEqual(told, { n: 2, least: 3090, most: 3090, rest: 0 });
  L.load(l, 'c0', 6000); L.landLoad(l, 'c0'); L.observe(l, 'c0', { balance: 6000, frozen: false }); assert.deepEqual(sharedBy(see(), 'c0', out, 6000, 0), told, 'the same once the money is on the card');
  const before = L.holdings(l); L.observe(l, 'c0', { balance: 0, frozen: false }, [{ id: 'p', merchant: 'Museum', cents: 6000, approved: true, without: out }]); const now = L.holdings(l);
  assert.ok(Math.abs(L.outcome(l).back[3] - L.outcome(l).back[1] - told.most) <= 1, JSON.stringify([before, now])); assert.deepEqual(sharedBy(see(), 'c0', ['a', 'b', 'c'], 0, 0), { n: 0, least: 0, most: 0, rest: 0 });
});

/** 24 families have paid in $150 each, and the companion has a card. */
function classTrip() {
  const l = L.newLedger(); for (let i = 0; i < 24; i++) { L.addMember(l, `f${i}`, `Family ${i + 1}`); L.pay(l, `f${i}`, 15000); } L.addMember(l, 'g', 'G', { goes: true }); L.take(l, 'g', 'c0');
  const buy = (cents: number, without?: string[]) => { L.load(l, 'c0', cents); L.landLoad(l, 'c0'); L.observe(l, 'c0', { balance: 0, frozen: false }, [...l.purchases, { id: `p${l.purchases.length}`, merchant: 'X', cents, approved: true, ...(without ? { without } : {}) }]); };
  const see = () => { const { back } = L.outcome(l), left = L.holdings(l); return { members: l.members.map((m, seat) => ({ ...m, seat, left: left[seat], back: back[seat] })), entries: L.entries(l) } as never; };
  return { l, buy, see };
}

test('when those who share a bill do not have enough, the page says before it is paid what the others pay of it', () => {
  const { l, buy, see } = classTrip(), out = Array.from({ length: 10 }, (_, i) => `f${i}`); buy(HOTEL.cents);
  const before = L.holdings(l), told = sharedBy(see(), 'c0', out, BUS.cents, BUS.cents), all = BUS.cents + L.loadFee(BUS.cents); buy(BUS.cents, out);
  const paid = before.map((x, i) => x - L.holdings(l)[i]), mine = paid.slice(10, 24), others = paid.slice(0, 10);
  assert.ok(others.every((x) => x > 1000), `${others}`); assert.deepEqual(told, { n: 14, least: Math.min(...mine), most: Math.max(...mine), rest: others.reduce((a, b) => a + b) }); assert.equal(paid.reduce((a, b) => a + b), all);
});

test('one of those who share a bill has less than the others: from how much to how much it is', () => {
  const { l, buy, see } = classTrip(); L.addMember(l, 'h', 'H'); L.pay(l, 'h', 6000); buy(100_00); buy(110_000);
  const before = L.holdings(l), told = sharedBy(see(), 'c0', ['f0'], 80_000, 80_000); buy(80_000, ['f0']); const paid = before.map((x, i) => x - L.holdings(l)[i]);
  assert.equal(told.least, paid[25]); assert.equal(told.most, Math.max(...paid)); assert.ok(told.most - told.least > 1000, JSON.stringify(told)); assert.equal(told.rest, 0); assert.equal(paid[0], 0); assert.equal(told.n, 24);
});

test('many bills without the same family: the others still stand together', () => {
  for (const n of [3, 9]) { const { buy, see } = classTrip(); for (let i = 0; i < n; i++) buy(n === 3 ? 14_400 : 5_000, ['f0']); const groups = backGroups(see()); assert.deepEqual(groups.map((g) => g.who.length), [23, 1], `${n}: ${groups.map((g) => g.cents)}`); assert.equal(groups[1].who[0].id, 'f0'); }
});

test('who gets the same back stands together, a few cents of rounding do not count, and the largest group comes first', () => {
  const { buy, see } = classTrip();
  const told = () => backGroups(see()).map((g) => [g.cents, g.who.length > 3 ? g.who.length : g.who.map((m) => m.id).join()]);
  assert.deepEqual(told(), [[15000, 24]]); buy(14400, ['f0', 'f1']); buy(6240, ['f4', 'f5']); assert.deepEqual(told(), [[13948, 20], [14625, 'f0,f1'], [14243, 'f4,f5']]);
});

test('what goes back onto a bank card is told by how it went, and only to whom it belongs', () => {
  const r = (kind: string, state: string, cents: number, who = 'kim', by: 'card' | '' = 'card') => ({ kind, state, cents, by: by || undefined, members: [who] });
  const view = { receipts: [r('pay', 'confirmed', 9000), r('pay', 'stuck', 1500), r('pay', 'stuck', 500), r('pay', 'unclear', 70), r('back', 'confirmed', 4000), r('back', 'confirmed', 100), r('back', 'offline', 3000), r('back', 'sending', 2000), r('back', 'confirmed', 11, 'kim', ''), r('back', 'confirmed', 7000, 'robin'), { kind: 'back', state: 'sending', cents: 9100, members: [] }] };
  assert.deepEqual(ontoCard(view, 'kim'), { confirmed: 4100, sending: 2000, offline: 3000, stuck: 2000, any: true }); assert.deepEqual(ontoCard(view, 'robin'), { confirmed: 7000, sending: 0, offline: 0, stuck: 0, any: true }); assert.deepEqual(ontoCard(view, 'mia'), { confirmed: 0, sending: 0, offline: 0, stuck: 0, any: false });
});

test('whose wallet a payment in USDC came from, and what is back in the wallet of the phone', () => {
  const pay = (more: object) => ({ kind: 'pay', state: 'confirmed', cents: 5000, members: ['a'], signature: 's', ...more }), back = (members: string[], more = {}) => ({ kind: 'back', state: 'confirmed', cents: 4000, members, ...more });
  assert.deepEqual(usdcOf({ receipts: [pay({ own: true }), back(['a'])] }, 'a'), { last: 'own', back: 4000 });
  assert.deepEqual(usdcOf({ receipts: [pay({}), back(['a', 'b'])] }, 'a'), { last: 'demo', back: 0 }, 'the demo paid for them, and they are one of many in that packet');
  assert.deepEqual(usdcOf({ receipts: [pay({ signature: undefined, state: 'offline' })] }, 'a'), { last: null, back: 0 }, 'without the network nothing was paid in USDC');
  assert.deepEqual(usdcOf({ receipts: [pay({ own: true }), pay({ by: 'card' }), back(['a'], { by: 'card', cents: 5000 }), back(['a'], { state: 'sending' })] }, 'a'), { last: null, back: 0 }, 'the last one was by card, and nothing has come back into the wallet yet');
  assert.deepEqual(usdcOf({ receipts: [pay({ own: true }), back(['b'])] }, 'b'), { last: null, back: 0 });
});

test('the bank transfers of a person: what is waited for, what arrived and does not count, and what goes back to the bank', () => {
  const t = (state: string, cents: number, came: number, more = {}) => ({ id: state + cents, kind: 'pay', by: 'transfer', state, cents, members: ['a'], transfer: { bank: '', routing: '', account: '', reference: '', came }, ...more }), of = (...receipts: object[]) => transfersOf({ receipts: receipts as never }, 'a');
  assert.deepEqual([t('waiting', 5000, 4000), t('confirmed', 5000, 7000), t('sending', 5000, 5000), t('withdrawn', 5000, 800), { id: 'x', kind: 'pay', by: 'transfer', state: 'sending', cents: 5 }].map((x) => notCounted(x as never)), [0, 2000, 0, 800, 0]);
  const open = t('waiting', 5000, 4000), gone = t('withdrawn', 5000, 0), late = t('withdrawn', 6000, 6000);
  assert.deepEqual(of(open), { waiting: open, missed: undefined, over: 0, late: 0, back: 0 }, 'a part that came counts later, so it is not too much');
  assert.deepEqual(of(t('confirmed', 5000, 7000), gone), { waiting: undefined, missed: gone, over: 2000, late: 0, back: 0 }); assert.deepEqual(of(gone, late), { waiting: undefined, missed: late, over: 0, late: 6000, back: 0 });
  assert.deepEqual(of(t('sending', 5000, 5000), { kind: 'back', by: 'transfer', state: 'played', cents: 3000, members: ['a'] }, { kind: 'back', by: 'card', state: 'confirmed', cents: 900, members: ['a'] }), { waiting: undefined, missed: undefined, over: 0, late: 0, back: 3000 });
  assert.deepEqual(of({ id: 'r', kind: 'pay', by: 'transfer', state: 'sending', cents: 5000, members: ['a'] }), { waiting: undefined, missed: undefined, over: 0, late: 0, back: 0 }, 'the account is not there yet'); assert.deepEqual(transfersOf({ receipts: [open] as never }, 'b'), { waiting: undefined, missed: undefined, over: 0, late: 0, back: 0 });
});

test('whatever happens on two cards: every payment has its own proof, each transfer stands behind one entry, and none is left out', () => {
  let x = 11; const rnd = (n: number) => (x = (x * 48271) % 2147483647) % n; let bills = 0, without = 0; const why = { first: 0, unused: 0, coming: 0, never: 0, rest: 0, there: 0 };
  for (let round = 0; round < 300; round++) {
    const { l, land, buy, view } = trip(); L.take(l, 'a', 'c1'); L.take(l, 'b', 'c2');
    for (let i = 0; i < 14; i++) { const c = l.cards[rnd(2)]; if (c.loading) land(c.id); else if (c.balance >= 50 && rnd(2)) buy(c.id, 50 + rnd(c.balance - 49)); else if (L.toLoad(c, 50 + rnd(6000))) try { L.load(l, c.id, 50 + rnd(6000)); } catch { /* the pot is not enough */ } }
    if (rnd(3) === 0) L.close(l, 'c1', 'lost', 'b'); if (rnd(3) === 0) L.settle(l); const v = { ...view(), purchases: l.purchases, settled: !!l.end }, seen: string[] = [];
    v.entries.forEach((e, i) => {
      const p = proofOf(v, i); if ((e.kind === 'lost' || e.kind === 'over') && !p) return; assert.ok(p); if (e.card) assert.equal(!!p.none, !p.moved.length, 'either a transfer, or the reason why there is none'); if (p.none) { const c = l.cards.find((y) => y.id === e.card)!, had = v.receipts.some((r) => r.card === e.card); why[p.none]++; assert.ok(p.none === 'first' ? e.kind === 'card' && !had && !c.loading && !c.closed : p.none === 'coming' ? c.loading > 0 && !c.closed && !l.end : p.none === 'unused' ? !c.loading && !had : p.none === 'never' ? c.loading > 0 && (!!c.closed || !!l.end) && !had : had, `${p.none} of ${e.kind}`); } if (e.kind === 'bill') { bills++; assert.deepEqual([p.purchase!.card, p.purchase!.cents], [e.card, -e.cents]); if (!p.moved.length) without++; } else assert.equal(p.purchase, undefined);
      if (e.kind === 'card') { const first = v.receipts.find((r) => r.card === e.card); assert.deepEqual(p.moved, first ? [first] : []); return; }
      if (e.card) { assert.ok(p.moved.every((r) => r.card === e.card)); seen.push(...p.moved.map((r) => r.id)); const fees = p.moved.reduce((s, r) => s + L.loadFee(L.mostToLoad(r.cents - (v.receipts.find((q) => q.card === r.card) === r ? L.CARD_PRICE : 0))), 0), c = l.cards.find((y) => y.id === e.card)!; assert.ok(fees === Math.abs(e.fee) || (c.loading && fees < Math.abs(e.fee)), `${fees} of ${e.fee}`); }
    });
    assert.equal(new Set(seen).size, seen.length, 'none is shown for two'); assert.deepEqual([...seen].sort(), v.receipts.filter((x) => x.kind === 'load').map((x) => x.id).sort(), 'and none is left out'); assert.deepEqual(l.purchases.length, v.entries.filter((e) => e.kind === 'bill').length);
  }
  assert.ok(bills > 900 && without > 20, `${bills}, ${without}`); assert.ok(why.coming > 20 && why.rest > 20 && why.there > 20, JSON.stringify(why));
});

test('what is paid in and what goes back is shown with all its transfers, also those that were never sent, and nothing that does not count yet', () => {
  const r = (id: string, kind: Receipt['kind'], state: Receipt['state']): Receipt => ({ id, kind, state, cents: 100 }), entries = [{ kind: 'in', cents: 300, fee: 0 }, { kind: 'back', cents: -300, fee: 0 }] as L.Entry[], v = { settled: false, cards: [], purchases: [], entries, receipts: [r('1', 'pay', 'confirmed'), r('2', 'pay', 'sending'), r('3', 'pay', 'offline'), r('4', 'pay', 'refused'), r('5', 'pay', 'withdrawn'), r('6', 'back', 'sending'), { ...r('7', 'back', 'played'), by: 'transfer' as const, members: ['a'] }, r('8', 'back', 'confirmed')] };
  assert.deepEqual([0, 1].map((i) => proofOf(v, i)!.moved.map((x) => x.id)), [['1', '3'], ['6', '8']]); assert.deepEqual(proofOf(v, 1)!.bank!.map((x) => x.id), ['7'], 'what goes on to a bank is no second transfer'); assert.deepEqual([toBanks(v.receipts[7]), toBanks({ ...v.receipts[7], members: ['a'] }), toBanks(v.receipts[6]), toBanks({ ...v.receipts[6], members: undefined }), toBanks(v.receipts[0])], [true, false, false, false, false]);
});

test('when a receipt is missing all transfers of that card are shown, rather than the wrong one', () => {
  const { l, receipts, land, buy, view } = trip(); L.take(l, 'a', 'c1'); for (const cents of [3000, 5000, 7000]) { L.load(l, 'c1', cents); land('c1'); buy('c1', cents); } receipts.shift();
  const v = { ...view(), purchases: l.purchases, settled: !!l.end }; v.entries.forEach((e, i) => { if (e.kind === 'bill') assert.equal(proofOf(v, i)!.moved.length, 2); });
});

test('money left on a card after a bill: it has left the pot long ago, and the receipt says with which payment', () => {
  const { l, receipts, land, buy, view } = trip(), proofs = () => { const v = { ...view(), purchases: l.purchases, settled: !!l.end }; return v.entries.slice(1).map((e, i) => { const p = proofOf(v, i + 1)!; return [e.kind, p.moved.map((r) => r.id), p.none]; }); };
  L.take(l, 'a', 'c1'); assert.deepEqual(proofs(), [['card', [], 'first']]); L.load(l, 'c1', 1000); assert.deepEqual(proofs(), [['card', [], 'coming'], ['load', [], 'coming']]); land('c1'); const [r] = receipts; buy('c1', 500); assert.deepEqual(proofs(), [['card', [r.id], undefined], ['load', [], 'rest'], ['bill', [r.id], undefined]]);
  buy('c1', 200); assert.deepEqual(proofs().at(-1), ['bill', [], 'there']); L.load(l, 'c1', 5000); assert.deepEqual(proofs().find((p) => p[0] === 'load'), ['load', [], 'coming'], 'a second load is on its way');
});

test('where nothing is known of a transfer nothing is claimed: no receipt at all', () => {
  const at = (kind: L.Entry['kind'], status: string) => proofOf({ settled: false, cards: [{ id: 'c1', status, loading: 0 } as any], purchases: [], receipts: [], entries: [{ kind, card: 'c1', cents: -500, fee: 0 }] }, 0); assert.equal(at('over', 'active'), null); assert.equal(at('card', 'active'), null); assert.equal(at('card', 'taken')!.none, 'first'); assert.equal(proofOf({ settled: false, cards: [{ id: 'c1', status: 'taken', loading: 0, closed: 'gone' } as any], purchases: [], receipts: [], entries: [{ kind: 'card', card: 'c1', cents: -2010, fee: 0 }] }, 0)!.none, 'unused', 'no money goes onto it any more'); assert.equal(at('lost', 'active'), null);
});

test('money that was on its way when the pot or the card was closed never arrives, and nothing promises that it will', () => {
  for (const end of ['settle', 'lost'] as const) for (const before of [false, true]) {
    const { l, land, buy, view } = trip(), proofs = () => { const v = { ...view(), purchases: l.purchases, settled: !!l.end }; return v.entries.slice(1).filter((e) => e.kind !== 'back').map((e) => [e.kind, proofOf(v, v.entries.indexOf(e))?.none]); };
    L.take(l, 'a', 'c1'); if (before) { L.load(l, 'c1', 1000); land('c1'); buy('c1', 600); } L.load(l, 'c1', 3000); assert.ok(proofs().some(([, why]) => why === 'coming')); if (end === 'settle') L.settle(l); else L.close(l, 'c1', 'lost', 'b');
    assert.ok(!proofs().some(([, why]) => why === 'coming'), `${end}, ${before}: ${JSON.stringify(proofs())}`); assert.equal(proofs().find(([kind]) => kind === 'card')![1], before ? undefined : 'never'); assert.ok(proofs().some(([kind]) => kind === 'lost'));
  }
});

test('a page that shows an earlier moment shows the transfer that has come since, and only that', () => {
  const { l, receipts, land, buy, view } = trip(), now = () => structuredClone({ ...view(), purchases: l.purchases, settled: false }); L.take(l, 'a', 'c1'); const taken = now(); L.load(l, 'c1', 1000); const coming = now(); land('c1'); buy('c1', 1000); L.take(l, 'b', 'c2'); L.load(l, 'c2', 2000); land('c2'); L.load(l, 'c1', 4000); const second = now(); land('c1'); const late = now();
  const was = (v: ReturnType<typeof now>, kind: string) => { const i = v.entries.findIndex((e) => e.kind === kind && e.card === 'c1'), p = caughtUp(proofOf(v, i)!, v.entries[i], v, late); return [p.moved.map((r) => r.id), p.none]; }; const [one, , three] = receipts.map((r) => r.id);
  assert.deepEqual([was(taken, 'card'), was(coming, 'card'), was(coming, 'load')], [[[one], undefined], [[one], undefined], [[one], undefined]], 'the one that was on its way, not a later one'); assert.deepEqual(was(second, 'load'), [[three], undefined], 'what stands behind an earlier bill already is not shown again'); const same = proofOf(late, late.entries.findIndex((e) => e.kind === 'bill'))!; assert.equal(caughtUp(same, late.entries[2], taken, late), same); const first = proofOf(taken, 1)!; assert.equal(caughtUp(first, taken.entries[1], taken, taken), first, 'nothing new');
});

test('what is lost with a card had left the pot, and its transfer is shown; what never arrived has none', () => {
  const { l, land, view } = trip(); L.take(l, 'a', 'c1'); L.load(l, 'c1', 1000); land('c1'); L.load(l, 'c1', 3000); land('c1'); L.close(l, 'c1', 'lost', 'b'); const v = { ...view(), purchases: l.purchases, settled: false }, lost = v.entries.findIndex((e) => e.kind === 'lost'); assert.deepEqual(proofOf(v, lost)!.moved.map((r) => r.id), v.receipts.map((r) => r.id));
  const n = trip(); L.take(n.l, 'a', 'c1'); L.load(n.l, 'c1', 1000); L.close(n.l, 'c1', 'lost', 'b'); const w = { ...n.view(), purchases: [], settled: false }; assert.equal(proofOf(w, w.entries.findIndex((e) => e.kind === 'lost')), null);
});

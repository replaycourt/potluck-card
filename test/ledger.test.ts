import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as L from '../src/core/ledger.ts';

/** Payers m0, m1 ... and companions g0, g1 ... who have not paid in. */
const trip = (paid: number[], goes = 2, everyonePays = false) => {
  const l = L.newLedger(everyonePays);
  paid.forEach((p, i) => { L.addMember(l, `m${i}`, `M${i}`); if (p) L.pay(l, `m${i}`, p); });
  for (let i = 0; i < goes; i++) L.addMember(l, `g${i}`, `G${i}`, { goes: true });
  return l;
};
const FOUR = [10000, 10000, 10000, 10000];
/** Four people paid in $100 each, and g0 has the card c0. */
const usual = (paid = FOUR, goes = 2) => { const l = trip(paid, goes); L.take(l, 'g0', 'c0'); return l; };
const card = (l: L.Ledger, id = 'c0') => L.cardOf(l, id);
let ids = 0;
const report = (l: L.Ledger, id: string, change = 0, more: Omit<L.Purchase, 'card'>[] = []) => L.observe(l, id, { balance: card(l, id).balance + change, frozen: card(l, id).frozen }, [...l.purchases.filter((p) => p.card === id).map(({ card: _, ...p }) => p), ...more]);
/** Plays the issuer: what it reports is the only way card state gets into the ledger. */
const land = (l: L.Ledger, cents: number, id = 'c0') => { if (cents) { L.landLoad(l, id); report(l, id, cents); } };
const fetchFor = (l: L.Ledger, bill: number, id = 'c0') => { const cents = L.load(l, id, bill); land(l, cents, id); return cents; };
const buy = (l: L.Ledger, cents: number, approved = true, id = 'c0', merchant = 'Shop') => report(l, id, approved ? -cents : 0, [{ id: `p${ids++}`, merchant, cents, approved, ...(approved ? {} : { reason: 'declined' as const }) }]);
/** The usual way: fetch the money for the bill, then pay. */
const bill = (l: L.Ledger, cents: number, id = 'c0', merchant?: string) => { fetchFor(l, cents, id); buy(l, cents, true, id, merchant); };
const sum = (list: number[]) => list.reduce((a, b) => a + b, 0);
const listed = (l: L.Ledger) => sum(L.entries(l).map((e) => e.cents + e.fee));
/** Every cent is in the pot, on or on its way to a card, spent, or a fee; and the list everyone reads says the same. */
const balanced = (l: L.Ledger, back = 0) => {
  assert.equal(L.totalPaid(l), l.pot + sum(l.cards.map((c) => c.balance + c.loading)) + L.spent(l) + l.fees + back);
  assert.equal(listed(l), l.pot, 'the list adds up to the pot');
};

/** Ends the trip and checks what everyone is told: every sum, to the cent. */
function ended(l: L.Ledger) {
  const pot = l.pot + L.CARD_PRICE * l.cards.filter((c) => c.status === 'taken').length, before = L.outcome(l), n = l.members.length;
  const left = Object.fromEntries(l.cards.map((c) => [c.id, L.onCard(l, c.id)]));
  const end = L.settle(l), at = (id: string) => l.members.findIndex((m) => m.id === id);
  assert.deepEqual(end, before, 'as shown before settling');
  assert.deepEqual(l.end, end);
  assert.equal(l.pot, 0);
  assert.equal(listed(l), 0, 'the list ends at zero');
  assert.equal(sum(end.back), pot, 'what is paid out is what was in the pot');
  for (const list of [end.back, end.keeps, end.lost]) assert.ok(list.length === n && list.every((x) => x >= 0), JSON.stringify(end));
  const lost = sum(l.cards.map((c) => (c.closed ? left[c.id] : Math.min(c.loading, left[c.id]))));
  assert.equal(sum(end.keeps) + lost, sum(l.cards.map((c) => left[c.id])), 'every cent on a card is with its holder or lost');
  assert.ok(Math.abs(sum(end.lost) - lost) <= n, 'what is lost is shared by all who paid in');
  const members = l.members.map((m, i) => ({ ...m, back: end.back[i], keeps: end.keeps[i], lost: end.lost[i] })), cards = l.cards.map((c) => ({ ...c, owes: end.owes[c.id] ?? 0 }));
  const went = members.map((m) => L.whereItWent({ ...l, entries: L.entries(l), cards, members }, m.id));
  const cents = 4 + L.entries(l).filter((e) => e.without).length; // so much is rounding, for each of them
  went.forEach((w, i) => assert.equal(w.spent + w.carried + w.costs, members[i].paid - members[i].back - members[i].keeps - members[i].lost, 'adds up to what is gone'));
  assert.ok(Math.abs(sum(went.map((w) => w.carried))) <= cents * n, `carried ${went.map((w) => w.carried)}: what some bear, others were given`);
  assert.ok(Math.abs(sum(went.map((w) => w.costs)) - l.fees) <= cents * n, `costs ${went.map((w) => w.costs)}, fees ${l.fees}`);
  assert.ok(went.every((w, i) => w.spent >= 0 && w.costs >= 0 && (members[i].paid || (!w.spent && !w.costs))), JSON.stringify(went));
  return { ...end, went, pot, at };
}

// ---- who may do what

test('only companions may act; with everyonePays whoever has paid in may', () => {
  const l = trip([10000]);
  assert.throws(() => L.take(l, 'm0', 'c0'), /Only the people who pay the bills/);
  assert.throws(() => L.mustAct(l, 'm0'), /Only the people who pay the bills/);
  assert.throws(() => L.take(l, 'nobody', 'c0'), /not part/);
  L.take(l, 'g0', 'c0');
  assert.deepEqual([card(l).holder, card(l).status, l.pot, l.fees], ['g0', 'taken', 7990, 2010]);
  const friends = trip([10000, 0], 0, true);
  assert.throws(() => L.take(friends, 'm1', 'c0'), /Pay in first/);
  L.take(friends, 'm0', 'c0');
  assert.equal(card(friends).holder, 'm0');
  assert.throws(() => L.mustAct(friends, 'm1'), /Pay in first/, 'a stranger with the link freezes and settles nothing');
  L.pay(friends, 'm1', 100);
  L.mustAct(friends, 'm1');
});

test('one card per companion, three per trip, and only with enough in the pot', () => {
  const l = trip([L.TAKE_COST - 100], 5);
  assert.throws(() => L.take(l, 'g0', 'c0'), /not enough in the pot for a card/);
  assert.equal(l.pot, L.TAKE_COST - 100, 'nothing has changed');
  L.pay(l, 'm0', 100);
  L.take(l, 'g0', 'c0');
  assert.equal(L.load(l, 'c0', 50), 1000, 'the smallest first load always fits then');
  L.pay(l, 'm0', 20000);
  assert.throws(() => L.take(l, 'g0', 'x'), /already have a card/);
  L.take(l, 'g1', 'c1');
  L.take(l, 'g2', 'c2');
  assert.throws(() => L.take(l, 'g3', 'c3'), /at most 3 cards/);
  assert.equal(l.cards.length, 3);
  balanced(l);
});

test('up to forty people', () => {
  const l = trip(Array(39).fill(1000), 1);
  assert.throws(() => L.addMember(l, 'x', 'X'), /at most 40/);
});

// ---- money onto a card

test('the money for a bill: exactly that, plus the fee', () => {
  const l = usual();
  assert.equal(L.load(l, 'c0', 6000), 6000);
  assert.deepEqual([card(l).status, card(l).loading, l.pot, l.fees], ['issuing', 6000, 40000 - 2010 - 6180, 2190]);
  assert.throws(() => L.load(l, 'c0', 6000), (e) => e instanceof L.RuleError && e.code === 'LOADING', 'on its way already');
  land(l, 6000);
  assert.deepEqual([card(l).status, card(l).balance, card(l).loading], ['active', 6000, 0]);
  buy(l, 6000);
  assert.equal(card(l).balance, 0);
  balanced(l);
  assert.throws(() => L.load(l, 'c7', 6000), /no such card/);
});

test('what is on the card counts first, and the issuer takes no small loads', () => {
  const l = usual();
  assert.equal(fetchFor(l, 700), 1000, 'the first load is at least $10');
  buy(l, 700);
  assert.equal(L.load(l, 'c0', 300), 0, 'enough on the card: nothing is loaded, and that is no error');
  assert.equal(fetchFor(l, 700), 900, 'later ones at least $9, though only $4 are missing');
  assert.equal(card(l).balance, 1200);
  assert.equal(fetchFor(l, 5000), 3800, 'only what is missing');
  buy(l, 5000, false); // declined: the money is still there
  assert.equal(L.load(l, 'c0', 5000), 0, 'and pays for the next one');
  balanced(l);
});

test('a bill the pot cannot cover changes nothing', () => {
  const l = usual([5000]), before = structuredClone(l);
  for (const cents of [2904, 5000]) assert.throws(() => L.load(l, 'c0', cents), /not enough in the pot for that/);
  for (const cents of [0, 49, 1.5, NaN, 500_001, '900' as any]) assert.throws(() => L.load(l, 'c0', cents), /Pick an amount/);
  assert.deepEqual(l, before);
  assert.equal(L.load(l, 'c0', 2903), 2903, 'down to the last cent');
  assert.equal(l.pot, 0);
});

test('two companions draw on one pot: what one has fetched, the other cannot', () => {
  const l = usual(); L.take(l, 'g1', 'c1');
  const pot = l.pot;
  L.load(l, 'c0', 20000);
  assert.throws(() => L.load(l, 'c1', 20000), /not enough/);
  assert.equal(l.pot, pot - 20600);
  L.load(l, 'c1', 14932);
  assert.equal(l.pot, 0, 'to the last cent');
  balanced(l);
});

test('a failed load puts every cent back, and the card is still theirs', () => {
  const l = usual(); L.take(l, 'g1', 'c1');
  const same = (before: L.Ledger) => assert.deepEqual({ ...l, n: 0 }, { ...before, n: 0 });
  const before = structuredClone(l);
  L.load(l, 'c0', 5000); L.failLoad(l, 'c0'); same(before);
  fetchFor(l, 5000);
  const active = structuredClone(l);
  L.load(l, 'c0', 9000); L.failLoad(l, 'c0'); same(active);
  // The other one's load, asked for in between, stays.
  L.load(l, 'c0', 9000); L.load(l, 'c1', 1500); L.failLoad(l, 'c0');
  assert.deepEqual([card(l).loading, card(l, 'c1').loading, card(l, 'c1').status], [0, 1500, 'issuing']);
  balanced(l);
});

test('reading the same report again changes nothing, and a declined or reversed purchase costs nobody anything', () => {
  const l = usual();
  fetchFor(l, 6000);
  const has = L.holdings(l);
  buy(l, 500, false);
  assert.deepEqual(L.holdings(l), has);
  buy(l, 500);
  const before = structuredClone(l);
  report(l, 'c0');
  assert.deepEqual(l, before);
  L.observe(l, 'c0', { balance: 6000, frozen: false }, l.purchases.map((p) => ({ ...p, approved: false, reason: 'declined' as const })));
  assert.deepEqual(L.holdings(l), has);
  balanced(l);
});

test('no money goes onto a card that cannot pay: frozen, lost or gone', () => {
  for (const [what, code] of [['frozen', 'FROZEN'], ['lost', 'CLOSED'], ['gone', 'CLOSED']] as const) {
    const l = usual();
    fetchFor(l, 6000);
    if (what === 'frozen') L.observe(l, 'c0', { balance: 6000, frozen: true }); else L.close(l, 'c0', what);
    const before = structuredClone(l);
    for (const cents of [9000, 100]) assert.throws(() => L.load(l, 'c0', cents), (e) => e instanceof L.RuleError && e.code === code, what);
    assert.deepEqual(l, before, 'and nothing has changed');
  }
});

test('one load at a time: what comes back or lands is always the one on its way', () => {
  for (const lands of [true, false]) {
    const l = usual();
    L.load(l, 'c0', 6000);
    const before = structuredClone(l);
    assert.throws(() => L.load(l, 'c0', 9000), (e) => e instanceof L.RuleError && e.code === 'LOADING');
    assert.deepEqual(l, before);
    if (lands) land(l, 6000); else L.failLoad(l, 'c0');
    balanced(l);
    assert.deepEqual([card(l).loading, L.onCard(l, 'c0')], lands ? [0, 6000] : [0, 0]);
    assert.equal(fetchFor(l, 9000), lands ? 3000 : 9000);
    balanced(l);
  }
});

test('an answer about a load that is not open, or after the end, changes nothing', () => {
  const l = usual(); L.take(l, 'g1', 'c1');
  fetchFor(l, 3000, 'c1');
  for (const id of ['c0', 'c1']) { const before = structuredClone(l); L.failLoad(l, id); L.landLoad(l, id); assert.deepEqual(l, before, id); }
  L.load(l, 'c0', 2000);
  L.settle(l);
  const after = structuredClone(l), list = L.entries(l);
  L.failLoad(l, 'c0'); L.landLoad(l, 'c0');
  assert.deepEqual(l, after);
  assert.deepEqual(L.entries(l), list);
  assert.equal(l.pot, 0);
});

test('a load that has landed but is still open here is not counted twice', () => {
  const l = usual();
  L.load(l, 'c0', 6000);
  const before = L.holdings(l);
  L.observe(l, 'c0', { balance: 6000, frozen: false }, []); // the issuer already shows it, our job has not closed
  assert.equal(card(l).loading, 6000);
  assert.deepEqual(L.holdings(l), before);
  assert.equal(L.onCard(l, 'c0'), 6000);
});

// ---- the list everyone reads

test('the list: paid in, every card, every bill with its fee, what is still on a card, and what goes back', () => {
  const l = usual(); L.take(l, 'g1', 'c1');
  L.load(l, 'c0', 6000);
  assert.deepEqual(L.entries(l), [
    { kind: 'in', cents: 40000, fee: 0, people: 4, each: 10000 },
    { kind: 'card', card: 'c0', cents: -2010, fee: 0 },
    { kind: 'card', card: 'c1', cents: -2010, fee: 0 },
    { kind: 'load', card: 'c0', cents: -6000, fee: -180 },
  ]);
  land(l, 6000); buy(l, 6000, true, 'c0', 'Lunch');
  bill(l, 4000, 'c1', 'Boat trip');
  assert.deepEqual(L.entries(l).slice(3), [{ kind: 'bill', card: 'c0', merchant: 'Lunch', cents: -6000, fee: -180 }, { kind: 'bill', card: 'c1', merchant: 'Boat trip', cents: -4000, fee: -120 }], 'the bill takes the place of the money fetched for it');
  fetchFor(l, 700); buy(l, 700, true, 'c0', 'Ice cream');
  assert.deepEqual(L.entries(l).slice(5), [{ kind: 'load', card: 'c0', cents: -200, fee: 0 }, { kind: 'bill', card: 'c0', merchant: 'Ice cream', cents: -700, fee: -27 }], 'what is left of a load stands there too');
  balanced(l);
  const { pot, back } = ended(l);
  assert.deepEqual(L.entries(l).at(-1), { kind: 'back', cents: -pot, fee: 0, people: 4, ...(new Set(back.filter(Boolean)).size === 1 ? { each: back[0] } : {}) });
  assert.equal('each' in L.entries(trip([1000, 2000]))[0], false);
  assert.deepEqual(L.entries(trip([0])), []);
});

test('a purchase that is missing in one report and back in the next keeps its place', () => {
  const l = usual(); L.take(l, 'g1', 'c1');
  bill(l, 6000, 'c0', 'Lunch'); bill(l, 4000, 'c1', 'Boat trip');
  const before = L.entries(l), [lunch] = l.purchases;
  L.observe(l, 'c0', { balance: 6000, frozen: false }, []);
  balanced(l);
  L.observe(l, 'c0', { balance: 0, frozen: false }, [lunch]);
  assert.deepEqual(L.entries(l), before);
  assert.deepEqual(l.purchases.map((p) => p.merchant), ['Lunch', 'Boat trip']);
});

// ---- who has what

test('what everyone has adds up to pot and cards, and a bill costs every payer the same', () => {
  const l = usual([12000, 12000, 10000, 6000]);
  fetchFor(l, 6000);
  const a = L.holdings(l);
  buy(l, 4000);
  const b = L.holdings(l);
  assert.deepEqual([sum(a), sum(b)], [l.pot + 6000, l.pot + 2000]);
  a.slice(0, 4).forEach((x, i) => assert.ok(Math.abs(x - b[i] - 1000) <= 1, 'a quarter for everyone, however much they paid in'));
  assert.deepEqual(b.slice(4), [0, 0], 'companions who have not paid in bear nothing');
});

test('without a bill everyone gets back exactly what they paid, also when somebody had taken a card', () => {
  assert.deepEqual(ended(trip([1000, 1500])).back, [1000, 1500, 0, 0]);
  const l = usual([3000, 2000, 1000]);
  assert.deepEqual([card(l).status, l.fees], ['taken', L.CARD_PRICE]);
  const end = ended(l);
  assert.deepEqual(end.back, [3000, 2000, 1000, 0, 0], 'no card was made, so none is paid');
  assert.deepEqual([l.cards.length, l.fees], [0, 0]);
  assert.ok(end.went.every((w) => !w.spent && !w.costs && !w.carried));
  assert.throws(() => L.settle(trip([0])), /Nobody/);
});

test('the rest goes back and adds up to the cent, and then the trip is over', () => {
  const l = usual([12000, 12000, 10000, 6000]);
  bill(l, 4820);
  const { pot, back } = ended(l);
  balanced(l, pot);
  assert.equal(sum(back), pot);
  for (const act of [() => L.pay(l, 'm0', 100), () => L.settle(l), () => L.load(l, 'c0', 900), () => L.take(l, 'g1', 'c1'), () => L.addMember(l, 'x', 'X'), () => L.close(l, 'c0', 'lost')]) assert.throws(act, /settled/);
  const before = structuredClone(l);
  L.observe(l, 'c0', { balance: 77, frozen: true }, []);
  assert.deepEqual(l, before, 'later news changes nothing in what was settled');
});

test('a shared dinner is an even part for everyone, the odd cent is in the costs', () => {
  const l = usual();
  bill(l, 6000);
  const { went, back } = ended(l);
  assert.deepEqual(went.slice(0, 4).map((w) => [w.spent, w.carried]), Array(4).fill([1500, 0]), 'and no line about others');
  assert.equal(sum(went.map((w) => w.costs)), 2190);
  assert.deepEqual(back, [7953, 7953, 7952, 7952, 0, 0]);
});

// ---- money left on cards

test('left on the card of somebody who paid in: it stays with them and counts towards their part', () => {
  const l = trip(FOUR, 0, true); L.take(l, 'm0', 'c0');
  bill(l, 6000);
  fetchFor(l, 2000); buy(l, 2000, false);
  const has = L.holdings(l), { back, keeps, owes, went } = ended(l);
  assert.deepEqual(keeps, [2000, 0, 0, 0]);
  assert.deepEqual(back, [has[0] - 2000, ...has.slice(1)]);
  assert.deepEqual(owes, {});
  assert.ok(went.every((w) => w.carried === 0), 'nobody carried anything');
});

test('left on the card of somebody who has not paid in: it belongs to the others, and that is said', () => {
  const l = usual();
  bill(l, 6000);
  fetchFor(l, 900); buy(l, 900, false);
  const { back, keeps, owes, went, pot } = ended(l);
  assert.deepEqual([keeps[4], owes], [900, { c0: 900 }]);
  assert.equal(sum(back.slice(0, 4)), pot);
  assert.equal(went[4].carried, -900);
  assert.ok(Math.abs(sum(went.slice(0, 4).map((w) => w.carried)) - 900) <= 4);
});

test('more on the card than the holder\'s part: they get nothing from the pot, the others share it, and it is said how much is theirs', () => {
  const l = trip(FOUR, 0, true); L.take(l, 'm0', 'c0');
  bill(l, 12029);
  fetchFor(l, 20000); buy(l, 20000, false);
  assert.deepEqual([l.pot, card(l).balance], [5000, 20000]);
  const { back, keeps, owes, went } = ended(l);
  assert.equal(back[0], 0);
  assert.deepEqual([...back].sort(), [0, 1666, 1667, 1667]);
  assert.deepEqual(keeps, [20000, 0, 0, 0]);
  assert.deepEqual(owes, { c0: 13750 });
  assert.equal(went[0].carried, -13750);
  assert.ok(Math.abs(sum(went.slice(1).map((w) => w.carried)) - 13750) <= 4);
  assert.ok(went.every((w) => w.spent === 3007 || w.spent === 3008));
});

test('two cards with something left on each: every holder for their own', () => {
  const l = trip(FOUR, 1, true); L.take(l, 'm0', 'c0'); L.take(l, 'g0', 'c1');
  fetchFor(l, 2000); fetchFor(l, 3000, 'c1');
  const has = L.holdings(l), { back, keeps, owes, pot } = ended(l);
  assert.deepEqual([keeps, owes], [[2000, 0, 0, 0, 3000], { c1: 3000 }]);
  assert.equal(sum(back), pot);
  assert.ok(Math.abs(has[0] - 2000 - back[0] - 750) <= 1, 'also the holder who paid in bears a part of what the other one has');
});

test('a frozen card with money on it holds up settling, until it is unfrozen or declared lost', () => {
  const l = usual();
  fetchFor(l, 6000);
  L.observe(l, 'c0', { balance: 6000, frozen: true });
  assert.throws(() => L.settle(l), /frozen card/);
  assert.equal(l.end, undefined);
  L.observe(l, 'c0', { balance: 6000, frozen: false });
  assert.equal(L.noSettle(l), null);
  buy(l, 6000);
  L.observe(l, 'c0', { balance: 0, frozen: true });
  assert.equal(L.noSettle(l), null, 'nothing on it: nothing to lose');
});

test('a lost card is closed for good, its money is everyone\'s loss, and its holder may take another', () => {
  const l = usual(); L.take(l, 'g1', 'c1');
  fetchFor(l, 6000);
  L.observe(l, 'c0', { balance: 6000, frozen: true });
  L.close(l, 'c0', 'lost', 'g1');
  assert.deepEqual([card(l).closed, card(l).lostBy], ['lost', 'g1']);
  assert.deepEqual(L.entries(l).at(-1), { kind: 'lost', card: 'c0', cents: -6000, fee: -180 });
  const before = structuredClone(l);
  L.observe(l, 'c0', { balance: 100, frozen: false }, [{ id: 'late', merchant: 'Thief', cents: 5900, approved: true }]);
  assert.deepEqual(l, before, 'whatever is reported later');
  assert.throws(() => L.close(l, 'c0', 'lost', 'g0'), /closed for good/);
  assert.equal(sum(L.holdings(l)), l.pot, 'not counted any more');
  L.take(l, 'g0', 'c2');
  assert.equal(L.ownCard(l, 'g0')!.id, 'c2');
  assert.throws(() => L.take(l, 'g0', 'c3'), /already have/);
  const { back, lost, keeps } = ended(l);
  assert.deepEqual([lost, sum(keeps)], [[1500, 1500, 1500, 1500, 0, 0], 0]);
  assert.ok(Math.max(...back.slice(0, 4)) - Math.min(...back.slice(0, 4)) <= 1);
});

test('money that has not arrived when the trip ends is everyone\'s loss, not the holder\'s', () => {
  for (const status of ['active', 'issuing'] as const) {
    const l = trip(FOUR, 0, true); L.take(l, 'm0', 'c0');
    if (status === 'active') fetchFor(l, 2000);
    L.load(l, 'c0', 8000);
    const { back, keeps, lost, owes } = ended(l), on = status === 'active' ? 2000 : 0, late = 8000 - on;
    assert.deepEqual(keeps, [on, 0, 0, 0], status);
    assert.deepEqual(lost, Array(4).fill(late / 4));
    assert.deepEqual(owes, {});
    assert.ok(Math.abs(back[0] + on - back[1]) <= 1, 'the holder bears no more than the others');
    assert.deepEqual(L.entries(l).filter((e) => e.kind === 'lost').map((e) => e.cents), [-late]);
  }
});

// ---- paying in later, or too little

test('paying in more later changes nobody else, and costs nothing', () => {
  const l = usual();
  bill(l, 4000);
  const before = L.holdings(l);
  L.pay(l, 'm1', 2000);
  assert.deepEqual(L.holdings(l), [before[0], before[1] + 2000, ...before.slice(2)]);
});

test('whoever pays in for the first time after a bill shares it too, and is told how much that is', () => {
  const l = usual([10000, 10000, 10000, 0]);
  bill(l, 6000);
  const before = L.holdings(l), told = L.partSoFar(l, sum(before), 'm3', 10000);
  assert.equal(before[3], 0);
  L.pay(l, 'm3', 10000);
  const after = L.holdings(l);
  assert.equal(10000 - after[3], told);
  assert.ok(Math.abs(told - (6000 + l.fees) / 4) < 1, 'a quarter of bill and costs');
  after.slice(0, 3).forEach((x, i) => assert.ok(x > before[i], 'the others get some of it back'));
});

test('who put in only a little gives that, the others bear the rest and see it, and paying in later takes it back over', () => {
  const make = () => { const l = usual([10000, 10000, 10000, 1000]); bill(l, 6000); return l; };
  const l = make(), gone = 6000 + l.fees, short = L.holdings(l);
  assert.equal(short[3], 0);
  short.slice(0, 3).forEach((x) => assert.ok(Math.abs(10000 - x - (gone - 1000) / 3) < 1));
  const told = L.partSoFar(l, sum(short), 'm3', 9000);
  L.pay(l, 'm3', 9000);
  const even = L.holdings(l).slice(0, 4);
  even.forEach((x) => assert.ok(Math.abs(10000 - x - gone / 4) < 1, 'even again'));
  assert.equal(9000 - even[3], told, 'and was told before');
  const { went } = ended(make());
  assert.ok(went[3].carried < 0 && went.slice(0, 3).every((w) => w.carried > 0), JSON.stringify(went));
});

test('an amount raised above what was on the card: the pot pays out what it has, not more and not less', () => {
  const l = usual([5000, 5000, 5000]);
  bill(l, 900);
  L.observe(l, 'c0', { balance: -8000, frozen: false }, [{ ...l.purchases[0], cents: 9000 }]);
  assert.equal(listed(l), l.pot);
  assert.ok(L.entries(l).some((e) => e.kind === 'over' && e.cents === 8000));
  const { back, owes, went } = ended(l);
  assert.ok(Math.max(...back.slice(0, 3)) - Math.min(...back.slice(0, 3)) <= 1);
  assert.deepEqual(owes, {});
  assert.ok(went.every((w) => w.carried === 0));
});

// ---- all of it at random

test('random trips always balance, nobody goes below zero, and the pot pays out exactly what it has', () => {
  let seed = 7;
  const seen = { trips: 0, big: 0, friends: 0, onlyTaken: 0, first: 0, more: 0, declined: 0, poor: 0, free: 0, failed: 0, corrected: 0, onCard: 0, owes: 0, short: 0, lost: 0, gone: 0, late: 0, frozen: 0, cards2: 0, cards3: 0, again: 0, refused: 0, apart: 0 };
  const rnd = (n: number) => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) % n; };
  for (let t = 0; t < 900; t++) {
    const friends = !rnd(3), big = !rnd(6), l = trip(Array.from({ length: big ? 20 + rnd(17) : 1 + rnd(6) }, () => (rnd(4) ? rnd(30000) : rnd(1500))).map((x) => (x < 100 ? 0 : x)), 1 + rnd(3), friends);
    if (!L.totalPaid(l)) continue;
    let made = 0;
    const mayTake = l.members.filter((m) => m.goes || (friends && m.paid));
    for (let i = 0, rounds = rnd(8) ? 14 : 1; i < rounds; i++) {
      if (!rnd(4) || !l.cards.length) {
        const m = mayTake[rnd(mayTake.length)], had = l.cards.some((c) => c.holder === m.id);
        try { L.take(l, m.id, `c${made}`); made++; if (had) seen.again++; } catch (e) { assert.ok(e instanceof L.RuleError && ['POOR', 'CARDS', 'HAS_CARD'].includes(e.code), String(e)); }
      }
      const usable = l.cards.filter((c) => !c.closed), c = usable[rnd(usable.length || 1)];
      if (!c) continue;
      if (rounds === 1) break;
      if (!rnd(6)) { // onto a card that cannot take it: refused, and nothing changes
        const shut = l.cards.find((x) => x.closed), ice = !rnd(2);
        if (ice) L.observe(l, c.id, { balance: c.balance, frozen: true });
        const same = structuredClone(l);
        for (const x of [ice ? c : undefined, shut]) if (x) { assert.throws(() => L.load(l, x.id, 5000 + rnd(5000)), (e) => e instanceof L.RuleError && ['FROZEN', 'CLOSED'].includes(e.code)); seen.refused++; }
        assert.deepEqual(l, same);
        if (ice) L.observe(l, c.id, { balance: c.balance, frozen: false });
      }
      const cents = 50 + rnd(9000), before = structuredClone(l), others = L.holdings(l);
      try {
        const loaded = L.load(l, c.id, cents);
        if (!loaded) seen.free++;
        assert.equal(loaded, L.toLoad(L.cardOf(before, c.id), cents));
        assert.ok(!loaded || loaded >= (L.cardOf(before, c.id).status === 'active' ? 900 : 1000));
        balanced(l);
        if (loaded && !rnd(5)) { L.failLoad(l, c.id); seen.failed++; assert.deepEqual({ ...l, n: 0 }, { ...before, n: 0 }); assert.deepEqual(L.holdings(l), others); } else { land(l, loaded, c.id); assert.ok(c.balance >= cents); }
      } catch (e) { assert.ok(e instanceof L.RuleError && e.code === 'POOR', String(e)); assert.deepEqual(l, before); seen.poor++; }
      if (c.status !== 'active') continue;
      const ok = cents <= c.balance && rnd(5) > 0;
      if (!ok) seen.declined++;
      buy(l, cents, ok, c.id);
      if (ok && !rnd(3)) { // somebody is not part of it: any of them, also who has not paid in, but never all who have
        const out = l.members.filter(() => !rnd(3)).map((m) => m.id);
        if (out.length && l.members.some((m) => m.paid && !out.includes(m.id))) { l.purchases.at(-1)!.without = out; seen.apart++; }
      }
      balanced(l);
      if (!rnd(3)) {
        const k = rnd(l.members.length), has = L.holdings(l), first = !l.members[k].paid, more = 100 + rnd(5000);
        if (l.members[k].paid + more <= L.MAX_PAY) {
          const told = L.partSoFar(l, sum(has), l.members[k].id, more);
          L.pay(l, l.members[k].id, more);
          const after = L.holdings(l), nobodyShort = l.members.every((m, j) => !m.paid || j === k || has[j] > 0) && (first || has[k] > 0);
          has.forEach((x, j) => { if (j !== k) assert.ok(nobodyShort && !first ? after[j] === x : after[j] >= x, 'never less for the others'); });
          if (!has[k]) assert.equal(more - after[k], told, 'told before what goes to what was shared');
          if (first) seen.first++; else seen.more++;
        }
      }
      const old = l.purchases.filter((p) => p.approved && p.card === c.id);
      if (old.length && !rnd(3)) { // the card service corrects an amount afterwards, both ways
        const p = old[rnd(old.length)], more = Math.max(1 - p.cents, rnd(c.balance + 1) - rnd(3000));
        L.observe(l, c.id, { balance: c.balance - more, frozen: false }, l.purchases.filter((x) => x.card === c.id).map((x) => (x.id === p.id ? { ...x, cents: x.cents + more } : x)));
        seen.corrected++;
      }
      balanced(l);
      assert.equal(sum(L.holdings(l)), l.pot + sum(l.cards.map((x) => (x.closed ? 0 : L.onCard(l, x.id)))));
      if (!rnd(12)) { const why = rnd(2) ? 'lost' as const : 'gone' as const; L.close(l, c.id, why, why === 'lost' ? c.holder : undefined); seen[why]++; assert.equal(listed(l), l.pot); }
      if (!rnd(9) && !c.closed && L.toLoad(c, c.balance + 5000) && L.loadCost(5000) <= l.pot) { L.load(l, c.id, c.balance + 5000); seen.late++; break; } // never arrives
    }
    seen.trips++; if (big) seen.big++; if (friends) seen.friends++;
    if (l.cards.length > 1) seen.cards2++;
    if (l.cards.length > 2) seen.cards3++;
    if (l.cards.some((c) => c.status === 'taken')) seen.onlyTaken++;
    const open = l.cards.find((c) => !c.closed && L.onCard(l, c.id));
    if (open && !rnd(5)) {
      L.observe(l, open.id, { balance: open.balance, frozen: true });
      assert.throws(() => L.settle(l), (e) => e instanceof L.RuleError && e.code === 'FROZEN');
      if (rnd(2)) L.close(l, open.id, 'lost', open.holder); else L.observe(l, open.id, { balance: open.balance, frozen: false });
      seen.frozen++;
    }
    const end = ended(l), held = sum(end.keeps), owes = sum(Object.values(end.owes));
    if (held) seen.onCard++;
    assert.ok(owes <= held);
    l.members.forEach((m, i) => { if (!m.paid) assert.deepEqual([end.back[i], end.keeps[i]], [0, sum(l.cards.map((c) => (c.holder === m.id ? end.owes[c.id] ?? 0 : 0)))], 'who has not paid in gets nothing, and all they have belongs to the others'); });
    if (owes) seen.owes++;
    if (!owes && end.went.some((w) => w.carried < 0)) seen.short++;
  }
  for (const [what, n] of Object.entries(seen)) assert.ok(n > 10, `${what} only ${n} times`);
});

// ---- a bill that not everybody is part of

test('who is not part of a bill bears nothing of it and of its fee, and the others share it', () => {
  const l = usual(Array(24).fill(15000)), all = l.members.filter((m) => m.paid).map((m) => m.id), ill = all[5];
  bill(l, 228000, 'c0', 'Accommodation'); const before = L.holdings(l); bill(l, 14400, 'c0', 'Museum'); l.purchases.at(-1)!.without = [ill];
  const after = L.holdings(l), at = (id: string) => l.members.findIndex((m) => m.id === id), cost = 14400 + 432;
  assert.equal(after[at(ill)], before[at(ill)], 'not a cent'); for (const id of all) if (id !== ill) assert.ok(Math.abs(before[at(id)] - after[at(id)] - cost / 23) < 2, String(before[at(id)] - after[at(id)]));
  assert.deepEqual(L.entries(l).filter((e) => e.without).map((e) => [e.merchant, e.cents, e.fee, e.without]), [['Museum', -14400, -432, [ill]]]);
  const { back, went } = ended(l); assert.equal(back[at(ill)] - back[at(all[0])] >= cost / 23 - 2, true); assert.equal(went[at(all[0])].spent - went[at(ill)].spent, Math.floor(14400 / 23)); assert.ok(went.every((w) => !w.carried), 'nobody bears anything for somebody else');
});

test('what those who are part of it do not have any more is borne by all, and nobody ever owes', () => {
  const l = usual([1000, 9000]), [a, b] = l.members.filter((m) => m.paid).map((m) => m.id), at = (id: string) => l.members.findIndex((m) => m.id === id);
  const had = L.holdings(l); bill(l, 5000); l.purchases.at(-1)!.without = [b]; const has = L.holdings(l);
  assert.equal(has[at(a)], 0); assert.equal(had[at(a)] + had[at(b)] - has[at(b)], 5150); ended(l);
});

test('who pays in later shares what was before, but not what they were left out of', () => {
  const l = usual([10000, 10000]); L.addMember(l, 'new', 'New'); bill(l, 3000); l.purchases.at(-1)!.without = ['new']; const has = L.holdings(l), told = L.partSoFar(l, sum(has), 'new', 9000);
  L.pay(l, 'new', 9000); const now = L.holdings(l).at(-1)!; assert.equal(9000 - now, told); assert.ok(Math.abs(told - (l.fees - 90) / 3) < 2, `${told}`);
});

test('when one of two gets nothing back, nobody reads that everybody got that much', () => {
  const l = L.newLedger(); L.addMember(l, 'a', 'A', { goes: true }); L.addMember(l, 'b', 'B'); L.pay(l, 'a', 6000); L.pay(l, 'b', 12000); L.take(l, 'a', 'c1'); L.load(l, 'c1', 9900); L.landLoad(l, 'c1');
  const { back } = L.settle(l), end = L.entries(l).at(-1)!; assert.equal(back.filter((x) => x > 0).length, 1, String(back)); assert.deepEqual([end.kind, end.people, end.each], ['back', 1, undefined]);
  const one = L.newLedger(); L.addMember(one, 'a', 'A'); L.addMember(one, 'b', 'B'); L.pay(one, 'a', 6000); L.settle(one); assert.equal(L.entries(one).at(-1)!.each, 6000, 'only one has paid in, and gets all of it');
});

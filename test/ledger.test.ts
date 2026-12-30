import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as L from '../src/core/ledger.ts';

const trip = (limit = 6000, paid = [12000, 12000, 10000, 6000]) => {
  const l = L.newLedger(limit);
  paid.forEach((p, i) => { L.addMember(l, `m${i}`, `M${i}`); if (p) L.pay(l, `m${i}`, p); });
  return l;
};
/** Plays the issuer: what it reports is the only way card state gets into the ledger. */
const land = (l: L.Ledger, cents: number) => { L.landLoad(l, cents); L.observe(l, { balance: l.card.balance + cents, frozen: l.card.frozen }, l.purchases); };
const start = (l: L.Ledger) => { const c = L.startCard(l); land(l, c); l.card.status = 'active'; return c; };
const buy = (l: L.Ledger, p: L.Observed) => L.observe(l, { balance: l.card.balance - (p.approved ? p.cents : 0), frozen: l.card.frozen }, [...l.purchases, p]);
/** Every cent is in the pot, on or on its way to the card, spent, or a fee. */
const balanced = (l: L.Ledger, back = 0) => {
  const spent = l.purchases.reduce((s, p) => s + (p.approved ? p.cents : 0), 0);
  assert.equal(L.totalPaid(l), l.pot + l.card.balance + l.card.loading + spent + l.fees + back);
};

test('card price and loading fee leave the pot', () => {
  const l = trip();
  assert.equal(start(l), 6000);
  assert.equal(l.pot, 31810);
  assert.equal(l.card.balance, 6000);
  balanced(l);
});

test('the card waits until the pot covers price and first load', () => {
  const l = trip(6000, [8189]);
  assert.equal(L.startCard(l), 0);
  L.pay(l, 'm0', 100);
  assert.equal(L.startCard(l), 6000);
  assert.equal(L.startCard(l), 0);
});

test('no refill before someone claims the purchase', () => {
  const l = trip();
  start(l);
  buy(l, { id: 'p1', merchant: 'Tasca Azul', cents: 4820, approved: true });
  assert.equal(l.card.balance, 1180);
  assert.equal(L.takeRefill(l), 0);
  L.claim(l, 'p1', 'm2', 'everyone');
  assert.equal(L.takeRefill(l), 4820);
  assert.equal(L.takeRefill(l), 0, 'not twice while loading');
  land(l, 4820);
  assert.equal(l.card.balance, 6000);
  balanced(l);
  assert.throws(() => L.claim(l, 'p1', 'm1', 'everyone'), /already/);
});

test('small gaps wait, a frozen card is not refilled, a poor pot gives what it has', () => {
  const l = trip();
  start(l);
  buy(l, { id: 'a', merchant: 'Kiosk', cents: 899, approved: true });
  L.claim(l, 'a', 'm0', 'everyone');
  assert.equal(L.refillDue(l), 0);
  buy(l, { id: 'b', merchant: 'Kiosk', cents: 1, approved: true });
  L.claim(l, 'b', 'm0', 'everyone');
  l.card.frozen = true;
  assert.equal(L.refillDue(l), 0);
  l.card.frozen = false;
  assert.equal(L.refillDue(l), 900);
  const poor = trip(6000, [9500]);
  start(poor);
  buy(poor, { id: 'c', merchant: 'Hotel', cents: 6000, approved: true });
  L.claim(poor, 'c', 'm0', 'everyone');
  assert.equal(poor.pot, 1310);
  const r = L.takeRefill(poor);
  assert.ok(r >= 900 && L.loadCost(r) <= 1310 && L.loadCost(r + 1) > 1310);
  assert.ok(poor.pot >= 0);
  balanced(poor);
});

test('a declined purchase costs nothing and cannot be claimed', () => {
  const l = trip();
  start(l);
  buy(l, { id: 'x', merchant: 'Shop', cents: 100, approved: false, reason: 'frozen' });
  assert.equal(l.card.balance, 6000);
  assert.throws(() => L.claim(l, 'x', 'm0', 'everyone'));
});

test('reading the same report again changes nothing, and claims survive it', () => {
  const l = trip();
  start(l);
  buy(l, { id: 'p', merchant: 'Bar', cents: 500, approved: true });
  L.claim(l, 'p', 'm1', 'self');
  const before = structuredClone(l);
  L.observe(l, { balance: l.card.balance, frozen: false }, [{ id: 'p', merchant: 'Bar', cents: 500, approved: true }]);
  assert.deepEqual(l, before);
});

test('a purchase that is reversed later costs nobody anything', () => {
  const l = trip();
  start(l);
  buy(l, { id: 'p', merchant: 'Bar', cents: 500, approved: true });
  L.claim(l, 'p', 'm1', 'self');
  L.observe(l, { balance: 6000, frozen: false }, [{ id: 'p', merchant: 'Bar', cents: 500, approved: false, reason: 'declined' }]);
  assert.equal(L.personalOf(l, 'm1'), 0);
  balanced(l);
});

test('what each person still has adds up to pot and card, and only the buyer pays for "just for me"', () => {
  const l = trip();
  start(l);
  const has = () => { const h = L.holdings(l); assert.equal(h.reduce((a, b) => a + b, 0), l.pot + L.onCard(l)); return h; };
  const a = has();
  buy(l, { id: 'p', merchant: 'Dinner', cents: 4000, approved: true });
  const b = has();
  a.forEach((x, i) => assert.ok(Math.abs(x - b[i] - 1000) <= 1, 'a quarter for everyone, however much they paid in'));
  L.claim(l, 'p', 'm1', 'self');
  const c = has();
  assert.ok(c[1] < b[1]);
  [0, 2, 3].forEach((i) => assert.ok(Math.abs(c[i] - a[i]) <= 1, 'the others are back where they were'));
});

test('the rest goes back and adds up to the cent', () => {
  const l = trip();
  start(l);
  buy(l, { id: 'p1', merchant: 'Tasca Azul', cents: 4820, approved: true });
  L.claim(l, 'p1', 'm2', 'everyone');
  land(l, L.takeRefill(l));
  const pot = l.pot, parts = L.settle(l);
  assert.equal(parts.reduce((a, b) => a + b, 0), pot);
  assert.equal(l.pot, 0);
  balanced(l, pot);
  assert.throws(() => L.pay(l, 'm0', 100), /settled/);
  assert.throws(() => L.settle(l), /settled/);
});

test('a load that has landed but is still open here is not counted twice', () => {
  const l = trip();
  L.startCard(l);
  const before = L.holdings(l);
  L.observe(l, { balance: 6000, frozen: false }, []); // the issuer already shows it, our job has not closed
  assert.equal(l.card.loading, 6000);
  assert.deepEqual(L.holdings(l), before);
  assert.equal(L.onCard(l), 6000);
});

test('a purchase missing in one report comes back with its claim', () => {
  const l = trip();
  start(l);
  const p = { id: 'p', merchant: 'Bar', cents: 500, approved: true };
  buy(l, p);
  L.claim(l, 'p', 'm1', 'self');
  L.observe(l, { balance: 5500, frozen: false }, []);
  L.observe(l, { balance: 5500, frozen: false }, [p]);
  assert.equal(L.personalOf(l, 'm1'), 500);
});

test('without a card everyone gets back exactly what they paid', () => {
  const l = trip(6000, [3000, 2000, 1000]);
  assert.deepEqual(L.settle(l), [3000, 2000, 1000]);
  assert.throws(() => L.settle(trip(6000, [0])), /Nobody/);
});

test('"just for me" costs only that person', () => {
  const l = trip(6000, [10000, 10000]);
  start(l);
  buy(l, { id: 'p', merchant: 'Surf shop', cents: 3000, approved: true });
  L.claim(l, 'p', 'm1', 'self');
  const [a, b] = L.refunds(l);
  assert.equal(a - b, 3000);
  assert.equal(a + b, l.pot);
});

test('"just for me" stops at what your share has left', () => {
  const l = trip(6000, [10000, 1000]);
  start(l);
  buy(l, { id: 'q', merchant: 'Surf shop', cents: 3000, approved: true });
  assert.throws(() => L.claim(l, 'q', 'm1', 'self'), /more than your share/);
  L.claim(l, 'q', 'm0', 'self');
  assert.ok(L.refunds(l).every((x) => x >= 0));
});

test('who wants more just for themselves than their share has left is told what to pay in first', () => {
  const l = trip(6000, [10000, 1000]);
  start(l);
  buy(l, { id: 'q', merchant: 'Surf shop', cents: 3000, approved: true });
  assert.equal(L.payFirst(l, 'm0', 3000, 1000), 0);
  const more = L.payFirst(l, 'm1', 3000, 1000);
  assert.ok(more > 0 && more % 1000 === 0);
  L.pay(l, 'm1', more - 1000);
  assert.throws(() => L.claim(l, 'q', 'm1', 'self'), /Pay in more first/);
  L.pay(l, 'm1', 1000);
  L.claim(l, 'q', 'm1', 'self');
  assert.equal(L.personalOf(l, 'm1'), 3000);
});

test('on the last day the card is not refilled', () => {
  const l = trip();
  start(l);
  buy(l, { id: 'p', merchant: 'Airport', cents: 5000, approved: true });
  L.claim(l, 'p', 'm0', 'everyone');
  assert.equal(L.refillDue(l), 5000);
  l.lastDay = true;
  assert.equal(L.takeRefill(l), 0);
});

test('something costs more than is on the card: exactly what is missing is loaded, and only when asked', () => {
  const l = trip();
  start(l);
  const surf = { id: 's', merchant: 'Surf lesson', cents: 8500, approved: false, reason: 'limit' as const };
  buy(l, surf);
  assert.equal(L.refillDue(l), 0, 'never by itself');
  assert.equal(L.missing(l), 2500);
  assert.equal(L.takeMissing(l, 'another'), 0, 'only for the purchase everyone sees');
  const pot = l.pot;
  l.lastDay = true;
  assert.equal(L.takeMissing(l, 's'), 2500, 'also on the last day');
  assert.equal(l.pot, pot - 2575);
  assert.equal(L.missing(l), 0, 'on its way already');
  assert.equal(L.takeMissing(l, 's'), 0);
  land(l, 2500);
  assert.equal(l.card.balance, 8500);
  assert.equal(L.missing(l), 0);
  l.lastDay = false;
  assert.equal(L.refillDue(l), 0, 'more than usual on the card is no reason to refill');
  buy(l, { id: 't', merchant: 'Surf lesson', cents: 8500, approved: true });
  L.claim(l, 't', 'm0', 'everyone');
  assert.equal(L.refillDue(l), 6000, 'then back to the usual amount');
  balanced(l);
});

test('after the trip everyone sees what was spent, what came back and what stayed on the card', () => {
  const l = trip(6000, [10000, 10000, 10000, 0]);
  start(l);
  buy(l, { id: 'p', merchant: 'Dinner', cents: 3000, approved: true });
  L.claim(l, 'p', 'm0', 'self');
  const had = L.holdings(l), back = L.settle(l), stay = L.stayed(l, back);
  assert.equal(stay.reduce((a, b) => a + b, 0), L.onCard(l));
  assert.deepEqual(stay.map((s, i) => s + back[i]), had, 'as shown before settling');
  assert.equal(stay[3], 0);
  assert.deepEqual(ended(l, back).map((w) => w.spent), [3000, 0, 0, 0], 'only the buyer');
});

/** Where everyone's money went, after `back` was paid out. */
function ended(l: L.Ledger, back: number[]) {
  const stay = L.stayed(l, back), members = l.members.map((m, i) => ({ ...m, back: back[i], left: stay[i] }));
  const all = members.map((m) => L.whereItWent({ fees: l.fees, purchases: l.purchases, members }, m.id));
  all.forEach((w, i) => assert.equal(w.spent + w.carried + w.costs, members[i].paid - back[i] - stay[i], 'adds up to what is gone'));
  const sum = (k: 'carried' | 'costs') => all.reduce((s, w) => s + w[k], 0), cents = 2 * members.length;
  assert.ok(Math.abs(sum('carried')) <= cents, `carried ${sum('carried')}: what some bear, others were given`);
  assert.ok(Math.abs(sum('costs') - l.fees) <= cents, `costs ${sum('costs')}, fees ${l.fees}`);
  assert.ok(all.every((w) => w.spent >= 0 && w.costs >= 0));
  return all;
}

test('a shared dinner is an even part for everyone, the odd cent is in the costs', () => {
  const l = trip(6000, [10000, 10000, 10000, 10000]);
  start(l);
  buy(l, { id: 'p', merchant: 'Dinner', cents: 6000, approved: true });
  L.claim(l, 'p', 'm2', 'everyone');
  l.lastDay = true;
  const all = ended(l, L.settle(l));
  assert.deepEqual(all.map((w) => [w.spent, w.carried]), Array(4).fill([1500, 0]), 'and no line about others');
  assert.equal(all.reduce((s, w) => s + w.costs, 0), l.fees);
});

test('someone took more for themselves than they had: the others see that they carried it, not higher costs', () => {
  const l = trip(6000, [10000, 10000, 10000, 10000]);
  start(l);
  const surf = { merchant: 'Surf lesson', cents: 8500 };
  buy(l, { id: 'no', ...surf, approved: false, reason: 'limit' });
  land(l, L.takeMissing(l, 'no'));
  buy(l, { id: 's', ...surf, approved: true });
  L.claim(l, 's', 'm0', 'self');
  land(l, L.takeRefill(l));
  for (let i = 0; i < 5; i++) { buy(l, { id: `d${i}`, merchant: 'Dinner', cents: 4820, approved: true }); L.claim(l, `d${i}`, 'm1', 'everyone'); land(l, L.takeRefill(l)); }
  const all = ended(l, L.settle(l));
  assert.equal(l.fees, 3118);
  assert.equal(all.reduce((s, w) => s + w.costs, 0), 3118);
  assert.equal(all[0].spent, 8500 + 6025);
  assert.ok(all[0].carried < -5000 && all.slice(1).every((w) => w.spent === 6025 && w.carried > 1700), JSON.stringify(all));
});

const dinner = (l: L.Ledger, id: string, cents = 4000, who = 'm0', scope: L.Scope = 'everyone') => { buy(l, { id, merchant: 'Dinner', cents, approved: true }); L.claim(l, id, who, scope); land(l, L.takeRefill(l)); };

test('paying in more later changes nobody else, and costs nothing', () => {
  const l = trip(6000, [10000, 10000, 10000, 10000]);
  start(l);
  dinner(l, 'a');
  const before = L.holdings(l);
  L.pay(l, 'm0', 2000);
  assert.deepEqual(L.holdings(l), [before[0] + 2000, ...before.slice(1)]);
});

test('whoever pays in for the first time after a dinner shares it too, and is told how much that is', () => {
  const l = trip(6000, [10000, 10000, 10000, 0]);
  start(l);
  dinner(l, 'a', 6000);
  const before = L.holdings(l), told = L.partSoFar(l, before.reduce((a, b) => a + b, 0), 'm3', 10000);
  assert.equal(before[3], 0);
  L.pay(l, 'm3', 10000);
  const after = L.holdings(l);
  assert.equal(10000 - after[3], told);
  assert.ok(Math.abs(told - (6000 + l.fees) / 4) < 1, 'a quarter of dinner and costs');
  after.slice(0, 3).forEach((x, i) => assert.ok(x > before[i], 'the others get some of it back'));
});

test('who put in only a little gives that, the others bear the rest, and paying in later takes it back over', () => {
  const l = trip(6000, [10000, 10000, 10000, 1000]);
  start(l);
  dinner(l, 'a', 6000);
  const gone = 6000 + l.fees, short = L.holdings(l);
  assert.equal(short[3], 0);
  short.slice(0, 3).forEach((x) => assert.ok(Math.abs(10000 - x - (gone - 1000) / 3) < 1));
  L.pay(l, 'm3', 9000);
  L.holdings(l).forEach((x) => assert.ok(Math.abs(10000 - x - gone / 4) < 1, 'even again'));
});

/** What really leaves the pot: every amount above zero. */
const paidOut = (parts: number[]) => parts.reduce((s, x) => s + Math.max(0, x), 0);

test('a purchase just for one grows afterwards, or comes back: nobody goes below zero, and the pot pays out what it has', () => {
  const l = trip(1000, [10000, 10000, 10000, 10000, 10000, 3400]);
  start(l);
  const own = { id: 'o', merchant: 'Shop', cents: 3000, approved: false, reason: 'limit' as const };
  buy(l, own); land(l, L.takeMissing(l, 'o'));
  const bought = { id: 'p', merchant: 'Shop', cents: 3000, approved: true };
  buy(l, bought);
  L.claim(l, 'p', 'm5', 'self'); land(l, L.takeRefill(l));
  const report = (cents: number | null) => { const now = l.purchases.find((x) => x.id === 'p')?.cents ?? 0; L.observe(l, { balance: l.card.balance + now - (cents ?? 0), frozen: false }, cents === null ? [own] : [own, { ...bought, cents }]); };
  for (const cents of [3000, 3600, null, 3700]) {
    report(cents);
    const back = L.refunds(l);
    assert.ok(back.every((x) => x >= 0), `${cents}: ${back}`);
    assert.equal(paidOut(back), l.pot, String(cents));
  }
  const pot = l.pot, back = L.settle(l), all = ended(l, back);
  assert.equal(paidOut(back), pot);
  assert.ok(all[5].carried < 0 && all.slice(0, 5).every((w) => w.carried > 0), JSON.stringify(all));
});

test('an amount raised above what was on the card: what is in the pot still goes back', () => {
  const l = trip(1000, [5000]);
  start(l);
  buy(l, { id: 'p', merchant: 'Shop', cents: 900, approved: true });
  L.claim(l, 'p', 'm0', 'self');
  L.observe(l, { balance: 0, frozen: false }, [{ id: 'p', merchant: 'Shop', cents: 5500, approved: true }]);
  const pot = l.pot;
  assert.ok(pot > 0);
  assert.deepEqual(L.settle(l), [pot]);
  assert.equal(l.pot, 0);
});

test('an amount raised above what was on the card, with others on the trip: the surplus is theirs, not the buyer\'s', () => {
  const l = trip(1000, [5000, 5000, 5000]);
  start(l);
  buy(l, { id: 'p', merchant: 'Shop', cents: 900, approved: true });
  L.claim(l, 'p', 'm0', 'self');
  L.observe(l, { balance: 0, frozen: false }, [{ id: 'p', merchant: 'Shop', cents: 9000, approved: true }]);
  const pot = l.pot, back = L.settle(l);
  assert.deepEqual(back, [0, Math.floor(pot / 2), Math.ceil(pot / 2)]);
  assert.ok(back[1] > 5000, 'a surplus indeed');
});

test('who pays in first to take a purchase alone hears nothing about a part they do not have', () => {
  const l = trip(6000, [10000, 10000, 10000, 3000]);
  start(l);
  dinner(l, 'a', 4820);
  const surf = { merchant: 'Surf lesson', cents: 8500 };
  buy(l, { id: 'no', ...surf, approved: false, reason: 'limit' }); land(l, L.takeMissing(l, 'no'));
  buy(l, { id: 's', ...surf, approved: true });
  assert.equal(L.holdings(l)[3], 0, 'as long as the open purchase counts as shared');
  const first = L.payFirst(l, 'm3', surf.cents, 1000), money = L.holdings(l).reduce((a, b) => a + b, 0);
  assert.ok(first > 0);
  assert.equal(L.partSoFar(l, money + surf.cents, 'm3', first), 0);
});

test('who has nothing left and pays in more is told how much of it goes to what was shared', () => {
  const l = trip(6000, [10000, 10000, 10000, 1000]);
  start(l);
  dinner(l, 'a', 6000);
  const told = L.partSoFar(l, L.holdings(l).reduce((a, b) => a + b, 0), 'm3', 5000);
  L.pay(l, 'm3', 5000);
  assert.equal(5000 - L.holdings(l)[3], told);
  assert.ok(told > 0 && told < 5000);
});

test('what is missing is not loaded when it must not or cannot be', () => {
  const l = trip();
  start(l);
  const no = (cents: number, reason: 'limit' | 'frozen' = 'limit') => buy(l, { id: `n${l.purchases.length}`, merchant: 'X', cents, approved: false, reason });
  no(3000, 'frozen'); assert.equal(L.missing(l), 0, 'money was not the problem');
  no(6100); assert.equal(L.missing(l), L.MIN_LOAD, 'the card service takes no smaller load');
  no(6000 + l.pot); assert.equal(L.missing(l), 0, 'the pot has the amount, but not the fee');
  no(7000); assert.equal(L.missing(l), 1000);
  l.card.frozen = true; assert.equal(L.takeMissing(l, l.purchases.at(-1)!.id), 0, 'frozen');
  l.card.frozen = false;
  buy(l, { id: 'open', merchant: 'Bar', cents: 500, approved: true }); no(7000);
  assert.equal(L.takeMissing(l, l.purchases.at(-1)!.id), 0, 'first somebody says who paid');
  L.claim(l, 'open', 'm0', 'everyone');
  assert.equal(L.takeMissing(l, l.purchases.at(-1)!.id), 1500);
});

test('a failed load puts every cent back', () => {
  const l = trip();
  const before = l.pot - L.CARD_PRICE;
  const c = L.startCard(l);
  L.failLoad(l, c);
  assert.equal(l.pot, before);
  assert.equal(l.card.loading, 0);
  balanced(l);
});

test('random trips always balance and never pay out more than the pot', () => {
  let seed = 7, selfs = 0, over = 0;
  const rnd = (n: number) => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) % n; };
  for (let t = 0; t < 400; t++) {
    const l = trip(1000 + rnd(9000), Array.from({ length: 1 + rnd(6) }, () => rnd(30000)).map((x) => (x < 100 ? 0 : x)));
    start(l);
    if (l.card.status !== 'active' || !l.card.balance) continue;
    for (let i = 0; i < 12; i++) {
      const cents = 1 + rnd(7000);
      const reason = cents > l.card.balance ? ('limit' as const) : undefined;
      buy(l, { id: `p${i}`, merchant: 'X', cents, approved: !reason, reason });
      if (!reason) {
        const who = rnd(l.members.length), self = rnd(2) > 0;
        try { L.claim(l, `p${i}`, `m${who}`, self ? 'self' : 'everyone'); } catch (e) { assert.ok(e instanceof L.RuleError); L.claim(l, `p${i}`, `m${who}`, 'everyone'); }
        if (l.claims[`p${i}`].scope === 'self') {
          selfs++;
          const never = L.holdings({ ...l, purchases: l.purchases.slice(0, -1) });
          L.holdings(l).forEach((x, k) => assert.ok(k === who ? x === never[k] - cents : x === never[k], 'just for me: the buyer pays all of it, nobody else a cent'));
        }
      }
      if (!rnd(3)) {
        const k = rnd(l.members.length), before = L.holdings(l), first = !l.members[k].paid, more = 100 + rnd(5000);
        if (l.members[k].paid + more <= L.MAX_PAY) {
          L.pay(l, `m${k}`, more);
          const after = L.holdings(l), nobodyShort = l.members.every((m, j) => !m.paid || j === k || before[j] > 0) && (first || before[k] > 0);
          before.forEach((x, j) => { if (j !== k) assert.ok(nobodyShort && !first ? after[j] === x : after[j] >= x, 'never less for the others'); });
        }
      }
      const old = l.purchases.filter((p) => p.approved);
      if (old.length && !rnd(3)) { // the card service corrects an amount afterwards
        const p = old[rnd(old.length)], more = Math.max(1 - p.cents, rnd(l.card.balance + 1) - rnd(3000));
        L.observe(l, { balance: l.card.balance - more, frozen: false }, l.purchases.map((x) => (x.id === p.id ? { ...x, cents: x.cents + more } : x)));
        if (p.scope === 'self' && L.personalOf(l, p.claimedBy!) > L.memberOf(l, p.claimedBy!).paid) over++;
      }
      const r = (rnd(2) && L.takeMissing(l, `p${i}`)) || L.takeRefill(l);
      if (r) { if (rnd(5)) land(l, r); else L.failLoad(l, r); }
      assert.ok(l.pot >= 0 && l.card.balance >= 0);
      balanced(l);
    }
    const pot = l.pot;
    const parts = L.refunds(l);
    assert.ok(parts.every((x) => x >= 0));
    assert.equal(parts.reduce((a, b) => a + b, 0), pot);
    const end = structuredClone(l);
    assert.equal(paidOut(L.settle(end)), pot, 'what is paid out is what was in the pot');
    assert.equal(end.pot, 0);
    ended(l, parts);
  }
  assert.ok(over > 5, `${over} times someone's own purchases outgrew what they paid in`);
  assert.ok(selfs > 100, `${selfs} purchases just for one`);
});

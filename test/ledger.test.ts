import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as L from '../src/core/ledger.ts';

const trip = (limit = 6000, paid = [12000, 12000, 10000, 6000]) => {
  const l = L.newLedger(limit);
  paid.forEach((p, i) => { L.addMember(l, `m${i}`, `M${i}`); if (p) L.pay(l, `m${i}`, p); });
  return l;
};
const start = (l: L.Ledger) => { const c = L.startCard(l); L.landLoad(l, c); l.card.status = 'active'; return c; };
/** Every cent is in the pot, on or on its way to the card, spent, or a fee. */
const balanced = (l: L.Ledger, back = 0) => {
  const spent = l.purchases.reduce((s, p) => s + (p.approved ? p.cents : 0), 0);
  assert.equal(L.totalPaid(l), l.pot + l.card.balance + l.card.loading + spent + l.fees + back);
};

test('the numbers of the example on the page', () => {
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
  L.recordPurchase(l, { id: 'p1', merchant: 'Tasca Azul', cents: 4820, approved: true });
  assert.equal(l.card.balance, 1180);
  assert.equal(L.takeRefill(l), 0);
  L.claim(l, 'p1', 'm2', 'everyone');
  assert.equal(L.takeRefill(l), 4820);
  assert.equal(L.takeRefill(l), 0, 'not twice while loading');
  L.landLoad(l, 4820);
  assert.equal(l.card.balance, 6000);
  balanced(l);
  assert.throws(() => L.claim(l, 'p1', 'm1', 'everyone'), /already/);
});

test('small gaps wait, a frozen card is not refilled, a poor pot gives what it has', () => {
  const l = trip();
  start(l);
  L.recordPurchase(l, { id: 'a', merchant: 'Kiosk', cents: 899, approved: true });
  L.claim(l, 'a', 'm0', 'everyone');
  assert.equal(L.refillDue(l), 0);
  L.recordPurchase(l, { id: 'b', merchant: 'Kiosk', cents: 1, approved: true });
  L.claim(l, 'b', 'm0', 'everyone');
  l.card.frozen = true;
  assert.equal(L.refillDue(l), 0);
  l.card.frozen = false;
  assert.equal(L.refillDue(l), 900);
  const poor = trip(6000, [9500]);
  start(poor);
  L.recordPurchase(poor, { id: 'c', merchant: 'Hotel', cents: 6000, approved: true });
  L.claim(poor, 'c', 'm0', 'everyone');
  assert.equal(poor.pot, 1310);
  const r = L.takeRefill(poor);
  assert.ok(r >= 900 && L.loadCost(r) <= 1310 && L.loadCost(r + 1) > 1310);
  assert.ok(poor.pot >= 0);
  balanced(poor);
});

test('declines: frozen, more than the card carries', () => {
  const l = trip();
  start(l);
  assert.equal(L.declineReason(l, 6001), 'limit');
  assert.equal(L.declineReason(l, 6000), undefined);
  l.card.frozen = true;
  assert.equal(L.declineReason(l, 100), 'frozen');
  L.recordPurchase(l, { id: 'x', merchant: 'Shop', cents: 100, approved: false, reason: 'frozen' });
  assert.equal(l.card.balance, 6000);
  assert.throws(() => L.claim(l, 'x', 'm0', 'everyone'));
});

test('the same purchase never counts twice', () => {
  const l = trip();
  start(l);
  const p = { id: 'p', merchant: 'Bar', cents: 500, approved: true };
  L.recordPurchase(l, p); L.recordPurchase(l, p);
  assert.equal(l.card.balance, 5500);
  assert.equal(l.purchases.length, 1);
});

test('the rest goes back in proportion and adds up to the cent', () => {
  const l = trip();
  start(l);
  L.recordPurchase(l, { id: 'p1', merchant: 'Tasca Azul', cents: 4820, approved: true });
  L.claim(l, 'p1', 'm2', 'everyone');
  L.landLoad(l, L.takeRefill(l));
  const s = L.settle(l);
  assert.equal(s.parts.reduce((a, b) => a + b, 0), s.back);
  assert.equal(l.pot, 0);
  balanced(l, s.back);
  assert.throws(() => L.pay(l, 'm0', 100), /settled/);
  assert.throws(() => L.settle(l), /settled/);
});

test('"just for me" costs only that person', () => {
  const l = trip(6000, [10000, 10000]);
  start(l);
  L.recordPurchase(l, { id: 'p', merchant: 'Surf shop', cents: 3000, approved: true });
  L.claim(l, 'p', 'm1', 'self');
  const [a, b] = L.refunds(l);
  assert.equal(a - b, 3000);
  assert.equal(a + b, l.pot);
});

test('"just for me" stops at what your share has left', () => {
  const l = trip(6000, [10000, 1000]);
  start(l);
  L.recordPurchase(l, { id: 'q', merchant: 'Surf shop', cents: 3000, approved: true });
  assert.throws(() => L.claim(l, 'q', 'm1', 'self'), /more than your share/);
  L.claim(l, 'q', 'm0', 'self');
  assert.ok(L.refunds(l).every((x) => x >= 0));
});

test('on the last day the card is not refilled', () => {
  const l = trip();
  start(l);
  L.recordPurchase(l, { id: 'p', merchant: 'Airport', cents: 5000, approved: true });
  L.claim(l, 'p', 'm0', 'everyone');
  assert.equal(L.refillDue(l), 5000);
  l.lastDay = true;
  assert.equal(L.takeRefill(l), 0);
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
  let seed = 7;
  const rnd = (n: number) => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % n; };
  for (let t = 0; t < 400; t++) {
    const l = trip(1000 + rnd(9000), Array.from({ length: 1 + rnd(6) }, () => rnd(30000)).map((x) => (x < 100 ? 0 : x)));
    start(l);
    if (l.card.status !== 'active' || !l.card.balance) continue;
    for (let i = 0; i < 12; i++) {
      const cents = 1 + rnd(7000);
      const reason = L.declineReason(l, cents);
      L.recordPurchase(l, { id: `p${i}`, merchant: 'X', cents, approved: !reason, reason });
      if (!reason) { try { L.claim(l, `p${i}`, `m${rnd(l.members.length)}`, rnd(2) ? 'self' : 'everyone'); } catch (e) { assert.ok(e instanceof L.RuleError); } }
      const r = L.takeRefill(l);
      if (r) { if (rnd(5)) L.landLoad(l, r); else L.failLoad(l, r); }
      assert.ok(l.pot >= 0 && l.card.balance >= 0);
      balanced(l);
    }
    const pot = l.pot;
    const parts = L.refunds(l);
    assert.ok(parts.every((x) => x >= 0));
    assert.equal(parts.reduce((a, b) => a + b, 0), pot);
  }
});

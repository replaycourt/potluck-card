// The trip on the start page and in the story, worked out with the real rules, so that no number
// on the page can go stale: a class goes to the sea, 24 families pay in for what is to be paid
// on the way, and the two people who go along pay from it.
import * as L from './ledger.ts';

export const FAMILIES = 24;
export const EACH = 6000;
/** The two who go along, in the order in which they take their card. */
export const COMPANIONS = ['Ms Weber', 'Mr Klein'];
export const LUNCH = { merchant: 'Lunch', cents: 54_000 };
export const SHIP = { merchant: 'Boat trip', cents: 64_800 };

function play() {
  const l = L.newLedger();
  COMPANIONS.forEach((name, i) => L.addMember(l, `g${i}`, name, { goes: true }));
  for (let i = 0; i < FAMILIES; i++) { L.addMember(l, `f${i}`, `Family ${i + 1}`); L.pay(l, `f${i}`, EACH); }
  [LUNCH, SHIP].forEach((bill, i) => {
    const card = `c${i}`;
    L.take(l, `g${i}`, card);
    L.load(l, card, bill.cents);
    L.landLoad(l, card);
    L.observe(l, card, { balance: 0, frozen: false }, [{ id: bill.merchant, ...bill, approved: true }]);
  });
  const rest = l.pot, end = L.settle(l), i = COMPANIONS.length; // the first family; all get the same
  const members = l.members.map((m, k) => ({ ...m, back: end.back[k], keeps: end.keeps[k], lost: end.lost[k] }));
  return { rest, back: end.back[i], went: L.whereItWent({ ...l, cards: [], members }, `f0`) };
}
const { rest, back, went } = play();
/** What is left in the pot at the end, and what each family gets of it. */
export const REST = rest;
export const BACK = back;
/** What each family spent: on lunch and ship, and on cards and loading. */
export const SPENT = went.spent;
export const COSTS = went.costs;

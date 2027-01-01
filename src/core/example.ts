// The trip on the start page and in the story, worked out with the real rules, so that no number
// on the page can go stale: a class goes to the sea, 24 families pay in for all that the trip
// costs, and the two people who go along pay from it.
import * as L from './ledger.ts';

export const TRIP = 'Class 7b at the sea';
export const FAMILIES = 24;
export const EACH = 15_000;
/** The two who go along, in the order in which they take their card. */
export const COMPANIONS = ['Ms Weber', 'Mr Klein'];
/** Who pays which of the two bills: the first one the accommodation, the second one the bus. */
export const HOTEL = { merchant: 'Accommodation', cents: 228_000 };
export const BUS = { merchant: 'Bus', cents: 90_000 };
/** What a companion can pick while trying it out, with an amount to go with it. */
export const SHOPS = [HOTEL, BUS, { merchant: 'Museum', cents: 14_400 }, { merchant: 'Ice cream', cents: 6_240 }];
/** The names that the page and the server give by themselves. The page shows them in its own language; what somebody typed stays as it is. */
export const WORDS = [TRIP, ...COMPANIONS, ...SHOPS.map((s) => s.merchant), 'Bill', 'Shop'];

function play() {
  const l = L.newLedger();
  COMPANIONS.forEach((name, i) => L.addMember(l, `g${i}`, name, { goes: true }));
  for (let i = 0; i < FAMILIES; i++) { L.addMember(l, `f${i}`, `Family ${i + 1}`); L.pay(l, `f${i}`, EACH); }
  [HOTEL, BUS].forEach((bill, i) => {
    const card = `c${i}`;
    L.take(l, `g${i}`, card);
    L.load(l, card, bill.cents);
    L.landLoad(l, card);
    L.observe(l, card, { balance: 0, frozen: false }, [{ id: bill.merchant, ...bill, approved: true }]);
  });
  const rest = l.pot, end = L.settle(l), i = COMPANIONS.length; // the first family; all get the same
  const members = l.members.map((m, k) => ({ ...m, back: end.back[k], keeps: end.keeps[k], lost: end.lost[k] }));
  return { rest, fees: l.fees, back: end.back[i], went: L.whereItWent({ ...l, entries: L.entries(l), cards: [], members }, `f0`) };
}
const { rest, fees, back, went } = play();
/** What is left in the pot at the end, and what each family gets of it. */
export const REST = rest;
export const BACK = back;
/** What each family spent: on accommodation and bus, and on cards and loading. */
export const SPENT = went.spent;
export const COSTS = went.costs;
/** Cards and loading for the whole class. */
export const WHOLE_COSTS = fees;
/** What a payment service takes for a payment by card in the United States, in percent and cents: Stripe, looked up in January 2027. */
export const CARD_FEE = { percent: 2.9, fixed: 30 };
/** What who pays in has to add, so that all of `cents` arrives: the percent are taken from everything that is charged, also from the fee. */
export const addedForCard = (cents: number) => Math.ceil((cents + CARD_FEE.fixed) / (1 - CARD_FEE.percent / 100)) - cents;
/** The same for a bank transfer, with its cap. */
export const TRANSFER_FEE = { percent: 0.5, most: 500 };
export const addedForTransfer = (cents: number) => Math.min(TRANSFER_FEE.most, Math.ceil(cents / (1 - TRANSFER_FEE.percent / 100)) - cents);
/** What cards and loading would be for each family if only one of the two took a card. */
export const ONE_CARD_COSTS = Math.round((WHOLE_COSTS - L.CARD_PRICE) / FAMILIES);
